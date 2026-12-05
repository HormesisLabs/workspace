#!/usr/bin/env node
/**
 * 674 rule 3 (PM ruling, 20 Nov): a ONE-TIME regroup of the panes filed under the sidebar's Lead group that are not leads
 * under the 674 rule (`src/shared/lead-membership.ts`): an agent's helpers (consultants, planners, second opinions, card
 * posters) spawned there without `lead:true`, and side roles (Codex pairs, reviewers, inspectors). Dry run first, then a
 * founder card, then apply. Nothing is deleted, woken, archived or renamed: only the tab's sidebar group changes, to the
 * group a promotion recorded (`promotedFrom.group`) or Ungrouped.
 *
 *   node --experimental-strip-types scripts/lead-regroup.mjs --dry-run [--db <workspace.db>] [--project <name>] [--out <plan.json>] [--md <plan.md>]
 *   node --experimental-strip-types scripts/lead-regroup.mjs --apply --plan <plan.json> [--db <workspace.db>]
 *
 * The dry run reads the workspace database READ-ONLY (sqlite3 -readonly). Apply re-reads each tab right before its write and
 * moves it only if it still matches the approved row (same group, same agent panes, no lead, same destination: `revalidate`), through the app's API (`POST /api/tabs/:id/group`, the path
 * `workspace.layout.setTabGroup` uses; it never promotes). Run apply only on a build with 674 (release343+), after the
 * founder approved the card.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isLeadGroup, isSideRole, leadMembership } from '../src/shared/lead-membership.ts'

const DEFAULT_DB = join(homedir(), 'Library', 'Application Support', 'hormesis-workspace', 'workspace.db')
const AGENT = new Set(['claude', 'codex', 'antigravity'])

const leavesOf = (n, out = []) => {
  if (!n) return out
  if (n.kind === 'leaf') out.push(n)
  else for (const c of [n.a, n.b]) leavesOf(c, out)
  return out
}

/** Pure: the tabs to move. `tabs`: [{ id, project, group, tree }]. A tab moves when it is filed under Lead, holds at least
 *  one agent, and none of its agents is a lead under the 674 rule. */
export function planRegroup(tabs, now = Date.now()) {
  const names = new Map()
  for (const t of tabs) for (const l of leavesOf(t.tree)) names.set(l.id, l.agentIdentity?.name ?? l.userTitle ?? l.title ?? t.title ?? l.id)
  const rows = []
  for (const t of tabs) {
    if (!isLeadGroup(t.group)) continue
    const agents = leavesOf(t.tree).filter((l) => AGENT.has(l.paneKind))
    if (!agents.length) continue
    if (agents.some((l) => leadMembership({ group: t.group, agentIdentity: l.agentIdentity ?? null, spawnedBy: l.spawnedByPaneId }) !== null)) continue
    const l = agents[0]
    const from = l.agentIdentity?.promotedFrom?.group
    rows.push({
      tabId: t.id, paneIds: agents.map((a) => a.id), project: t.project ?? null, name: names.get(l.id), role: l.agentIdentity?.role ?? null,
      why: isSideRole(l.agentIdentity) ? 'side role' : `helper of ${l.spawnedByPaneId ? names.get(l.spawnedByPaneId) ?? 'a closed pane' : 'an agent'}`,
      asleepDays: l.archived?.at ? Math.round((now - l.archived.at) / 864e5 * 10) / 10 : null,
      from: t.group, to: from && !isLeadGroup(from) ? from : null,
    })
  }
  return rows.sort((a, b) => String(a.project).localeCompare(String(b.project)) || (b.asleepDays ?? -1) - (a.asleepDays ?? -1))
}

export function planMarkdown(rows) {
  const byProject = new Map()
  for (const r of rows) byProject.set(r.project ?? '(no project)', [...(byProject.get(r.project ?? '(no project)') ?? []), r])
  const out = [`# Lead-group regroup (674): ${rows.length} panes move out of Lead`, '', 'Nothing is deleted, woken or renamed; only the sidebar group changes. Real leads stay in Lead.', '']
  for (const [p, rs] of byProject) {
    out.push(`## ${p} (${rs.length})`, '', '| Agent | Role | Why | Asleep | Moves to |', '|---|---|---|---|---|')
    for (const r of rs) out.push(`| ${r.name} | ${r.role ?? '—'} | ${r.why} | ${r.asleepDays == null ? 'live' : `${r.asleepDays} d`} | ${r.to ?? 'Ungrouped'} |`)
    out.push('')
  }
  return out.join('\n')
}

function readTabs(db, project, tabId) {
  if (tabId && !/^[\w-]+$/.test(tabId)) return []
  const q = "select t.id as id, d.name as project, t.tree as tree, t.meta as meta, t.title as title from terminal_tabs t left join domains d on d.id = t.domain_id" + (tabId ? ` where t.id = '${tabId}'` : '')
  const raw = execFileSync('sqlite3', ['-readonly', '-json', `file:${db}?mode=ro`, q], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return (raw.trim() ? JSON.parse(raw) : []).map((r) => { const meta = JSON.parse(r.meta || '{}'); return { id: r.id, project: r.project, title: r.title, group: meta.group ?? null, tree: JSON.parse(r.tree) } })
    .filter((t) => !project || t.project === project)
}

/** Pure (674 r2, review): may this approved row still be applied to the tab as it is NOW? null = yes, else why not. The tab
 *  must still be in the approved group, hold exactly the approved agent panes, hold no lead, and still move to the approved
 *  destination; anything else changed since the founder's card and is skipped. */
export function revalidate(row, tab) {
  if (!tab) return 'the tab is gone'
  if ((tab.group ?? null) !== (row.from ?? null)) return `its group is now ${tab.group ?? 'none'}`
  const now = leavesOf(tab.tree).filter((l) => AGENT.has(l.paneKind)).map((l) => l.id).sort().join(',')
  if (now !== [...row.paneIds].sort().join(',')) return 'its panes changed'
  const fresh = planRegroup([tab])[0]
  if (!fresh) return 'it now holds a lead'
  if ((fresh.to ?? null) !== (row.to ?? null)) return `its destination is now ${fresh.to ?? 'Ungrouped'}`
  return null
}

/** Apply the approved plan, one row at a time: re-read the tab, revalidate, then write. `deps` are injectable for tests. */
export async function applyPlan(plan, deps) {
  let moved = 0
  for (const r of plan) {
    const why = revalidate(r, deps.readTab(r.tabId))
    if (why) { deps.log(`skip ${r.project} · ${r.name}: ${why}`); continue }
    const ok = await deps.post(r.tabId, r.to)
    deps.log(`${ok ? 'moved' : 'FAILED'} ${r.project} · ${r.name} → ${r.to ?? 'Ungrouped'}`)
    if (ok) moved++
  }
  deps.log(`${moved} of ${plan.length} moved`)
  return moved
}

async function apply(planPath, db) {
  const plan = JSON.parse(readFileSync(planPath, 'utf8'))
  const port = process.env.HORMESIS_API_PORT || '7020'
  const key = readFileSync(process.env.HORMESIS_API_KEY_PATH || join(homedir(), 'Library', 'Application Support', 'hormesis-workspace', 'api-key'), 'utf8').trim()
  return applyPlan(plan, {
    readTab: (id) => readTabs(db, undefined, id)[0],
    post: async (tabId, to) => (await fetch(`http://127.0.0.1:${port}/api/tabs/${encodeURIComponent(tabId)}/group`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ group: to }) })).ok,
    log: (line) => console.log(line),
  })
}

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const db = arg('--db') ?? DEFAULT_DB
  if (process.argv.includes('--apply')) {
    const plan = arg('--plan')
    if (!plan) { console.error('--apply needs --plan <plan.json> from a dry run'); process.exit(2) }
    await apply(plan, db)
  } else if (process.argv.includes('--dry-run')) {
    const rows = planRegroup(readTabs(db, arg('--project')))
    if (arg('--out')) writeFileSync(arg('--out'), JSON.stringify(rows, null, 2))
    if (arg('--md')) writeFileSync(arg('--md'), planMarkdown(rows))
    console.log(planMarkdown(rows))
  } else {
    console.error('usage: --dry-run [--db] [--project] [--out plan.json] [--md plan.md] | --apply --plan plan.json [--db]'); process.exit(2)
  }
}
