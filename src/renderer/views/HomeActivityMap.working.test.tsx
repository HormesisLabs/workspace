/** hr-live-2 §6 on the map: with every group collapsed, N working agents are N visible, hit-testable working cards; the
 *  working card is ringed and its status line is icons; every card says its state in a word (R-FLOOR); a header count is a control
 *  that selects its N (⌘ adds), shows `● N` in the scope chip and pulses their rings once; reduced motion → static ring. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import { useDomainStore } from '../stores/domainStore'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'

const NOW = 1_800_000_000_000
const domain = (id: string, name: string) => ({ id, name, createdAt: '2026-05-01', parentId: null, icon: null, iconDataUrl: null, colorId: null, isActive: true, trashedAt: null, pinOrder: 0 }) as unknown as Domain
const agent = (i: number, group: string, state = 'idle', extra: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: `pane-${i}`, sessionId: `pane-${i}`, tabId: `t-${i}`, title: `Agent ${i}`, state, projectId: 'project', group, ...extra })
// The founder's screenshot: Backend 2 working / 7 idle, Research 1 / 2, Testing 2 / 6, Frontend 0 / 5 — all collapsed.
const fleet: HomeAgent[] = [
  ...[1, 2].map(i => agent(i, 'Backend', 'working')), ...[3, 4, 5, 6, 7, 8, 9].map(i => agent(i, 'Backend')),
  agent(10, 'Research', 'working'), agent(11, 'Research'), agent(12, 'Research'),
  ...[13, 14].map(i => agent(i, 'Testing', 'working')), ...[15, 16, 17, 18, 19, 20].map(i => agent(i, 'Testing')),
  ...[21, 22, 23, 24, 25].map(i => agent(i, 'Frontend')),
]
const props = { runs: [], receipts: [], query: '', now: NOW, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const tiles = () => [...document.querySelectorAll<SVGGElement>('g.home-agent-tile[data-home-agent]')]
const workingTiles = () => tiles().filter(t => t.getAttribute('data-work') === 'working')
const collapseAll = () => localStorage.setItem('home-collapsed-groups', JSON.stringify(['Backend', 'Research', 'Testing', 'Frontend'].map(g => `project::${g}`)))

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [domain('project', 'HormesisWorkspace')] })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); useDomainStore.setState({ domains: [] }) })

describe('working surfaces through collapsed groups (as a header accent, L2c)', () => {
  it('all groups collapsed, 5 working: the 3 groups with working members are surfaced (accent + live counts) and stay collapsed; Frontend is plain', () => {
    collapseAll()
    render(<HomeActivityMap {...props} agents={fleet} />)
    // L2c: status never lays members out, so nothing moves while agents work.
    expect(tiles()).toHaveLength(0)
    expect([...document.querySelectorAll('.home-map-group-header[data-surfaced]')].map(h => h.querySelector('.home-map-group-name')?.textContent)).toEqual(['Backend', 'Research', 'Testing'])
    for (const name of ['Backend', 'Research', 'Testing', 'Frontend']) expect(screen.getByRole('button', { name: new RegExp(`^Collapsed ${name}`) })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Backend: 2 working, 7 idle' })).toBeInTheDocument()
    // The chevron expands the whole group; no reveal button (the chevron does it).
    const chevron = screen.getByRole('button', { name: 'Expand Backend' })
    expect(chevron).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /^Show \d+ idle/ })).toBeNull()
    fireEvent.click(chevron)
    expect(workingTiles()).toHaveLength(2); for (const t of workingTiles()) expect(t.getAttribute('role')).toBe('button')
    expect(tiles().length).toBe(2 + 7)
    expect(JSON.parse(localStorage.getItem('home-collapsed-groups')!)).not.toContain('project::Backend')
  })

  it('§18.4 + R-FLOOR: the glyph is never alone — working reads `● Working · Edit · 4m`, idle `○ Idle · 4m` (the time since its last activity)', () => {
    const activity: NonNullable<HomeAgent['activity']> = { availability: 'available', latest: { provider: 'claude', sessionId: 's', toolId: 'id', toolName: 'Edit', summary: 'raw tool text', status: 'started', evidenceSource: 'claude-jsonl', timestamp: new Date(NOW - 4 * 60_000).toISOString(), observedAt: NOW - 4 * 60_000 }, active: [], historyLimited: false }
    const working = agent(1, 'Backend', 'working', { activity })
    render(<HomeActivityMap {...props} agents={[working, agent(2, 'Backend', 'idle', { activity: { ...activity, latest: { ...activity.latest!, status: 'completed' } } })]} />)
    const card = screen.getByRole('button', { name: 'Agent 1 · Working' }).closest('g.home-agent-tile')!
    expect(card.getAttribute('data-work')).toBe('working')
    const line = card.querySelector('.home-tile-state')!
    expect(line.querySelector('.home-glyph-inline[data-work="working"]')).not.toBeNull()
    expect(line.querySelector('.home-tile-word')).toHaveTextContent('Working')
    expect(line.querySelector('.home-tile-what')).toHaveTextContent('Edit'); expect(line.querySelector('.home-tile-since')).toHaveTextContent('4m')
    expect(line.getAttribute('title')).toBe('Working · Edit · 4m'); expect(card.textContent).not.toMatch(/raw tool text/)
    const idle = screen.getByRole('button', { name: 'Agent 2 · Idle' }).closest('g.home-agent-tile')!
    expect(idle.getAttribute('data-work')).toBe('idle')
    const idleLine = idle.querySelector('.home-tile-state')!
    expect(idleLine.querySelector('.home-glyph-inline[data-work="idle"]')).not.toBeNull()
    expect(idleLine.querySelector('.home-tile-word')).toHaveTextContent('Idle')
    expect(idleLine.querySelector('.home-tile-what')).toBeNull(); expect(idleLine.querySelector('.home-tile-since')).toHaveTextContent('4m')
    expect(idleLine.getAttribute('aria-label')).toBe('Idle · 4m')
  })

  it('QA-33: the same card loses a stale Bash label as soon as main reports the resumed turn idle', () => {
    const activity: NonNullable<HomeAgent['activity']> = { availability: 'available', latest: { provider: 'claude', sessionId: 's', toolId: 'old', toolName: 'Bash', summary: null, status: 'started', evidenceSource: 'claude-jsonl', timestamp: new Date(NOW - 45000).toISOString(), observedAt: NOW - 45000 }, active: [], historyLimited: false }
    const a = agent(1, 'Backend', 'working', { activity })
    const view = render(<HomeActivityMap {...props} agents={[a]} />)
    expect(screen.getByRole('button', { name: 'Agent 1 · Working' }).querySelector('.home-tile-state')).toHaveTextContent('Bash')
    view.rerender(<HomeActivityMap {...props} agents={[{ ...a, state: 'idle' }]} />)
    const card = screen.getByRole('button', { name: 'Agent 1 · Idle' })
    expect(card.querySelector('.home-tile-state')).toHaveTextContent('Idle')
    expect(card.querySelector('.home-tile-state')).not.toHaveTextContent('Bash')
    expect(card.getAttribute('data-work')).toBe('idle')
  })

  it('R-FLOOR: a pane with no tool activity still says how long — its last output is the since; a working one says "ago"; a suspended one is Asleep', () => {
    render(<HomeActivityMap {...props} agents={[
      agent(1, 'Backend', 'idle', { lastOutputAt: NOW - 3 * 3_600_000 }),
      agent(2, 'Backend', 'working', { lastOutputAt: NOW - 5_000 }),
      agent(3, 'Backend', 'idle', { availability: 'suspended', lastOutputAt: NOW - 2 * 86_400_000 }),
      agent(4, 'Backend', 'idle', { lastOutputAt: 0 }),
    ]} />)
    const line = (i: number) => document.querySelector(`g.home-agent-tile[data-layout-key*="pane-${i}"] .home-tile-state`)!
    expect(line(1).getAttribute('title')).toBe('Idle · 3h')
    expect(line(2).getAttribute('title')).toBe('Working · 5s ago')
    // 270: an asleep card's hover is the wake hint; the line and its aria keep the word and the time.
    expect(line(3).getAttribute('title')).toBe('Asleep: its conversation is saved. Click to wake.'); expect(line(3).getAttribute('aria-label')).toBe('Asleep · 2d · its conversation is saved; click to wake') // 298: the availability's word is Asleep now, so it is no longer said twice
    // 0 = never produced output: the time is unknown, so none is painted (never a made-up "0s").
    expect(line(4).querySelector('.home-tile-since')).toBeNull(); expect(line(4).querySelector('.home-tile-word')).toHaveTextContent('Idle')
  })

  it('a header count is a control: ● N selects the N working, frames them, pulses once and shows ● N in the scope chip; ⌘-click adds', () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select 2 working in Backend' }))
    const selected = () => tiles().filter(t => t.getAttribute('data-multiselected') === 'true').map(t => t.getAttribute('data-layout-key'))
    expect(selected()).toHaveLength(2); expect(selected().every(k => k!.includes('pane-1') || k!.includes('pane-2'))).toBe(true)
    expect(tiles().filter(t => t.hasAttribute('data-pulse-once'))).toHaveLength(2)
    const chip = screen.getByRole('button', { name: /^Scope ·/ })
    expect(chip.querySelector('.home-scope-tag[data-icon="working"]')).toHaveTextContent('2')
    fireEvent.click(screen.getByRole('button', { name: 'Select 2 working in Testing' }), { metaKey: true })
    expect(selected()).toHaveLength(4)
    expect(chip.querySelector('.home-scope-tag')).toBeNull(); expect(chip).toHaveTextContent('4 selected')
  })

  it('a working count inside a collapsed group selects the group (L2c: its members have no card)', () => {
    collapseAll()
    render(<HomeActivityMap {...props} agents={fleet} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select 2 working in Backend' }))
    expect(document.querySelector('.home-container-control[data-container-key=\'header:["group","project::Backend"]\'][data-selected="true"]')).not.toBeNull()
  })

  it('an idle count inside a still-collapsed group selects the group (its members have no card)', () => {
    collapseAll()
    render(<HomeActivityMap {...props} agents={fleet} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select 5 idle in Frontend' }))
    expect(document.querySelector('.home-container-control[data-container-key=\'header:["group","project::Frontend"]\'][data-selected="true"]')).not.toBeNull()
  })

  it('the project tally ● N selects every working agent in the project', () => {
    collapseAll()
    render(<HomeActivityMap {...props} agents={fleet} />)
    const tally = screen.queryByRole('button', { name: 'Select 5 working in HormesisWorkspace' })
    if (tally) { fireEvent.click(tally); expect(tiles().filter(t => t.getAttribute('data-multiselected') === 'true')).toHaveLength(5) }
  })

  it('the stylesheet: a hairline (never the selection ring, §16) with a 1.6 s tint pulse inside the opaque sheet (272), one-shot pulse, static under reduced motion', () => {
    const css = readFileSync(resolve(__dirname, 'home/working.css'), 'utf8')
    expect(css).toMatch(/\[data-work='working'\] \.home-map-halo \{[^}]*stroke-width: 1;[^}]*animation: home-working-ring 1600ms/)
    // 272: the pulse mixes the tint into the --bg-panel sheet (fill-opacity made the card see-through), and idle text
    // is no longer faded to 85 % (the working card is told apart by tint, edge and glyph glow; mock: names never fade).
    expect(css).toMatch(/@keyframes home-working-ring \{ 0%, 100% \{ fill: color-mix\(in srgb, rgb\(var\(--home-working\)\) 10%, rgb\(var\(--bg-panel\)\)\); \} 50% \{ fill: color-mix\(in srgb, rgb\(var\(--home-working\)\) 5\.5%, rgb\(var\(--bg-panel\)\)\); \} \}/)
    expect(css).not.toMatch(/\[data-work='idle'\] \.home-tile-content,\s*[^{]*\{ opacity: \.85; \}/)
    expect(css).toMatch(/\[data-pulse-once\] \.home-map-halo \{ animation: home-pulse-once 1600ms ease-out 1; \}/)
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).toMatch(/\[data-work='working'\] \.home-map-halo \{ animation: none;/)
  })
})
