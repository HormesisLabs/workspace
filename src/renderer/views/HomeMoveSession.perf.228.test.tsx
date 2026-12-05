/** 228 map-perf: a live move plans every pointer frame from the press (the frozen base), so the press-time container boxes are
 *  arranged ONCE per gesture. Before 228, each frame asked `homeContainerBox` per container, and each call re-ran the whole
 *  arrange + compress (≈43 ms a frame on the founder layout: drag p95 50 ms). The count below is the engine's arrange. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const arranges = { n: 0 }
vi.mock('./home-layout', async importOriginal => {
  const m = await importOriginal<typeof import('./home-layout')>()
  return { ...m, arrangeHome: (...a: Parameters<typeof m.arrangeHome>) => { arranges.n++; return m.arrangeHome(...a) } }
})
const { HomeActivityMap } = await import('./HomeActivityMap')

const now = Date.now()
const agent = (project: string, projectName: string, group: string, i: number) => ({ paneId: `${project}-${group}-${i}`, tabId: `tab-${project}-${group}-${i}`, sessionId: `s-${project}-${group}-${i}`, title: `${projectName} ${group} ${i}`, state: 'idle', projectId: project, projectName, group })
const agents = [...['Backend', 'Frontend', 'Testing'].flatMap(g => [0, 1, 2].map(i => agent('lograven', 'LogRaven', g, i))), ...['Ops', 'Design'].flatMap(g => [0, 1].map(i => agent('billy', 'BirdBite', g, i)))]
const props = { runs: [] as never, agents: agents as never, receipts: [], query: '', now, onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const svg = () => screen.getByLabelText('Workspace activity map')
const header = (id: string) => svg().querySelector(`foreignObject[data-layout-key='header:${JSON.stringify(['project', id])}'] .home-map-project-header`)!.firstElementChild!
const card = (title: string) => svg().querySelector(`g.home-agent-tile[aria-label^="${title} "] .home-map-name`)!

beforeEach(() => {
  vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  localStorage.clear()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { ...(window as unknown as { workspace?: Record<string, unknown> }).workspace, tabs: { setGroup: vi.fn(async () => ({ ok: true })) } }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('228: a live move arranges the press once, not per pointer frame', () => {
  it.each([['a card inside its group', () => card('LogRaven Backend 1')], ['a project by its header', () => header('lograven')]])('%s: frames 3–12 run no arrange', (_what, target) => {
    render(<HomeActivityMap {...props} />)
    fireEvent.pointerDown(target(), { pointerId: 1, button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 110, clientY: 104 })
    fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 116, clientY: 108 })
    expect(svg().getAttribute('data-home-gesture')).toBe('move')
    arranges.n = 0
    for (let i = 3; i <= 12; i++) fireEvent.pointerMove(svg(), { pointerId: 1, clientX: 100 + i * 7, clientY: 100 + i * 5 })
    expect(arranges.n).toBe(0)
    fireEvent.pointerUp(svg(), { pointerId: 1 })
  })
})
