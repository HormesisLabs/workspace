import { configure, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { ConsentUpdateDialog } from './ConsentUpdateDialog'
import { GlobalConfigConsent } from './GlobalConfigConsent'
import type { GlobalConfigConsentState } from '../../../shared/global-config-consent'

configure({ testIdAttribute: 'data-test' })

/**
 * R2 (357): an updater whose Allow was given to 1.0.4's narrower list is asked once, in a dialog that is the wizard's
 * Connect screen. Its two answers sit in the fixed footer, never below the file list (WALK-106 §3.1).
 */
const changes = [
  { path: '/home/u/.claude.json', change: 'Adds one MCP server. Workspace marks each folder it starts Claude in as trusted.' },
  { path: '/home/u/.claude/settings.json', change: 'Adds hooks' },
  { path: '/home/u/.claude/skills/hormesis-workspace/SKILL.md', change: 'Adds a skill' },
]

function stub(first: Partial<GlobalConfigConsentState>) {
  let state: GlobalConfigConsentState = { answer: 'allowed', at: 1, secondary: false, codexPresent: false, changes, earlierAllow: true, askUpdate: true, ...first }
  const calls = {
    allow: vi.fn(async () => { state = { ...state, earlierAllow: undefined, askUpdate: undefined }; return { ok: true } }),
    decline: vi.fn(async () => { state = { ...state, askUpdate: false }; return { ok: true as const } }),
    remove: vi.fn(async () => ({ ok: true })),
  }
  Object.assign(window.workspace, {
    settings: { getGlobalConfigConsent: vi.fn(async () => state), allowGlobalConfig: calls.allow, declineGlobalConfig: calls.decline, removeGlobalConfig: calls.remove },
  })
  return calls
}

const footer = () => document.querySelector('.onb-foot') as HTMLElement
const body = () => document.querySelector('.onb-body') as HTMLElement

describe('R2: the update dialog', () => {
  it('says what is new, and puts Not now and Allow in the fixed footer, not in the scrolling list', async () => {
    stub({})
    render(<ConsentUpdateDialog onDone={() => {}} />)
    await screen.findByTestId('global-config-earlier')
    const allow = screen.getByTestId('global-config-allow'), notNow = screen.getByTestId('global-config-decline')
    expect(footer().contains(allow)).toBe(true)
    expect(footer().contains(notNow)).toBe(true)
    expect(body().contains(allow)).toBe(false)
    expect(screen.getByTestId('global-config-changes').textContent).toContain('trusted')
    expect(screen.getByText(/Folder trust is off until you allow the list below/)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: "What connecting doesn't do" })).toBeNull()
    expect(screen.queryByTestId('global-config-remove')).toBeNull()
    // What Not now does is said beside it, in the footer.
    expect(footer().contains(screen.getByTestId('global-config-not-now-note'))).toBe(true)
    expect(screen.getByText(/so Claude doesn’t ask first/)).toBeTruthy()
  })

  it('the dialog has the focus, so a stray Enter grants nothing; Not now answers and closes it', async () => {
    const user = userEvent.setup()
    const calls = stub({})
    const onDone = vi.fn()
    render(<ConsentUpdateDialog onDone={onDone} />)
    await screen.findByTestId('global-config-allow')
    expect(document.activeElement?.getAttribute('role')).toBe('dialog')
    await user.keyboard('{Enter}')
    expect(calls.allow).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('global-config-decline'))
    expect(calls.decline).toHaveBeenCalledTimes(1)
    // Round 2 (Codex 3): the answer names the question, so main can refuse it once it was answered elsewhere.
    expect(calls.decline).toHaveBeenCalledWith({ update: 2, shown: changes.map((c) => c.path) })
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(calls.allow).not.toHaveBeenCalled()
  })

  it('Allow records the answer and closes it', async () => {
    const user = userEvent.setup()
    const calls = stub({})
    const onDone = vi.fn()
    render(<ConsentUpdateDialog onDone={onDone} />)
    await user.click(await screen.findByTestId('global-config-allow'))
    expect(calls.allow).toHaveBeenCalledTimes(1)
    expect(calls.allow).toHaveBeenCalledWith({ update: 2, shown: changes.map((c) => c.path) })
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })

  it('an answer main found stale (answered in another window or in Settings) says where the answer is', async () => {
    const user = userEvent.setup()
    const calls = stub({})
    calls.decline.mockImplementation(async () => ({ ok: false, stale: true, message: 'This was already answered. Settings → Claude & Codex shows the answer on record.' }) as never)
    render(<GlobalConfigConsent update={2} onAnswered={() => {}} />)
    await user.click(await screen.findByTestId('global-config-decline'))
    expect(await screen.findByText(/This was already answered/)).toBeTruthy()
    expect(screen.queryByText(/Couldn’t|Couldn't/)).toBeNull()
  })

  it('Tab stays in the dialog while nothing in it can be pressed (loading)', async () => {
    const user = userEvent.setup()
    stub({})
    window.workspace.settings.getGlobalConfigConsent = vi.fn(() => new Promise<GlobalConfigConsentState>(() => {}))
    const outside = document.createElement('button')
    outside.textContent = 'behind'
    document.body.appendChild(outside)
    render(<ConsentUpdateDialog onDone={() => {}} />)
    expect(document.activeElement?.getAttribute('role')).toBe('dialog')
    await user.tab()
    expect(document.activeElement?.getAttribute('role')).toBe('dialog')
    outside.remove()
  })

  it('Esc closes it without an answer; main has already recorded it as asked, so it is not asked again', async () => {
    const user = userEvent.setup()
    const calls = stub({})
    const onDone = vi.fn()
    render(<ConsentUpdateDialog onDone={onDone} />)
    await screen.findByTestId('global-config-allow')
    await user.keyboard('{Escape}')
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(calls.allow).not.toHaveBeenCalled()
    expect(calls.decline).not.toHaveBeenCalled()
  })
})

describe('R2: Settings → Claude & Codex after an earlier Allow', () => {
  it('says folder trust is off and offers Allow and Remove, never Not now', async () => {
    stub({ askUpdate: false })
    render(<GlobalConfigConsent compact />)
    await screen.findByTestId('global-config-allow')
    expect(screen.getByText(/Folder trust is off until you allow the list below/)).toBeTruthy()
    expect(screen.getByTestId('global-config-remove')).toBeTruthy()
    expect(screen.queryByTestId('global-config-decline')).toBeNull()
  })
})

describe('R2 round 3: Settings after a Remove that did not finish', () => {
  it('offers Finish removing beside Allow, and never says nothing of Workspace is there', async () => {
    const calls = stub({ answer: 'declined', earlierAllow: undefined, askUpdate: undefined, removeUnfinished: true })
    const user = userEvent.setup()
    render(<GlobalConfigConsent compact />)
    const remove = await screen.findByTestId('global-config-remove')
    expect(remove.textContent).toBe('Finish removing Workspace')
    expect(screen.getByTestId('global-config-allow')).toBeTruthy()
    expect(screen.getByText(/Removing didn’t finish/)).toBeTruthy()
    expect(screen.queryByText(/Nothing of Workspace is in your/)).toBeNull()
    await user.click(remove)
    expect(calls.remove).toHaveBeenCalledTimes(1)
  })

  it('a clean "no" still says nothing is there, with no Remove', async () => {
    stub({ answer: 'declined', earlierAllow: undefined, askUpdate: undefined })
    render(<GlobalConfigConsent compact />)
    await screen.findByTestId('global-config-allow')
    expect(screen.getByText(/Nothing of Workspace is in your/)).toBeTruthy()
    expect(screen.queryByTestId('global-config-remove')).toBeNull()
  })
})

describe('R2 round 3: the update question answered outside the dialog', () => {
  it('any screen showing it (the wizard passes no version) sends the versioned answer', async () => {
    const user = userEvent.setup()
    const calls = stub({})
    render(<GlobalConfigConsent onAnswered={() => {}} />)
    await user.click(await screen.findByTestId('global-config-decline'))
    expect(calls.decline).toHaveBeenCalledWith({ update: 2, shown: changes.map((c) => c.path) })
  })

  it('a stale answer does not move on: the screen stays, with the answer on record', async () => {
    const user = userEvent.setup()
    const calls = stub({})
    calls.decline.mockImplementation(async () => ({ ok: false, stale: true, message: 'This was already answered. Settings → Claude & Codex shows the answer on record.' }) as never)
    const onAnswered = vi.fn()
    render(<GlobalConfigConsent onAnswered={onAnswered} />)
    await user.click(await screen.findByTestId('global-config-decline'))
    expect(await screen.findByText(/This was already answered/)).toBeTruthy()
    expect(onAnswered).not.toHaveBeenCalled()
  })
})

describe('R2: App asks only when main says so (source guard)', () => {
  it('mounts the update dialog only when main claims the question for this window, never beside the first-run wizard', () => {
    const app = readFileSync(join(__dirname, '..', '..', 'App.tsx'), 'utf8')
    // Round 2 (Codex 3): main claims it once and records it; the renderer never decides from askUpdate.
    expect(app).toMatch(/settings\?\.claimConsentUpdate\?\.\(\)\s*\.then\(\(show\) => \{ if \(show === true\) setShowConsentUpdate\(true\) \}\)/)
    expect(app).not.toMatch(/askUpdate\) setShowConsentUpdate/)
    expect(app).toMatch(/showConsentUpdate && !showOnboarding && <ConsentUpdateDialog/)
  })
})
