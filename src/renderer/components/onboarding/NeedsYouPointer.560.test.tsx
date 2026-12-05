import { createRef } from 'react'
import { render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NeedsYouPointer } from './NeedsYouPointer'

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height }) as DOMRect
afterEach(() => { vi.restoreAllMocks(); document.querySelector('.sidebar-type')?.remove() })
function rig() {
  const sidebar = document.createElement('aside')
  sidebar.className = 'sidebar-type'
  sidebar.innerHTML = '<div class="home-work-sidebar-slot"><section data-group="Needs you"><button class="home-work-group">Needs you 0</button></section></div><button data-onboarding-target="sessions">Claude sessions</button>'
  document.body.append(sidebar)
  const needs = sidebar.querySelector('.home-work-group')!, sessions = sidebar.querySelector('[data-onboarding-target]')!
  vi.spyOn(needs, 'getBoundingClientRect').mockReturnValue(rect(12, 400, 168, 24))
  vi.spyOn(sessions, 'getBoundingClientRect').mockReturnValue(rect(12, 650, 168, 24))
  const card = createRef<HTMLDivElement>()
  const view = render(<><div ref={card}><div className="onb-body"><button data-test="onboarding-browse-sessions">Browse Claude sessions</button><p data-onboarding-source="needs-you">When an agent asks, Needs you appears.</p></div></div><NeedsYouPointer card={card} /></>)
  vi.spyOn(card.current!, 'getBoundingClientRect').mockReturnValue(rect(500, 100, 500, 500))
  vi.spyOn(card.current!.querySelector('.onb-body')!, 'getBoundingClientRect').mockReturnValue(rect(501, 150, 498, 400))
  const browse = card.current!.querySelector('button')!, sentence = card.current!.querySelector('p')!
  vi.spyOn(browse, 'getBoundingClientRect').mockReturnValue(rect(516, 200, 468, 32))
  vi.spyOn(sentence, 'getBoundingClientRect').mockReturnValue(rect(516, 480, 468, 40))
  return { ...view, browse, sentence, needs, sessions }
}
it('links the real sessions entry from Browse and Needs you from its own sentence', async () => {
  const { container, browse, sentence, needs } = rig()
  const path = (name: string) => container.querySelector(`path[data-pointer="${name}"]`)?.getAttribute('d')
  await waitFor(() => expect(path('sessions')).toMatch(/^M 988 216 /))
  expect(path('sessions')).toMatch(/188 662$/)
  expect(path('needs-you')).toMatch(/^M 512 500 /)
  expect(path('needs-you')).toMatch(/188 412$/)
  // Both origins track their own content, independently of the unchanged card.
  vi.mocked(browse.getBoundingClientRect).mockReturnValue(rect(516, 230, 468, 32))
  vi.mocked(sentence.getBoundingClientRect).mockReturnValue(rect(516, 450, 468, 40))
  vi.mocked(needs.getBoundingClientRect).mockReturnValue(rect(12, 380, 168, 24))
  window.dispatchEvent(new Event('resize'))
  await waitFor(() => expect(path('sessions')).toMatch(/^M 988 246 /))
  expect(path('needs-you')).toMatch(/^M 512 470 /)
  expect(path('needs-you')).toMatch(/188 392$/)
})
it('routes sessions around the right and bottom edges, outside the Needs-you corridor', async () => {
  const { container } = rig()
  await waitFor(() => expect(container.querySelector('path[data-pointer="sessions"]')).toBeTruthy())
  const sessions = container.querySelector('path[data-pointer="sessions"]')!.getAttribute('d')!
  expect(sessions).toBe('M 988 216 L 1008 216 L 1008 612 L 212 612 L 212 662 L 188 662')
  expect(container.querySelector('path[data-pointer="needs-you"]')!.getAttribute('d')).toBe('M 512 500 L 492 500 C 444 500, 236 412, 188 412')
})
it('hides a missing target and a source clipped by the scrolling body', async () => {
  const { container, sessions, sentence } = rig()
  await waitFor(() => expect(container.querySelector('path[data-pointer="sessions"]')).toBeTruthy())
  sessions.remove()
  vi.mocked(sentence.getBoundingClientRect).mockReturnValue(rect(516, 550, 468, 40))
  window.dispatchEvent(new Event('resize'))
  await waitFor(() => expect(container.querySelector('svg')).toBeNull())
})

it('hides the sessions route if the Needs-you destination moves into its bottom corridor', async () => {
  const { container, needs } = rig()
  await waitFor(() => expect(container.querySelector('path[data-pointer="sessions"]')).toBeTruthy())
  vi.mocked(needs.getBoundingClientRect).mockReturnValue(rect(12, 610, 168, 24))
  window.dispatchEvent(new Event('resize'))
  await waitFor(() => expect(container.querySelector('path[data-pointer="sessions"]')).toBeNull())
  expect(container.querySelector('path[data-pointer="needs-you"]')).toBeTruthy()
})
