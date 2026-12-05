import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FounderView, LOOK_AWAY_GRACE_MS } from './founder-view'

/**
 * 362: the one record of what the founder is looking at, and the look-away rule (r4: one timer per pane; the alerts are
 * derived from the pending state when it fires). The fixture's `pending` stands in for the renderer's Needs you, the
 * source of truth: an ask is pending until answered, and alerted at most once (ToastContainer's `muted` flag).
 */
let focused = true
const realerted: string[] = []
const pending = new Map<string, { paneId: string; alerted: boolean }>()
const make = () => new FounderView({
  windowAttended: () => focused,
  realertPane: (paneId) => { for (const [key, p] of pending) if (p.paneId === paneId && !p.alerted) { realerted.push(key); p.alerted = true } },
})
/** pushToast's half: an ask about the viewed pane is recorded muted (pending) and its pane noted. */
const ask = (v: FounderView, key: string, paneId: string) => { pending.set(key, { paneId, alerted: false }); v.noteMuted(paneId) }
const answer = (key: string) => { pending.delete(key) }
beforeEach(() => { vi.useFakeTimers(); focused = true; realerted.length = 0; pending.clear() })
afterEach(() => { vi.useRealTimers() })

describe('362 FounderView', () => {
  it('mutes only the viewed pane, and only while a window is focused and the screen unlocked', () => {
    const v = make()
    v.setView({ paneId: 'p1', tabId: 't1' })
    expect(v.mutes('p1')).toBe(true)
    expect(v.mutes('p2')).toBe(false)
    expect(v.mutes(undefined)).toBe(false)
    focused = false
    expect(v.mutes('p1')).toBe(false)
    focused = true
    v.setLocked(true)
    expect(v.mutes('p1')).toBe(false)
    v.setLocked(false)
    expect(v.mutes('p1')).toBe(true)
    v.setView({})
    expect(v.mutes('p1')).toBe(false)
  })

  it('a malformed report means no pane on screen (fails toward notifying)', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    v.setView({ paneId: 42 })
    expect(v.mutes('p1')).toBe(false)
    v.setView(null)
    expect(v.viewedPane()).toBeUndefined()
  })

  it('an open ask alerts once, LOOK_AWAY_GRACE_MS after he looks at another pane, and never again', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    ask(v, 'k1', 'p1')
    vi.advanceTimersByTime(60_000)
    expect(realerted).toEqual([])
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(LOOK_AWAY_GRACE_MS - 1)
    expect(realerted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(realerted).toEqual(['k1'])
    v.setView({ paneId: 'p1' }); v.setView({ paneId: 'p3' })
    vi.advanceTimersByTime(10_000)
    expect(realerted).toEqual(['k1'])
    expect(v.watchedPanes()).toEqual([])
  })

  it('a quick glance away and back inside the grace stays silent; the next look-away still alerts', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    ask(v, 'k1', 'p1')
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(2_000)
    v.setView({ paneId: 'p1' })
    vi.advanceTimersByTime(10_000)
    expect(realerted).toEqual([])
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(LOOK_AWAY_GRACE_MS)
    expect(realerted).toEqual(['k1'])
  })

  it('window unfocused or screen locked is looking away too', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    ask(v, 'k1', 'p1'); ask(v, 'k2', 'p1')
    focused = false; v.windowChanged()
    vi.advanceTimersByTime(LOOK_AWAY_GRACE_MS)
    expect(realerted).toEqual(['k1', 'k2'])
    focused = true; v.windowChanged()
    ask(v, 'k3', 'p1')
    v.setLocked(true)
    vi.advanceTimersByTime(LOOK_AWAY_GRACE_MS)
    expect(realerted).toEqual(['k1', 'k2', 'k3'])
  })

  it('an ask answered before he looks away, or inside the grace, never alerts', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    ask(v, 'k1', 'p1'); ask(v, 'k2', 'p1')
    answer('k1')
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(1_000)
    answer('k2')
    vi.advanceTimersByTime(10_000)
    expect(realerted).toEqual([])
  })

  it('state is one entry per pane, however many asks', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    for (let i = 0; i < 10_000; i++) ask(v, `k${i}`, 'p1')
    expect(v.watchedPanes()).toEqual(['p1'])
  })
})

// 362 r4: the agent's (Codex verifier) regressions from r2 and r3, adapted to the r4 design (PM ruling): no per-ask hold, so
// "hold" is an ask recorded pending for the viewed pane; the assertions are hers.
describe('362 independent held-ask boundary', () => {
  it('does not silently abandon the oldest unanswered item (no cap: 501 asks)', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    for (let i = 0; i < 501; i++) ask(v, `ask-${i}`, 'p1')
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(3000)
    expect(realerted).toContain('ask-0')
    expect(new Set(realerted).size).toBe(501)
  })
  it('rechecks focus at the grace deadline, then arms the next look-away', () => {
    const v = make()
    v.setView({ paneId: 'p1' }); ask(v, 'ask', 'p1')
    focused = false; v.windowChanged()
    vi.advanceTimersByTime(2999)
    focused = true
    vi.advanceTimersByTime(1)
    expect(realerted).toEqual([])
    focused = false; v.windowChanged()
    vi.advanceTimersByTime(3000)
    expect(realerted).toEqual(['ask'])
  })
  it('501 asks stay silent while the pane is viewed and alert every unanswered ask exactly once after look-away', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    for (let i = 0; i < 501; i++) ask(v, `ask-${i}`, 'p1')
    expect(realerted).toEqual([])
    vi.advanceTimersByTime(3000)
    expect(realerted).toEqual([])
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(2999)
    expect(realerted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(new Set(realerted).size).toBe(501)
    expect(realerted).toHaveLength(501)
    expect(realerted.filter(key => key === 'ask-0')).toHaveLength(1)
  })
  it('another pane\'s ask during the grace cannot strand the first pane\'s look-away', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    for (let i = 0; i < 501; i++) ask(v, `p1-${i}`, 'p1')
    v.setView({ paneId: 'p2' })
    vi.advanceTimersByTime(1000)
    ask(v, 'p2-new', 'p2')
    vi.advanceTimersByTime(2000)
    expect(realerted.filter(key => key.startsWith('p1-'))).toHaveLength(501)
    expect(realerted).not.toContain('p2-new')
    expect(v.watchedPanes()).not.toContain('p1')
    v.windowChanged()
    vi.advanceTimersByTime(10_000)
    expect(realerted.filter(key => key.startsWith('p1-'))).toHaveLength(501)
  })
  it('answered asks never alert; a partly answered pane alerts only what is still open', () => {
    const v = make()
    v.setView({ paneId: 'p1' })
    for (let i = 0; i < 501; i++) ask(v, `ask-${i}`, 'p1')
    for (let i = 0; i < 500; i++) answer(`ask-${i}`)
    focused = false; v.windowChanged()
    vi.advanceTimersByTime(3000)
    expect(realerted).toEqual(['ask-500'])
  })
})
