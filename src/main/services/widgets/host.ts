import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { randomBytes } from 'crypto'
import { app } from 'electron'
import { isNotNull } from 'drizzle-orm'
import { domains, getDb } from '../database'
import { getLogger } from '../logger'
import { getLaunchEnv } from '../login-env'
import * as surfaces from '../surface-service'
import { pushToast } from '../toast'
import { runSource } from './runner'
import { WidgetsService, type ApprovalDecision, type WidgetsPorts, type WidgetsState } from './service'

/**
 * Live side of map widgets (lane 2). Sources: `<project>/.hormesis/widgets/*.json`
 * (+ the script next to it). State: `userData/widgets/state.json`; run log:
 * `userData/widgets/runs.jsonl`. Scheduler: every 15 s (a source runs on its own
 * interval; the tick only checks what is due). Env values come from the cached
 * login environment (the user's shell profile), passed by name at run time.
 */

const logger = getLogger('widgets')
export const WIDGETS_TICK_MS = 15_000
const APPROVAL_TTL_MS = 7 * 24 * 3_600_000

const dir = () => { const d = join(app.getPath('userData'), 'widgets'); if (!existsSync(d)) mkdirSync(d, { recursive: true }); return d }
const widgetsDir = (root: string) => join(root, '.hormesis', 'widgets')

function roots(): Array<{ projectId: string; root: string }> {
  try { return getDb().select({ id: domains.id, p: domains.projectPath }).from(domains).where(isNotNull(domains.projectPath)).all().filter((d) => d.p).map((d) => ({ projectId: d.id, root: d.p as string })) } catch { return [] }
}

function loadState(): WidgetsState {
  try {
    const raw = JSON.parse(readFileSync(join(dir(), 'state.json'), 'utf8')) as Partial<WidgetsState>
    return { widgets: Array.isArray(raw.widgets) ? raw.widgets : [], approvals: raw.approvals && typeof raw.approvals === 'object' ? raw.approvals : {}, runs: raw.runs && typeof raw.runs === 'object' ? raw.runs : {} }
  } catch { return { widgets: [], approvals: {}, runs: {} } }
}

const ports: WidgetsPorts = {
  roots,
  listManifests: (root) => {
    const d = widgetsDir(root)
    if (!existsSync(d)) return []
    return readdirSync(d).filter((n) => n.endsWith('.json')).sort().map((n) => {
      const path = join(d, n)
      try { return { stem: n.slice(0, -5), path, raw: JSON.parse(readFileSync(path, 'utf8')) as unknown } } catch (err) { return { stem: n.slice(0, -5), path, raw: null, readError: `unreadable: ${err instanceof Error ? err.message : String(err)}` } }
    })
  },
  readScript: (root, script) => {
    const p = resolve(widgetsDir(root), script)
    if (!p.startsWith(widgetsDir(root) + '/')) return null // no escape from .hormesis/widgets
    try { return readFileSync(p) } catch { return null }
  },
  scriptPath: (root, script) => resolve(widgetsDir(root), script),
  run: (input) => runSource({ ...input, loginEnv: getLaunchEnv() }),
  requestApproval: async (view, hash, script) => {
    const { postJudgeCard, awaitJudge } = await import('../judge-service')
    const m = view.manifest!
    const lines = script.replace(/\n$/, '').split('\n').length
    const text = [
      `# Run widget source \`${m.name}\`?`,
      '',
      `A widget on the map wants this script to run every **${m.intervalSec >= 120 ? `${Math.round(m.intervalSec / 60)} min` : `${m.intervalSec} s`}**, in its project folder, with no shell:`,
      '',
      `- Command: \`${m.interpreter} .hormesis/widgets/${m.script}\``,
      `- Env it may read (names only; values stay in your environment and are never stored or shown): ${m.env.length ? m.env.map((e) => `\`${e}\``).join(', ') : 'none'}`,
      `- Output: \`${m.output}\` JSON on stdout, max ${m.maxOutputKB} KB, killed after ${m.timeoutSec} s`,
      `- Manifest: \`${view.manifestPath}\` · approval hash \`${hash.slice(0, 12)}\` (any change to the script, its env names or its output asks again)`,
      '',
      '**It runs as you:** it can read your files and use the network. The sandbox limits only its environment, run time and output size — approve only a script you have read.',
      '',
      `The whole script — all ${lines} line${lines === 1 ? '' : 's'} (${script.length} chars), exactly the bytes this approval covers:`,
      '',
      '```',
      script.replace(/```/g, '``\u200b`'),
      '```',
    ].join('\n')
    const post = (withFile: boolean) => postJudgeCard({
      title: `Run widget source ${m.name}? (${m.interpreter}, every ${m.intervalSec} s, env: ${m.env.join(', ') || 'none'})`,
      question: `Approve running .hormesis/widgets/${m.script} on its interval?`,
      // The inline text already holds every line; the file artifact is a convenience and must never block the card.
      artifacts: [{ kind: 'markdown', text, label: `Source (all ${lines} lines)` }, ...(withFile ? [{ kind: 'file' as const, path: join(view.manifestPath, '..', m.script), label: `${m.script} (the file)` }] : [])],
      choices: { approve: true, reject: true },
      key: `widget-source:${view.projectId}:${m.name}`,
      expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    }, { paneId: null, tabId: null, projectId: view.projectId, cwd: null, agentName: 'Workspace · widgets' })
    let posted = await post(true)
    if (!posted.ok) posted = await post(false)
    if (!posted.ok) return { ok: false, error: posted.error }
    // 343: a text-only answer closes the ask (kept with its text), never an approval; only expiry (null) asks again.
    const decided = awaitJudge(posted.card.id, APPROVAL_TTL_MS + 60_000).then((c): ApprovalDecision => (c?.state === 'approved' ? 'approved' : c?.state === 'rejected' ? 'rejected' : c?.state === 'answered' ? { answered: c.decision?.comment ?? '' } : null))
    return { ok: true, cardId: posted.card.id, decided }
  },
  publishSurface: async (i) => {
    const r = await surfaces.publish({ viewer: i.viewer, title: i.title, key: i.key, live: true, data: i.data }, { paneId: i.ownerPaneId, tabId: null, projectId: i.projectId, cwd: null, agentName: 'Workspace · widgets' })
    return r.ok ? { ok: true, surfaceId: r.surface.id } : { ok: false, error: r.error }
  },
  updateSurface: async (surfaceId, data, owner) => {
    const r = await surfaces.update({ surfaceId, data }, { paneId: owner.paneId, tabId: null, projectId: owner.projectId, cwd: null })
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  },
  notice: (n) => pushToast({ severity: n.class === 'health' ? 'warn' : 'info', title: n.title, detail: n.detail, ttlMs: n.class === 'health' ? 0 : 8_000, attentionClass: n.class, source: n.projectId ? { domainId: n.projectId } : undefined }),
  appendRunLog: (line) => { try { appendFileSync(join(dir(), 'runs.jsonl'), `${line}\n`) } catch (err) { logger.warn(`run log not written: ${err}`) } },
  load: loadState,
  save: (s) => { const p = join(dir(), 'state.json'); writeFileSync(`${p}.tmp`, JSON.stringify(s), 'utf8'); renameSync(`${p}.tmp`, p) },
  now: () => Date.now(),
  newId: () => `w_${randomBytes(6).toString('hex')}`,
  log: { info: (m) => logger.info(m), warn: (m) => logger.warn(m) },
}

let service: WidgetsService | null = null
let timer: ReturnType<typeof setInterval> | null = null

export function widgetsService(): WidgetsService { return (service ??= new WidgetsService(ports)) }

export function startWidgets(): void {
  if (timer) return
  const svc = widgetsService()
  timer = setInterval(() => { void svc.tick().then((r) => { for (const x of r) if (x.outcome !== 'ok') logger.info(`${x.projectId}/${x.source}: ${x.outcome}`) }).catch((err) => logger.warn(`widgets tick failed: ${err}`)) }, WIDGETS_TICK_MS)
  timer.unref?.()
  logger.info(`widgets started (${svc.list({ includeHidden: true }).length} widget(s))`)
}

export function stopWidgets(): void { if (timer) clearInterval(timer); timer = null }
