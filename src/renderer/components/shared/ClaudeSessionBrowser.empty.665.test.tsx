import { configure, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClaudeSessionBrowser } from './ClaudeSessionBrowser'
import { startNewAgent } from '../../lib/start-new-agent'

configure({ testIdAttribute: 'data-test' })
afterEach(() => { vi.restoreAllMocks() })

// 665 (first-run walk 664, snag 1): a newcomer's session list is empty. It said "No agent sessions found on this machine."
// above "↵ resume here · esc close": nothing to resume and no way on. It now says "No sessions yet." and offers a new agent.

type Session = { sessionId: string; cwd: string; createdAt: string; lastActiveAt: string; preview: string; messageCount: number; filePath: string; agent: string }
function stub(sessions: Session[]) {
  Object.assign(window.workspace, {
    listClaudeSessions: vi.fn(async () => sessions),
    listActiveClaudeProcesses: vi.fn(async () => []),
    agents: { active: vi.fn(async () => []) },
  })
}
const one: Session = { sessionId: 's1', cwd: '/w/harbour', createdAt: new Date().toISOString(), lastActiveAt: new Date().toISOString(), preview: 'hi', messageCount: 1, filePath: '/f', agent: 'claude' }
const mount = (onStartNew?: () => void) => {
  const onResume = vi.fn()
  render(<ClaudeSessionBrowser domains={[]} onResume={onResume} onMigrate={vi.fn()} onAdopt={vi.fn()} onClose={vi.fn()} onStartNew={onStartNew} />)
  return { onResume }
}

describe('665: the session browser with no sessions', () => {
  beforeEach(() => localStorage.clear())

  it('says "No sessions yet." and its button starts a new agent', async () => {
    stub([])
    const onStartNew = vi.fn()
    mount(onStartNew)
    expect((await screen.findByTestId('session-browser-empty')).textContent).toContain('No sessions yet.')
    expect(screen.queryByText(/No agent sessions found/)).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Start a new agent' }))
    expect(onStartNew).toHaveBeenCalledTimes(1)
  })

  it('Enter in the search box takes that action, and the footer says so', async () => {
    stub([])
    const onStartNew = vi.fn()
    const { onResume } = mount(onStartNew)
    await screen.findByTestId('session-browser-start-new')
    expect(screen.getByText('start a new agent')).toBeTruthy()
    expect(screen.queryByText('resume here')).toBeNull()
    await userEvent.setup().keyboard('{Enter}')
    expect(onStartNew).toHaveBeenCalledTimes(1)
    expect(onResume).not.toHaveBeenCalled()
  })

  it('a search that matches nothing offers no new agent: the list is not empty, the search is', async () => {
    stub([one])
    const onStartNew = vi.fn()
    mount(onStartNew)
    await screen.findByText('harbour')
    const user = userEvent.setup()
    await user.keyboard('zzzzqqqq')
    expect((await screen.findByTestId('session-browser-empty')).textContent).toBe('No matching sessions.')
    expect(screen.queryByTestId('session-browser-start-new')).toBeNull()
    await user.keyboard('{Enter}')
    expect(onStartNew).not.toHaveBeenCalled()
  })

  it('with sessions, Enter still resumes and nothing offers a new agent', async () => {
    stub([one])
    const onStartNew = vi.fn()
    const { onResume } = mount(onStartNew)
    await screen.findByText('harbour')
    expect(screen.queryByTestId('session-browser-start-new')).toBeNull()
    expect(screen.getByText('resume here')).toBeTruthy()
    await userEvent.setup().keyboard('{Enter}')
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onStartNew).not.toHaveBeenCalled()
  })

  it('a host that offers no new agent shows the line alone', async () => {
    stub([])
    mount()
    expect((await screen.findByTestId('session-browser-empty')).textContent).toBe('No sessions yet.')
    expect(screen.queryByTestId('session-browser-start-new')).toBeNull()
  })
})

// 665 r2 (review r1, required 2): a scan that failed was shown as "No sessions yet." and Enter started an agent nobody
// asked for. A failed scan is not an empty list: it says so, offers the scan again and starts nothing.
describe('665: the session browser when the scan failed', () => {
  beforeEach(() => localStorage.clear())
  const failOnce = () => {
    stub([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(window.workspace.listClaudeSessions).mockRejectedValueOnce(new Error('scan unavailable'))
  }

  it('says the sessions could not be read and offers no new agent, by button or by Enter', async () => {
    failOnce()
    const onStartNew = vi.fn()
    const { onResume } = mount(onStartNew)
    const empty = await screen.findByTestId('session-browser-empty')
    expect(empty.textContent).toContain("Couldn't read the sessions on this computer.")
    expect(empty).toHaveAttribute('role', 'alert')
    expect(screen.queryByText('No sessions yet.')).toBeNull()
    expect(screen.queryByTestId('session-browser-start-new')).toBeNull()
    expect(screen.queryByText('start a new agent')).toBeNull()
    await userEvent.setup().keyboard('{Enter}')
    expect(onStartNew).not.toHaveBeenCalled()
    expect(onResume).not.toHaveBeenCalled()
  })

  it('"Try again" scans again; a scan that then finds nothing is the real empty list', async () => {
    failOnce()
    const onStartNew = vi.fn()
    mount(onStartNew)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(window.workspace.listClaudeSessions).toHaveBeenCalledTimes(2)
    expect((await screen.findByTestId('session-browser-start-new')).textContent).toBe('Start a new agent')
    expect(screen.getByTestId('session-browser-empty').textContent).toContain('No sessions yet.')
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await user.keyboard('{Enter}')
    expect(onStartNew).toHaveBeenCalledTimes(1)
  })

  it('"Try again" that finds sessions shows them', async () => {
    failOnce()
    vi.mocked(window.workspace.listClaudeSessions).mockResolvedValueOnce([one] as never)
    mount(vi.fn())
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('harbour')).toBeTruthy()
    expect(screen.queryByTestId('session-browser-empty')).toBeNull()
  })
})

describe('665: what "Start a new agent" starts', () => {
  const adapters = (claude: boolean, codex: boolean) => ({ listAgentAdapters: async () => [{ name: 'claude', available: claude }, { name: 'codex', available: codex }] })
  const acts = () => ({ spawn: vi.fn(), addProject: vi.fn() })

  it('Claude in the project, docked beside the map while Home is open', async () => {
    const act = acts()
    expect(await startNewAgent({ domainId: 'd1', homeOpen: true }, adapters(true, true), act)).toBe('spawned')
    expect(act.spawn).toHaveBeenCalledWith({ domainId: 'd1', paneKind: 'claude', dock: true })
  })

  it('Codex when it is the only agent found; no dock away from Home', async () => {
    const act = acts()
    await startNewAgent({ domainId: 'd1', homeOpen: false }, adapters(false, true), act)
    expect(act.spawn).toHaveBeenCalledWith({ domainId: 'd1', paneKind: 'codex' })
  })

  it('Claude when neither is found or the check fails: the pane says what is missing', async () => {
    const a = acts(), b = acts()
    await startNewAgent({ domainId: 'd1', homeOpen: false }, adapters(false, false), a)
    await startNewAgent({ domainId: 'd1', homeOpen: false }, { listAgentAdapters: async () => { throw new Error('ipc') } }, b)
    expect(a.spawn).toHaveBeenCalledWith({ domainId: 'd1', paneKind: 'claude' })
    expect(b.spawn).toHaveBeenCalledWith({ domainId: 'd1', paneKind: 'claude' })
  })

  it('with no project it opens Add project and starts nothing', async () => {
    const act = acts()
    expect(await startNewAgent({ domainId: null, homeOpen: true }, adapters(true, true), act)).toBe('add-project')
    expect(act.addProject).toHaveBeenCalledTimes(1)
    expect(act.spawn).not.toHaveBeenCalled()
  })
})
