import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RunBadge, RunGlyph, pipelineSlots } from './RunBadge'
import type { RunBadgeModel, RunStep } from '../home-run-badges'

afterEach(() => cleanup())
const step = (id: string, state: RunStep['state']): RunStep => ({ id, name: id, state })
const badge = (runId: string, extra: Partial<RunBadgeModel> = {}): RunBadgeModel => ({
  runId, title: 'Daily report', graph: 'prod-daily-report', projectKey: 'p1', hostPaneId: 'lead',
  steps: [step('report', 'passed'), step('check', 'held')], needsYou: 1, waiting: 0, running: 0,
  startedAt: 1, elapsedMs: 16 * 60_000, usualMs: 9 * 60_000, owner: { paneId: 'lead', title: 'BIG LEAD' }, ...extra,
})

describe('RunBadge', () => {
  it('renders nothing without runs', () => {
    const { container } = render(<RunBadge badges={undefined} onOpen={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows glyph, pipeline and needs-you in plain accessible words, with no jargon text on the card', () => {
    render(<RunBadge badges={[badge('r1')]} onOpen={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Run Daily report, 1 of 2 steps passed, 1 needs you' })
    expect(button.querySelectorAll('[data-step]')).toHaveLength(2)
    expect(button.textContent).toBe('1')
    expect(document.body.textContent).not.toMatch(/Accepted|Coordinates|tasks|activity unconfirmed/)
  })

  it('opens a pop-out in the screen layer with the §3.9 detail, and Open run hands back the run id', () => {
    const onOpen = vi.fn()
    const { container } = render(<RunBadge badges={[badge('r1'), badge('r2', { title: 'Queue watch', needsYou: 0, steps: [step('watch', 'running')] })]} onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: /^2 runs, 1 need you/ }))
    const dialog = screen.getByRole('dialog', { name: '2 runs' })
    expect(container.contains(dialog)).toBe(false)
    expect(dialog).toHaveTextContent('Daily report')
    expect(dialog).toHaveTextContent('16 min · usually 9 min')
    expect(screen.getAllByLabelText('Run by BIG LEAD')).toHaveLength(2)
    expect(dialog.querySelector('[data-longer]')).not.toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Open run' })[1])
    expect(onOpen).toHaveBeenCalledWith('r2')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Escape and a press outside close the pop-out', () => {
    render(<RunBadge badges={[badge('r1')]} onOpen={vi.fn()} />)
    const button = screen.getByRole('button', { name: /^Run Daily report/ })
    fireEvent.click(button)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(button)
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('long chains compress their middle into one sliver so the badge width is bounded', () => {
    const steps = Array.from({ length: 12 }, (_, i) => step(`s${i}`, 'pending'))
    const slots = pipelineSlots(steps)
    expect(slots).toHaveLength(7)
    expect(slots[3]).toEqual({ hidden: steps.slice(3, -3) })
    expect(pipelineSlots(steps.slice(0, 7))).toHaveLength(7)
  })

  it('node agents carry a run glyph naming their step', () => {
    render(<RunGlyph glyph={{ runId: 'r1', nodeId: 'write_tests', graph: 'g', title: 'Daily report' }} />)
    expect(screen.getByRole('img', { name: 'Step write tests of Daily report' })).toBeInTheDocument()
  })
})

describe('RunBadge inside a selectable card', () => {
  it('clicks and keys in the badge or its portaled pop-out never reach the host card', () => {
    const cardClick = vi.fn(), cardKey = vi.fn(), onOpen = vi.fn()
    render(<div role="button" onClick={cardClick} onKeyDown={cardKey}><RunBadge badges={[badge('r1')]} onOpen={onOpen} /></div>)
    const button = screen.getByRole('button', { name: /^Run Daily report/ })
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.click(button)
    const dialog = screen.getByRole('dialog')
    fireEvent.click(dialog)
    fireEvent.keyDown(dialog, { key: 'ArrowDown' })
    fireEvent.click(screen.getByRole('button', { name: 'Open run' }))
    expect(onOpen).toHaveBeenCalledWith('r1')
    expect(cardClick).not.toHaveBeenCalled()
    expect(cardKey).not.toHaveBeenCalled()
  })
})
