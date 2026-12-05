// 674 rule 3: the one-time Lead-group regroup plan. Run: node --experimental-strip-types --test scripts/lead-regroup.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyPlan, planMarkdown, planRegroup, revalidate } from './lead-regroup.mjs'
import { BIRDBITE_LEAD_GROUP_20NOV as PANES, BIRDBITE_REAL_LEADS } from '../src/shared/lead-membership.674.fixture.ts'

const now = Date.parse('2026-11-20T10:30:00Z')
const tabOf = (p) => ({ id: `t-${p.paneId}`, project: 'BirdBite', group: 'Lead', title: p.name, tree: { kind: 'leaf', id: p.paneId, paneKind: p.kind,
  ...(p.identity ? { agentIdentity: { name: p.name, ...p.identity } } : { userTitle: p.name }), ...(p.spawnedBy ? { spawnedByPaneId: p.spawnedBy } : {}),
  ...(p.asleepDays != null ? { archived: { at: now - p.asleepDays * 864e5, reason: 'suspend' } } : {}) } })

test("founder shape: BirdBite's 20 helpers and side roles move, its 11 real leads stay", () => {
  const rows = planRegroup(PANES.map(tabOf), now)
  assert.equal(rows.length, 20)
  for (const r of rows) assert.ok(!BIRDBITE_REAL_LEADS.includes(r.paneIds[0]), r.name)
  assert.deepEqual(new Set(rows.map((r) => r.to)), new Set([null]))
  assert.equal(rows.filter((r) => r.why === 'side role').length, 2)
  assert.match(rows.find((r) => r.paneIds[0] === '4ce65461').why, /helper of Daniel X\. \(2\) — Fix track coordinator/)
})

test('a promoted pane goes back to the group it came from; tabs outside Lead and shell-only tabs never move', () => {
  const promotedHelper = { id: 't-x', project: 'P', group: 'Lead', tree: { kind: 'leaf', id: 'x', paneKind: 'claude', spawnedByPaneId: 'lead',
    agentIdentity: { name: 'X — Consultant', role: 'Consultant', source: 'automatic', promotedFrom: { role: 'Designer', group: 'Design' } } } }
  const elsewhere = { id: 't-y', project: 'P', group: 'Research', tree: { kind: 'leaf', id: 'y', paneKind: 'claude', spawnedByPaneId: 'lead', agentIdentity: { name: 'Y — Consultant', role: 'Consultant', source: 'automatic' } } }
  const shell = { id: 't-z', project: 'P', group: 'Lead', tree: { kind: 'leaf', id: 'z', paneKind: 'shell', spawnedByPaneId: 'lead' } }
  const rows = planRegroup([promotedHelper, elsewhere, shell], now)
  assert.deepEqual(rows.map((r) => [r.tabId, r.to]), [['t-x', 'Design']])
  assert.match(planMarkdown(rows), /\| X — Consultant \| Consultant \| helper of a closed pane \| live \| Design \|/)
})

test('674 r2 (review): apply re-checks each approved row against the tab as it is now, and skips what changed', async () => {
  const consultant = tabOf(PANES.find((p) => p.paneId === '9e667fcf'))
  const plan = planRegroup([consultant], now)
  assert.equal(plan.length, 1)
  assert.equal(revalidate(plan[0], consultant), null)
  // The reviewer's case: the tab's only pane was replaced between the dry run and the apply.
  const replaced = { ...consultant, tree: { ...consultant.tree, id: 'replacement' } }
  assert.equal(revalidate(plan[0], replaced), 'its panes changed')
  assert.equal(revalidate(plan[0], { ...consultant, group: 'Research' }), 'its group is now Research')
  assert.equal(revalidate(plan[0], undefined), 'the tab is gone')
  const promoted = { ...consultant, tree: { ...consultant.tree, agentIdentity: { name: 'Quill Y. (2) — Lead', role: 'Lead', source: 'user' } } }
  assert.equal(revalidate(plan[0], promoted), 'it now holds a lead')
  const back = { ...consultant, tree: { ...consultant.tree, agentIdentity: { ...consultant.tree.agentIdentity, promotedFrom: { group: 'Design' } } } }
  assert.equal(revalidate(plan[0], back), 'its destination is now Design')
  const writes = [], log = []
  const moved = await applyPlan(plan, { readTab: () => replaced, post: async (id, to) => { writes.push([id, to]); return true }, log: (l) => log.push(l) })
  assert.equal(moved, 0)
  assert.deepEqual(writes, [])
  assert.match(log.join('\n'), /skip BirdBite · Quill Y\. \(2\) — Consultant \(Fable\): its panes changed/)
  assert.equal(await applyPlan(plan, { readTab: () => consultant, post: async (id, to) => { writes.push([id, to]); return true }, log: () => {} }), 1)
  assert.deepEqual(writes, [['t-9e667fcf', null]])
})
