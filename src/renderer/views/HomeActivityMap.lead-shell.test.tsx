import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { leadShellAgents } from './home/readiness'
import type { TerminalTab } from '../stores/terminalStore'

/** 211c: the founder's HormesisLabs lead is a Lead-group tab whose pane is a bare shell (its claude is gone and the app
 *  never learned the conversation). It must head its project's Leads as "Lead · no agent running", with Open, and a
 *  Resume that shows the candidate conversations and runs one only on his click. */
const PROMPT = 'alexmorgan@Morgans-MBP:~/Work/HormesisLabs'
const leaf = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'shell', cwd: '/Work/HormesisLabs', ...over })
const tab = (id: string, group: string | undefined, tree: unknown, title = '✳ Finish LogRaven landing page and buy f'): TerminalTab =>
  ({ id, domainId: 'labs', title, cwd: '/Work/HormesisLabs', tree, activePaneId: (tree as { id: string }).id, group } as unknown as TerminalTab)

describe('a Lead whose pane is a shell (211c)', () => {
  it('is a no-agent lead row, titled by what it last showed (never the prompt); other shells and agent tabs are not', () => {
    const rows = leadShellAgents([
      tab('t-lead', 'Lead', leaf('p-lead', { title: '✳ Finish LogRaven landing page and buy flow' })),
      tab('t-prompt', 'Lead', leaf('p-prompt', { title: PROMPT }), 'LogRaven lead'),
      tab('t-plain', 'Research', leaf('p-plain')),
      tab('t-agent', 'Lead', leaf('p-agent', { paneKind: 'claude' })),
      tab('t-asleep', 'Lead', leaf('p-asleep', { archived: { at: 1, reason: 'idle' } })),
      tab('t-signin', 'Lead', leaf('p-signin', { signInFor: 'acct' })),
    ], () => 'HormesisLabs')
    expect(rows.map(r => [r.paneId, r.title, r.state, r.noAgent])).toEqual([
      ['p-lead', '✳ Finish LogRaven landing page and buy flow', 'no-agent', true],
      ['p-prompt', 'LogRaven lead', 'no-agent', true],
    ])
    // It heads its project's Leads, counted idle, and the project has a lead: no "Make lead".
    const m = homeMapModel([], rows.slice(0, 1), [])
    expect(m.nodes.find(n => n.id === 'p-lead')).toMatchObject({ projectKey: 'labs', leadership: true, work: 'idle' })
    expect(m.groups.find(g => g.kind === 'project' && g.key === 'labs')?.makeLead).toBeUndefined()
  })
})

describe('the card and the Resume picker (211c)', () => {
  const lead: HomeAgent = { paneId: 'p-lead', sessionId: 'pty-p-lead', tabId: 't-lead', title: '✳ Finish LogRaven landing page and buy flow', displayName: '✳ Finish LogRaven landing page and buy flow',
    projectId: 'labs', projectName: 'HormesisLabs', group: 'Lead', state: 'no-agent', noAgent: true }
  const now = Date.now() // the picker reads the real clock
  const resumeCandidates = vi.fn()
  const resumeInPane = vi.fn(async () => ({ ok: true, sessionId: 'pty-claude' }))
  const onAgent = vi.fn()
  const props = { runs: [], receipts: [], query: '', onAgent, onRun: vi.fn(), onInspect: vi.fn(), now }
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), agents: { ...((w.workspace?.agents as object) ?? {}), resumeCandidates, resumeInPane } }
    resumeCandidates.mockReset(); resumeInPane.mockClear(); onAgent.mockClear()
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const card = () => [...document.querySelectorAll('[data-home-agent]')].find(el => el.hasAttribute('data-no-agent')) as HTMLElement

  it('reads "Lead · no agent running"; Open opens its terminal', () => {
    render(<HomeActivityMap {...props} agents={[lead]} />)
    expect(card()).toBeTruthy()
    expect(card().textContent).toContain('Lead · no agent running')
    fireEvent.click(within(card()).getByRole('button', { name: /^Open .*terminal$/ }))
    expect(onAgent).toHaveBeenCalledWith(expect.objectContaining({ paneId: 'p-lead' }))
    expect(resumeCandidates).not.toHaveBeenCalled()
  })

  it('AMBIGUOUS: Resume… lists every candidate (title, last activity, first line) and resumes only the one clicked', async () => {
    resumeCandidates.mockResolvedValue({ ok: true, shownTitle: '✳ Finish LogRaven landing page and buy flow', candidates: [
      { sessionId: 'conv-new', title: 'Ship LogRaven', lastActivityAt: now - 3 * 3_600_000, firstLine: 'Finish the LogRaven landing page' },
      { sessionId: 'conv-old', title: 'Finish LogRaven landing page and buy flow', lastActivityAt: now - 3 * 86_400_000, firstLine: 'older attempt' }] })
    render(<HomeActivityMap {...props} agents={[lead]} />)
    fireEvent.click(within(card()).getByRole('button', { name: /^Resume .*conversation/ }))
    const dialog = await screen.findByRole('dialog', { name: /Resume a conversation/ })
    await waitFor(() => expect(within(dialog).getAllByRole('button', { name: /^Resume “/ })).toHaveLength(2))
    expect(resumeCandidates).toHaveBeenCalledWith('p-lead')
    expect(dialog.textContent).toContain('2 conversations in this project were titled')
    expect(dialog.textContent).toContain('Last active 3 h ago')
    expect(dialog.textContent).toContain('“older attempt”')
    expect(resumeInPane).not.toHaveBeenCalled() // nothing is picked for him
    fireEvent.click(within(dialog).getByRole('button', { name: /^Resume “Finish LogRaven landing page and buy flow”/ }))
    await waitFor(() => expect(resumeInPane).toHaveBeenCalledWith('p-lead', 'conv-old'))
    expect(resumeInPane).toHaveBeenCalledTimes(1)
  })

  it('no candidate: says so, and offers nothing to run', async () => {
    resumeCandidates.mockResolvedValue({ ok: true, shownTitle: '✳ Finish LogRaven landing page and buy flow', candidates: [] })
    render(<HomeActivityMap {...props} agents={[lead]} />)
    fireEvent.click(within(card()).getByRole('button', { name: /^Resume .*conversation/ }))
    const dialog = await screen.findByRole('dialog', { name: /Resume a conversation/ })
    await waitFor(() => expect(dialog.textContent).toContain('No conversation in this project was titled'))
    expect(within(dialog).queryAllByRole('button', { name: /^Resume “/ })).toHaveLength(0)
  })
})
