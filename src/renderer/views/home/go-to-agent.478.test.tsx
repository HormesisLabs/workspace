import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NeedsYouItem } from './NeedsYouItem'
import { needsYouButtons } from '../../components/workpanel/work-panel-model'
import type { HumanAction } from './human-actions'
import type { WorkRow } from '../home-work-model'

afterEach(cleanup)
const item = (over: Partial<HumanAction> = {}): HumanAction => ({ id: 'i', kind: 'approval', paneId: 'nora', owner: 'Nora', text: 'Nora needs approval', verb: 'Approve in pane', projectKey: 'bb', ...over })
const row = (over: Partial<WorkRow> = {}): WorkRow => ({ id: 'r', source: 'prompt', task: 't', group: 'Needs you', state: 's', glyph: 'needs-you', owner: { paneId: 'ada', sessionId: 'a', title: 'Ada' }, ...over } as WorkRow)

describe('478 Go to agent on a Needs-you item', () => {
  it.each([
    ['decision', { kind: 'decision', judgeCardId: 'c1' }],
    ['component', { kind: 'look', component: { paneId: 'cmp' } }],
  ] as const)('%s: the button opens the agent and decides nothing', (_k, over) => {
    const onGoToAgent = vi.fn(), onOpen = vi.fn(), onPrimary = vi.fn()
    render(<NeedsYouItem item={item(over as Partial<HumanAction>)} onGoToAgent={onGoToAgent} onOpen={onOpen} onPrimary={onPrimary} />)
    fireEvent.click(screen.getByRole('button', { name: 'Go to agent' }))
    expect(onGoToAgent).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled(); expect(onPrimary).not.toHaveBeenCalled()
  })
  it('433: a secret request never gets it', () => {
    render(<NeedsYouItem item={item({ kind: 'question', secret: { id: 's', name: 'KEY' } } as unknown as Partial<HumanAction>)} onGoToAgent={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Go to agent' })).toBeNull()
  })
  it('a native prompt already reaches its pane: no second button', () => {
    render(<NeedsYouItem item={item()} onGoToAgent={vi.fn()} onPrimary={vi.fn()} onOpen={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Go to agent' })).toBeNull()
  })
  it('no agent pane, no button', () => {
    render(<NeedsYouItem item={item({ kind: 'decision', judgeCardId: 'c1', paneId: undefined })} onGoToAgent={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Go to agent' })).toBeNull()
  })
})

describe('478 Work panel buttons', () => {
  it('decision rows carry a non-clearing Go to agent; secret and monitor rows have none', () => {
    expect(needsYouButtons(row({ secret: { id: 's' } as never })).map(b => b.act)).toEqual(['enter-secret', 'decline-secret'])
    for (const r of [row({ judgeCardId: 'c1' })]) {
      const b = needsYouButtons(r).find(x => x.act === 'go-to-agent')
      expect(b).toMatchObject({ label: 'Go to agent', clears: false })
    }
    expect(needsYouButtons(row({ monitor: { incidentId: 'm', episode: 1, round: 1, toastId: 't' } as never, owner: undefined })).some(b => b.act === 'go-to-agent')).toBe(false)
  })
})
