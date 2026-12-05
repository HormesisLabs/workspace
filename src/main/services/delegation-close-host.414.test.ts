/** 414: one task, one close, over the real InteractionStore (which mints the ids) and the real host, with turn endings as
 *  the Stop hook sends them. The safety cases are the independent review's of 398 (the agent): unfinished work stays open,
 *  through a sweep and a new store on the same file; a line about one task never closes another. the agent's two findings
 *  (398 FINDINGS part 3): one DONE closed every earlier row; here it closes one. What Work shows for each state is in
 *  the renderer's home-work-model.414.test.ts (a main test cannot import the renderer: tsconfig.node). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'fs/promises'
import Database from 'better-sqlite3'
import { readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
import { InteractionStore } from './agent-interactions'
import { DelegationCloseHost } from './delegation-close-host'
import { deliveryOf } from './queue-input-confirm'
import { openTasks } from '../../shared/delegation-close'
import { TASK_ID } from '../../shared/task-id'

const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))) })
const lead = { paneId: 'lead', sessionId: 'lead-session', title: 'PM' }
const worker = { paneId: 'worker', sessionId: 'worker-session', title: 'Worker', projectId: 'project' }
const tick = () => new Promise(r => setTimeout(r, 3))

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'hw-414-')); dirs.push(dir)
  const file = join(dir, 'ledger.json'); let store = new InteractionStore(file)
  const panes = new Map([['lead', { archived: false }], ['worker', { archived: false }]])
  const ports = { list: () => store.list(), close: (d: Parameters<InteractionStore['close']>[0]) => store.close(d), note: (n: Parameters<InteractionStore['noteReported']>[0]) => store.noteReported(n),
    panes: () => panes, paneOf: (s: string) => s === 'worker-session' ? 'worker' : null }
  let host = new DelegationCloseHost(ports)
  /** A brief as the queue-input route records it: begun, delivered, its delivery mode noted. */
  const brief = async (text: string, how?: 'turn-start' | 'mid-turn' | 'at-stop', extra: { taskId?: string; replaces?: string } = {}) => {
    await tick()
    const r = await store.begin({ source: lead, target: worker, kind: 'delegation', text, ...extra })
    await store.finish(r.id, 'delivered')
    if (how) await store.noteDelivery(r.id, how === 'at-stop' ? { mode: 'turn-start', atStop: true } : { mode: how })
    await tick()
    return r
  }
  const stop = async (lastMessage: string) => { await tick(); const done = await host.assigneeSaid({ from: { sessionId: 'worker-session' }, text: lastMessage, via: 'turn' }); await tick(); return done }
  const reopened = () => new InteractionStore(file).list()
  return { file, get store() { return store }, panes, brief, stop, reopened, get host() { return host }, restart: () => { host = new DelegationCloseHost(ports) }, reload: () => { store = new InteractionStore(file); host = new DelegationCloseHost(ports) } }
}

describe('414: every delegation gets a task id from the store', () => {
  it('minted at begin, kept on a re-send and on a named continuation, new for new work; a message has none', async () => {
    const f = await setup()
    const a = await f.brief('Implement the parser.')
    expect(a.taskId).toMatch(TASK_ID)
    expect((await f.brief('Implement the parser.')).taskId, 'the same brief again').toBe(a.taskId)
    expect((await f.brief('Parser: also handle empty input.', undefined, { taskId: a.taskId })).taskId, 'named').toBe(a.taskId)
    expect((await f.brief('Implement the export.')).taskId).not.toBe(a.taskId)
    expect((await f.brief('x', undefined, { taskId: 'T-ZZZZZZ' })).taskId, 'an id is never taken on trust').not.toBe('T-ZZZZZZ')
    const m = await f.store.begin({ source: lead, target: worker, kind: 'message', text: 'fyi', taskId: a.taskId })
    expect(m.taskId).toBeUndefined()
    expect(openTasks(await f.reopened()).length, 'three briefs of one task count once').toBe(3)
  })
  it('the delivery mode is read from how the brief went out', () => {
    expect(deliveryOf({ typed: true, submitted: true, method: 'bracketed-paste' })).toEqual({ mode: 'turn-start' })
    expect(deliveryOf({ typed: false, submitted: false, method: 'hook', boundary: 'wake' })).toEqual({ mode: 'turn-start' })
    expect(deliveryOf({ typed: false, submitted: false, method: 'hook', boundary: 'Stop' })).toEqual({ mode: 'turn-start', atStop: true })
    expect(deliveryOf({ typed: false, submitted: false, method: 'hook', boundary: 'PostToolUse' })).toEqual({ mode: 'mid-turn' })
    for (const unknown of [{ typed: false, submitted: false, method: 'hook' as const }, { typed: true, submitted: false, method: 'raw' as const, leftInComposer: true },
      { typed: true, submitted: true, method: 'raw' as const, queuedForAgent: true }, { typed: true, submitted: true, method: 'raw' as const, reason: 'unverifiable' as const }])
      expect(deliveryOf(unknown), JSON.stringify(unknown)).toBeUndefined()
  })
})

describe('414: unfinished work stays open (the review\'s safety cases)', () => {
  for (const ending of ['The parser is implemented. Integration tests are still running; I will report their results in the next turn.', 'Pausing here for tonight. The integration tests remain unfinished.',
    'ACK — received the assignment. I will begin implementation next.', 'The parser and integration tests are complete. All tests pass. Report saved to RESULTS.md.'])
    it(`a turn ending without a completion line closes nothing and leaves the note: ${ending.slice(0, 44)}`, async () => {
      const f = await setup(); const a = await f.brief('Implement the parser and its integration tests.', 'turn-start')
      expect(await f.stop(ending)).toEqual([])
      await f.host.sweep()
      const [after] = await f.reopened()
      expect(after.closed).toBeUndefined()
      expect(after.reported?.line).toBe(ending)
      expect(openTasks(await f.reopened()).map(r => r.id)).toEqual([a.id])
    })
  it('a turn ending on a question closes nothing, leaves no note and removes an earlier one', async () => {
    const f = await setup(); await f.brief('Implement the parser.', 'turn-start')
    await f.stop('Half way; report follows.')
    expect((await f.reopened())[0].reported).toBeDefined()
    expect(await f.stop('Should the parser accept trailing commas?')).toEqual([])
    const [after] = await f.reopened()
    expect(after.closed).toBeUndefined()
    expect(after.reported).toBeUndefined()
  })
  it('an additive brief does not supersede the original: two tasks, both open', async () => {
    const f = await setup(); await f.brief('Implement the parser.')
    await f.brief('Also review the separate CSS patch. Keep the parser assignment active.')
    expect(await f.host.sweep()).toEqual([])
    expect(await f.host.followUps()).toEqual([])
    expect((await f.reopened()).map(r => r.closed)).toEqual([undefined, undefined])
    expect(openTasks(await f.reopened())).toHaveLength(2)
  })
  it('co-arrival: a report on the task that began the turn does not finish the one handed over during it', async () => {
    const f = await setup()
    await f.stop('Ready.') // the host has seen this pane's previous turn end
    const parser = await f.brief('Write the parser report.', 'turn-start')
    const next = await f.brief('After your current turn, implement the separate export feature.', 'mid-turn')
    expect(await f.stop('The parser report is complete and saved in PARSER.md. I have not started the export feature.'), 'no completion line').toEqual([])
    expect(await f.stop('DELIVERED: the parser report, in PARSER.md.\nI have not started the export feature.'), 'this later turn was not started by a brief, and two tasks are open').toEqual([])
    const g = await setup()
    await g.stop('Ready.')
    const p2 = await g.brief('Write the parser report.', 'turn-start')
    const n2 = await g.brief('After your current turn, implement the separate export feature.', 'mid-turn')
    expect(await g.stop('DELIVERED: the parser report, in PARSER.md.\nI have not started the export feature.')).toEqual([p2.id])
    const after = await g.reopened()
    expect(after.find(x => x.id === n2.id)?.closed).toBeUndefined()
    expect(after.find(x => x.id === p2.id)?.closed).toMatchObject({ by: 'delivered', evidence: 'turn: DELIVERED: the parser report, in PARSER.md.' })
    expect((await f.reopened()).filter(x => x.closed).map(x => x.id), 'and in the first ledger nothing closed').toEqual([])
    expect([parser.taskId, next.taskId].every(Boolean)).toBe(true)
  })
  it('a brief handed over as the turn ended is not closed by that turn\'s last message', async () => {
    const f = await setup()
    await f.brief('Implement the export.', 'at-stop')
    expect(await f.stop('DONE')).toEqual([])
    expect((await f.reopened())[0].closed).toBeUndefined()
  })
})

describe('414 r2: a turn end is tied to a handover by ORDER, never by elapsed time', () => {
  it('a Stop handled long after a handover this host never recorded still answers nothing (no 15 s rule)', async () => {
    const f = await setup()
    let clock = Date.now()
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    try {
      await f.stop('Ready.')
      const next = await f.brief('Export after this turn.', 'at-stop')
      clock += 16_000
      expect(await f.stop('DELIVERED: previous work')).toEqual([])
      clock += 3_600_000
      expect(await f.stop('DONE')).toEqual([])
      expect((await f.reopened())[0].closed).toBeUndefined()
      expect(await f.stop(`DELIVERED ${next.taskId}: the export`), 'its id always closes it').toEqual([next.id])
    } finally { now.mockRestore() }
  })
  it('the Stop route order: the turn end is registered before its own handover, so that Stop cannot answer the brief', async () => {
    const f = await setup()
    await f.stop('Ready.')
    // As api-server does at a Stop: assigneeSaid first (not awaited), then the handover, its ledger note and its record.
    const sameStop = f.host.assigneeSaid({ from: { sessionId: 'worker-session' }, text: 'DELIVERED: previous work', via: 'turn' })
    const next = await f.brief('Export after this turn.', 'at-stop')
    f.host.handedAtStop(next.id)
    expect(await sameStop).toEqual([])
    expect((await f.reopened())[0].closed).toBeUndefined()
    // The turn the handover started ends: a bare line is now about that task.
    expect(await f.stop('DELIVERED: the export')).toEqual([next.id])
  })
  it('a recorded handover started the next turn: its bare completion closes it and not a task handed over mid-turn', async () => {
    const f = await setup()
    await f.stop('Ready.')
    const next = await f.brief('Export after this turn.', 'at-stop'); f.host.handedAtStop(next.id)
    const later = await f.brief('Then the docs.', 'mid-turn')
    expect(await f.stop('DELIVERED: the export. Docs not started.')).toEqual([next.id])
    expect((await f.reopened()).find(r => r.id === later.id)?.closed).toBeUndefined()
  })
  it('a fast completion that NAMES the task delivered at a Stop closes it at once', async () => {
    const f = await setup()
    const a = await f.brief('Write one word.', 'at-stop')
    expect(await f.stop(`DELIVERED ${a.taskId}: word`)).toEqual([a.id])
  })
  it('after a restart an at-Stop brief closes by its id, Mark done or its pane, not by a bare line', async () => {
    const f = await setup()
    await f.stop('Ready.')
    const next = await f.brief('Export after this turn.', 'at-stop'); f.host.handedAtStop(next.id)
    f.restart()
    expect(await f.stop('DONE')).toEqual([])
    expect(await f.host.markDone(next.id, undefined)).toEqual({ ok: true })
  })
})

describe('414 r2: one line names one task; a named replacement is checked', () => {
  it('a line naming two open tasks closes neither; a quoted success line never overrides the verdict', async () => {
    const f = await setup()
    const a = await f.brief('Review the parser.'), b = await f.brief('Review the export.')
    expect(await f.stop(`DELIVERED ${a.taskId} and ${b.taskId}: reports`)).toEqual([])
    expect(await f.stop(`VERDICT ${a.taskId}: FAIL\nThe author claimed:\n> DELIVERED ${b.taskId}: everything works`)).toEqual([a.id])
    const after = await f.reopened()
    expect(after[0].closed).toMatchObject({ failed: true })
    expect(after[1].closed).toBeUndefined()
  })
  it('r4: no wording replaces a task, with or without ids; `replaces` does', async () => {
    const f = await setup()
    const a = await f.brief('Parser.'), b = await f.brief('Export.')
    for (const text of [`This replaces ${a.taskId}: do a parser review instead.`, 'This replaces T-ZZZZZZ: review CSS.', `Also replace the deprecated icon in Settings (notes under ${a.taskId}).`,
      `This replaces ${a.taskId}: review CSS (notes under ${b.taskId}).`, 'Also implement the Cancel button in Settings.']) await f.brief(text)
    await f.brief(`This replaces ${a.taskId}: revised parser instructions.`, undefined, { taskId: a.taskId })
    expect(await f.host.followUps()).toEqual([])
    expect(await f.host.sweep()).toEqual([])
    expect((await f.reopened()).every(r => !r.closed)).toBe(true)
    await f.brief('CSS review.', undefined, { replaces: a.taskId })
    expect((await f.host.followUps()).sort()).toEqual((await f.reopened()).filter(r => r.taskId === a.taskId).map(r => r.id).sort())
  })
})

describe('414 r2: a task ends as one thing; a retry is the same task', () => {
  it('Mark done on the newest brief closes the older brief of the task too, and survives a new store', async () => {
    const f = await setup()
    const a = await f.brief('Parser.'), b = await f.brief('Parser.')
    expect(b.taskId).toBe(a.taskId)
    expect(await f.host.markDone(b.id, undefined)).toEqual({ ok: true })
    const after = await f.reopened()
    expect(after.map(r => r.closed?.by)).toEqual(['sender', 'sender'])
    expect(openTasks(after)).toEqual([])
  })
  it('a reply to the newest brief resolves the task: no older brief counts as open', async () => {
    const f = await setup()
    await f.brief('Parser.'); const b = await f.brief('Parser.')
    const r = await f.store.begin({ source: worker, target: lead, kind: 'reply', replyTo: b.id, text: 'Completed' })
    await f.store.finish(r.id, 'delivered')
    expect(openTasks(await f.reopened())).toEqual([])
  })
  it('a retry after a FAILED delivery keeps the task id, named or by its text; so does a resend with a header that names it', async () => {
    const f = await setup()
    const lost = await f.store.begin({ source: lead, target: worker, kind: 'delegation', text: 'Parser.' })
    await f.store.finish(lost.id, 'failed', 'pane was not ready')
    expect((await f.brief('Parser.', undefined, { taskId: lost.taskId })).taskId).toBe(lost.taskId)
    const g = await setup()
    const lost2 = await g.store.begin({ source: lead, target: worker, kind: 'delegation', text: 'Parser.' })
    await g.store.finish(lost2.id, 'failed', 'pane was not ready')
    expect((await g.brief('Parser.')).taskId, 'the same text').toBe(lost2.taskId)
    expect((await g.brief('(Resent by Workspace Health.)\n\nParser.', undefined, { taskId: lost2.taskId })).taskId).toBe(lost2.taskId)
    expect(openTasks(await g.reopened()), 'one task, one open row').toHaveLength(1)
  })
})

describe('414 r2: hand-offs from before task ids behave as released', () => {
  const legacy = async (f: Awaited<ReturnType<typeof setup>>) => {
    const db = new Database(f.file + '.sqlite')
    db.exec("UPDATE interactions SET task_id=NULL, payload=json_remove(payload, '$.taskId')")
    db.close(); f.reload()
  }
  for (const line of ['VERDICT: PASS', 'NOT DELIVERED: no access'])
    it(`"${line}" closes nothing`, async () => {
      const f = await setup(); await f.brief('Old parser work.'); await legacy(f)
      expect(await f.stop(line)).toEqual([])
      expect((await f.reopened())[0].closed).toBeUndefined()
    })
  it('a later brief with replacement wording closes nothing; DONE still closes every one', async () => {
    const f = await setup(); await f.brief('Old parser work.'); await f.brief('Cancel the parser assignment; replace it with a CSS review.'); await legacy(f)
    expect(await f.host.sweep()).toEqual([])
    expect(await f.stop('DONE')).toHaveLength(2)
  })
})

describe('414: one line closes one task (Nora\'s finding: one DONE closed every earlier row)', () => {
  it('three tasks open on a worker: a bare DONE closes none; a line that names a task closes that one', async () => {
    const f = await setup()
    const [a, b, c] = [await f.brief('Slogan one.'), await f.brief('Slogan two.'), await f.brief('Slogan three.')]
    expect(await f.stop('DONE: slogan written.')).toEqual([])
    expect(await f.stop(`VERDICT ${b.taskId}: PASS`)).toEqual([b.id])
    expect(await f.stop(`NOT DELIVERED ${c.taskId}: no access to the brand file`)).toEqual([c.id])
    const after = await f.reopened()
    expect(after.map(r => r.closed?.by)).toEqual([undefined, 'delivered', 'delivered'])
    expect(after[2].closed?.failed).toBe(true)
    expect(await f.stop('DONE: slogan one written.'), 'now it is the only open task').toEqual([a.id])
  })
  it('a line that names an id not open on this pane closes nothing', async () => {
    const f = await setup(); await f.brief('Slogan one.')
    expect(await f.stop('DELIVERED T-ZZZZZZ: something')).toEqual([])
    expect((await f.reopened())[0].closed).toBeUndefined()
  })
  it('the only open task closes on a plain completion line, and both briefs of a re-sent task close together', async () => {
    const f = await setup()
    const a = await f.brief('Read LAUNCH.txt and start.'), again = await f.brief('Read LAUNCH.txt and start.')
    expect(await f.stop('DELIVERED: patch + sha')).toEqual([a.id, again.id])
    expect(openTasks(await f.reopened())).toEqual([])
  })
  it('the worker\'s own info toast closes the task it is bound to, never every row', async () => {
    const f = await setup()
    const a = await f.brief('Slogan one.'), b = await f.brief('Slogan two.')
    expect(await f.host.assigneeToasted({ from: { sessionId: 'worker-session' }, severity: 'info', title: 'capture started' })).toEqual([])
    expect(await f.host.assigneeToasted({ from: { sessionId: 'worker-session' }, severity: 'info', title: `${b.taskId} passes` })).toEqual([b.id])
    expect(await f.host.assigneeToasted({ from: { sessionId: 'worker-session' }, severity: 'info', title: 'slogan one is in' })).toEqual([a.id])
  })
})

describe('414: replacement, restart, history', () => {
  it('a brief that names the task it replaces closes it when delivered; nothing is deleted', async () => {
    const f = await setup()
    const parser = await f.brief('Implement the parser.')
    const css = await f.brief('CSS review.', undefined, { replaces: parser.taskId })
    expect(await f.host.followUps()).toEqual([parser.id])
    const after = await f.reopened()
    expect(after).toHaveLength(2)
    expect(after[0].closed).toMatchObject({ by: 'superseded', evidence: `replaced by ${css.taskId}` })
    expect(after[1].closed).toBeUndefined()
  })
  it('after a restart the turn\'s task is not used: two open tasks and no id stay open; an id still closes one', async () => {
    const f = await setup()
    await f.stop('Ready.')
    const parser = await f.brief('Write the parser report.', 'turn-start')
    await f.brief('Then the export.', 'mid-turn')
    f.restart() // a new host: it has not seen this pane's previous turn end
    expect(await f.stop('DELIVERED: the parser report')).toEqual([])
    expect(await f.stop(`DELIVERED ${parser.taskId}: the parser report`)).toEqual([parser.id])
    expect((await f.reopened()).map(r => !!r.closed)).toEqual([true, false])
  })
  it('archived and twice-missing workers close their tasks, and the receipts stay in the file', async () => {
    const f = await setup(); await f.brief('Implement the parser.'); f.panes.set('worker', { archived: true }); await f.host.sweep()
    expect((await f.reopened())[0].closed?.by).toBe('pane-closed')
    const g = await setup(); await g.brief('Implement the parser.'); g.panes.delete('worker'); await g.host.sweep()
    expect((await g.store.list())[0].closed).toBeUndefined()
    await g.host.sweep()
    expect((await g.reopened())[0].closed?.by).toBe('pane-closed')
    expect(await g.reopened()).toHaveLength(1)
  })
})

describe('414 wiring', () => {
  const api = readFileSync('src/main/services/api-server.ts', 'utf8'), deliver = readFileSync('src/main/services/queue-input-deliver.ts', 'utf8')
  it('both queue-input paths add the task line to the brief they deliver, note the delivery mode and close a named replacement', () => {
    for (const src of [api, deliver]) {
      expect(src).toMatch(/withTaskLine\((?:body|input)\.prompt, item\.taskId\)/)
      expect(src).toMatch(/noteDelivery\?\.\(item\.id, how\)/)
      expect(src).toMatch(/delegationCloses\(\)\?\.followUps\(\)/)
    }
    expect(api).toMatch(/continuesTask/)
    expect(api).toMatch(/replacesTask/)
  })
  it('r2: both paths record an at-Stop handover with the host, and Health\'s resend names the task it continues', () => {
    for (const src of [api, deliver]) expect(src).toMatch(/how\?\.atStop[^\n]*delegationCloses\(\)\?\.handedAtStop\?\.\(item\.id\)/)
    expect(deliver).toMatch(/taskId: input\.continuesTask/)
    expect(readFileSync('src/main/services/workspace-health/actions.ts', 'utf8')).toMatch(/continuesTask: i\.taskId/)
    // The Stop route registers the turn end BEFORE it hands the waiting messages over (the order the host relies on).
    expect(api.indexOf("via: 'turn' })")).toBeGreaterThan(0)
    expect(api.indexOf("via: 'turn' })")).toBeLessThan(api.indexOf("takeInboxForHook(body.paneId, 'Stop'"))
  })
  it('the Stop hook still passes only the pane and the words: the host works out the rest', () => {
    expect(api).toMatch(/body\.kind === 'stop'\) void delegationCloses\(\)\?\.assigneeSaid\(\{ from: \{ sessionId: toastPane \}, text: body\.lastMessage, via: 'turn' \}\)/)
  })
  it('the renderer reads the shared answer-line rule, and no second copy of it exists', () => {
    const wait = readFileSync('src/renderer/views/home/wait-closes.ts', 'utf8')
    expect(wait).toMatch(/from '..\/..\/..\/shared\/answer-line'/)
    expect(wait).not.toMatch(/DELIVERED\|/)
  })
})
