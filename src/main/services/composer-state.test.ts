import { describe, it, expect } from 'vitest'
import { ComposerTracker, COMPOSER_SETTLE_MS, type ComposerKey, type ComposerReading } from './composer-state'

/**
 * 672b: one test per transition of the composer state machine (docs/composer-state.md). The screen is a fake: a
 * snapshot is the composer's signature (null = no composer on screen) and what it reads.
 */
type Snap = { sig: string | null; reading: ComposerReading }
const view = { signature: (s: Snap) => s.sig, reading: (s: Snap) => s.reading }
const EMPTY: Snap = { sig: '› (placeholder)@2', reading: 'empty' }
const TEXT: Snap = { sig: '› hello@7', reading: 'text' }
const OTHER_TEXT: Snap = { sig: '› hello world@13', reading: 'text' }
const BLANK_NO_PLACEHOLDER: Snap = { sig: '› @2', reading: null }
const GONE: Snap = { sig: null, reading: null }
const RECALL_RELEASE = 300_000

/** A tracker over a fake mirror: `out` receives a chunk (numbered in order), `parse` parses everything received so far
 *  (each chunk read as the snapshot it was received with). */
function rig() {
  const t = new ComposerTracker<Snap>(view)
  let screen: Snap = EMPTY
  const pending: Array<{ seq: number; snap: Snap }> = []
  let fed = 0, parsed = 0, now = 1_000_000
  return {
    t,
    get now() { return now },
    advance(ms: number) { now += ms },
    out(snap: Snap) { pending.push({ seq: ++fed, snap }) },
    parse() { for (const c of pending.splice(0)) { screen = c.snap; parsed = c.seq; t.parsed(c.seq, now, () => screen) } },
    key(kind: ComposerKey) { t.key(kind, now, fed, parsed, () => screen) },
    settle(opts: { behind?: boolean } = {}) { return t.settle(now, { behind: opts.behind ?? pending.length > 0, snap: () => screen }, RECALL_RELEASE) },
    show(snap: Snap) { this.out(snap); this.parse() },
  }
}

describe('672b composer state · keys', () => {
  it.each<[ComposerKey, string, string]>([
    ['insert', 'pending', 'draft'],
    ['recall', 'pending', 'blocked'],
    ['noInsert', 'noText', 'quiet'],
    ['submit', 'noText', 'quiet'],
  ])('clean + %s → %s (%s)', (key, phase, hold) => {
    const r = rig(); r.key(key)
    expect([r.t.phase, r.t.hold()]).toEqual([phase, hold])
  })

  it.each<[ComposerKey, string, string]>([
    ['insert', 'pending', 'draft'],
    ['recall', 'pending', 'blocked'],
    ['noInsert', 'noText', 'quiet'],
    ['submit', 'noText', 'quiet'],
  ])('noText + %s → %s (%s)', (key, phase, hold) => {
    const r = rig(); r.key('noInsert'); r.key(key)
    expect([r.t.phase, r.t.hold()]).toEqual([phase, hold])
  })

  it.each<[ComposerKey, string, string]>([
    ['insert', 'pending', 'draft'],
    ['recall', 'pending', 'blocked'],
    ['noInsert', 'noText', 'quiet'],
    ['submit', 'noText', 'quiet'],
  ])('shownEmpty + %s → %s (%s)', (key, phase, hold) => {
    const r = rig(); r.key('insert'); r.show(TEXT); r.key('noInsert'); r.show(EMPTY)
    expect(r.t.phase).toBe('shownEmpty')
    r.key(key)
    expect([r.t.phase, r.t.hold()]).toEqual([phase, hold])
  })

  it.each<[ComposerKey, string]>([['insert', 'draft'], ['recall', 'blocked'], ['noInsert', 'blocked']])(
    'pending (recall only) + %s → pending (%s): only an inserting key makes it a draft', (key, hold) => {
      const r = rig(); r.key('recall'); r.key(key)
      expect([r.t.phase, r.t.hold()]).toEqual(['pending', hold])
    })

  it.each<ComposerKey>(['insert', 'recall'])('pending (draft) + %s → pending (draft)', (key) => {
    const r = rig(); r.key('insert'); r.key(key)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it.each<ComposerKey>(['insert', 'recall'])('r4: an Enter (no popup, no Esc before it) SENDS whatever %s left: the keys prove it empty (quiet, no write until seen)', (key) => {
    const r = rig(); r.key(key); r.key('submit')
    expect([r.t.phase, r.t.hold()]).toEqual(['noText', 'quiet'])
  })

  it('r4: an Enter after `@word` may pick a completion: text of unknown length stays (a draft)', () => {
    const r = rig()
    r.t.key('insert', r.now, 0, 0, () => EMPTY, [{ op: 'type', chars: 5, newline: false, popup: true }])
    r.key('submit')
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('r4: an Enter right after an Esc may pick from Codex\'s backtrack: unproven', () => {
    const r = rig(); r.t.key('noInsert', r.now, 0, 0, () => EMPTY, [{ op: 'esc' }]); r.key('submit')
    expect(r.t.phase).toBe('pending')
  })

  it('r3: one typed character then one Backspace (at the end of the line): the keys PROVE it empty: quiet, no write yet', () => {
    const r = rig(); r.key('insert'); r.key('noInsert')
    expect([r.t.phase, r.t.hold()]).toEqual(['noText', 'quiet'])
  })

  it('r3: two typed, one Backspace: text remains, a draft', () => {
    const r = rig(); r.key('insert'); r.key('insert'); r.key('noInsert')
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('an Enter on text records a send to confirm; any later key forgets it', () => {
    const r = rig(); r.key('insert'); r.key('submit')
    expect(r.t.state.submitAt).toBe(r.now)
    r.advance(10); r.key('insert')
    expect(r.t.state.submitAt).toBeUndefined()
  })
})

describe('672b composer state · redraws (a chunk received after the last key that changes the composer)', () => {
  it('pending + text → pending (draft): an Up whose recall is drawn is the human\'s text', () => {
    const r = rig(); r.key('recall'); r.show(TEXT)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('pending + empty → shownEmpty (quiet)', () => {
    const r = rig(); r.key('insert'); r.show(TEXT); r.key('noInsert'); r.show(EMPTY)
    expect([r.t.phase, r.t.hold()]).toEqual(['shownEmpty', 'quiet'])
  })

  it('noText + text → pending (draft): the agent put text in after the key (a backtrack, an interrupt restoring a queued line)', () => {
    const r = rig(); r.key('noInsert'); r.show(TEXT)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('noText + empty → shownEmpty', () => {
    const r = rig(); r.show(TEXT); r.key('noInsert'); r.show(EMPTY)
    expect(r.t.phase).toBe('shownEmpty')
  })

  it('shownEmpty + text → pending (draft)', () => {
    const r = rig(); r.key('insert'); r.show(TEXT); r.key('noInsert'); r.show(EMPTY); r.show(OTHER_TEXT)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('a redraw that reads null (no placeholder, no ink) is no evidence either way', () => {
    const r = rig(); r.key('insert'); r.show(BLANK_NO_PLACEHOLDER)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('a text redraw after an Enter drops the send to confirm (the Enter picked a popup line)', () => {
    const r = rig(); r.key('insert'); r.key('submit'); r.show(OTHER_TEXT)
    expect(r.t.state.submitAt).toBeUndefined()
    r.advance(1000)
    expect(r.t.confirmSend(r.now)).toBe(false)
  })
})

describe('672b composer state · what is NOT a redraw', () => {
  it('output that leaves the composer as it was (a title, a spinner, the transcript): no evidence', () => {
    const r = rig(); r.key('insert'); r.show(EMPTY)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('parser lag: a frame RECEIVED before the key and parsed after it is never its echo', () => {
    const r = rig(); r.show(TEXT)
    r.out(EMPTY) // the human's earlier clear, received…
    r.key('insert') // …then a new key, before the mirror parsed that frame
    r.parse()
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('r2: the composer leaving the screen and coming back UNCHANGED is no evidence (a repaint, a popup closing)', () => {
    const r = rig(); r.key('insert'); r.show(GONE)
    expect(r.t.phase).toBe('pending')
    r.show(EMPTY)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
  })

  it('r2: the composer coming back CHANGED is a redraw', () => {
    const r = rig(); r.key('insert'); r.show(GONE); r.show(TEXT)
    expect([r.t.phase, r.t.hold()]).toEqual(['pending', 'draft'])
    r.key('noInsert'); r.show(GONE); r.show(EMPTY)
    expect(r.t.phase).toBe('shownEmpty')
  })

  it('a chunk received before a key is never evidence for it, even when parsed with chunks after it', () => {
    const r = rig()
    r.out(TEXT); r.key('noInsert'); r.out(TEXT); r.parse()
    // TEXT (received before the key) is the "before"; the identical frame after it changes nothing.
    expect(r.t.phase).toBe('noText')
  })
})

describe('672b composer state · time', () => {
  it('shownEmpty settles to clean after COMPOSER_SETTLE_MS', () => {
    const r = rig(); r.key('insert'); r.show(TEXT); r.key('noInsert'); r.show(EMPTY)
    r.advance(COMPOSER_SETTLE_MS - 1); expect(r.settle()).toBe('shownEmpty')
    r.advance(1); expect(r.settle()).toBe('clean')
  })

  it('noText: an empty reading of a caught-up mirror once the keys have settled → clean', () => {
    const r = rig(); r.key('noInsert')
    r.advance(COMPOSER_SETTLE_MS - 1); expect(r.settle()).toBe('noText')
    r.advance(1); expect(r.settle()).toBe('clean')
  })

  it('noText: never while the mirror is behind, never on a non-empty reading', () => {
    const r = rig(); r.key('noInsert'); r.advance(COMPOSER_SETTLE_MS)
    expect(r.settle({ behind: true })).toBe('noText')
    r.show(BLANK_NO_PLACEHOLDER)
    expect(r.settle()).toBe('noText')
  })

  it('r4: pending (recall only) is never released by time, nor by an empty frame (it may predate the recall)', () => {
    const r = rig(); r.key('recall')
    r.advance(RECALL_RELEASE * 10); expect([r.settle(), r.t.hold()]).toEqual(['pending', 'blocked'])
    r.show({ sig: 'repaint@2', reading: 'empty' }); r.advance(RECALL_RELEASE * 10)
    expect([r.settle(), r.t.hold()]).toEqual(['pending', 'blocked'])
  })

  it('r4: an idle Ctrl-C after a recall PROVES it empty', () => {
    const r = rig(); r.key('recall'); r.t.key('noInsert', r.now, 0, 0, () => EMPTY, [{ op: 'clearAll' }])
    r.advance(COMPOSER_SETTLE_MS); expect(r.settle()).toBe('clean')
  })

  it('pending (draft): text typed is never released by time', () => {
    const r = rig(); r.key('insert'); r.key('recall')
    r.advance(24 * 3_600_000)
    expect([r.settle(), r.t.hold()]).toEqual(['pending', 'draft'])
  })
})

describe('672b composer state · turn boundaries and Workspace\'s own writes', () => {
  it('r4 (PM (2)): a turn boundary never cleans a human line (it may belong to an earlier turn)', () => {
    const r = rig()
    r.t.key('insert', r.now, 0, 0, () => EMPTY, [{ op: 'type', chars: 3, newline: false, popup: true }]); r.key('submit')
    r.advance(1000); expect(r.t.confirmSend(r.now)).toBe(false)
    r.show({ sig: 'repaint@2', reading: 'empty' }); r.advance(1000)
    expect([r.t.confirmSend(r.now), r.t.phase]).toEqual([false, 'pending'])
  })

  it('a boundary with no Enter on text (or a key after it) changes nothing', () => {
    const r = rig(); r.key('insert'); r.advance(1000)
    expect(r.t.confirmSend(r.now)).toBe(false)
    r.key('noInsert'); r.advance(1000)
    expect([r.t.confirmSend(r.now), r.t.phase]).toEqual([false, 'noText'])
  })

  it('markClean (Workspace\'s own delivery submitted, no key since) → clean from any phase', () => {
    for (const k of ['insert', 'recall', 'noInsert'] as ComposerKey[]) {
      const r = rig(); r.key(k); r.t.markClean()
      expect(r.t.phase).toBe('clean')
    }
  })

  it('clean is not watched: output alone never makes a draft', () => {
    const r = rig(); r.show(TEXT)
    expect([r.t.phase, r.t.hold()]).toEqual(['clean', 'none'])
  })

  it('test seam: forceDraft / dropDraft', () => {
    const r = rig(); r.t.forceDraft(r.now, 0)
    expect(r.t.hold()).toBe('draft')
    r.t.dropDraft()
    expect([r.t.phase, r.t.hold()]).toEqual(['noText', 'quiet'])
  })
})
