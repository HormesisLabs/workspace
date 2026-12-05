import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { notificationCenter } from '../../stores/notificationCenter'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { presentAgentNotice } from '../../../shared/agent-notice-presentation'

/**
 * 201 (founder, 52.png: "these don't seem correct"): the bar's notice reads
 * [project] · [provider mark] the agent needs approval · `command` · 23s — the project once, the agent once, the
 * command in mono, cut from the END with the whole command on hover.
 */
const LOOP = 'for uid in 914 913 909 906 903; do bash scripts/probe-one-user-at-a-time.sh --uid $uid --verbose; done'

beforeEach(() => {
  notificationCenter.reset()
  __resetAgentPaneStates()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => []) }
})

function recordApproval(provider = 'claude') {
  const shaped = presentAgentNotice({ notice: { kind: 'permission', paneId: 'p-zoe' }, title: 'Claude needs approval', detail: LOOP,
    agent: { name: 'Zoe D. — Agent', role: 'Agent', provider }, project: 'BirdBite' })!
  act(() => {
    notificationCenter.record({ id: 'n-zoe', severity: 'warn', title: shaped.title, attentionKey: 'k-zoe', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' }, agentNotice: { kind: 'permission', paneId: 'p-zoe' }, detail: shaped.detail, presentation: shaped.presentation,
      createdAt: Date.now() - 23_000, pending: true, source: { tabId: 'tab-zoe', domainId: 'd1', domainName: 'BirdBite' } } as never)
  })
}

describe('StatusBar notice (201, under the 275 rule)', () => {
  // 275 (founder, 1 Oct): a request (approval, answer, attention) is a needs-you item and never reaches the bar as text —
  // not the project, not the agent, not the command. 201's [project] · [mark] who · `command` line no longer applies to it.
  it('a permission request is counted on the needs-you chip; no project, agent, role or command on the bar', () => {
    recordApproval('codex')
    render(<StatusBar />)
    expect(screen.queryByTestId('statusbar-notice')).toBeNull()
    expect(screen.queryByTestId('statusbar-notice-command')).toBeNull()
    const bar = screen.getByLabelText('Workspace status')
    expect(bar.textContent).not.toMatch(/BirdBite|Zoe|needs approval|Agent|for uid/)
    expect(bar.querySelector('[data-provider-mark="codex"]')).toBeNull()
    expect(screen.getByRole('button', { name: '1 need you — open Needs you' })).toBeTruthy()
  })

  it('a notice without a presentation keeps its plain title', () => {
    act(() => { notificationCenter.record({ id: 'n1', severity: 'info', title: 'Build finished', createdAt: Date.now(), pending: false } as never) })
    render(<StatusBar />)
    expect(screen.getByTestId('statusbar-notice').textContent).toMatch(/^Build finished/)
    expect(screen.queryByTestId('statusbar-notice-command')).toBeNull()
  })
})
