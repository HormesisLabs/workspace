import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [] } }))
import { finalTextAnswers } from './lead-ownership'

type Rows = NonNullable<Parameters<typeof finalTextAnswers>[3]>
const pane = (paneId: string, extra: Record<string, unknown> = {}) => ({ paneId, sessionId: `${paneId}-live`, domainId: 'd', group: null, lastActivityMs: 1, ...extra })
const rows = (...list: unknown[]) => list as Rows

describe('547 r3: a sleeping pane in the chain', () => {
  // Opus's two-lead probe: the real lead is the older one, and the helper between it and the worker is asleep.
  const fleet = rows(
    pane('real-lead', { group: 'Lead', lastActivityMs: 1 }),
    pane('other-lead', { group: 'Lead', lastActivityMs: 9 }),
    pane('worker', { spawnedByPaneId: 'helper' }),
    pane('helper', { spawnedByPaneId: 'real-lead', archived: true }),
  )
  it('does not break it: the text reaches the real lead', () => {
    expect(finalTextAnswers('worker', { paneId: 'real-lead' }, 'message', fleet)).toBe(true)
  })
  it('does not widen it: the other lead is still not up the chain', () => {
    expect(finalTextAnswers('worker', { paneId: 'other-lead' }, 'message', fleet)).toBe(false)
  })
  it('routes to a sleeping lead too (its text waits for it)', () => {
    const asleep = rows(pane('lead', { group: 'Lead', archived: true }), pane('worker', { spawnedByPaneId: 'lead' }))
    expect(finalTextAnswers('worker', { paneId: 'lead' }, 'message', asleep)).toBe(true)
  })
})

describe('547 r3: unknown fails open', () => {
  const known = rows(pane('a'), pane('b'))
  it.each([
    ['no pane id', undefined, { paneId: 'b' }],
    ['a pane no list has', 'gone', { paneId: 'b' }],
    ['a sender with neither id resolved', 'a', { sessionId: 'rotated' }],
    ['a sender pane no list has', 'a', { paneId: 'gone' }],
  ])('%s routes', (_name, paneId, sender) => {
    expect(finalTextAnswers(paneId, sender, 'message', known)).toBe(true)
  })
  it('two known peers still do not', () => {
    expect(finalTextAnswers('a', { paneId: 'b' }, 'message', known)).toBe(false)
  })
})
