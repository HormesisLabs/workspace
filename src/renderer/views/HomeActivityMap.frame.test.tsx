/**
 * P-V1 / P-V2 on the real map: `workspace.layout.frame` arrives on the preload channel, the camera eases onto the
 * subject (no jump), reduced motion lands at once, a human pan cancels the move, and focus puts a spotlight veil over
 * everything but the subject that holds through re-renders (a preview opening) until Esc / an empty-map click /
 * clearFocus.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import type { HomeAgent } from './home-map-model'
import { parseFrameRequest, type FrameRequest, type FrameResult } from '../../shared/map-frame'
import { HOME_CAMERA_KEY } from './home-layout'
import { saveLooseMap } from './home-layout-invariants.fixtures'

const W = 1440, H = 900
const fleet: HomeAgent[] = [
  { paneId: 'risk-1', sessionId: 'pty-1', title: 'Checker', state: 'working', projectId: 'risk', projectName: 'Risk', group: 'Checkers' },
  { paneId: 'risk-2', sessionId: 'pty-2', title: 'Placement', state: 'idle', projectId: 'risk', projectName: 'Risk', group: 'Leads' },
  { paneId: 'ops-1', sessionId: 'pty-3', title: 'Residuals', state: 'working', projectId: 'ops', projectName: 'Ops', group: 'Leads' },
]
const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }

let deliver: ((p: { requestId: string; request: FrameRequest }) => void) | undefined
let answers: Map<string, FrameResult>
let frames: Map<number, FrameRequestCallback>, nextFrame: number, clock: number
const original = window.workspace

const camera = () => { const [x, y, w, h] = screen.getByLabelText('Workspace activity map').getAttribute('viewBox')!.split(' ').map(Number); return { x, y, zoom: W / w, h } }
const tick = (ms: number) => act(() => { clock += ms; const due = [...frames.values()]; frames.clear(); for (const f of due) f(clock) })
const frame = (body: Record<string, unknown>, id = `r${answers.size}`) => {
  const p = parseFrameRequest(body); if (!p.ok) throw new Error(p.error)
  act(() => deliver!({ requestId: id, request: p.request }))
  return answers.get(id)!
}
const cardBox = (title: string) => { const el = screen.getByRole('button', { name: new RegExp(`^${title} · `) }); return ['data-world-x', 'data-world-y', 'data-world-w', 'data-world-h'].map(a => Number(el.getAttribute(a))) }
const veil = () => document.querySelector('[data-home-spotlight]')

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  const zero = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: W, height: H, right: W, bottom: H, toJSON() {} } as DOMRect) : zero.call(this)
  })
  frames = new Map(); nextFrame = 1; clock = 0; answers = new Map(); deliver = undefined
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(nextFrame, cb); return nextFrame++ })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  Object.assign(window, { workspace: { ...original, layout: {
    onFrame: (cb: typeof deliver) => { deliver = cb; return () => { deliver = undefined } },
    frameResult: (requestId: string, result: FrameResult) => answers.set(requestId, result),
  } } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

describe('workspace.layout.frame on the map', () => {
  it('eases onto a card: in-between cameras on the way (no jump), exactly the answered camera at the end, card centred', () => {
    // A2 (358): a fresh map now opens arranged (slotted groups); these interactions are on a map saved before slots (`saveLooseMap`).
    saveLooseMap({ runs: [], agents: fleet, receipts: [] }, { width: W, height: H })
    render(<HomeActivityMap {...props} agents={fleet} />)
    const start = camera()
    const answer = frame({ paneId: 'risk-1', zoom: 'near', durationMs: 900 })
    expect(answer).toMatchObject({ ok: true, durationMs: 900, subject: { kind: 'agent', key: 'risk-1' }, focus: false })
    const end = (answer as Extract<FrameResult, { ok: true }>).camera
    expect(end.zoom).toBe(1)
    expect(camera().zoom).toBeCloseTo(start.zoom, 6) // nothing moved before the first frame
    const seen: number[] = []
    for (let i = 0; i < 9; i++) { tick(100); seen.push(camera().zoom) }
    const between = seen.filter(z => Math.abs(z - start.zoom) > 1e-3 && Math.abs(z - 1) > 1e-3)
    expect(between.length, `zooms ${seen.map(z => z.toFixed(3)).join(' ')}`).toBeGreaterThanOrEqual(5)
    tick(100)
    expect(camera()).toMatchObject({ x: expect.closeTo(end.x, 6), y: expect.closeTo(end.y, 6), zoom: expect.closeTo(1, 6) })
    const [cx, cy] = cardBox('Checker')
    expect(cx).toBeGreaterThan(end.x); expect(cx).toBeLessThan(end.x + W); expect(cy).toBeGreaterThan(end.y); expect(cy).toBeLessThan(end.y + H)
  })

  it('reduced motion: durationMs 0 in the answer and the camera is already there, no frame of motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }))
    render(<HomeActivityMap {...props} agents={fleet} />)
    const answer = frame({ group: 'Checkers', durationMs: 900 }) as Extract<FrameResult, { ok: true }>
    expect(answer).toMatchObject({ ok: true, durationMs: 0, subject: { kind: 'group', key: 'risk::Checkers' } })
    expect(camera()).toMatchObject({ x: expect.closeTo(answer.camera.x, 6), zoom: expect.closeTo(answer.camera.zoom, 6) })
  })

  it('a human press on the map cancels a move in progress: the camera stops where it was', () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    frame({ projectId: 'ops', zoom: 'near', durationMs: 900 })
    tick(100); tick(200)
    const mid = camera()
    fireEvent.pointerDown(screen.getByLabelText('Workspace activity map'), { button: 0, clientX: 5, clientY: 5, pointerId: 1 })
    fireEvent.pointerUp(screen.getByLabelText('Workspace activity map'), { button: 0, clientX: 5, clientY: 5, pointerId: 1 })
    tick(300); tick(1000)
    expect(camera().zoom).toBeCloseTo(mid.zoom, 6)
  })

  it('focus: a veil over the map with the subject cut out; it holds across re-renders and clears on Esc, an empty-map click, clearFocus', () => {
    const r = render(<HomeActivityMap {...props} agents={fleet} />)
    expect(veil()).toBeNull()
    expect(frame({ paneId: 'risk-1', focus: true, durationMs: 0 })).toMatchObject({ ok: true, focus: true })
    expect(veil()).not.toBeNull()
    const [x, y, w, h] = cardBox('Checker')
    const hole = veil()!.querySelector('[data-spotlight-subject]')!
    const [hx, hy, hw, hh] = ['x', 'y', 'width', 'height'].map(a => Number(hole.getAttribute(a)))
    // The painted card: top-left at (x − w/2, y − 44) — a worker's 88-unit base is centred on y, the detail rows hang
    // below it — and h tall. The hole is exactly that rect plus 12 screen px, so the card and nothing else is lit.
    const pad = 12 / camera().zoom
    expect(hx).toBeCloseTo(x - w / 2 - pad, 6); expect(hy).toBeCloseTo(y - 44 - pad, 6)
    expect(hw).toBeCloseTo(w + 2 * pad, 6); expect(hh).toBeCloseTo(h + 2 * pad, 6)
    expect(veil()!.getAttribute('pointer-events')).toBe('none')
    // A preview opening / selection moving re-renders the map: the spotlight holds.
    r.rerender(<HomeActivityMap {...props} agents={fleet} selectedPaneId="ops-1" now={Date.now() + 1000} />)
    expect(veil()).not.toBeNull()
    fireEvent.keyDown(screen.getByLabelText('Workspace activity map'), { key: 'Escape' })
    expect(veil()).toBeNull()
    frame({ group: 'Leads', projectId: 'risk', focus: true, durationMs: 0 }); expect(veil()).not.toBeNull()
    fireEvent.click(screen.getByLabelText('Workspace activity map'))
    expect(veil()).toBeNull()
    frame({ projectId: 'ops', focus: true, durationMs: 0 }); expect(veil()).not.toBeNull()
    const before = camera()
    expect(frame({ clearFocus: true })).toMatchObject({ ok: true, durationMs: 0, focus: false })
    expect(veil()).toBeNull(); expect(camera()).toEqual(before)
    frame({ projectId: 'ops', focus: true, durationMs: 0 }); frame({ projectId: 'risk', durationMs: 0 })
    expect(veil(), 'a new frame without focus clears it').toBeNull()
  })

  it('a group is addressed by the name its header shows: leads (keyed @leadership) answer to "Leads"', () => {
    const lead = (paneId: string, projectId: string): HomeAgent => ({ paneId, sessionId: `pty-${paneId}`, title: `Lead ${projectId}`, state: 'working', projectId, projectName: projectId, group: 'Lead', agentIdentity: { name: `Lead ${projectId}`, role: 'Lead', source: 'user' } } as HomeAgent)
    // No tab group called "Leads" here: only the leadership groups, which are keyed @leadership and drawn as "Leads".
    render(<HomeActivityMap {...props} agents={[fleet[0], lead('risk-lead', 'risk'), lead('ops-lead', 'ops')]} />)
    expect(document.querySelector('[data-layout-key=\'header:["group","ops::@leadership"]\']')?.textContent).toMatch(/^Leads/)
    const amb = frame({ group: 'leads' }) as { status: number; candidates: string[] }
    expect(amb.status).toBe(409); expect(amb.candidates.toSorted()).toEqual(['ops', 'risk'])
    expect(frame({ group: 'Leads', projectId: 'ops', durationMs: 0, focus: true })).toMatchObject({ ok: true, subject: { kind: 'group', key: 'ops::@leadership' } })
    expect(veil()).not.toBeNull()
  })

  it('a mounted but HIDDEN map (a project tab in front: Home is display:none) answers 409 and moves nothing', () => {
    // WorkspaceLayout keeps Home mounted and hides it; the map's measured size is stale (still W×H here), so only the
    // live DOM can say it is not showing.
    const Home = ({ shown }: { shown: boolean }) => <div style={shown ? undefined : { display: 'none' }}><HomeActivityMap {...props} agents={fleet} /></div>
    const r = render(<Home shown />)
    expect(frame({ projectId: 'risk', durationMs: 0 })).toMatchObject({ ok: true })
    r.rerender(<Home shown={false} />)
    const before = camera(), saved = localStorage.getItem(HOME_CAMERA_KEY)
    expect(frame({ group: 'Checkers', zoom: 'near', durationMs: 900, focus: true })).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/not showing/) })
    tick(500); tick(500)
    expect(camera()).toEqual(before); expect(localStorage.getItem(HOME_CAMERA_KEY)).toBe(saved); expect(veil()).toBeNull()
    r.rerender(<Home shown />)
    expect(frame({ group: 'Checkers', durationMs: 0, focus: true })).toMatchObject({ ok: true, focus: true })
  })

  it('persistence: nothing is saved mid-move; the answered camera is saved once, at the end', () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const seen: (string | null)[] = []
    const rec = () => { const v = localStorage.getItem(HOME_CAMERA_KEY); if (seen.at(-1) !== v) seen.push(v) }
    rec()
    const answer = frame({ projectId: 'ops', zoom: 'near', durationMs: 900 }) as Extract<FrameResult, { ok: true }>
    rec()
    for (let t = 0; t < 880; t += 16) { tick(16); rec() }
    expect(seen, 'saved during the move').toHaveLength(1)
    tick(200); rec()
    expect(seen).toHaveLength(2); expect(JSON.parse(seen[1]!)).toEqual(answer.camera)
  })

  it('persistence: a move replaced by a second one saves nothing of the first', () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    const seen: (string | null)[] = []
    const rec = () => { const v = localStorage.getItem(HOME_CAMERA_KEY); if (seen.at(-1) !== v) seen.push(v) }
    rec()
    frame({ projectId: 'ops', zoom: 'near', durationMs: 900 })
    for (let t = 0; t < 320; t += 16) { tick(16); rec() }
    // Replaced at ~320 ms: the first move would have ended (and saved) at 900 ms, before the second ends at ~1220 ms.
    const answer = frame({ projectId: 'risk', zoom: 'far', durationMs: 900 }) as Extract<FrameResult, { ok: true }>
    for (let t = 0; t < 880; t += 16) { tick(16); rec() }
    expect(seen, 'saved before the second move ended').toHaveLength(1)
    for (let t = 0; t < 200; t += 16) { tick(16); rec() }
    expect(seen).toHaveLength(2); expect(JSON.parse(seen[1]!)).toEqual(answer.camera)
  })

  it('answers 404 for a subject not on the map and 409 with candidates for a group name in two projects', () => {
    render(<HomeActivityMap {...props} agents={fleet} />)
    expect(frame({ paneId: 'ghost' })).toMatchObject({ ok: false, status: 404 })
    const amb = frame({ group: 'Leads' }) as { status: number; candidates: string[] }
    expect(amb.status).toBe(409); expect(amb.candidates.toSorted()).toEqual(['ops', 'risk'])
  })
})
