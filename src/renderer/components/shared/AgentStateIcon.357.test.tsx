/**
 * 357 (founder, 4 Dec, a crop of the status bar: an archive icon with 2477, ten coloured dots with counts, "1 need you":
 * "we need status icons here otherwise they're just different colored circles impossible to read").
 * Every state in the bar wears its own SHAPE; colour is the second cue. Checked on the real StatusBar with a fleet that
 * fills every tally, on the list a tally opens, and on the dot slot the account details use.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { StatusBar } from './StatusBar'
import { AgentCountPopover, type TallyState } from './AgentCountPopover'
import { AgentStateDot, agentStateLabel } from './AgentStateDot'
import { AGENT_STATE_ICONS, AgentStateIcon, type AgentStateIconKey } from './AgentStateIcon'
import { __resetAgentPaneStates, type AgentPaneRow } from '../../stores/agentPaneStates'
import { publishHands } from '../../views/home/dependency-badges-store'
import { DOT_SLOT } from '../../layouts/sidebarSlots'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { HumanAction } from '../../views/home/human-actions'

const row = (i: number, state: AgentPaneRow['state'], availability?: AgentPaneRow['availability']) =>
  ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: null, projectName: 'HW', title: `agent ${i}`, state, availability, provider: 'claude' }) as AgentPaneRow
const many = (from: number, n: number, state: AgentPaneRow['state'], availability?: AgentPaneRow['availability']) => Array.from({ length: n }, (_, i) => row(from + i, state, availability))

/** A fleet with every tally above zero, counts like his crop. p1 (blocked) and p10–p14 (asked) own a Needs-you row; p20 is stopped with none (waiting). */
const FLEET = [row(1, 'blocked'), ...many(10, 5, 'awaiting'), row(20, 'blocked'), ...many(30, 3, 'working'), ...many(40, 15, 'monitoring'), ...many(60, 3, 'idle'),
  row(70, 'unknown', 'launch-deferred'), ...many(80, 2, 'starting'), row(90, 'unknown'), row(95, 'gone'), ...many(100, 223, 'unknown', 'suspended')]
const HANDS = ['p1', 'p10', 'p11', 'p12', 'p13', 'p14'].map(paneId => ({ id: `h-${paneId}`, paneId }) as HumanAction)
/** The bar's tallies, in its order: [aria-label, the glyph's state]. */
const EXPECTED: Array<[string, AgentStateIconKey]> = [['1 blocked item', 'blocked'], ['5 asked items', 'awaiting'], ['3 working agents', 'working'], ['15 monitoring agents', 'monitoring'], ['2 starting agents', 'starting'],
  ['1 waiting agents', 'held'], ['1 queued agents', 'queued'], ['3 idle agents', 'idle'], ['1 unknown agents', 'unknown'], ['1 exited agents', 'gone'], ['223 asleep agents', 'asleep']]

/** A glyph with its colour taken away: the shapes inside the svg (the tone is an attribute of the svg itself). */
const shape = (svg: Element | null) => svg?.innerHTML ?? ''

afterEach(() => { cleanup(); __resetAgentPaneStates(); publishHands([], new Map()); vi.useRealTimers() })

async function bar() {
  ;(window as unknown as { workspace: unknown }).workspace = { agentPanes: vi.fn(async () => FLEET), judge: { list: vi.fn(async () => ({ cards: [] })), onUpdated: () => () => {} } }
  const r = render(<StatusBar />)
  await act(async () => { await new Promise(res => setTimeout(res, 50)) })
  // After the bar's own producer has settled (hand-set.ts publishes what Home lists: nothing here).
  await act(async () => { publishHands(HANDS, new Map(HANDS.map(h => [`pane:${h.paneId}`, [h]]))) })
  return [...r.container.querySelectorAll<HTMLButtonElement>('.throughput-status-tallies button')]
}

describe('357 · an icon per agent state, not a coloured dot', () => {
  it('each tally in the bar draws its own state glyph and keeps its count, label and hover', async () => {
    const tallies = await bar()
    expect(tallies.map(b => b.getAttribute('aria-label'))).toEqual(EXPECTED.map(([label]) => label))
    for (const [i, b] of tallies.entries()) {
      const [label, state] = EXPECTED[i]
      const glyph = b.querySelector('[aria-hidden][data-state-icon]')
      expect(glyph?.getAttribute('data-state-icon'), `${label}: its glyph`).toBe(state)
      expect(glyph?.querySelector('svg'), `${label}: a drawn icon, not a dot`).not.toBeNull()
      expect(b.querySelector('.rounded-full'), `${label}: no coloured dot`).toBeNull()
      // "223 asleep": the count and the state name, in the label and in the hover.
      const words = label.replace(/ (agents|items?)$/, '')
      expect(b.getAttribute('title'), `${label}: hover`).toContain(words)
      expect(b.textContent, `${label}: number and word`).toBe(words.replace(' ', ''))
    }
  })

  it('no two tallies share a shape: the bar reads without colour', async () => {
    const shapes = (await bar()).map(b => shape(b.querySelector('[data-state-icon] svg')))
    expect(shapes.every(s => s.length > 0)).toBe(true)
    expect(new Set(shapes).size).toBe(EXPECTED.length)
  })

  it('the table gives every state its own shape', () => {
    const keys = Object.keys(AGENT_STATE_ICONS) as AgentStateIconKey[]
    const shapes = keys.map(k => shape(render(<AgentStateIcon state={k} />).container.querySelector('svg')))
    expect(new Set(shapes).size).toBe(keys.length)
  })

  it('the list a tally opens wears that tally\'s glyph on every row', () => {
    const cases: Array<[TallyState, AgentStateIconKey, AgentPaneRow]> = [['blocked', 'blocked', row(1, 'blocked')], ['awaiting', 'awaiting', row(2, 'awaiting')], ['held', 'held', row(3, 'blocked')],
      ['working', 'working', row(4, 'working')], ['waiting', 'queued', row(5, 'unknown', 'launch-deferred')], ['asleep', 'asleep', row(6, 'unknown', 'suspended')], ['gone', 'gone', row(7, 'gone')], ['idle', 'idle', row(8, 'idle')]]
    for (const [state, icon, r] of cases) {
      const want = shape(render(<AgentStateIcon state={icon} />).container.querySelector('svg'))
      cleanup()
      render(<AgentCountPopover state={state} rows={[r]} anchor={null} onOpen={() => {}} />)
      const glyph = document.querySelector('[data-agent-count-popover] [role="img"]')
      expect(shape(glyph?.querySelector('svg') ?? null), `${state}: the row's glyph`).toBe(want)
      expect(glyph?.getAttribute('aria-label'), `${state}: named`).toBeTruthy()
      expect(glyph?.getAttribute('title'), `${state}: hover names the agent`).toContain(r.title)
      cleanup()
    }
  })

  it('the dot slot (account details) draws a glyph per pane state, each its own, each named', () => {
    const ALL: AgentPaneState[] = ['blocked', 'awaiting', 'working', 'queued', 'starting', 'monitoring', 'unknown', 'hung', 'idle', 'gone']
    const shapes = ALL.map(state => {
      const el = render(<AgentStateDot state={state} slotClassName={DOT_SLOT} title="landing CRO" />).container.querySelector('span')!
      expect(el.getAttribute('aria-label')).toBe(agentStateLabel(state))
      expect(el.getAttribute('title')).toBe(`landing CRO — ${agentStateLabel(state)}`)
      return shape(el.querySelector('svg'))
    })
    expect(shapes.every(s => s.length > 0)).toBe(true)
    expect(new Set(shapes).size).toBe(ALL.length)
  })
})
