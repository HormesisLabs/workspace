import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { HomeWorkRail, openWorkPaneInMap, readWorkRail } from './HomeWorkRail'
import { workRows, type WorkPrompt, type WorkRow } from './home-work-model'
import { humanActions } from './home/human-actions'
import { runSidebarHumanAction } from '../components/sidebar/SidebarBadges'
import { ToastContainer } from '../components/shared/ToastContainer'
import { notificationCenter } from '../stores/notificationCenter'
import { useHome } from '../lib/open-home'

/**
 * 433 (founder, 15 Oct): the agent's `workspace.secrets.request` for HW_R2_ACCESS_KEY_ID (and three more) reached him as
 * an ordinary "the agent asks: …" Needs-you item, and its Open, "Open to answer" and double-click took him to her
 * terminal. The masked dialog is the only place a secret is typed. A secret request opens it from every surface, is
 * never routed to a pane, and no row carries anything but the secret's name. Shared by the public and founder files.
 */

// The notice exactly as secrets/host.ts raiseSecretCard pushes it (toast id, its attention key, its actions).
const secretNotice = (extra: Partial<WorkPrompt> = {}): WorkPrompt => ({
  id: 'toast-secret', attentionKey: 'key-secret', createdAt: 1000, pending: true, severity: 'warn', ttlMs: 0,
  title: 'Secret for HW_R2_ACCESS_KEY_ID · HormesisLabs', detail: 'Amira N.: upload the update feed to Cloudflare R2',
  intendedResponder: { kind: 'human', basis: 'explicit-escalation', reason: 'Amira N. asks for the secret HW_R2_ACCESS_KEY_ID' },
  agentNotice: { kind: 'question', incidentId: 'secret:req-1', paneId: 'p-amira', sessionId: 's-amira', sourceEvent: 'secrets-request',
    humanRequest: { basis: 'explicit-escalation', reason: 'Amira N. asks for the secret HW_R2_ACCESS_KEY_ID', context: 'upload the update feed\nused by commands only' },
    needsYou: { ask: 'escalation', need: 'secret' } },
  actions: [{ label: 'Enter secret…', action: 'secrets:enter:req-1' }, { label: 'Decline', action: 'secrets:decline:req-1' }],
  source: { domainId: 'hormesislabs' },
  ...extra,
} as WorkPrompt)
const AGENTS = [{ paneId: 'p-amira', displayName: 'Amira N.', projectId: 'hormesislabs' } as never]
const secretRow = (extra: Partial<WorkPrompt> = {}): WorkRow =>
  workRows({ runs: [], agents: AGENTS, receipts: [], prompts: [secretNotice(extra)], now: 5000 }).rows.find(r => r.group === 'Needs you')!

const api = {
  snapshot: vi.fn(async () => ({ tabs: { 'tab-amira': { id: 'tab-amira', domainId: 'hormesislabs', title: 'Amira N.', activePaneId: 'p-amira', tree: { kind: 'leaf', id: 'p-amira', sessionId: 's-amira', paneKind: 'claude' } } } })),
  setActivePane: vi.fn(async () => undefined),
  toastAction: vi.fn<(p: { toastId: string; action: string }) => Promise<unknown>>(async () => ({ ok: true })),
}
let push: (t: Record<string, unknown>) => void = () => {}
const navigations: unknown[] = []
const onNavigate = (e: Event) => navigations.push((e as CustomEvent).detail)
// Only the secret's own actions: a banner leaving the screen also tells main (founder-alert:dismissed, 297 r2).
const actions = () => api.toastAction.mock.calls.map(([p]) => p).filter(p => p.action.startsWith('secrets:'))
const settle = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setTimeout(r, 20)) })
const rail = (row: WorkRow, onOpen?: (row: WorkRow) => void) => render(<HomeWorkRail embedded rows={[row]} now={5000} preferences={{ ...readWorkRail(null), closedGroups: [] }} update={vi.fn()} narrow={false}
  onSelect={vi.fn()} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} {...(onOpen ? { onOpen } : {})} />)

export function secretCardSpec(mode: 'public' | 'founder'): void {
  beforeEach(() => {
    navigations.length = 0
    api.snapshot.mockClear(); api.setActivePane.mockClear(); api.toastAction.mockClear()
    notificationCenter.reset()
    ;(window as unknown as { workspace: unknown }).workspace = {
      tabs: { snapshot: api.snapshot, setActivePane: api.setActivePane }, toastAction: api.toastAction,
      onToast: vi.fn((cb: (t: Record<string, unknown>) => void) => { push = cb; return () => {} }),
      settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true } })) },
    }
    useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
    window.addEventListener('workspace-navigate', onNavigate)
  })
  afterEach(() => { cleanup(); localStorage.clear(); window.removeEventListener('workspace-navigate', onNavigate) })

  describe(`433 · a secret request is the masked dialog everywhere (${mode})`, () => {
    it('the Needs-you row knows it is a secret request and names only the secret', () => {
      const row = secretRow()
      expect(row.secret).toEqual({ toastId: 'toast-secret', requestId: 'req-1', rotate: false })
      expect(row.task).toBe('HW_R2_ACCESS_KEY_ID · HormesisLabs')
      const [item] = humanActions({ rows: [row], agents: AGENTS })
      expect(item).toMatchObject({ text: 'Amira N. asks for a secret: HW_R2_ACCESS_KEY_ID · HormesisLabs', verb: 'Enter secret…', secret: row.secret })
      expect(item.verb).not.toMatch(/pane|agent/i)
    })

    it('a rotation reads as a new value', () => {
      const row = secretRow({ title: 'New value for HW_R2_BUCKET · HormesisLabs', actions: [{ label: 'Enter secret…', action: 'secrets:enter:req-2' }] })
      expect(row.secret).toEqual({ toastId: 'toast-secret', requestId: 'req-2', rotate: true })
      expect(humanActions({ rows: [row], agents: AGENTS })[0].text).toBe('Amira N. asks for a new value: HW_R2_BUCKET · HormesisLabs')
    })

    it('Open on Home sends "Enter secret" to main and never opens her pane', async () => {
      await openWorkPaneInMap(secretRow())
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }])
      expect(api.snapshot).not.toHaveBeenCalled()
      expect(useHome.getState().terminal).toBeUndefined()
      expect(navigations).toEqual([])
    })

    it('Open outside Home does the same (no tab switch)', async () => {
      useHome.setState({ open: false })
      await openWorkPaneInMap(secretRow())
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }])
      expect(api.snapshot).not.toHaveBeenCalled(); expect(api.setActivePane).not.toHaveBeenCalled(); expect(navigations).toEqual([])
    })

    it('the Work row offers "Enter secret…" and Decline, never "Open to answer" or Open', async () => {
      const onOpen = vi.fn()
      const { container } = rail(secretRow(), onOpen)
      expect(container.textContent).toContain('asks for a secret: HW_R2_ACCESS_KEY_ID · HormesisLabs')
      expect(screen.queryByRole('button', { name: /Open to answer|^Open$|Go to agent/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Enter secret…' }))
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
      await settle()
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }, { toastId: 'toast-secret', action: 'secrets:decline:req-1' }])
      expect(onOpen).not.toHaveBeenCalled()
    })

    it('a double-click on the row opens the dialog, not the pane (whatever onOpen the host passes)', async () => {
      const onOpen = vi.fn()
      const { container } = rail(secretRow(), onOpen)
      fireEvent.doubleClick(container.querySelector('[data-work-row]')!)
      await settle()
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }])
      expect(onOpen).not.toHaveBeenCalled()
    })

    it('the sidebar badge and the map badge open the dialog, never navigate to the pane', () => {
      const [item] = humanActions({ rows: [secretRow()], agents: AGENTS })
      const navigate = vi.fn()
      runSidebarHumanAction(item, navigate)
      expect(navigate).not.toHaveBeenCalled()
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }])
    })

    it('a click on the banner itself opens the dialog; the card stays until main settles the request', async () => {
      render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
      act(() => push(secretNotice() as unknown as Record<string, unknown>))
      const banner = await screen.findByText('Secret for HW_R2_ACCESS_KEY_ID · HormesisLabs')
      fireEvent.click(banner)
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }])
      expect(navigations).toEqual([])
      expect(notificationCenter.getState().pending?.some(n => n.id === 'toast-secret')).toBe(true)
    })

    it('its banner buttons still work as before', async () => {
      render(<ToastContainer currentTabId="elsewhere" activeDomain={null} />)
      act(() => push(secretNotice() as unknown as Record<string, unknown>))
      const card = (await screen.findByText('Secret for HW_R2_ACCESS_KEY_ID · HormesisLabs')).closest('[class*="pointer-events-auto"]') as HTMLElement
      fireEvent.click(within(card).getByRole('button', { name: 'Enter secret…' }))
      expect(actions()).toEqual([{ toastId: 'toast-secret', action: 'secrets:enter:req-1' }])
    })
  })
}
