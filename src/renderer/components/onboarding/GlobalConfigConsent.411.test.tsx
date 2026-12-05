import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { GlobalConfigConsent } from './GlobalConfigConsent'
import { NODE_DOWNLOAD_URL, NODE_MISSING_NOTICE, NODE_MISSING_TITLE, type GlobalConfigConsentState } from '../../../shared/global-config-consent'

configure({ testIdAttribute: 'data-test' })

/**
 * 411: the consent panel (onboarding step 3 and Settings → Claude & Codex) says when Node.js is missing, where the
 * user already looks, with Check again. No feature flag is involved: the same in public and founder builds.
 */
const changes = [{ path: '/home/u/.claude.json', change: 'Adds one MCP server' }, { path: '/home/u/.claude/settings.json', change: 'Adds hooks' }]

function stub(first: Partial<GlobalConfigConsentState>, afterCheck?: Partial<GlobalConfigConsentState>) {
  let state: GlobalConfigConsentState = { answer: 'unasked', at: null, secondary: false, codexPresent: false, changes, ...first }
  const calls = {
    get: vi.fn(async (opts?: { recheck?: boolean }) => {
      if (opts?.recheck && afterCheck) state = { ...state, ...afterCheck }
      return state
    }),
    allow: vi.fn(async () => {
      state = { ...state, answer: 'allowed' }
      return state.nodeMissing ? { ok: false, nodeMissing: true, message: NODE_MISSING_NOTICE } : { ok: true }
    }),
    openExternalUrl: vi.fn(async () => ({ ok: true })),
  }
  Object.assign(window.workspace, {
    openExternalUrl: calls.openExternalUrl,
    settings: { getGlobalConfigConsent: calls.get, allowGlobalConfig: calls.allow, declineGlobalConfig: vi.fn(async () => ({ ok: true })), removeGlobalConfig: vi.fn(async () => ({ ok: true })) },
  })
  return calls
}

describe('411: the consent panel when Node.js is missing', () => {
  it('Node found: no notice (the panel is as before)', async () => {
    stub({ nodeMissing: false })
    render(<GlobalConfigConsent />)
    await waitFor(() => expect(screen.getByTestId('global-config-allow')).toBeTruthy())
    expect(screen.queryByTestId('node-missing')).toBeNull()
    expect(screen.queryByText(NODE_MISSING_TITLE)).toBeNull()
  })

  it('before Allow: the notice in the agreed words, a link to nodejs.org and Check again', async () => {
    const user = userEvent.setup()
    const calls = stub({ nodeMissing: true })
    render(<GlobalConfigConsent />)
    const notice = await screen.findByTestId('node-missing')
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain(NODE_MISSING_TITLE)
    expect(notice.textContent).toContain('Workspace needs Node.js to show agent status and give agents its tools. Install it from nodejs.org, then Check again.')
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Open nodejs.org' }))
    expect(calls.openExternalUrl).toHaveBeenCalledWith(NODE_DOWNLOAD_URL)
    // Allow is still offered: the answer is the user's, and the entries follow once Node is there.
    expect(screen.getByTestId('global-config-allow')).toBeTruthy()
  })

  it('Check again asks main to look again; still missing says so; found removes the notice', async () => {
    const user = userEvent.setup()
    const calls = stub({ nodeMissing: true })
    const { unmount } = render(<GlobalConfigConsent />)
    await screen.findByTestId('node-missing')
    await user.click(screen.getByTestId('node-missing-check'))
    await waitFor(() => expect(calls.get).toHaveBeenLastCalledWith({ recheck: true }))
    expect(await screen.findByText(/Node\.js was still not found/)).toBeTruthy()
    expect(screen.getByTestId('node-missing')).toBeTruthy()
    unmount()

    const fixed = stub({ nodeMissing: true }, { nodeMissing: false })
    render(<GlobalConfigConsent />)
    await screen.findByTestId('node-missing')
    await user.click(screen.getByTestId('node-missing-check'))
    await waitFor(() => expect(screen.queryByTestId('node-missing')).toBeNull())
    expect(fixed.get).toHaveBeenLastCalledWith({ recheck: true })
    expect(screen.queryByText(/still not found/)).toBeNull()
  })

  it('allowed but held back: it does not say "Connected", and Allow does not print a failure line', async () => {
    const user = userEvent.setup()
    stub({ nodeMissing: true })
    render(<GlobalConfigConsent />)
    await user.click(await screen.findByTestId('global-config-allow'))
    await waitFor(() => expect(screen.getByTestId('global-config-consent').getAttribute('data-answer')).toBe('allowed'))
    expect(screen.getByText('Not connected yet: Node.js is missing. Nothing that needs it has been added.')).toBeTruthy()
    expect(screen.queryByText(/^Connected to Claude/)).toBeNull()
    expect(screen.queryByText(/Couldn't make every change/)).toBeNull()
    expect(screen.getByTestId('node-missing')).toBeTruthy()
  })

  it('allowed, then Check again finds Node: "Connected to Claude" and no notice', async () => {
    const user = userEvent.setup()
    stub({ answer: 'allowed', nodeMissing: true }, { nodeMissing: false })
    render(<GlobalConfigConsent compact />)
    await user.click(await screen.findByTestId('node-missing-check'))
    await waitFor(() => expect(screen.getByText('Connected to Claude')).toBeTruthy())
    expect(screen.queryByTestId('node-missing')).toBeNull()
  })

  it('r2: Check again found Node but Codex failed: not "Connected", and the Codex failure is shown', async () => {
    const user = userEvent.setup()
    const problem = 'Codex: ~/.codex/config.toml is not valid TOML: Unexpected character'
    stub({ answer: 'allowed', codexPresent: true, nodeMissing: true }, { nodeMissing: false, problems: [problem] })
    render(<GlobalConfigConsent />)
    await user.click(await screen.findByTestId('node-missing-check'))
    await waitFor(() => expect(screen.queryByTestId('node-missing')).toBeNull())
    expect(screen.getByText('Not fully connected. One part of the setup could not be made.')).toBeTruthy()
    expect(screen.queryByText(/^Connected to Claude/)).toBeNull()
    expect(screen.getByTestId('setup-problems').textContent).toContain(problem)
  })

  it('r2: Node missing and another failure: both stay visible', async () => {
    stub({ answer: 'allowed', codexPresent: true, nodeMissing: true, problems: ['Codex: broken'] })
    render(<GlobalConfigConsent />)
    expect(await screen.findByTestId('node-missing')).toBeTruthy()
    expect(screen.getByTestId('setup-problems').textContent).toContain('Codex: broken')
    expect(screen.queryByText(/^Connected to Claude/)).toBeNull()
  })

  it('r2: the notice keeps its two actions in one group that can move under the text (by class, no inline style)', async () => {
    stub({ nodeMissing: true })
    render(<GlobalConfigConsent />)
    const notice = await screen.findByTestId('node-missing')
    expect(notice.classList.contains('gcc-notice')).toBe(true)
    const actions = notice.querySelector('.gcc-notice-actions')!
    expect(actions.contains(screen.getByTestId('node-missing-install'))).toBe(true)
    expect(actions.contains(screen.getByTestId('node-missing-check'))).toBe(true)
    expect(notice.querySelector('.gcc-notice-main')!.textContent).toContain(NODE_MISSING_NOTICE)
    expect(notice.querySelectorAll('[style]')).toHaveLength(0)
    expect(notice.getAttribute('style')).toBeNull()
  })
})
