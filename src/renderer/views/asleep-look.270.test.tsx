/** 270 (founder, 1 Oct: "make it clearer who's asleep and who's not via icons, I don't like 'Asleep - no process'"):
 *  an asleep agent wears a moon, not the idle ring and not "Asleep · no process" + a Wake button. The whole card is the
 *  wake control. Same in the "+N asleep" chip's contents (266). Sidebar + dock: layouts/asleep-look-sidebar.270.test.tsx. */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { AgentInteractions } from './AgentInteractions'
import type { HomeAgent } from './home-map-model'
import { HOME_ICONS, type HomeIconId } from '../components/icons/home-icons'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { glyphKind, statusLine } from './home/status-line'
import type { WorkState } from './home-overview-model'

/** Every work state the map knows (home-overview-model WorkState). */
const WORK: WorkState[] = ['pending', 'working', 'review', 'accepted', 'needs-you', 'waiting', 'failed', 'idle', 'unknown']

const HINT = 'Asleep: its conversation is saved. Click to wake.'
const asleepLead: HomeAgent = { paneId: 'labs-1', sessionId: 'pty-labs', tabId: 'tab-labs', title: 'Finish LogRaven landing page', displayName: 'Amira N. — Agent',
  state: 'asleep', asleep: true, projectId: 'labs', projectName: 'HormesisLabs', group: 'Lead' }
const idleScout: HomeAgent = { paneId: 'labs-2', sessionId: 'pty-scout', tabId: 'tab-scout', title: 'Revenue scout', state: 'idle', projectId: 'labs', projectName: 'HormesisLabs', group: 'Research' }
const suspended: HomeAgent = { paneId: 'labs-3', sessionId: 'pty-sus', tabId: 'tab-sus', title: 'Suspended helper', state: 'unknown', availability: 'suspended', projectId: 'labs', projectName: 'HormesisLabs', group: 'Research' }
const working: HomeAgent = { paneId: 'labs-4', sessionId: 'pty-w', tabId: 'tab-w', title: 'Busy builder', state: 'working', projectId: 'labs', projectName: 'HormesisLabs', group: 'Research' }

const tileOf = (paneId: string) => document.querySelector<SVGGElement>(`[data-home-agent][data-layout-key*="${paneId}"]`)!
const glyphsIn = (el: Element) => [...el.querySelectorAll('.home-glyph')].map(g => g.getAttribute('data-work'))
/** Every word the UI shows or speaks: text, hover and accessible names. */
const uiWords = (root: ParentNode) => [(root as Element).textContent ?? '', ...[...root.querySelectorAll('[title],[aria-label]')].flatMap(el => [el.getAttribute('title') ?? '', el.getAttribute('aria-label') ?? ''])].join('\n')

describe('the asleep glyph is in the Home icon set (§18.2)', () => {
  it('a state-family moon, a different shape from idle', () => {
    const moon = HOME_ICONS['asleep' as HomeIconId]
    expect(moon).toBeDefined()
    expect(moon.family).toBe('state')
    expect(moon.label).toBe('asleep')
    expect(JSON.stringify(moon.shapes)).not.toBe(JSON.stringify(HOME_ICONS.idle.shapes))
    expect(moon.shapes.some(s => s.t === 'path')).toBe(true)
  })
})

// 416 r2 (the agent, 11 Oct): a suspended pane with an open item wears Needs you; 270 r2 is superseded on that one point.
describe('state → glyph, the full matrix (270 r2: suspended is asleep, except with an open item; archived ALWAYS)', () => {
  it.each(WORK)('%s: live keeps its own glyph; archived is the moon, suspended too unless it needs you', work => {
    expect(glyphKind(work, {})).toBe(work)
    expect(glyphKind(work, { archived: true })).toBe('asleep')
    expect(glyphKind(work, { suspended: true })).toBe(work === 'needs-you' ? 'needs-you' : 'asleep')
    expect(glyphKind(work, { archived: true, suspended: true })).toBe('asleep')
  })
  it.each(WORK)('%s: an asleep status line says Asleep and the time, never a tool or an ask', work => {
    const l = statusLine({ work, what: 'Bash', label: 'In review', since: Date.now() - 2 * 3_600_000, asleep: true }, Date.now())
    expect(l).toMatchObject({ word: 'Asleep', text: '', since: '2h', full: 'Asleep · 2h' })
  })
})

/** The state line's own text: without the one-row asleep card's name (281-on-270 merge, MERGE-270-281.md). */
const stateText = (line: Element) => [...line.childNodes].filter(c => !(c instanceof Element && c.classList.contains('home-tile-asleep-name'))).map(c => c.textContent ?? '').join('')
describe('map cards (270)', () => {
  const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  let resolveWake: (v: { ok: boolean }) => void = () => {}
  const unarchivePane = vi.fn(() => new Promise<{ ok: boolean }>(r => { resolveWake = r }))
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), unarchivePane }, archive: { counts: async () => ({ total: 0 }) } }
    unarchivePane.mockClear()
  })
  afterEach(() => { resolveWake({ ok: true }); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('state → glyph: asleep (archived) and suspended-at-rest wear the moon; idle keeps its ring, working its dot', () => {
    render(<HomeActivityMap {...props} agents={[asleepLead, idleScout, suspended, working]} />)
    expect(glyphsIn(tileOf('labs-1'))).toContain('asleep')
    expect(glyphsIn(tileOf('labs-1'))).not.toContain('idle')
    expect(glyphsIn(tileOf('labs-3'))).toContain('asleep')
    expect(glyphsIn(tileOf('labs-2'))).toContain('idle')
    expect(glyphsIn(tileOf('labs-2'))).not.toContain('asleep')
    expect(glyphsIn(tileOf('labs-4'))).toContain('working')
    expect(glyphsIn(tileOf('labs-4'))).not.toContain('asleep')
    // Dimmed as asleep: both kinds; never the live ones.
    expect(tileOf('labs-1').hasAttribute('data-asleep')).toBe(true)
    expect(tileOf('labs-3').hasAttribute('data-asleep')).toBe(true)
    expect(tileOf('labs-2').hasAttribute('data-asleep')).toBe(false)
  })

  it('an asleep card says Asleep with the hint, never "no process", and has no Wake button', () => {
    render(<HomeActivityMap {...props} agents={[asleepLead, idleScout]} />)
    const tile = tileOf('labs-1')
    expect(tile.querySelector('.home-tile-state')?.getAttribute('title')).toBe(HINT)
    expect(tile.querySelector('.home-tile-state')?.textContent).toMatch(/^Asleep/)
    // aria carries the state and what a click does.
    expect(tile.getAttribute('aria-label')).toMatch(/Asleep/)
    expect(tile.getAttribute('aria-label')).toMatch(/click to wake/i)
    expect(tile.querySelector('.home-tile-state')?.getAttribute('aria-label')).toMatch(/^Asleep.*click to wake/i)
    expect(tile.querySelector('button')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Wake / })).toBeNull()
    expect(uiWords(document.body)).not.toMatch(/no process/i)
  })

  it('a click on the asleep card wakes it, once; a ⇧-click (multi-select) or a live card never does', () => {
    render(<HomeActivityMap {...props} agents={[asleepLead, idleScout]} />)
    fireEvent.click(tileOf('labs-1'), { shiftKey: true })
    expect(unarchivePane).not.toHaveBeenCalled()
    fireEvent.click(tileOf('labs-2'))
    expect(unarchivePane).not.toHaveBeenCalled()
    fireEvent.click(tileOf('labs-1'))
    expect(unarchivePane).toHaveBeenCalledTimes(1)
    expect(unarchivePane).toHaveBeenCalledWith('tab-labs', 'labs-1')
    // A second click while the first wake is in flight makes no second resume call.
    fireEvent.click(tileOf('labs-1'))
    expect(unarchivePane).toHaveBeenCalledTimes(1)
    resolveWake({ ok: true })
  })

  // the agent (VERDICT-r2 P2-1): the interruption must not hide the moon; it moves to the hover.
  it('Reviewer r2: a suspended interrupted card keeps the moon on its visible state line; the interruption is in the hover', () => {
    render(<HomeActivityMap {...props} agents={[{ ...suspended, interrupted: { cutAt: Date.now() - 60_000, reason: 'app-restart' } } as HomeAgent]} />)
    const line = tileOf('labs-3').querySelector('.home-tile-state')!
    expect(line.querySelector('[data-work="asleep"]')).not.toBeNull()
    expect(line.querySelector('.sidebar-interrupted-glyph')).toBeNull()
    // 281-on-270 merge: the one-row asleep card (281) puts the name on this line before its status text.
    expect(stateText(line)).toMatch(/^Asleep/)
    expect(line.getAttribute('title')).toMatch(/^Asleep: its conversation is saved\. Click to wake\./)
    expect(line.getAttribute('title')).toMatch(/Interrupted/i)
  })
  it('Reviewer r2: an archived interrupted card keeps the moon too', () => {
    render(<HomeActivityMap {...props} agents={[{ ...asleepLead, interrupted: { cutAt: Date.now() - 60_000, reason: 'app-restart' } } as HomeAgent]} />)
    expect(tileOf('labs-1').querySelector('.home-tile-state [data-work="asleep"]')).not.toBeNull()
  })
  it('Reviewer r2: hover and wheel do not wake or inspect an archived card', () => {
    const onInspect = vi.fn()
    render(<HomeActivityMap {...props} onInspect={onInspect} agents={[asleepLead]} />)
    const tile = tileOf('labs-1')
    fireEvent.mouseEnter(tile); fireEvent.mouseMove(tile); fireEvent.pointerOver(tile)
    fireEvent.wheel(tile, { deltaY: 30 }); fireEvent.scroll(tile)
    expect(unarchivePane).not.toHaveBeenCalled()
    expect(onInspect).not.toHaveBeenCalled()
  })

  it('Enter on an asleep card wakes it too', () => {
    render(<HomeActivityMap {...props} agents={[asleepLead]} />)
    fireEvent.keyDown(tileOf('labs-1'), { key: 'Enter' })
    expect(unarchivePane).toHaveBeenCalledWith('tab-labs', 'labs-1')
  })

  it('r2: a suspended pane whose last state was working or needs-you is still the moon, dimmed, with no live glyph', () => {
    const w: HomeAgent = { ...suspended, paneId: 'labs-5', sessionId: 'pty-s5', state: 'working' }
    const b: HomeAgent = { ...suspended, paneId: 'labs-6', sessionId: 'pty-s6', state: 'blocked' }
    render(<HomeActivityMap {...props} agents={[w, b]} />)
    for (const id of ['labs-5', 'labs-6']) {
      expect(glyphsIn(tileOf(id))).toEqual(expect.arrayContaining(['asleep']))
      expect(glyphsIn(tileOf(id)).filter(g => g !== 'asleep')).toEqual([])
      expect(tileOf(id).hasAttribute('data-asleep')).toBe(true)
      expect(stateText(tileOf(id).querySelector('.home-tile-state')!)).toMatch(/^Asleep/)
    }
  })

  it('r4: a suspended card keeps no live card styling: no working halo/heartbeat/glow, no stall mark (its tile reads asleep)', () => {
    const w: HomeAgent = { ...suspended, paneId: 'labs-5', sessionId: 'pty-s5', state: 'working' }
    const b: HomeAgent = { ...suspended, paneId: 'labs-6', sessionId: 'pty-s6', state: 'blocked' }
    render(<HomeActivityMap {...props} agents={[w, b]} />)
    for (const id of ['labs-5', 'labs-6']) {
      expect(tileOf(id).getAttribute('data-work')).toBe('asleep')
      expect(tileOf(id).hasAttribute('data-beat')).toBe(false)
      expect(tileOf(id).hasAttribute('data-stalled')).toBe(false)
      // r5 (VERDICT-r4 Finding 1): LodAgent's breathing working glow
      expect(tileOf(id).querySelector('.home-lod-glow'), 'working glow').toBeNull()
      expect(tileOf(id).querySelector('[data-lod-working]'), 'data-lod-working').toBeNull()
    }
  })

  it('a suspended pane is not unarchived: opening it in the dock is what starts it', () => {
    const onInspect = vi.fn()
    render(<HomeActivityMap {...props} onInspect={onInspect} agents={[suspended]} />)
    fireEvent.click(tileOf('labs-3'))
    expect(unarchivePane).not.toHaveBeenCalled()
    expect(onInspect).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'labs-3' }))
  })
})

describe('the "+N asleep" chip and its contents (266 → 270)', () => {
  const NOW = Date.now(), H = 3_600_000
  const leaf = (id: string) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, archived: { at: NOW - 40 * H, reason: 'suspend' } })
  const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'hw', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
  const original = window.workspace
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }] as never })
    useTerminalStore.setState({ tabs: Object.fromEntries(Array.from({ length: 5 }, (_, i) => tab(`t-old${i}`, 'Testing', leaf(`old${i}`))).map(t => [t.id, t])) })
    const worker = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Live worker', group: 'Testing', state: 'working' }
    Object.assign(window, { workspace: { ...original,
      agentInteractions: vi.fn().mockResolvedValue([]), agentPanes: vi.fn().mockResolvedValue([worker]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
      archive: { counts: async () => ({ total: 5 }) }, recentAgentTabs: vi.fn().mockResolvedValue([]),
      judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
      tabs: { ...(original as unknown as { tabs?: object } | undefined)?.tabs, unarchivePane: vi.fn(async () => ({ ok: true })) },
    } })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

  it('the chip never says "no process"; expanded sleepers are moon cards with no Wake button', async () => {
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    // 319 (option B): the sleepers sit behind the project header's moon chip; its drawer's "Show on map" draws them.
    const chip = await screen.findByRole('button', { name: /^5 asleep in / })
    // The chip's own label (words or icons) belongs to 260b (the agent); 270 owns only its hover wording and the cards it expands.
    expect(chip.getAttribute('title')).not.toMatch(/no process/i)
    fireEvent.click(chip)
    for (const show of screen.getAllByRole('button', { name: 'Show on map' })) fireEvent.click(show)
    await vi.waitFor(() => expect(document.querySelectorAll('[data-home-agent][data-asleep]').length).toBe(5))
    for (const card of document.querySelectorAll('[data-home-agent][data-asleep]')) {
      expect(glyphsIn(card)).toContain('asleep')
      expect(card.querySelector('button')).toBeNull()
    }
    expect(uiWords(document.body)).not.toMatch(/no process/i)
  })
})

/** The rule as a guard: no renderer source shows "no process" to the human (comments may still explain the mechanism). */
describe('no "no process" left in the UI', () => {
  const root = resolve('src/renderer')
  const files = (dir: string): string[] => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [] })
  const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1').replace(/\{\s*\}/g, '')
  it('every renderer source, comments stripped', () => {
    expect(files(root).length).toBeGreaterThan(200) // the scan reads the real tree, not an empty folder
    const hits = files(root).filter(f => /no process/i.test(code(readFileSync(f, 'utf8')))).map(f => relative(root, f))
    expect(hits).toEqual([])
  })
})
