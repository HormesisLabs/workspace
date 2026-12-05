import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MovableStack } from './MovableStack'
import { DEFAULT_POS } from './toast-stack-position'
import { useFloatingPanel } from './useFloatingPanel'
import { CardPopover } from './CardPopover'

const observed = new Map<Element, () => void>()
beforeEach(() => {
  observed.clear()
  vi.stubGlobal('ResizeObserver', class {
    targets: Element[] = []
    constructor(private callback: () => void) {}
    observe(el: Element) { this.targets.push(el); observed.set(el, this.callback) }
    disconnect() { this.targets.forEach(el => observed.delete(el)) }
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function Floating({ tick }: { tick: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const panel = useFloatingPanel(ref, 'perf502', 30)
  return <div ref={ref} data-floating-test style={panel.style}>{tick}</div>
}

for (const kind of ['stack', 'floating', 'popover'] as const) {
  it(`${kind}: twenty clock renders do not measure layout; an actual resize still does`, () => {
    let height = 100
    let reads = 0
    const selector = kind === 'stack' ? '.toast-stack' : kind === 'floating' ? '[data-floating-test]' : '.card-popover'
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.matches(selector)) reads++
      return { x: 0, y: 0, left: 0, top: 0, width: 320, height, right: 320, bottom: height, toJSON() {} }
    })
    const stack = { pos: DEFAULT_POS, save: vi.fn(), dockBack: vi.fn(), setTucked: vi.fn(), bottomInset: 30, count: 1 }
    const frame = (tick: number) => kind === 'stack'
      ? <MovableStack {...stack}><span>{tick}</span></MovableStack>
      : kind === 'floating' ? <Floating tick={tick} />
        : <CardPopover label="Test" anchor={{ x: 0, y: 0, width: 20, height: 20 }} onClose={() => {}}><span>{tick}</span></CardPopover>
    const view = render(frame(0))
    reads = 0
    for (let tick = 1; tick <= 20; tick++) view.rerender(frame(tick))
    console.log(JSON.stringify({ kind, ticks: 20, reads }))
    expect(reads).toBe(0)
    const element = document.querySelector(selector)!
    expect(observed.has(element)).toBe(true)
    height = 200
    act(() => observed.get(element)!())
    expect(reads).toBe(1)
    view.unmount()
    expect(observed.has(element)).toBe(false)
  })
}
