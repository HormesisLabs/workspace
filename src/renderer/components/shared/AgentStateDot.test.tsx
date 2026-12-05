import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AgentStateDot, agentStateLabel } from './AgentStateDot'
import { DOT_SLOT } from '../../layouts/sidebarSlots'
import type { AgentPaneState } from '../../../shared/agent-busy'

const ALL: AgentPaneState[] = ['starting', 'working', 'blocked', 'awaiting', 'idle', 'monitoring', 'unknown', 'hung', 'gone', 'queued']
/** 357: the state is a drawn glyph (AgentStateIcon.tsx); its shape is the svg's content, its colour the svg's tone. */
const glyph = (state: AgentPaneState) => render(<AgentStateDot state={state} slotClassName={DOT_SLOT} />).container.querySelector('svg')!

describe('AgentStateDot', () => {
  it('renders every state distinguishably', () => {
    const seen = new Set<string>()
    for (const state of ALL) {
      const shape = glyph(state).innerHTML
      expect(shape).not.toBe('')
      expect(seen.has(shape)).toBe(false) // no two states may look identical, colour aside
      seen.add(shape)
    }
  })

  // The whole point: an unvisited pane paints nothing, and the human concluded
  // agents had never started while 35 were running.
  it('never renders a live-but-undrawn pane like a dead one', () => {
    // Different shape AND a different hue.
    expect(glyph('starting').innerHTML).not.toBe(glyph('gone').innerHTML)
    expect(glyph('starting').getAttribute('data-tone')).toBe('accent')
    expect(glyph('gone').getAttribute('data-tone')).toBe('err')
  })

  it('always renders into the row\'s reserved slot, so no label shifts', () => {
    for (const state of ALL) {
      const { container } = render(<AgentStateDot state={state} slotClassName={DOT_SLOT} />)
      const cls = container.querySelector('span')!.className
      for (const part of DOT_SLOT.split(' ')) expect(cls).toContain(part)
    }
  })

  it('names the state for screen readers and hover', () => {
    const { container } = render(
      <AgentStateDot state="blocked" slotClassName={DOT_SLOT} title="landing CRO" />,
    )
    const dot = container.querySelector('span')!
    expect(dot.getAttribute('aria-label')).toBe('needs you')
    expect(dot.getAttribute('title')).toBe('landing CRO — needs you')
  })

  it('labels every state', () => {
    for (const state of ALL) expect(agentStateLabel(state)).toBeTruthy()
  })

  it('D30: monitoring reads live (accent) and unknown reads neither starting nor dead', () => {
    expect(glyph('monitoring').getAttribute('data-tone')).toBe('accent')
    expect(glyph('monitoring').innerHTML).not.toBe(glyph('working').innerHTML)
    expect(['accent', 'err']).not.toContain(glyph('unknown').getAttribute('data-tone'))
    expect(agentStateLabel('monitoring')).toBe('monitoring')
    expect(agentStateLabel('unknown')).toBe('activity unknown')
  })
})
