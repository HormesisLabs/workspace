import { describe, it, expect } from 'vitest'
import {
  emptyStack,
  visit,
  back,
  forward,
  dropTab,
  currentEntry,
  canGoBack,
  canGoForward,
  pushesVisit,
  countsAsInteraction,
  MAX_VISITS,
  type VisitStack,
} from './visit-stack'

/**
 * TASK AO — back/forward by focus history.
 *
 * Every rule here is one the human only notices when it is wrong, and none of
 * them show up in a screenshot: a Back that walks fifty steps through one busy
 * tab, a Back that lands on a tab they closed, a forward branch that outlives
 * the decision that abandoned it.
 */

/** Visit a sequence of `tab@project` strings, newest last. */
function walk(...steps: string[]): VisitStack {
  let s = emptyStack()
  for (const step of steps) {
    const [tabId, domainId] = step.split('@')
    s = visit(s, { tabId, domainId: domainId ?? null })
  }
  return s
}

const at = (s: VisitStack) => currentEntry(s)?.tabId ?? null
const trail = (s: VisitStack) => s.entries.map((e) => e.tabId)

describe('visit stack — walking back and forward', () => {
  it('walks back through the tabs you visited, across projects', () => {
    // The main use: bouncing between two projects. Tab ORDER cannot express
    // this — these three sit in three different strips.
    let s = walk('ingest@billy', 'collatz@pnp', 'reels@robo')
    expect(at(s)).toBe('reels')
    s = back(s)
    expect(at(s)).toBe('collatz')
    s = back(s)
    expect(at(s)).toBe('ingest')
    expect(canGoBack(s)).toBe(false)
  })

  it('carries the project, so Back can switch project as well as tab', () => {
    const s = back(walk('ingest@billy', 'reels@robo'))
    expect(currentEntry(s)).toEqual({ tabId: 'ingest', domainId: 'billy' })
  })

  it('walks forward again to exactly where it came from', () => {
    let s = walk('a@d1', 'b@d1', 'c@d2')
    s = back(back(s))
    expect(at(s)).toBe('a')
    s = forward(s)
    expect(at(s)).toBe('b')
    s = forward(s)
    expect(at(s)).toBe('c')
    expect(canGoForward(s)).toBe(false)
  })

  it('does nothing at either end rather than wrapping', () => {
    const s = walk('a@d1')
    expect(back(s)).toBe(s)
    expect(forward(s)).toBe(s)
    expect(forward(walk('a@d1', 'b@d1'))).toEqual(walk('a@d1', 'b@d1'))
  })

  it('has nowhere to go from an empty stack', () => {
    const s = emptyStack()
    expect(currentEntry(s)).toBeNull()
    expect(canGoBack(s)).toBe(false)
    expect(back(s)).toBe(s)
  })
})

describe('visit stack — consecutive duplicates', () => {
  it('does not record re-activating the tab you are already on', () => {
    // Clicking back into the focused tab, a second ⌘1, a re-render: not a move.
    // Without this Back walks a hundred steps through one busy tab.
    const s = walk('a@d1', 'a@d1', 'a@d1', 'b@d1', 'b@d1')
    expect(trail(s)).toEqual(['a', 'b'])
  })

  it('still records a RETURN to a tab you left', () => {
    // A → B → A is three visits, not two: Back from the second A must land on B.
    const s = walk('a@d1', 'b@d1', 'a@d1')
    expect(trail(s)).toEqual(['a', 'b', 'a'])
    expect(at(back(s))).toBe('b')
  })

  it('updates the project of the current entry when a tab is re-filed', () => {
    // Same tab, moved to another project: the stack shape is unchanged but Back
    // must not navigate to the project it used to live in.
    const s = visit(walk('a@d1'), { tabId: 'a', domainId: 'd2' })
    expect(s.entries).toHaveLength(1)
    expect(currentEntry(s)).toEqual({ tabId: 'a', domainId: 'd2' })
  })
})

describe('visit stack — the forward branch', () => {
  it('truncates the forward branch when you go back and pick somewhere new', () => {
    // Browser semantics: the future you did not take is abandoned.
    let s = walk('a@d1', 'b@d1', 'c@d1')
    s = back(back(s)) // at 'a', with b and c ahead
    expect(canGoForward(s)).toBe(true)
    s = visit(s, { tabId: 'z', domainId: 'd2' })
    expect(trail(s)).toEqual(['a', 'z'])
    expect(canGoForward(s)).toBe(false)
    expect(at(back(s))).toBe('a')
  })

  it('keeps the forward branch when you merely go back and forth', () => {
    let s = walk('a@d1', 'b@d1', 'c@d1')
    s = forward(back(s))
    expect(trail(s)).toEqual(['a', 'b', 'c'])
    expect(at(s)).toBe('c')
  })

  it('does not truncate when the new visit IS the tab you are on', () => {
    // Landing on 'b' via Back and then clicking 'b' in the strip must not
    // discard 'c' — nothing moved.
    let s = walk('a@d1', 'b@d1', 'c@d1')
    s = back(s)
    s = visit(s, { tabId: 'b', domainId: 'd1' })
    expect(trail(s)).toEqual(['a', 'b', 'c'])
    expect(canGoForward(s)).toBe(true)
  })
})

describe('visit stack — closed tabs', () => {
  it('drops a closed tab so Back skips it, never resurrects it', () => {
    let s = walk('a@d1', 'b@d1', 'c@d1')
    s = dropTab(s, 'b')
    expect(trail(s)).toEqual(['a', 'c'])
    expect(at(back(s))).toBe('a')
  })

  it('collapses visits that become adjacent when a tab between them closes', () => {
    // A → B → A with B closed is A → A. Left alone, Back would appear to do
    // nothing at all — which reads as a broken shortcut, not a skipped tab.
    const s = dropTab(walk('a@d1', 'b@d1', 'a@d1'), 'b')
    expect(trail(s)).toEqual(['a'])
    expect(canGoBack(s)).toBe(false)
  })

  it('keeps the cursor on the same visit when an unrelated tab closes', () => {
    let s = walk('a@d1', 'b@d1', 'c@d1')
    s = back(s) // on 'b'
    s = dropTab(s, 'a')
    expect(at(s)).toBe('b')
    expect(canGoForward(s)).toBe(true)
  })

  it('parks the cursor on the previous visit when the tab you are ON closes', () => {
    // Closing the focused tab: the next Back should continue into the past.
    let s = walk('a@d1', 'b@d1', 'c@d1')
    s = dropTab(s, 'c')
    expect(at(s)).toBe('b')
    expect(canGoForward(s)).toBe(false)
  })

  it('empties cleanly when the only tab in the stack closes', () => {
    const s = dropTab(walk('a@d1'), 'a')
    expect(s).toEqual(emptyStack())
    expect(currentEntry(s)).toBeNull()
  })

  it('removes EVERY visit to the closed tab, not just the first', () => {
    const s = dropTab(walk('a@d1', 'b@d1', 'a@d1', 'c@d1'), 'a')
    expect(trail(s)).toEqual(['b', 'c'])
  })

  it('is a no-op for a tab that was never visited', () => {
    const s = walk('a@d1', 'b@d1')
    expect(dropTab(s, 'zzz')).toBe(s)
  })
})

describe('visit stack — cap', () => {
  it('caps the stack and drops the OLDEST visits', () => {
    let s = emptyStack()
    for (let i = 0; i < MAX_VISITS + 10; i++) s = visit(s, { tabId: `t${i}`, domainId: 'd' })
    expect(s.entries).toHaveLength(MAX_VISITS)
    expect(s.entries[0].tabId).toBe('t10')
    expect(at(s)).toBe(`t${MAX_VISITS + 9}`)
  })

  it('keeps the cursor pointing at the newest visit after an overflow', () => {
    let s = emptyStack()
    for (let i = 0; i < MAX_VISITS + 5; i++) s = visit(s, { tabId: `t${i}`, domainId: 'd' })
    expect(s.index).toBe(MAX_VISITS - 1)
    expect(at(back(s))).toBe(`t${MAX_VISITS + 3}`)
  })
})

describe('focus sources — what each one is allowed to do', () => {
  // The caution that prompted this: a Back that goes somewhere the human never
  // was is worse than no Back at all. The two questions genuinely differ, which
  // is why a focus event carries a source rather than a boolean.
  it('pushes a visit for a human move and for an agent moving the view', () => {
    expect(pushesVisit('human')).toBe(true)
    // An agent's activateTab MOVED the view, so Back has to be able to undo it.
    expect(pushesVisit('agent')).toBe(true)
  })

  it('does not push for back/forward itself, or for boot restore', () => {
    // History navigation moves an existing cursor; pushing would make Back
    // un-pressable. Restore seeds the starting position — it is not a move.
    expect(pushesVisit('history')).toBe(false)
    expect(pushesVisit('restore')).toBe(false)
  })

  it('counts only the human as interaction, whichever way they navigated', () => {
    expect(countsAsInteraction('human')).toBe(true)
    expect(countsAsInteraction('history')).toBe(true)
  })

  it('never counts an agent or a boot restore as interaction', () => {
    // This is what keeps Recent from reshuffling behind the human's back, and
    // what keeps boot activity out of the revival order.
    expect(countsAsInteraction('agent')).toBe(false)
    expect(countsAsInteraction('restore')).toBe(false)
  })

  it('agrees with itself: agent moves the view but is not engagement', () => {
    // The one combination that a boolean could not have expressed.
    expect(pushesVisit('agent')).toBe(true)
    expect(countsAsInteraction('agent')).toBe(false)
  })
})
