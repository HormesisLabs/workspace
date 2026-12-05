import { beforeEach, describe, expect, it } from 'vitest'
import { refusalIsFounders, refusalText } from '../../shared/permission-refusal'
import { _resetRefusalsForTests, noteRefused, noteRefusedInTranscript, noteToolRan, openRefusals, refusalAtStop } from './permission-refusals'

/** 421: when an open permission refusal becomes an ask, and when it is over. */
const COMMIT = { tool: 'Bash', action: 'git-commit', key: 'aaaaaaaaaaaaaaaaaaaaaaaa' }
const DELETE = { tool: 'Bash', action: 'delete', label: 'Irreversible Local Destruction', key: 'bbbbbbbbbbbbbbbbbbbbbbbb' }
const READ = { tool: 'Read', key: 'cccccccccccccccccccccccc' }

beforeEach(() => _resetRefusalsForTests())

describe('421: the refusal ledger', () => {
  it('one refusal raises nothing while the turn runs, and is the ask when the turn ends with it open', () => {
    expect(noteRefused('p', COMMIT, 100)).toBeUndefined()
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 1 })
  })

  it('a refusal the agent got round (the same call ran later) is not an ask', () => {
    noteRefused('p', COMMIT, 100)
    expect(noteToolRan('p', COMMIT.key)).toEqual({ ran: true, retired: [{ ...COMMIT, count: 1 }] })
    expect(refusalAtStop('p')).toBeUndefined()
    expect(openRefusals('p')).toEqual([])
  })

  // 441 r3 (founder, 18 Oct, ruling a): reverses 421's "other tools running do not close it": an agent that completed a
  // later tool call has moved on.
  it('441 r3: another tool completing closes it: the agent moved on', () => {
    noteRefused('p', DELETE, 100)
    expect(noteToolRan('p', 'dddddddddddddddddddddddd')).toEqual({ ran: false, retired: [{ ...DELETE, count: 1 }] })
    expect(refusalAtStop('p')).toBeUndefined()
  })

  it('the second refusal of the same action raises at once, with its count', () => {
    expect(noteRefused('p', COMMIT, 100)).toBeUndefined()
    expect(noteRefused('p', COMMIT, 200)).toEqual({ ...COMMIT, count: 2 })
    // The turn's end does not raise it a second time: it is the item already up, still this turn's ask (r3)…
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 2, standing: true })
    // …a later turn that only restates it has no refusal of its own…
    expect(refusalAtStop('p')).toBeUndefined()
    // …and a third refusal updates it.
    expect(noteRefused('p', COMMIT, 300)).toEqual({ ...COMMIT, count: 3 })
  })

  it('raised once at a turn end, it is not raised again by later turns that only restate it', () => {
    noteRefused('p', COMMIT, 100)
    expect(refusalAtStop('p')).toBeTruthy()
    expect(refusalAtStop('p')).toBeUndefined()
    expect(refusalAtStop('p')).toBeUndefined()
    // It is still open: the retry that works closes its item.
    expect(noteToolRan('p', COMMIT.key)).toMatchObject({ ran: true, closes: COMMIT.key })
  })

  it('a refusal in a later turn after one was raised raises again as an update (count 2)', () => {
    noteRefused('p', COMMIT, 100)
    refusalAtStop('p')
    expect(noteRefused('p', COMMIT, 5000)).toEqual({ ...COMMIT, count: 2 })
  })

  it('a read-only call refused once is nothing; refused twice it is', () => {
    noteRefused('p', READ, 100)
    expect(refusalAtStop('p')).toBeUndefined()
    expect(noteRefused('p', READ, 200)).toEqual({ ...READ, count: 2 })
  })

  it('the human typed in the pane after it: his answer, the refusal is dropped', () => {
    noteRefused('p', COMMIT, 100)
    expect(refusalAtStop('p', 150)).toBeUndefined()
    expect(openRefusals('p')).toEqual([])
    // Typing BEFORE the refusal answers nothing. 441 r3: after his answer, a new refusal of the action is a new ask,
    // filed under its own incident (never an update of the closed card).
    noteRefused('p', COMMIT, 300)
    expect(refusalAtStop('p', 150)).toEqual({ ...COMMIT, key: `${COMMIT.key}-1`, count: 1 })
  })

  // r3 (review 6). Before: the item showed the newest only and BOTH were marked told, so the delete was never shown.
  it('r3: two actions refused in one turn: ONE item, filed under the newest, that names the other too', () => {
    noteRefused('p', DELETE, 100)
    noteRefused('p', COMMIT, 200)
    const item = refusalAtStop('p')
    expect(item).toEqual({ ...COMMIT, count: 1, also: [DELETE] })
    // The delete is the founder's, so the whole item is.
    expect(refusalIsFounders(item!)).toBe(true)
    expect(refusalAtStop('p')).toBeUndefined()
    // The delete refused again raises at once, filed under itself now, still naming the commit; the old item is retired.
    expect(noteRefused('p', DELETE, 900)).toEqual({ ...DELETE, count: 2, also: [COMMIT], replaces: COMMIT.key })
  })

  it('r3: nothing is counted as told that no item named: a refusal told earlier and a new one are both in the next item', () => {
    noteRefused('p', COMMIT, 100)
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 1 })
    // A later turn refuses another action: a NEW item (filed under it), which still names the commit.
    noteRefused('p', DELETE, 500)
    expect(refusalAtStop('p')).toEqual({ ...DELETE, count: 1, also: [COMMIT], replaces: COMMIT.key })
    // A read-only call refused once is not an ask, is in no item, and so is not told: its second refusal still raises.
    noteRefused('p', READ, 600)
    expect(refusalAtStop('p')).toBeUndefined()
    expect(noteRefused('p', READ, 700)).toEqual({ ...READ, count: 2, also: [DELETE, COMMIT], replaces: DELETE.key })
  })

  // 441 r3 (ruling a): any later call closes them all, so the item that named several closes as one.
  it('441 r3: one of several refused actions runs: the item closes, and none of them is raised again', () => {
    noteRefused('p', DELETE, 100, 'id-d')
    noteRefused('p', COMMIT, 200, 'id-c')
    refusalAtStop('p') // filed under the commit, naming the delete
    expect(noteToolRan('p', DELETE.key)).toEqual({ ran: true, closes: COMMIT.key, retired: [{ ...DELETE, count: 1 }, { ...COMMIT, count: 1 }] })
    expect(openRefusals('p')).toEqual([])
    // Ruling d: the same refused calls, read again in a later Stop's transcript, are never counted again.
    noteRefusedInTranscript('p', DELETE, ['id-d'], 300)
    noteRefusedInTranscript('p', COMMIT, ['id-c'], 300)
    expect(refusalAtStop('p')).toBeUndefined()
    expect(openRefusals('p')).toEqual([])
  })

  // the agent's probe (uma-final-evidence/uma421-shared.test.ts.txt), her set-up and her first assertion. Her second
  // ("the delete comes back at the next Stop") is replaced by the stronger one her finding 6 allows: the delete is
  // IN the item raised now, with the founder's routing, so nobody waits for a later turn to hear of it.
  it('Uma: showing a newer ordinary refusal must not silently mark an older founder-only refusal as told', () => {
    noteRefused('pane', { tool: 'Bash', action: 'delete', key: 'a'.repeat(24) }, 100)
    noteRefused('pane', { tool: 'Bash', action: 'git-commit', key: 'b'.repeat(24) }, 200)
    const first = refusalAtStop('pane')
    expect(first?.action).toBe('git-commit')
    expect(first?.also, 'the delete is still refused and is shown in the same item').toEqual([{ tool: 'Bash', action: 'delete', key: 'a'.repeat(24) }])
    expect(refusalIsFounders(first!)).toBe(true)
  })

  // r2: the Stop hook reads the same refusals in the transcript; each is named by a hash of its tool_use id.
  it('r2: a refusal heard by the hook and read in the transcript is counted once', () => {
    noteRefused('p', COMMIT, 100, 'id-1')
    noteRefusedInTranscript('p', COMMIT, ['id-1'], 200)
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 1 })
    noteRefusedInTranscript('p', COMMIT, ['id-1'], 300) // a second Stop of the same turn
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 1, standing: true })
  })

  it('r2: with no hook, the transcript alone opens the refusal; new ids in a later turn count up and are due again', () => {
    noteRefusedInTranscript('p', COMMIT, ['id-1', 'id-2', 'id-2'], 100)
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 2 })
    noteRefusedInTranscript('p', COMMIT, ['id-2', 'id-3'], 400)
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 3 })
    noteRefusedInTranscript('p', COMMIT, [], 500)
    expect(refusalAtStop('p')).toBeUndefined()
    expect(noteToolRan('p', COMMIT.key)).toEqual({ ran: true, closes: COMMIT.key, retired: [{ ...COMMIT, count: 3 }] })
  })

  it('r2: two actions noted at the same moment: the one noted last is the newest', () => {
    noteRefusedInTranscript('p', DELETE, ['a'], 100)
    noteRefusedInTranscript('p', COMMIT, ['b'], 100)
    expect(refusalAtStop('p')).toEqual({ ...COMMIT, count: 1, also: [DELETE] })
  })

  it('panes do not see each other\'s refusals', () => {
    noteRefused('p', COMMIT, 100)
    expect(refusalAtStop('q')).toBeUndefined()
    expect(noteToolRan('q', COMMIT.key)).toBeUndefined()
    expect(refusalAtStop('p')).toBeTruthy()
  })
})

// r4: the agent's probe from her review of r3 (r3/uma-final-evidence/uma421-shared.test.ts.txt), as she wrote it.
it('Uma: aggregate names the oldest founder-only action after four different later action types',()=>{
 _resetRefusalsForTests();
 const parts=[
 {tool:'Bash',action:'delete',key:'a'.repeat(24)},
 {tool:'Bash',action:'git-commit',key:'b'.repeat(24)},
 {tool:'Bash',action:'install',key:'c'.repeat(24)},
 {tool:'Write',key:'d'.repeat(24)},
 {tool:'Edit',key:'e'.repeat(24)}
 ];
 parts.forEach((p,i)=>noteRefused('p',p,100+i));
 const item=refusalAtStop('p')!;
 expect(item.also).toHaveLength(4);
 expect(refusalIsFounders(item)).toBe(true);
 const text=refusalText(item);
 expect(text.title).toBe('Blocked: 5 actions were refused');
 expect(refusalAtStop('p')).toBeUndefined();
 expect(text.detail).toContain('a delete (Bash)');
});

// r4: told is exactly what the item's text names. With more long names than one line holds, the rest are NOT told:
// they come at the next turn end, and every one is named in some item.
it('r4: refusals the item has no room to name stay untold and are raised at the next turn end, until all were named', () => {
  _resetRefusalsForTests()
  const long = (i: number) => ({ tool: `mcp__some-long-server-name-${i}__a_rather_long_tool_name_that_goes_on_and_on_${i}`, key: `d${String(i).padStart(2, '0')}`.padEnd(24, '0') })
  const all = [{ tool: 'Bash', action: 'delete', key: 'e'.repeat(24) }, ...Array.from({ length: 14 }, (_, i) => long(i))]
  all.forEach((p, i) => noteRefused('p', p, 100 + i))
  const seen = new Set<string>()
  let items = 0
  for (let item = refusalAtStop('p'); item && !item.standing; item = refusalAtStop('p')) {
    items++
    const text = refusalText(item)
    const parts = [item, ...(item.also ?? [])]
    expect(text.title).toBe(`Blocked: ${parts.length} actions were refused`)
    expect(text.detail.length).toBeLessThanOrEqual(500)
    expect(text.detail).not.toMatch(/\bmore\b/)
    // The first item already carries the founder's delete, whatever else it has room for.
    if (items === 1) expect(text.detail).toContain('a delete (Bash)')
    for (const p of parts) seen.add(p.key)
    expect(items).toBeLessThan(10)
  }
  expect(items).toBeGreaterThan(1)
  expect([...seen].sort()).toEqual(all.map((p) => p.key).sort())
})
