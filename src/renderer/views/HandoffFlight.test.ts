import { expect, it } from 'vitest'
import { claimHandoff, handoffTask } from './HandoffFlight'
import type { AgentInteraction } from '../../shared/agent-interactions'
const message: AgentInteraction = { id: 'm', at: 900, updatedAt: 1000, source: { sessionId: 's', title: 'Lead' }, target: { sessionId: 't', title: 'Worker' }, kind: 'delegation', status: 'delivered', text: 'Fix app slow shutdown issue', truncated: false }
it('animates delivery once, never on refresh, and ignores historical or uncertain deliveries', () => {
  const seen = new Set<string>()
  expect(claimHandoff({ ...message, status: 'pending' }, 1000, seen)).toBe(false)
  expect(claimHandoff({ ...message, status: 'uncertain' }, 1000, seen)).toBe(false)
  expect(claimHandoff(message, 1000, seen)).toBe(true)
  expect(claimHandoff({ ...message, updatedAt: 2000 }, 2000, seen)).toBe(false)
  expect(claimHandoff({ ...message, id: 'old' }, 20000, seen)).toBe(false)
})
it('keeps a brief assignment readable and does not put a long message on the map', () => {
  expect(handoffTask(message)).toBe('Fix app slow shutdown issue')
  expect(handoffTask({ ...message, text: 'Long specification '.repeat(30) })).toBe('Handing over work')
})

import { createElement, StrictMode } from 'react'
import { act, render } from '@testing-library/react'
import { vi } from 'vitest'
import { HandoffFlight } from './HandoffFlight'

const view = (messages: AgentInteraction[]) => createElement('svg', null,
  createElement(HandoffFlight, { messages, path: 'M0,0 L100,0', x: 100, y: 0 }))
const delivery = (id: string): AgentInteraction => ({ ...message, id, text: id, updatedAt: Date.now() })

it('queues every delivery, does not preempt on polling, and deduplicates remounts under StrictMode', () => {
  vi.useFakeTimers()
  const a = delivery('queue-first'), b = delivery('queue-second'), c = delivery('queue-third')
  const wrap = (items: AgentInteraction[]) => createElement(StrictMode, null, view(items))
  const map = render(wrap([a, b]))
  expect(map.getByText(a.text)).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(1000))
  map.rerender(wrap([{ ...a }, { ...b }, c]))
  expect(map.getByText(a.text)).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(2200))
  expect(map.getByText(b.text)).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(3200))
  expect(map.getByText(c.text)).toBeInTheDocument()
  act(() => vi.advanceTimersByTime(3200))
  expect(map.container.querySelector('.home-handoff-flight')).toBeNull()
  map.unmount()
  expect(render(wrap([a, b, c])).container.querySelector('.home-handoff-flight')).toBeNull()
})

it('retains queued deliveries past the admission window', () => {
  vi.useFakeTimers()
  const batch = Array.from({ length: 7 }, (_, i) => delivery(`batch-${i}`))
  const map = render(view(batch))
  for (const item of batch) {
    expect(map.getByText(item.text)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(3200))
  }
  expect(map.container.querySelector('.home-handoff-flight')).toBeNull()
})

it('does not claim a queued delivery that was unmounted before displaying', () => {
  vi.useFakeTimers()
  const a = delivery('unmount-first'), b = delivery('unmount-second')
  const map = render(view([a, b]))
  map.unmount()
  expect(render(view([a, b])).getByText(b.text)).toBeInTheDocument()
})

it('starts new SMIL flights explicitly and responds to reduced-motion changes', () => {
  vi.useFakeTimers()
  const begin = vi.fn()
  const media = new EventTarget() as EventTarget & { matches: boolean }
  media.matches = false
  const match = vi.spyOn(window, 'matchMedia').mockReturnValue(media as MediaQueryList)
  const previous = Object.getOwnPropertyDescriptor(SVGElement.prototype, 'beginElement')
  Object.defineProperty(SVGElement.prototype, 'beginElement', { configurable: true, value: begin })
  try {
    const map = render(view([]))
    act(() => vi.advanceTimersByTime(60_000))
    map.rerender(view([delivery('late-flight')]))
    expect(map.container.querySelector('animateMotion')).toHaveAttribute('begin', 'indefinite')
    expect(begin).toHaveBeenCalledTimes(1)
    act(() => { media.matches = true; media.dispatchEvent(new Event('change')) })
    expect(map.container.querySelector('animateMotion')).toBeNull()
    expect(map.getByText('late-flight · Delivered')).toBeInTheDocument()
  } finally {
    match.mockRestore()
    if (previous) Object.defineProperty(SVGElement.prototype, 'beginElement', previous)
    else Reflect.deleteProperty(SVGElement.prototype, 'beginElement')
  }
})
