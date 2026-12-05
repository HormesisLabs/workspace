import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AgentStateDot, agentStateLabel } from './AgentStateDot'
import { DOT_SLOT } from '../../layouts/sidebarSlots'
import type { AgentPaneState } from '../../../shared/agent-busy'

const ALL: AgentPaneState[] = ['starting', 'working', 'blocked', 'awaiting', 'idle', 'monitoring', 'unknown', 'hung', 'gone']

describe('AgentStateDot', () => {
  it('renders every state distinguishably', () => {
    const seen = new Set<string>()
    for (const state of ALL) {
      const { container } = render(<AgentStateDot state={state} slotClassName={DOT_SLOT} />)
      const cls = container.querySelector('span')!.className
      expect(seen.has(cls)).toBe(false) // no two states may look identical
      seen.add(cls)
    }
  })

  // The whole point: an unvisited pane paints nothing, and the human concluded
  // agents had never started while 35 were running.
  it('never renders a live-but-undrawn pane like a dead one', () => {
    const starting = render(<AgentStateDot state="starting" slotClassName={DOT_SLOT} />)
    const gone = render(<AgentStateDot state="gone" slotClassName={DOT_SLOT} />)
    const startingCls = starting.container.querySelector('span')!.className
    const goneCls = gone.container.querySelector('span')!.className
    expect(startingCls).not.toBe(goneCls)
    // Different hue, not just a different shape — at 8px, shape alone is noise.
    expect(startingCls).toContain('--accent')
    expect(goneCls).toContain('--err')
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
    const cls = (state: AgentPaneState) => render(<AgentStateDot state={state} slotClassName={DOT_SLOT} />).container.querySelector('span')!.className
    expect(cls('monitoring')).toContain('--accent')
    expect(cls('monitoring')).not.toContain('animate-pulse')
    expect(cls('unknown')).not.toContain('--accent')
    expect(cls('unknown')).not.toContain('--err')
    expect(agentStateLabel('monitoring')).toBe('monitoring')
    expect(agentStateLabel('unknown')).toBe('activity unknown')
  })
})
