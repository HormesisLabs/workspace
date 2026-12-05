import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as layoutModule from './home-layout'
// 655: count Arrange's runs (the layout every model change re-runs).
vi.mock('./home-layout', async original => {
  const m = await original<typeof import('./home-layout')>()
  return { ...m, arrangeHome: vi.fn(m.arrangeHome) }
})
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

// 655: an agent poll that changes only what a card shows as text (a tool step, the output clock) keeps the map's model,
// so Arrange and everything keyed on the model do not run again; the card still shows the new step.
const now = 1_800_000_000_000
const step = (toolName: string, at: number) => ({ latest: { provider: 'claude', sessionId: 'x', toolId: `${toolName}-${at}`, toolName, status: 'started', evidenceSource: 'claude-jsonl', timestamp: null, observedAt: at }, active: [], availability: 'available', historyLimited: false, compaction: null })
const agents = () => Array.from({ length: 12 }, (_, i) => ({ paneId: `p${i}`, sessionId: `s${i}`, tabId: `t${i}`, title: `Agent ${i}`, state: 'working', projectId: 'project', projectName: 'Project', group: 'Backend', lastOutputAt: now - 1_000, activity: step('Grep', now - 1_000) }))
const props = { runs: [], receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }

describe('655 agent poll and the map model', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('hw.home.layout.v1', JSON.stringify({ version: 1, positions: {}, viewport: { x: 0, y: 0, zoom: 1 } }))
    vi.useFakeTimers({ now })
    vi.stubGlobal('PointerEvent', MouseEvent)
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  function mount() {
    const tree = (rows: ReturnType<typeof agents>, at: number) => <HomeActivityMap {...props} now={at} agents={rows as unknown as HomeAgent[]} />
    let rows = agents()
    const result = render(tree(rows, now))
    act(() => vi.advanceTimersByTime(9000))
    result.rerender(tree(rows, now + 2_000))
    return {
      ...result,
      rows: () => rows,
      /** A poll: the rows as the store hands them (unchanged rows keep their objects), the map's clock moved on. */
      poll(change: (rows: ReturnType<typeof agents>) => ReturnType<typeof agents>, at: number) { rows = change(rows); result.rerender(tree(rows, at)) },
    }
  }
  const card = (m: ReturnType<typeof render>, i: number) => m.container.querySelector(`[data-home-agent][data-layout-key*='"p${i}"']`)!

  it('a poll that moved a tool step and the output clock arranges nothing; the card shows the new step', () => {
    const m = mount()
    expect(card(m, 3).textContent).toContain('Grep')
    vi.mocked(layoutModule.arrangeHome).mockClear()
    m.poll(rows => rows.map((r, i) => i === 3 ? { ...r, lastOutputAt: now + 3_000, activity: step('Edit', now + 3_000) } : r), now + 4_000)
    expect(layoutModule.arrangeHome).not.toHaveBeenCalled()
    expect(card(m, 3).textContent).toContain('Edit')
    expect(card(m, 4).textContent).toContain('Grep')
    // The output clock alone, on every working agent (each poll of a working fleet): still nothing arranged.
    m.poll(rows => rows.map(r => ({ ...r, lastOutputAt: now + 5_000 })), now + 6_000)
    expect(layoutModule.arrangeHome).not.toHaveBeenCalled()
  })

  it('a state change still re-lays the model out, and the card shows it', () => {
    const m = mount()
    vi.mocked(layoutModule.arrangeHome).mockClear()
    m.poll(rows => rows.map((r, i) => i === 5 ? { ...r, state: 'idle' } : r), now + 4_000)
    expect(layoutModule.arrangeHome).toHaveBeenCalled()
    expect(card(m, 5).getAttribute('data-work')).not.toBe(card(m, 6).getAttribute('data-work'))
  })
})
