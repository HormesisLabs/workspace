import { describe, expect, it, vi } from 'vitest'

vi.mock('./tab-store', () => ({ tabStore: {} }))
vi.mock('./pty-manager', () => ({ ptyManager: {} }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({}) }))
vi.mock('./claude-discovery', () => ({ findClaudeConversationsByTitle: vi.fn(), shellAgentObservations: vi.fn() }))

import { lastAgentTitle, resumeCandidates, resumeInPane, type LeadResumeDeps } from './lead-resume-host'
import type { TitledConversation } from './claude-discovery'

/** 211c: the host behind Home's "Resume…" on a Lead shell pane. The human sees every candidate and clicks one; the
 *  host never picks, and never trusts the click without re-deriving the candidates. */
const PROMPT = 'alexmorgan@Morgans-MBP:~/Work/HormesisLabs'
const conv = (n: number, title = 'Finish LogRaven landing page and buy flow', at = n): TitledConversation =>
  ({ sessionId: `conv-${n}`, title, titles: [title], lastActivityAt: at, firstLine: `first ${n}`, root: '/acct/projects' })
function deps(over: Partial<LeadResumeDeps> = {}, leaf: Record<string, unknown> = {}) {
  const shell = { id: 'pane-lead', kind: 'leaf', sessionId: 'pty-shell', paneKind: 'shell', cwd: '/Work/HormesisLabs', title: '✳ Finish LogRaven landing page and buy flow', ...leaf }
  const d: LeadResumeDeps = {
    findPane: (paneId) => (paneId === 'pane-lead' ? { tabId: 'tab-lead', leaf: shell as never } : undefined),
    tab: () => ({ id: 'tab-lead', cwd: '/Work/HormesisLabs', title: '✳ Finish LogRaven landing page and buy f' }),
    find: vi.fn(async () => [conv(2), conv(1)]),
    heldConversations: () => new Set(['held-elsewhere']),
    shellIdle: vi.fn(async () => true),
    profileFor: () => ({ id: 'acct_labs' }),
    resume: vi.fn(() => ({ ok: true as const, sessionId: 'pty-claude' })),
    ...over,
  }
  return d
}

describe('lead resume host (211c)', () => {
  it('the title searched is the one the tab showed while its agent ran, never the shell prompt', () => {
    expect(lastAgentTitle({ title: '✳ Finish LogRaven' }, 'x')).toBe('✳ Finish LogRaven')
    expect(lastAgentTitle({ title: PROMPT }, '✳ Finish LogRaven landing page and buy f')).toBe('✳ Finish LogRaven landing page and buy f')
    expect(lastAgentTitle({ title: PROMPT }, '~/Work/HormesisLabs')).toBeNull()
  })

  it('AMBIGUOUS: lists every candidate (title, last activity, first line) and resumes nothing by itself', async () => {
    const d = deps()
    const r = await resumeCandidates('pane-lead', d)
    expect(r).toEqual({ ok: true, shownTitle: '✳ Finish LogRaven landing page and buy flow', candidates: [
      { sessionId: 'conv-2', title: 'Finish LogRaven landing page and buy flow', lastActivityAt: 2, firstLine: 'first 2' },
      { sessionId: 'conv-1', title: 'Finish LogRaven landing page and buy flow', lastActivityAt: 1, firstLine: 'first 1' }] })
    expect(d.find).toHaveBeenCalledWith({ cwd: '/Work/HormesisLabs', shownTitle: '✳ Finish LogRaven landing page and buy flow', exclude: new Set(['held-elsewhere']) })
    expect(d.resume).not.toHaveBeenCalled()
    expect(d.shellIdle).not.toHaveBeenCalled()
  })

  it('the human\'s pick is resumed in that pane, on the account that holds it', async () => {
    const d = deps()
    expect(await resumeInPane('pane-lead', 'conv-1', d)).toEqual({ ok: true, sessionId: 'pty-claude' })
    expect(d.resume).toHaveBeenCalledWith('tab-lead', 'pane-lead', { sessionId: 'conv-1', title: 'Finish LogRaven landing page and buy flow', accountProfileId: 'acct_labs' })
  })

  it('refuses, changing nothing: an id that is not a candidate, a busy or unreadable terminal, a pane that is not a shell', async () => {
    const d = deps()
    expect(await resumeInPane('pane-lead', 'conv-from-another-project', d)).toMatchObject({ ok: false })
    expect(await resumeInPane('pane-lead', 'conv-1', deps({ shellIdle: async () => false }))).toEqual({ ok: false, error: 'something is running in that terminal; finish it first' })
    expect(await resumeInPane('pane-lead', 'conv-1', deps({ shellIdle: async () => null }))).toMatchObject({ ok: false })
    expect(await resumeInPane('pane-lead', 'conv-1', deps({}, { paneKind: 'claude' }))).toMatchObject({ ok: false, error: 'the pane is not a shell' })
    expect(await resumeCandidates('pane-lead', deps({}, { title: PROMPT }))).toMatchObject({ ok: true }) // the tab's title still names it
    expect(d.resume).not.toHaveBeenCalled()
  })
})
