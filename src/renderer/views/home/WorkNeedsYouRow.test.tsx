import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { notificationCenter } from '../../stores/notificationCenter'
import { useDomainStore } from '../../stores/domainStore'
import { WorkNeedsYouRow } from './WorkNeedsYouRow'
import { OPEN_DECISIONS_EVENT, OPEN_JUDGE_EVENT } from '../../components/judge/JudgeHost'
import type { WorkRow } from '../home-work-model'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); notificationCenter.resolve('n1-hr-icons') })

it('shows how long a Codex folder-trust prompt has been waiting', () => {
  const now = Date.now()
  const row: WorkRow = {
    id: 'prompt:trust', source: 'prompt', task: 'Codex asks to trust this project',
    group: 'Needs you', state: 'Needs you', glyph: 'needs-you', at: now - 24 * 60 * 60_000,
  }
  render(<WorkNeedsYouRow row={row} now={now} selected={false} onSelect={vi.fn()} onOpen={vi.fn()} />)
  expect(screen.getByText('24 h')).toBeTruthy()
})

it('renders a judge Needs-you row in the item shape and decides through the judge path', async () => {
  const decide = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('workspace', { ...(window as unknown as { workspace?: object }).workspace, judge: { decide } })
  useDomainStore.setState({ domains: [{ id: 'bb', name: 'BirdBite', isActive: true }] } as never)
  act(() => { notificationCenter.record({ id: 'n1-hr-icons', createdAt: 1, severity: 'warn', title: 't', pending: true, judge: { cardId: 'c1', version: 1, thumbnail: '/ud/judge/c1/a.png', choices: ['Approve', 'Reject'] } } as never) })
  const row: WorkRow = { id: 'prompt:j', source: 'prompt', task: 'Approve the new export menu?', group: 'Needs you', state: 'Needs your decision', glyph: 'needs-you', owner: { paneId: 'ada', sessionId: 'a', title: 'Ada', projectId: 'bb' }, projectId: 'bb', judgeCardId: 'c1', at: Date.now() - 120_000 }
  const onSelect = vi.fn(), onOpen = vi.fn(), opened: string[] = []
  for (const ev of [OPEN_JUDGE_EVENT, OPEN_DECISIONS_EVENT]) window.addEventListener(ev, e => opened.push((e as CustomEvent<{ cardId?: string; scope?: { cardId?: string } }>).detail.cardId ?? (e as CustomEvent<{ scope?: { cardId?: string } }>).detail.scope?.cardId ?? ''))
  render(<WorkNeedsYouRow row={row} now={Date.now()} selected={false} onSelect={onSelect} onOpen={onOpen} />)
  const article = screen.getByRole('article', { name: 'Ada needs a decision: Approve the new export menu?' })
  expect(article).toHaveTextContent('BirdBite')
  expect(article).toHaveTextContent('2 min')
  expect(article.querySelector('img')).toHaveAttribute('src', 'hw-file://local/ud/judge/c1/a.png')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Approve' })) })
  expect(decide).toHaveBeenCalledWith({ id: 'c1', choice: 'approve', comment: undefined })
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  expect(opened).toEqual(['c1'])
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('BirdBite'))
  expect(onSelect).toHaveBeenCalledWith(row)
})

it('343 (founder, 6 Oct): the row answers in text alone through the same judge path ("answered in text", never an approval)', async () => {
  const decide = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('workspace', { ...(window as unknown as { workspace?: object }).workspace, judge: { decide } })
  act(() => { notificationCenter.record({ id: 'n2-343', createdAt: 1, severity: 'warn', title: 't', pending: true, judge: { cardId: 'c2', version: 1, choices: ['Ship this week', 'Wait for index'] } } as never) })
  const row: WorkRow = { id: 'prompt:k', source: 'prompt', task: 'Ship the Gallery page?', group: 'Needs you', state: 'Needs your decision', glyph: 'needs-you', owner: { paneId: 'ada', sessionId: 'a', title: 'Ada', projectId: 'bb' }, projectId: 'bb', judgeCardId: 'c2', at: Date.now() - 60_000 }
  render(<WorkNeedsYouRow row={row} now={Date.now()} selected={false} onSelect={vi.fn()} onOpen={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
  const box = screen.getByRole('textbox', { name: /^Answer / })
  fireEvent.change(box, { target: { value: 'neither: wait for the hub page' } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
  expect(decide).toHaveBeenCalledWith({ id: 'c2', choice: 'answer', comment: 'neither: wait for the hub page' })
})
