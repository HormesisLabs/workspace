/** 213 B: the close rules are CONNECTED — the ledger records them, the host drives them, and every event that carries
 *  one (a message, a Stop hook, a toast, a pane leaving the tree, the sender) reaches the host. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'fs/promises'
import { readFileSync } from 'fs'
import Database from 'better-sqlite3'
import { join } from 'path'
import { tmpdir } from 'os'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { DelegationCloseHost } from './delegation-close-host'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })
const pm = { sessionId: 's-pm', paneId: 'p-pm', title: 'PM' }
const lane = { sessionId: 's-lane', paneId: 'p-lane', title: 'Lane' }

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'hw-213-')); dirs.push(dir)
  const file = join(dir, 'history.json'), made = new InteractionStore(file)
  const d = await made.begin({ source: pm, target: lane, kind: 'delegation', text: 'Lena T. (PM): do 213' }); await made.finish(d.id, 'delivered')
  const r = await made.begin({ source: pm, target: lane, kind: 'review', text: 'Lena T. (PM): verify 212' }); await made.finish(r.id, 'delivered')
  // 414: the 213 rules below are those of hand-offs from BEFORE task ids, so the history is the file an earlier build
  // left: no `taskId`. What a hand-off WITH a task id does is in delegation-close-host.414.test.ts.
  const db = new Database(file + '.sqlite')
  db.exec("UPDATE interactions SET task_id=NULL, payload=json_remove(payload, '$.taskId')")
  db.close()
  const store = new InteractionStore(file)
  let panes = new Map<string, { archived: boolean }>([['p-pm', { archived: false }], ['p-lane', { archived: false }]])
  let now = Date.now() + 1_000
  // The live tree's session → pane map (`tabStore.findLeafBySession`). A restart re-keys it; the pane ids stay.
  let sessions = new Map<string, string>([['s-pm', 'p-pm'], ['s-lane', 'p-lane']])
  const host = new DelegationCloseHost({ list: () => store.list(), close: x => store.close(x), panes: () => panes, paneOf: s => sessions.get(s), now: () => now })
  return { store, host, ids: [d.id, r.id], setPanes: (p: typeof panes) => { panes = p }, tick: () => { now += 60_000 },
    restart: () => { sessions = new Map([['s-pm-2', 'p-pm'], ['s-lane-2', 'p-lane']]) } }
}

describe('DelegationCloseHost over the real InteractionStore', () => {
  it('the assignee\'s DELIVERED line to its sender closes both hand-offs, persisted, first close wins', async () => {
    const { store, host, ids } = await fixture()
    expect(await host.assigneeSaid({ from: lane, to: pm, text: 'notes\nDELIVERED: patch + sha', via: 'message' })).toEqual(ids)
    const rows = await store.list()
    expect(rows.map(r => r.closed?.by)).toEqual(['delivered', 'delivered'])
    // A second signal never rewrites when or why.
    expect(await host.markDone(ids[0], undefined)).toEqual({ ok: false, error: 'already closed' })
    expect((await store.list())[0].closed?.evidence).toBe('message: DELIVERED: patch + sha')
  })

  it('a pane that leaves the tree closes its hand-offs on the second sweep; archived closes at once', async () => {
    const { store, host, ids, setPanes, tick } = await fixture()
    setPanes(new Map([['p-pm', { archived: false }]]))
    expect(await host.sweep()).toEqual([])
    tick()
    expect(await host.sweep()).toEqual(ids)
    expect((await store.list()).every(r => r.closed?.by === 'pane-closed')).toBe(true)
    const b = await fixture()
    b.setPanes(new Map([['p-pm', { archived: false }], ['p-lane', { archived: true }]]))
    expect(await b.host.sweep()).toEqual(b.ids)
  })

  it('r2: the assignee\'s own info toast closes both; a warn/error toast closes nothing', async () => {
    const { store, host, ids } = await fixture()
    expect(await host.assigneeToasted({ from: { sessionId: 's-lane' }, severity: 'warn', title: 'blocked — need you' })).toEqual([])
    expect(await host.assigneeToasted({ from: { sessionId: 's-lane' }, severity: 'error', title: 'DELIVERED? no: build broke' })).toEqual([])
    expect((await store.list()).every(r => !r.closed)).toBe(true)
    expect(await host.assigneeToasted({ from: { sessionId: 's-lane' }, severity: 'info', title: 'Lena T., 212 passes' })).toEqual(ids)
    expect((await store.list()).map(r => r.closed?.evidence)).toEqual(['toast: Lena T., 212 passes', 'toast: Lena T., 212 passes'])
  })

  it('r3: hand-offs received on session s1 close from s2 after a restart — info toast and Stop-hook marker alike', async () => {
    // The route passes only the caller's CURRENT session (x-hormesis-source-pane / the hook's HORMESIS_PANE_ID).
    const a = await fixture()
    a.restart()
    expect(await a.host.assigneeToasted({ from: { sessionId: 's-lane-2' }, severity: 'info', title: '216 passes' })).toEqual(a.ids)
    const b = await fixture()
    b.restart()
    expect(await b.host.assigneeSaid({ from: { sessionId: 's-lane-2' }, text: 'notes\nDELIVERED: patch', via: 'turn' })).toEqual(b.ids)
    // The recorded session itself still matches (no regression for a caller that was never restarted)…
    const c = await fixture()
    c.restart()
    expect(await c.host.assigneeToasted({ from: { sessionId: 's-lane' }, severity: 'info', title: 'x' })).toEqual(c.ids)
    // …and a session no leaf holds, and no receipt names, closes nothing.
    const d = await fixture()
    d.restart()
    expect(await d.host.assigneeToasted({ from: { sessionId: 's-ghost' }, severity: 'info', title: 'x' })).toEqual([])
  })

  it('the sender marks one done; free text closes nothing', async () => {
    const { store, host, ids } = await fixture()
    expect(await host.assigneeSaid({ from: { sessionId: 's-lane' }, text: 'all done here, thanks', via: 'turn' })).toEqual([])
    expect(await host.markDone(ids[1], { sessionId: 's-lane' })).toEqual({ ok: false, error: 'only the sender can mark this done' })
    expect(await host.markDone(ids[1], { sessionId: 's-pm' })).toEqual({ ok: true })
    expect((await store.list()).map(r => r.closed?.by)).toEqual([undefined, 'sender'])
  })
})

describe('213 B wiring: every event that carries a close reaches the host', () => {
  const api = readFileSync('src/main/services/api-server.ts', 'utf8')
  const slice = (from: string, len = 6000) => { const i = api.indexOf(from); expect(i, from).toBeGreaterThan(-1); return api.slice(i, i + len) }
  it('queue-input: the recorded message is offered as the assignee\'s words to its recipient', () => {
    // 239: the whole route (up to the next one), not a fixed 6,000 chars that any new line before this call overflowed.
    const q = api.indexOf("app.post('/api/agents/queue-input'")
    expect(api.slice(q, api.indexOf("app.get('/api/agents/interactions'", q))).toMatch(/delegationCloses\(\)\?\.assigneeSaid\(\{ from: item\.source, to: item\.target, text: body\.prompt, via: 'message' \}\)/)
  })
  it('toast: a Stop hook\'s final message by marker; the agent\'s OWN toast (no hook fields) by severity — never a hook', () => {
    const t = slice("app.post('/api/toast'", 9000)
    expect(t).toMatch(/const ownToast = body\.kind === undefined && body\.agent === undefined && body\.paneId === undefined/)
    expect(t).toMatch(/body\.kind === 'stop'\) void delegationCloses\(\)\?\.assigneeSaid\(\{ from: \{ sessionId: toastPane \}, text: body\.lastMessage, via: 'turn' \}\)/)
    expect(t).toMatch(/ownToast\) void delegationCloses\(\)\?\.assigneeToasted\(\{ from: \{ sessionId: toastPane \}, severity: body\.severity \?\? 'info', title: body\.title \}\)/)
  })
  it('the sender route, the human IPC and the boot sweep exist', () => {
    expect(api).toMatch(/app\.post\('\/api\/agents\/interactions\/:id\/done'/)
    expect(readFileSync('src/main/ipc/handlers.ts', 'utf8')).toMatch(/IPC\.AGENT_INTERACTION_DONE[\s\S]{0,200}markDone\(id, undefined\)/)
    expect(readFileSync('src/main/index.ts', 'utf8')).toMatch(/afterStartup\('delegation closes', \(\) => startDelegationCloses\(\)\)/)
    // r3: the live resolver is the tab tree's own session → leaf lookup.
    expect(readFileSync('src/main/services/delegation-close-wiring.ts', 'utf8')).toMatch(/paneOf: \(sessionId\) => tabStore\.findLeafBySession\(sessionId\)\?\.paneId/)
  })
})
