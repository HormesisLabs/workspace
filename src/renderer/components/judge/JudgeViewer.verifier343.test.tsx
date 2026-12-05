import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JudgeCard, JudgeArtifact } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'

const markdown: JudgeArtifact = { kind: 'markdown', source: '/fixture/plan.md', snapshot: '/fixture/plan.md', label: 'Plan' }
const picture: JudgeArtifact = { kind: 'image', source: '/fixture/image.png', snapshot: '/fixture/image.png', label: 'Image' }
function card(artifacts: JudgeArtifact[]): JudgeCard {
  return { id: 'verify343', key: 'verify343', version: 1, supersedes: null, supersededBy: null,
    title: 'Review', question: 'Review?', artifacts, choices: { approve: false, reject: false, pick: ['A', 'B'] },
    commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date().toISOString(),
    provenance: { paneId: 'p', sessionId: 's', tabId: 't', agentName: 'Verifier fixture', provider: 'claude', group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: null, git: null },
    state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [] }
}
beforeEach(() => {
  ;(window as unknown as { workspace: unknown }).workspace = {
    judge: { viewed: vi.fn(async () => ({ card: null })) },
    readTextFile: vi.fn(async () => ({ ok: true, text: '# Fixture\n\nReadable document.', size: 30 })),
  }
})
afterEach(cleanup)

it.each([false, true])('document pinch changes text zoom (secondary attachment=%s)', async (secondary) => {
  render(<JudgeViewer card={card(secondary ? [picture, markdown] : [markdown])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
  if (secondary) fireEvent.click(document.querySelector('.jd-details > summary')!)
  await screen.findByText('Readable document.')
  const text = document.querySelector(secondary ? '.jd-attachment .jd-zoom-text' : '.jd-inline-text .jd-zoom-text') as HTMLElement
  const before = Number(text.style.getPropertyValue('--jd-doc-zoom'))
  const event = new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'ctrlKey', { value: true })
  act(() => { text.dispatchEvent(event) })
  expect(Number(text.style.getPropertyValue('--jd-doc-zoom'))).toBeGreaterThan(before)
  expect(event.defaultPrevented).toBe(true)
})

it('document double-click returns magnified text to 100 percent', async () => {
  render(<JudgeViewer card={card([markdown])} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
  await screen.findByText('Readable document.')
  fireEvent.keyDown(screen.getByRole('dialog'), { key: '=', metaKey: true })
  const text = document.querySelector('.jd-inline-text .jd-zoom-text') as HTMLElement
  expect(Number(text.style.getPropertyValue('--jd-doc-zoom'))).toBeGreaterThan(1)
  fireEvent.doubleClick(text)
  expect(Number(text.style.getPropertyValue('--jd-doc-zoom'))).toBe(1)
})
