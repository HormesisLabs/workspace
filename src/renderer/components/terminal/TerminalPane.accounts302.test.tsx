import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 302 (founder, 3 Oct): switching an agent to another Claude account ships in the PUBLIC build. Driven through the
 * real TerminalPane with the public flags (founderTools off, accounts on): right-click a Claude pane, the menu lists
 * the other account, and choosing it asks main to move the agent (switch-host: release, copy the conversation,
 * relaunch the same pane with --resume on the target's CLAUDE_CONFIG_DIR). With the accounts flag off the menu
 * never even asks for targets.
 */

const flags = vi.hoisted(() => ({ founderTools: false, accounts: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: new Proxy(m.FEATURES, { get: (t, k) => (k === 'founderTools' || k === 'accounts' ? flags[k] : t[k as keyof typeof t]) }) }
})

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 120
    rows = 40
    buffer = { active: { viewportY: 0, baseY: 0, cursorY: 0, length: 40, type: 'normal' }, onBufferChange: () => ({ dispose() {} }) }
    parser = {
      registerCsiHandler: () => ({ dispose() {} }),
      registerOscHandler: () => ({ dispose() {} }),
      registerDcsHandler: () => ({ dispose() {} }),
      registerEscHandler: () => ({ dispose() {} }),
    }
    modes = { mouseTrackingMode: 'none' }
    element = undefined
    options = { scrollSensitivity: 8, fastScrollSensitivity: 15 }
    open() {}
    write() {}
    reset() {}
    focus() {}
    dispose() {}
    refresh() {}
    scrollToBottom() {}
    clear() {}
    loadAddon() {}
    registerLinkProvider() { return { dispose() {} } }
    registerMarker() { return null }
    onData() { return { dispose() {} } }
    onTitleChange() { return { dispose() {} } }
    onWriteParsed() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    onScroll() { return { dispose() {} } }
    onLineFeed() { return { dispose() {} } }
    onKey() { return { dispose() {} } }
    onSelectionChange() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
    attachCustomWheelEventHandler() {}
    scrollLines() {}
    select() {}
    getSelection() { return '' }
    hasSelection() { return false }
    scrollToLine() {}
  },
}))
const addonStub = class { activate() {} dispose() {} }
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} dispose() {} fit() {} proposeDimensions() { return { cols: 120, rows: 40 } } } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: addonStub }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: addonStub }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { activate() {} dispose() {} clearTextureAtlas() {} onContextLoss() { return { dispose() {} } } } }))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))

const { TerminalPane } = await import('./TerminalPane')

const profile = (id: string, label: string) => ({ id, label, configDir: id === 'acct_default_claude' ? null : `/Users/me/.claude-accounts/${id}` })
let forPane: ReturnType<typeof vi.fn>
let moveAgent: ReturnType<typeof vi.fn>

beforeEach(() => {
  Element.prototype.getBoundingClientRect = () =>
    ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect
  flags.founderTools = false
  flags.accounts = true
  forPane = vi.fn(async () => ({
    snapshot: { profiles: [profile('acct_default_claude', 'personal'), profile('acct_bbbbbbbb', 'work')] },
    current: 'acct_default_claude', movable: true, sameAccountIds: [], targets: ['acct_default_claude', 'acct_bbbbbbbb'],
    quota: { acct_bbbbbbbb: { weekLeftPercent: 80, stale: false } },
  }))
  moveAgent = vi.fn(async () => ({ ok: true, paneId: 'p1', from: 'personal', to: 'work', fromId: 'acct_default_claude', toId: 'acct_bbbbbbbb' }))
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onTerminalOutputForSession: vi.fn(() => () => {}),
    triggerTerminalAutoCommand: vi.fn(async () => ({ fired: true })),
    agentPaneState: vi.fn(async () => ({ alive: true, painted: true, agentProcessAlive: true })),
    writeTerminal: vi.fn(),
    resizeTerminal: vi.fn(),
    setTerminalVisible: vi.fn(),
    nudgeTerminalRepaint: vi.fn(),
    readScrollback: vi.fn(async () => ({ data: '' })),
    onTerminalExit: vi.fn(() => () => {}),
    tabs: { get: vi.fn(async () => null) },
    accounts: { forPane, moveAgent },
  }
})

function renderClaudePane() {
  const { container } = render(
    <TerminalPane sessionId="s1" paneId="p1" paneKind="claude" claudeSessionId="0f0e0d0c-1111-2222-3333-444455556666" tabId="t1" visible active />,
  )
  return container.firstElementChild as HTMLElement
}

describe('public build: move an agent to another Claude account from the pane menu (302)', () => {
  it('lists the other account and moving it calls the accounts IPC for this pane and that account', async () => {
    const pane = renderClaudePane()
    fireEvent.contextMenu(pane, { clientX: 10, clientY: 10 })
    expect(forPane).toHaveBeenCalledWith('p1')
    const group = await screen.findByRole('group', { name: 'Move to account' })
    // Only the OTHER account is offered; the pane's own account never is.
    expect(group.querySelectorAll('[data-move-target]')).toHaveLength(1)
    expect(group.querySelector('[data-move-target="acct_bbbbbbbb"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^work · / }))
    await waitFor(() => expect(moveAgent).toHaveBeenCalledWith('p1', 'acct_bbbbbbbb', undefined))
  })

  it('without the accounts flag the menu never asks for targets and offers no move', async () => {
    flags.accounts = false
    flags.founderTools = true
    const pane = renderClaudePane()
    fireEvent.contextMenu(pane, { clientX: 10, clientY: 10 })
    await screen.findByText('Rename pane…')
    expect(forPane).not.toHaveBeenCalled()
    expect(screen.queryByRole('group', { name: 'Move to account' })).toBeNull()
  })
})
