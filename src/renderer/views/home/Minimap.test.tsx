import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Minimap } from './Minimap'
import { __resetFeedForTest, pushFeed } from './event-stream'

afterEach(() => { cleanup(); __resetFeedForTest() })
const NOW = 1_800_000_000_000
const containers = [{ kind: 'project' as const, left: 0, top: 0, right: 2000, bottom: 1000 }, { kind: 'group' as const, left: 10, top: 10, right: 500, bottom: 300 }]
const units = [{ id: 'a', paneId: 'a', x: 100, y: 100, work: 'working' as const }, { id: 'b', paneId: 'b', x: 1900, y: 900, work: 'idle' as const }, { id: 'c', paneId: 'c', x: 1000, y: 500, work: 'needs-you' as const }]

describe('Minimap (cockpit addendum 2 §4)', () => {
  it('draws project outlines, one toned dot per unit and the viewport rectangle; a click pans the camera to that point at the same zoom', () => {
    const onPan = vi.fn()
    render(<Minimap containers={containers} units={units} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 500 }} onPan={onPan} />)
    const svg = screen.getByRole('img', { name: 'Minimap: 3 units, click to pan' })
    expect(svg.querySelectorAll('.home-minimap-box')).toHaveLength(1)                 // projects only, not groups
    expect([...svg.querySelectorAll('.home-minimap-dot')].map(d => d.getAttribute('data-tone'))).toEqual(['live', 'dim', 'amber'])
    const vp = svg.querySelector('.home-minimap-view')!
    expect(+vp.getAttribute('width')!).toBeGreaterThan(20); expect(+vp.getAttribute('x')!).toBeCloseTo(6, 3)
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 168, height: 112, x: 0, y: 0, right: 168, bottom: 112, toJSON() {} } as DOMRect)
    ;(svg as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {}
    fireEvent.pointerDown(svg, { button: 0, pointerId: 1, clientX: 84, clientY: 56 })   // the centre of the box = world (1000, 500)
    expect(onPan).toHaveBeenCalledTimes(1)
    const cam = onPan.mock.calls[0][0]
    expect(cam.zoom).toBe(1); expect(cam.x).toBeCloseTo(1000 - 500, 0); expect(cam.y).toBeCloseTo(500 - 250, 0)
  })
  it('an event on the stream pulses at the unit it landed on', () => {
    vi.useFakeTimers({ now: NOW })
    render(<Minimap containers={containers} units={units} view={{ x: 0, y: 0, zoom: 1 }} size={{ width: 1000, height: 500 }} onPan={() => {}} />)
    act(() => { pushFeed([{ id: 'e1', at: NOW - 100, kind: 'failed', icon: 'failed', tone: 'bad', what: 'x', target: { paneId: 'c' } }], NOW) })
    const pulse = screen.getByRole('img').querySelector('.home-minimap-pulse')!
    expect(pulse).toHaveAttribute('data-tone', 'bad')
    const dot = [...screen.getByRole('img').querySelectorAll('.home-minimap-dot')][2]
    expect(pulse.getAttribute('cx')).toBe(dot.getAttribute('cx'))
    act(() => { vi.advanceTimersByTime(1600) })
    expect(screen.getByRole('img').querySelector('.home-minimap-pulse')).toBeNull()
    vi.useRealTimers()
  })
})
