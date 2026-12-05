import { afterEach, beforeEach, expect, it, vi, describe } from 'vitest'
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('node-pty', () => ({}))
vi.mock('./logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('./toast', () => ({ pushToast() {} }))
import { ptyManager, COMPOSER_EMPTY_SETTLE_MS, OWN_LEFTOVER_CHECK_MS, OWN_LEFTOVER_PENDING, OWN_PASTE_UNCHECKED } from './pty-manager'
import { inboxGuidance } from '../../shared/inbox-guidance'

// 595 (founder, 7 Nov: "1 message waiting · draft in composer — Deliver now · send or clear draft … I keep having this
// problem and it's annoying"). Claude panes, the 568 stub: what Workspace typed itself is never a "human draft"; a draft
// the screen disproves is not one; a real one gets its two ways on.
const host = ptyManager as any
const id = 'draft-595'
let pane: any
const RULE = '─'.repeat(40)
// 672b r2: the cursor sits after the text, as Claude draws it (an empty box keeps it at column 2: the reader requires that).
const snap = (text: string) => ({ lines: [RULE, `❯ ${text}`, RULE], cursorY: 1, cursorX: 2 + text.length, cols: 80, rows: 3 })
/** 672b r3: Claude's EMPTY composer as it draws it: its faint placeholder (no ink after `❯`), the cursor at column 2. */
const faintEmpty = () => ({ lines: [RULE, '❯ Try "fix the tests"', RULE], cursorY: 1, cursorX: 2, cols: 80, rows: 3, ink: (y: number) => (y === 1 ? '❯' : RULE) })
/** 672b r3: the human's draft SEEN (a text redraw), then a clearing key, then Claude's empty composer drawn after it. */
function seenThenClearedOnScreen() {
  const t = host.composerOf(pane)
  t.parsed(1, Date.now(), () => snap('half a line'))
  t.key('noInsert', Date.now(), 1, 1, () => snap('half a line'), [{ op: 'clearAll' }]) // r3: an idle Ctrl-C (keys prove it)
  pane.screen.readNow = faintEmpty
  t.parsed(2, Date.now(), faintEmpty)
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-07T13:00:00Z'))
  pane = { id, kind: 'claude', inputRevision: 4, pty: { write: vi.fn() }, lastHumanActedAt: 5,
    claudeOwnBrief: { text: 'our message', typedAt: Date.now() - 1000, revision: 4, ready: true },
    screen: { read: async () => snap('our message'), readNow: () => snap('our message'), behind: false } }
  host.sessions.set(id, pane)
  vi.spyOn(host, 'agentOwnsPaneForeground').mockResolvedValue(true)
  vi.spyOn(host, 'agentInputLive').mockReturnValue(true)
  vi.spyOn(host, 'claudeLooksIdle').mockReturnValue(true)
})
afterEach(() => {
  if (pane.ownLeftoverTimer) clearTimeout(pane.ownLeftoverTimer)
  host.sessions.delete(id); host.hookBusySessions.delete(id); vi.restoreAllMocks(); vi.useRealTimers()
})

describe('595 · Workspace\'s own typed leftover is never a human draft', () => {
  it('RED on de232493: the hold is Workspace\'s (nothing for the human), not "draft in composer"', () => {
    const hold = host.inboxQuickHold(id)
    expect(hold).toMatchObject({ hold: true, own: true, paused: true, reason: OWN_LEFTOVER_PENDING })
    expect(hold.draft).toBeFalsy()
    expect(ptyManager.getInboxSnapshot()[id]).toMatchObject({ count: 1, reason: OWN_LEFTOVER_PENDING })
    expect(inboxGuidance(OWN_LEFTOVER_PENDING), 'no "check input, press Enter" ask on the chip').toBeUndefined()
  })

  it('RED on de232493: Workspace presses the Enter itself once the agent is idle and the screen shows exactly its text', async () => {
    host.claudeLooksIdle.mockReturnValue(false) // the turn that withheld the Enter is still running
    host.scheduleOwnLeftover(id)
    await tick(OWN_LEFTOVER_CHECK_MS * 3)
    expect(pane.pty.write).not.toHaveBeenCalled()
    host.claudeLooksIdle.mockReturnValue(true)
    await tick(OWN_LEFTOVER_CHECK_MS + 100)
    expect(pane.pty.write).toHaveBeenCalledExactlyOnceWith('\r')
    expect(pane.claudeOwnBrief).toBeUndefined()
    await tick(OWN_LEFTOVER_CHECK_MS * 5)
    expect(pane.pty.write).toHaveBeenCalledTimes(1)
  })

  it.each(['edited', 'mismatch', 'prompt', 'dialog', 'foreground'])('never presses Enter on %s', async kind => {
    if (kind === 'edited') pane.inputRevision++
    if (kind === 'mismatch') pane.screen.readNow = () => snap('human text our message')
    if (kind === 'prompt') host.hookBusySessions.add(id)
    if (kind === 'dialog') pane.dialog = { current: { label: 'trust' } }
    if (kind === 'foreground') host.agentOwnsPaneForeground.mockResolvedValue(false)
    host.scheduleOwnLeftover(id)
    await tick(OWN_LEFTOVER_CHECK_MS * 5)
    expect(pane.pty.write).not.toHaveBeenCalled()
  })

  it('a human key since the typing: the text is theirs, a draft hold (with the choice), never sent by Workspace', async () => {
    pane.inputRevision++; pane.lastHumanActedAt = Date.now(); pane.lastHumanKeyAt = Date.now(); pane.draftLikely = true
    expect(host.inboxQuickHold(id)).toMatchObject({ hold: true, draft: true })
    host.scheduleOwnLeftover(id)
    await tick(OWN_LEFTOVER_CHECK_MS * 5)
    expect(pane.pty.write).not.toHaveBeenCalled()
  })

  it('a long paste: sent on the placeholder evidence (cover line + one fresh [Pasted text] with its line count)', async () => {
    const body = 'line one of a long brief\nline two\nline three\nline four'
    pane.claudeOwnBrief = { text: body, typedAt: Date.now() - 1000, revision: 4, ready: true, blocked: OWN_PASTE_UNCHECKED, cover: 'From Lena T. (your lead): ' }
    pane.screen.readNow = () => snap('From Lena T. (your lead): [Pasted text #1 +3 lines]')
    host.scheduleOwnLeftover(id)
    await tick(OWN_LEFTOVER_CHECK_MS + 100)
    expect(pane.pty.write).toHaveBeenCalledExactlyOnceWith('\r')
  })

  it('a long paste whose screen only resembles it (568\'s rule): never sent', async () => {
    const body = 'line one of a long brief\nline two\nline three\nline four'
    pane.claudeOwnBrief = { text: body, typedAt: Date.now() - 1000, revision: 4, ready: true, blocked: OWN_PASTE_UNCHECKED, cover: '' }
    pane.screen.readNow = () => snap('line four')
    host.scheduleOwnLeftover(id)
    await tick(OWN_LEFTOVER_CHECK_MS * 3)
    pane.screen.readNow = () => snap('[Pasted text #1 +3 lines] [Pasted text #2 +3 lines]')
    await tick(OWN_LEFTOVER_CHECK_MS * 3)
    expect(pane.pty.write).not.toHaveBeenCalled()
  })
})

describe('595 · a "draft" the screen disproves is not one', () => {
  beforeEach(() => { pane.claudeOwnBrief = undefined; pane.draftLikely = true; pane.lastHumanKeyAt = Date.now(); pane.composerCleanAt = 0 })

  it('672b (was RED on de232493): Claude REDRAWS its composer empty after the last key: no draft, delivered once settled', async () => {
    // r3: the draft shown, a clearing key, then a chunk parsed after it that drew the composer empty (composer-state.ts).
    seenThenClearedOnScreen()
    expect(host.inboxQuickHold(id), 'one empty redraw is not yet settled').toMatchObject({ hold: true })
    expect(host.inboxQuickHold(id).draft).toBeFalsy()
    await tick(COMPOSER_EMPTY_SETTLE_MS)
    expect(host.inboxQuickHold(id)).toEqual({ hold: false })
    expect(pane.draftLikely).toBe(false)
  })

  it('672b (672 r1 review #1): an empty frame that was already on screen (no redraw after the key) never clears the draft', async () => {
    pane.screen.readNow = () => snap('')
    await tick(10 * 60_000)
    expect(host.inboxQuickHold(id)).toMatchObject({ hold: true, draft: true })
    expect(pane.draftLikely).toBe(true)
  })

  it('an empty frame that turns back into text (half drawn), or a key in between, keeps the draft', async () => {
    pane.screen.readNow = () => snap('')
    host.inboxQuickHold(id)
    pane.screen.readNow = () => snap('half a line')
    await tick(COMPOSER_EMPTY_SETTLE_MS)
    host.inboxQuickHold(id)
    pane.screen.readNow = () => snap('')
    await tick(COMPOSER_EMPTY_SETTLE_MS - 100)
    expect(host.inboxQuickHold(id)).toMatchObject({ draft: true })
    pane.lastHumanKeyAt = Date.now()
    await tick(500)
    expect(host.inboxQuickHold(id)).toMatchObject({ draft: true })
    expect(pane.draftLikely).toBe(true)
  })

  it('text in the composer, a prompt, or a mirror behind the bytes: still a draft', () => {
    pane.screen.readNow = () => snap('half a line')
    expect(host.inboxQuickHold(id)).toMatchObject({ draft: true })
    pane.screen.readNow = () => snap('')
    pane.screen.behind = true
    expect(host.inboxQuickHold(id)).toMatchObject({ draft: true })
    pane.screen.behind = false
    host.hookBusySessions.add(id)
    expect(host.inboxQuickHold(id)).toMatchObject({ hold: true })
    expect(pane.draftLikely).toBe(true)
  })
})

describe('595 · "Send my draft first" on a Claude pane', () => {
  beforeEach(() => { pane.claudeOwnBrief = undefined; pane.draftLikely = true; pane.lastHumanKeyAt = Date.now() })

  it('presses the human\'s Enter through the human key funnel', async () => {
    pane.screen.readNow = () => snap('my own half-written line')
    // 672b r9: the human funnel itself (writeKeys), with the fence's own capability (fence.asHuman).
    const write = vi.spyOn(ptyManager as never as { writeKeys: (id: string, data: string, pass: unknown) => void }, 'writeKeys').mockImplementation(() => {})
    const answer = host.sendDraftForHuman(id)
    await tick(10)
    await expect(answer).resolves.toEqual({ ok: true })
    expect(write).toHaveBeenCalledExactlyOnceWith(id, '\r', expect.anything())
  })

  it('never under a prompt (its Enter would answer it), and not on a composer redrawn empty (672b: Claude\'s faint text included)', async () => {
    const write = vi.spyOn(ptyManager, 'write').mockImplementation(() => {})
    pane.screen.readNow = () => ({ lines: ['Do you want to proceed?', '❯ 1. Yes', '  2. No'], cursorY: 1, cursorX: 0, cols: 80, rows: 3 })
    const prompt = host.sendDraftForHuman(id); await tick(10)
    await expect(prompt).resolves.toMatchObject({ ok: false, why: expect.stringContaining('prompt') })
    seenThenClearedOnScreen() // the draft shown, then the composer redrawn empty after the human's clearing key
    const empty = host.sendDraftForHuman(id); await tick(10)
    await expect(empty).resolves.toMatchObject({ ok: false, why: expect.stringContaining('no draft') })
    expect(write).not.toHaveBeenCalled()
  })
})
