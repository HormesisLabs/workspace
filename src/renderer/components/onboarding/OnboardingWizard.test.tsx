import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingWizard } from './OnboardingWizard'
import { AGENT_CLIS } from '../../../shared/agent-cli'
import { BUG_REPORT_ADDRESS } from '../../../shared/bug-report'

configure({ testIdAttribute: 'data-test' })

// First run (launch track 3): a stranger's path through the wizard, measured on
// a clean profile in tmp/launch/first-run/FINDINGS.md — no CLI → install link
// (never an install), the consent screen before any config write, a first
// project (here the sample), and the first agent.

function stub(opts: { claude: boolean; codex?: boolean; antigravity?: boolean; secondary?: boolean }) {
  const calls = {
    openExternalUrl: vi.fn(async () => undefined),
    allow: vi.fn(async () => ({ ok: true })),
    decline: vi.fn(async () => ({ ok: true })),
    createDomain: vi.fn(async (d: { name: string; projectPath: string }) => ({ id: 'd1', name: d.name, projectPath: d.projectPath })),
    sampleProject: vi.fn(async () => ({ path: '/ud/sample-project/harbour-tides', name: 'Sample: Harbour Tides' })),
  }
  let answer: 'unasked' | 'allowed' | 'declined' = 'unasked'
  calls.decline.mockImplementation(async () => { answer = 'declined'; return { ok: true } })
  Object.assign(window.workspace, {
    listAgentAdapters: vi.fn(async () => [
      { name: 'claude', displayName: 'Claude', available: opts.claude, binaryPath: opts.claude ? '/usr/local/bin/claude' : null },
      { name: 'codex', displayName: 'Codex', available: !!opts.codex, binaryPath: opts.codex ? '/usr/local/bin/codex' : null },
      { name: 'antigravity', displayName: 'Antigravity', available: !!opts.antigravity, binaryPath: opts.antigravity ? '/usr/bin/agy' : null },
    ]),
    openExternalUrl: calls.openExternalUrl,
    createDomain: calls.createDomain,
    openDirectoryDialog: vi.fn(async () => null),
    settings: {
      getGlobalConfigConsent: vi.fn(async () => ({
        answer, at: null, secondary: !!opts.secondary, codexPresent: false,
        changes: [
          { path: '/home/u/.claude.json', change: 'Adds one MCP server' },
          { path: '/home/u/.claude/settings.json', change: 'Adds hooks' },
          { path: '/home/u/.claude/skills/hormesis-workspace/SKILL.md', change: 'Adds a skill' },
        ],
      })),
      allowGlobalConfig: calls.allow,
      declineGlobalConfig: calls.decline,
      removeGlobalConfig: vi.fn(async () => ({ ok: true })),
      sampleProject: calls.sampleProject,
    },
  })
  return calls
}

describe('OnboardingWizard: a stranger’s first run', () => {
  beforeEach(() => localStorage.clear())

  it('offers a feedback draft without making any automatic request', () => {
    const calls = stub({ claude: false })
    render(<OnboardingWizard onDone={() => {}} />)
    expect(calls.openExternalUrl).not.toHaveBeenCalled()
    const link = screen.getByRole('link', { name: 'Tell us what happened' })
    expect(link.getAttribute('href')?.startsWith(`mailto:${BUG_REPORT_ADDRESS}?`)).toBe(true)
    expect(link).toHaveAttribute('target', '_blank')
    expect(calls.openExternalUrl).not.toHaveBeenCalled()
  })

  it('no Claude on the computer: links to the install page and never installs', async () => {
    const user = userEvent.setup()
    const calls = stub({ claude: false })
    render(<OnboardingWizard onDone={() => {}} />)
    expect(screen.getByText(/Each card on the map is an agent/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(screen.getAllByText('Not found on this computer')).toHaveLength(3))
    await user.click(screen.getByRole('button', { name: 'Install Claude Code' }))
    expect(calls.openExternalUrl).toHaveBeenCalledWith(AGENT_CLIS.claude.installUrl)
    expect(screen.getByRole('button', { name: 'Continue without an agent' })).toBeTruthy()
  })

  it('asks before changing the CLI config, lists every file, and "Not now" writes nothing', async () => {
    const user = userEvent.setup()
    const calls = stub({ claude: true })
    render(<OnboardingWizard onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    const list = await screen.findByTestId('global-config-changes')
    expect(list.querySelectorAll('li')).toHaveLength(3)
    await user.click(screen.getByTestId('global-config-decline'))
    expect(calls.decline).toHaveBeenCalledTimes(1)
    expect(calls.allow).not.toHaveBeenCalled()
    expect(await screen.findByText('Add your first project')).toBeTruthy()
  })

  it('explains the connection limits before Allow can change settings', async () => {
    const user = userEvent.setup()
    const calls = stub({ claude: true })
    render(<OnboardingWizard onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    expect(await screen.findByRole('heading', { name: "What connecting doesn't do" })).toBeTruthy()
    expect(screen.getByText(/Connecting does not install Claude Code or Codex/)).toBeTruthy()
    expect(screen.getByText(/This setup does not upload your code or chats/)).toBeTruthy()
    expect(calls.allow).not.toHaveBeenCalled()
  })

  it('the sample project, then "Start Claude" hands back the project and the agent', async () => {
    const user = userEvent.setup()
    const calls = stub({ claude: true })
    const onDone = vi.fn()
    render(<OnboardingWizard onDone={onDone} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await user.click(await screen.findByTestId('global-config-allow'))
    await user.click(await screen.findByTestId('onboarding-sample'))
    expect(calls.createDomain).toHaveBeenCalledWith({ name: 'Sample: Harbour Tides', projectPath: '/ud/sample-project/harbour-tides' })
    expect((await screen.findAllByText(/Needs you/)).length).toBeGreaterThan(0)
    expect(screen.getByTestId('onboarding-wizard')).toHaveAttribute('data-stage', 'start')
    await user.click(screen.getByTestId('onboarding-start-claude'))
    expect(onDone).toHaveBeenCalledWith({ domainId: 'd1', start: 'claude' })
    expect(localStorage.getItem('workspace.onboarded.v2')).toBe('true')
  })

  it.each([['Browse Claude sessions', 'sessions'], ['See running agents', 'agents']] as const)('opens %s without starting a new agent', async (label, browse) => {
    const user = userEvent.setup()
    stub({ claude: true })
    const onDone = vi.fn()
    render(<OnboardingWizard onDone={onDone} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await user.click(await screen.findByTestId('global-config-decline'))
    await user.click(await screen.findByTestId('onboarding-sample'))
    await user.click(await screen.findByRole('button', { name: label }))
    expect(onDone).toHaveBeenCalledWith({ domainId: 'd1', browse })
  })

  it('offers no Start button for an agent that is not installed', async () => {
    const user = userEvent.setup()
    stub({ claude: false, codex: true })
    render(<OnboardingWizard onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await user.click(await screen.findByTestId('global-config-decline'))
    await user.click(await screen.findByTestId('onboarding-sample'))
    await screen.findByRole('button', { name: 'Start Codex' })
    expect(screen.queryByTestId('onboarding-start-claude')).toBeNull()
  })

  it('a step with nothing to decide is never a dead end (secondary instance)', async () => {
    const user = userEvent.setup()
    stub({ claude: true, secondary: true })
    render(<OnboardingWizard onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    await user.click(await screen.findByTestId('global-config-continue'))
    expect(await screen.findByText('Add your first project')).toBeTruthy()
  })

  // QA-21: every step is keyboard-operable.
  it('each step focuses its primary action, so Enter walks the wizard; the consent step focuses the dialog, not Allow', async () => {
    const user = userEvent.setup()
    const calls = stub({ claude: true })
    const onDone = vi.fn()
    render(<OnboardingWizard onDone={onDone} />)
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Next'))
    await user.keyboard('{Enter}')
    await screen.findByText('Your agents')
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Next'))
    await user.keyboard('{Enter}')
    await screen.findByTestId('global-config-changes')
    expect(document.activeElement?.getAttribute('role')).toBe('dialog')
    await user.keyboard('{Enter}')
    expect(calls.allow).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('global-config-decline'))
    await screen.findByText('Add your first project')
    await waitFor(() => expect(document.activeElement?.getAttribute('data-test')).toBe('onboarding-pick-folder'))
    await user.click(screen.getByTestId('onboarding-sample'))
    // 665: the last step's Enter starts the agent that was found; it never opens the (possibly empty) session browser.
    await waitFor(() => expect(document.activeElement?.getAttribute('data-test')).toBe('onboarding-start-claude'))
    await user.keyboard('{Enter}')
    expect(onDone).toHaveBeenCalledWith({ domainId: 'd1', start: 'claude' })
  })

  // 665 (first-run walk 664, snag 1): step 5 focused "Browse Claude sessions"; a newcomer has none, so Enter ended setup
  // in an empty list with no agent started.
  async function toLastStep(opts: { claude: boolean; codex?: boolean; antigravity?: boolean }) {
    const user = userEvent.setup()
    stub(opts)
    const onDone = vi.fn()
    render(<OnboardingWizard onDone={onDone} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: /^(Next|Continue without an agent)$/ }))
    await user.click(await screen.findByTestId('global-config-decline'))
    await user.click(await screen.findByTestId('onboarding-sample'))
    await waitFor(() => expect(screen.getByTestId('onboarding-wizard')).toHaveAttribute('data-stage', 'start'))
    return { user, onDone }
  }

  it('665: with Claude found, Start Claude is the one primary, focused action and Browse is a plain button', async () => {
    await toLastStep({ claude: true, codex: true })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-test')).toBe('onboarding-start-claude'))
    expect(screen.getByTestId('onboarding-start-claude').className).toContain('onb-btn-primary')
    expect(screen.getByTestId('onboarding-start-codex').className).not.toContain('onb-btn-primary')
    const browse = screen.getByTestId('onboarding-browse-sessions')
    expect(browse.className).not.toContain('onb-btn-primary')
    expect(browse).not.toHaveAttribute('data-autofocus')
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1)
  })

  it('665: with only Codex found, Start Codex takes the focus and Enter starts it', async () => {
    const { user, onDone } = await toLastStep({ claude: false, codex: true })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-test')).toBe('onboarding-start-codex'))
    expect(screen.getByTestId('onboarding-start-codex').className).toContain('onb-btn-primary')
    await user.keyboard('{Enter}')
    expect(onDone).toHaveBeenCalledWith({ domainId: 'd1', start: 'codex' })
  })

  it('with only Antigravity found, Start Antigravity takes the focus and Enter starts it', async () => {
    const { user, onDone } = await toLastStep({ claude: false, codex: false, antigravity: true })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-test')).toBe('onboarding-start-antigravity'))
    expect(screen.getByTestId('onboarding-start-antigravity').className).toContain('onb-btn-primary')
    await user.keyboard('{Enter}')
    expect(onDone).toHaveBeenCalledWith({ domainId: 'd1', start: 'antigravity' })
  })

  it('665: with no agent found there is nothing to start, so Browse keeps the focus', async () => {
    await toLastStep({ claude: false })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-test')).toBe('onboarding-browse-sessions'))
    expect(screen.getByTestId('onboarding-browse-sessions').className).toContain('onb-btn-primary')
  })

  it('Esc closes setup from any step; Tab stays inside the dialog', async () => {
    const user = userEvent.setup()
    stub({ claude: true })
    const onDone = vi.fn()
    render(<OnboardingWizard onDone={onDone} />)
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Next'))
    await user.tab(); await user.tab(); await user.tab()
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    await user.keyboard('{Escape}')
    expect(onDone).toHaveBeenCalledWith(undefined)
    expect(localStorage.getItem('workspace.onboarded.v2')).toBe('true')
  })

  it('step 3 says Next like every other step (no "Continue")', async () => {
    const user = userEvent.setup()
    stub({ claude: true, secondary: true })
    render(<OnboardingWizard onDone={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(await screen.findByRole('button', { name: 'Next' }))
    const next = await screen.findByTestId('global-config-continue')
    expect(next.textContent).toBe('Next')
    // Nothing to decide here, so the Next that appears after loading takes focus (live: it stayed on the dialog).
    await waitFor(() => expect(document.activeElement).toBe(next))
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
  })
})
