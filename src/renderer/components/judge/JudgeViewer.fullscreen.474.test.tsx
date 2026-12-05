import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import type { JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'

const card = (id = '474'): JudgeCard => ({
  id, key: id, version: 1, supersedes: null, supersededBy: null,
  title: 'Layouts', question: 'Which layout?', artifacts: ['One', 'Two'].map((label, i) => ({ kind: 'image', label, source: `/r/${i}.png`, snapshot: `/r/${i}.png` })),
  choices: { approve: false, reject: false, pick: ['One', 'Two'], defaultPick: 'Two', pickInfo: { One: { artifact: 0, note: 'First layout' }, Two: { artifact: 1, note: 'Second layout' } } },
  commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date().toISOString(),
  provenance: { paneId: null, sessionId: null, tabId: null, agentName: null, provider: null, group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: null, git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [],
})
const decide = vi.fn(async () => ({ ok: true }))
beforeEach(() => { decide.mockClear(); Object.assign(window, { workspace: { judge: { decide, viewed: vi.fn() } } }) })
const props = { now: Date.now(), onClose: vi.fn(), onOpenCard: vi.fn() }
const full = () => screen.getByRole('dialog', { name: 'Compare full screen' })

it('opens recommended option full window; arrows and numbers stage without deciding; Enter picks the staged option', async () => {
  render(<JudgeViewer card={card()} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  expect(full().parentElement).toBe(document.body)
  expect(within(full()).getByRole('tab', { name: /Two/ })).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(full(), { key: 'ArrowLeft' })
  expect(within(full()).getByRole('tab', { name: /One/ })).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(full(), { key: '2' })
  expect(within(full()).getByRole('tab', { name: /Two/ })).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(within(full()).getByRole('tab', { name: /One/ }))
  expect(decide).not.toHaveBeenCalled()
  await act(async () => fireEvent.keyDown(full(), { key: 'Enter' }))
  expect(decide).toHaveBeenCalledWith(expect.objectContaining({ choice: 'pick', pick: 'One' }))
  expect(screen.getByRole('status')).toHaveTextContent('Picked One')
})

it('Esc closes only full screen, restores focus, and another card starts at its recommendation', () => {
  const v = render(<JudgeViewer card={card()} {...props} />)
  const opener = screen.getByRole('button', { name: 'Compare full screen' })
  opener.focus(); fireEvent.click(opener)
  fireEvent.keyDown(full(), { key: 'ArrowLeft' })
  fireEvent.keyDown(full(), { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: 'Compare full screen' })).toBeNull()
  expect(opener).toHaveFocus()
  v.rerender(<JudgeViewer card={card('next')} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  expect(within(full()).getByRole('tab', { name: /Two/ })).toHaveAttribute('aria-selected', 'true')
})

it('approve cards switch their images, and disabled picks cannot be submitted with Enter', () => {
  const c = card(); c.choices.disabled = { Two: 'Unavailable' }
  const v = render(<JudgeViewer card={c} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  fireEvent.keyDown(full(), { key: 'Enter' })
  expect(decide).not.toHaveBeenCalled()
  fireEvent.keyDown(full(), { key: 'Escape' })
  v.rerender(<JudgeViewer card={{ ...card('approve'), choices: { approve: true, reject: true, pick: [] } }} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  fireEvent.keyDown(full(), { key: 'ArrowRight' })
  expect(within(full()).getByRole('tab', { name: /Two/ })).toHaveAttribute('aria-selected', 'true')
})

it('uses one scale and origin for differently-sized images, including a narrow window, without upscaling', () => {
  const w = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320)
  const h = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  try {
    render(<JudgeViewer card={card()} {...props} />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
    const images = [...full().querySelectorAll('img')]
    images.forEach((img, i) => {
      Object.defineProperty(img, 'naturalWidth', { value: i ? 1280 : 640 })
      Object.defineProperty(img, 'naturalHeight', { value: i ? 800 : 400 })
      fireEvent.load(img)
    })
    expect(images.map(img => [img.style.width, img.style.height])).toEqual([['160px', '100px'], ['320px', '200px']])
    const canvas = full().querySelector('.jd-fullscreen-canvas') as HTMLElement
    const geometry = canvas.getAttribute('style')
    fireEvent.keyDown(full(), { key: 'ArrowLeft' })
    expect(canvas.getAttribute('style')).toBe(geometry)
    expect(images[0]).toHaveAttribute('data-active', 'true')
    fireEvent.doubleClick(images[0])
    expect(screen.queryByRole('dialog', { name: 'Compare full screen' })).toBeNull()
  } finally { w.mockRestore(); h.mockRestore() }
})

it('pair choices switch sides while keeping the slider and staged pick', async () => {
  const c = card()
  c.artifacts = [{ kind: 'pair', before: { source: '/a.png', snapshot: '/a.png' }, after: { source: '/b.png', snapshot: '/b.png' }, beforeChoice: 'One', afterChoice: 'Two' }]
  c.choices.pickInfo = undefined
  render(<JudgeViewer card={c} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  expect(within(full()).getByRole('slider')).toBeInTheDocument()
  fireEvent.keyDown(full(), { key: 'ArrowLeft' })
  expect(within(full()).getByRole('tab', { name: /One/ })).toHaveAttribute('aria-selected', 'true')
  await act(async () => fireEvent.keyDown(full(), { key: 'Enter' }))
  expect(decide).toHaveBeenCalledWith(expect.objectContaining({ pick: 'One' }))
})

it('traps Tab in the full-screen stage and displays decision failures there', async () => {
  decide.mockResolvedValueOnce({ ok: false, error: 'Could not save' } as never)
  render(<JudgeViewer card={card()} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  fireEvent.keyDown(full(), { key: 'Tab', shiftKey: true })
  expect(full().contains(document.activeElement)).toBe(true)
  full().focus()
  await act(async () => fireEvent.keyDown(full(), { key: 'Enter' }))
  expect(within(full()).getByRole('alert')).toHaveTextContent('Could not save')
})

it('keeps Tab inside read-only cards whose pick buttons are disabled', () => {
  render(<JudgeViewer card={{ ...card(), state: 'picked' }} {...props} />)
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'f' })
  const tab = within(full()).getByRole('tab', { name: /Two/ })
  tab.focus(); fireEvent.keyDown(tab, { key: 'Tab' })
  expect(within(full()).getByRole('button', { name: 'Close full screen' })).toHaveFocus()
})

function AnchoredHost({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(true)
  return open ? <JudgeViewer card={card()} {...props} at={{ anchor: { x: 100, y: 100, width: 40, height: 40 } }}
    onClose={() => { onClose(); setOpen(false) }} /> : null
}

it('anchored pointer selection and picking preserve the parent and send its unsent note', async () => {
  const close = vi.fn()
  render(<AnchoredHost onClose={close} />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Answer or note' }), { target: { value: 'Keep my draft note' } })
  fireEvent.click(screen.getByRole('button', { name: 'Compare full screen' }))
  await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
  expect(full().contains(document.activeElement)).toBe(true)
  const tab = within(full()).getByRole('tab', { name: /One/ })
  fireEvent.pointerDown(tab)
  expect(close, 'pointerdown must not unmount the anchored parent').not.toHaveBeenCalled()
  fireEvent.click(tab)
  expect(tab).toHaveAttribute('aria-selected', 'true')
  const pick = within(full()).getByRole('button', { name: 'One' })
  fireEvent.pointerDown(pick)
  await act(async () => fireEvent.click(pick))
  expect(close).not.toHaveBeenCalled()
  expect(decide).toHaveBeenCalledWith(expect.objectContaining({ pick: 'One', comment: 'Keep my draft note' }))
})

it('anchored Escape returns to the parent with its draft, then normal dismissal resumes', () => {
  const close = vi.fn()
  render(<AnchoredHost onClose={close} />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Answer or note' }), { target: { value: 'Keep my draft note' } })
  const opener = screen.getByRole('button', { name: 'Compare full screen' })
  opener.focus(); fireEvent.click(opener)
  fireEvent.keyDown(full(), { key: 'Escape' })
  expect(close, 'Escape must not unmount the anchored parent').not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Compare full screen' })).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Answer or note' })).toHaveValue('Keep my draft note')
  expect(opener).toHaveFocus()
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
})
