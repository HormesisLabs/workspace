import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { HomeWorkRail, readWorkRail } from './HomeWorkRail'
import type { WorkRow } from './home-work-model'
import { useHome } from '../lib/open-home'
import type { AskerOpenResult } from '../../shared/needs-you-asker'

/**
 * 375 (founder, 8 Oct: "I'm getting this notification but can't open the terminal and see it, why?"). the agent, the
 * `report` node of the scheduled prod-daily-report run, escalated at 07:13; the run completed at 07:15 and the
 * scheduled pane cleanup closed its pane at 07:16. The item stayed (escalations are never swept) and both Open and
 * Open to answer did nothing: the pane was in no tab. Shared by the public and founder-mode files.
 */

const ASKER = 'felix-pane', TAB = 'felix-tab'
const leafTab = (archived: boolean) => ({ id: TAB, domainId: 'birdbite', title: 'Felix D.', userRenamed: false, activePaneId: ASKER,
  tree: { kind: 'leaf', id: ASKER, sessionId: archived ? 'felix-dead' : 'felix-new', paneKind: 'claude', userTitle: 'Felix D.', ...(archived ? { archived: { at: 1, reason: 'idle' } } : {}) } })
const LEAD_TAB = { id: 'lead-tab', domainId: 'birdbite', title: 'Big Lead', userRenamed: false, activePaneId: 'lead-pane', tree: { kind: 'leaf', id: 'lead-pane', sessionId: 'lead-live', paneKind: 'claude', userTitle: 'Big Lead' } }
const ask: WorkRow = { id: 'prompt:felix', source: 'prompt', group: 'Needs you', state: 'Needs you', glyph: 'needs-you', askerGone: true,
  attentionKey: 'key-vanja', task: 'BirdBite 2026-10-08: Vanja (922) exported 22 months unsorted — write to them?', owner: { paneId: ASKER, sessionId: 'felix-dead', title: 'Felix D.' }, projectId: 'birdbite', at: 900 } as WorkRow

let tabs: Record<string, unknown> = {}
const api = {
  snapshot: vi.fn(async () => ({ tabs })),
  setActivePane: vi.fn(async () => undefined),
  openAsker: vi.fn<(t: unknown) => Promise<AskerOpenResult>>(),
  toastAction: vi.fn<(p: { toastId: string; action: string }) => Promise<unknown>>(),
}
const toasts: Array<{ title: string; detail?: string }> = []
const onToast = (e: Event) => toasts.push((e as CustomEvent).detail)

const rail = (row: WorkRow = ask) => render(<HomeWorkRail embedded rows={[row]} now={1000} preferences={{ ...readWorkRail(null), closedGroups: [] }} update={vi.fn()} narrow={false}
  onSelect={vi.fn()} onShow={vi.fn()} canShow={() => true} onHistory={vi.fn()} onMessages={vi.fn()} onActivity={vi.fn()} />)
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 30)) })

export function openAskerSpec(mode: 'public' | 'founder'): void {
  beforeEach(() => {
    tabs = {}; toasts.length = 0
    api.snapshot.mockClear(); api.setActivePane.mockClear(); api.openAsker.mockReset(); api.toastAction.mockReset(); api.toastAction.mockResolvedValue(undefined)
    ;(window as unknown as { workspace: unknown }).workspace = { tabs: { snapshot: api.snapshot, setActivePane: api.setActivePane, openAsker: api.openAsker }, toastAction: api.toastAction }
    useHome.setState({ open: true, bootDefault: false, terminal: undefined, inspectionRequest: 0 })
    window.addEventListener('workspace-local-toast', onToast)
  })
  afterEach(() => {
    cleanup(); localStorage.clear()
    window.removeEventListener('workspace-local-toast', onToast)
    delete (window as unknown as { workspace?: unknown }).workspace
  })

  describe(`375 · ${mode} mode · a Needs-you item whose asker is not running`, () => {
    it('r2: once the ask was transferred, the card names the lead (no resume promise)', () => {
      rail({ ...ask, answerTo: { paneId: 'lead-pane', name: 'Big Lead' } })
      expect(screen.getByText(/^Answer goes to Big Lead/)).toBeTruthy()
      expect(screen.queryByText(/not running|resumes/)).toBeNull()
    })

    it('r2: when nobody can take the answer, the card says so (no resume promise)', () => {
      rail({ ...ask, answerTo: null })
      expect(screen.getByText(/^No one can take the answer/)).toBeTruthy()
      expect(screen.queryByText(/not running|resumes/)).toBeNull()
    })

    describe('r5 · Mark answered (an item whose agent could not be resumed is never closed by typing)', () => {
      const transferred: WorkRow = { ...ask, answerTo: { paneId: 'lead-pane', name: 'Big Lead' }, markAnswered: { toastId: 'toast-1', action: 'needs-you-mark-answered:key-vanja' } } as WorkRow

      it('a transferred item offers Mark answered beside Open to answer and Not a question; one click sends main that item\'s action, once', async () => {
        rail({ ...transferred, notAsk: { toastId: 'toast-1', action: 'needs-you:not-ask:x' } })
        expect(screen.getByRole('button', { name: 'Open to answer' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Not a question' })).toBeTruthy()
        const b = screen.getByRole('button', { name: 'Mark answered' })
        expect(b.getAttribute('title')).toContain("Big Lead can also close it once it has acted")
        fireEvent.click(b); fireEvent.click(b)
        await settle()
        expect(api.toastAction).toHaveBeenCalledTimes(1)
        expect(api.toastAction).toHaveBeenCalledWith({ toastId: 'toast-1', action: 'needs-you-mark-answered:key-vanja' })
        expect(api.openAsker).not.toHaveBeenCalled()
        expect((screen.getByRole('button', { name: 'Mark answered' }) as HTMLButtonElement).disabled).toBe(true)
      })

      it('the item with nobody to take the answer offers it too', () => {
        rail({ ...transferred, answerTo: null })
        expect(screen.getByRole('button', { name: 'Mark answered' }).getAttribute('title')).toBe('You have decided it: close this item.')
      })

      it('the call fails: the button is free again and a toast says the item is still open', async () => {
        api.toastAction.mockRejectedValue(new Error('main unreachable'))
        rail(transferred)
        fireEvent.click(screen.getByRole('button', { name: 'Mark answered' }))
        await settle()
        expect(toasts).toEqual([expect.objectContaining({ title: 'Not marked answered', detail: expect.stringContaining('still open: main unreachable') })])
        expect((screen.getByRole('button', { name: 'Mark answered' }) as HTMLButtonElement).disabled).toBe(false)
      })

      it('an item whose agent is live, or not yet found unresumable, has no Mark answered', () => {
        rail()
        expect(screen.queryByRole('button', { name: 'Mark answered' })).toBeNull()
      })
    })

    it('the card says who acts on the answer', () => {
      rail()
      expect(screen.getByText(/^Agent gone/)).toBeTruthy()
    })

    // N1 polish (founder, card 8a51a4ff): the row's second "Open" did exactly what "Open to answer" does (this block ran
    // both labels through the same assertions); it is gone, so the row has one way to open its asker.
    it('the row has one button that opens its asker, never a second Open', () => {
      rail()
      expect(screen.getAllByRole('button', { name: /^Open to answer$/ })).toHaveLength(1)
      expect(screen.queryByRole('button', { name: /^Open$/ })).toBeNull()
    })
    describe.each([['Open to answer']])('%s', (label) => {
      it('a finished graph node (pane closed by the scheduled cleanup): its conversation resumes and opens in Home\'s dock', async () => {
        api.openAsker.mockImplementation(async () => { tabs = { [TAB]: leafTab(false) }; return { ok: true, how: 'reopened', tabId: TAB, paneId: ASKER, actor: 'Felix D.', note: 'Felix D. had finished and its pane was closed. Its conversation is resuming: answer it there.' } })
        rail()
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(api.openAsker).toHaveBeenCalledWith({ paneId: ASKER, sessionId: 'felix-dead', projectId: 'birdbite', name: 'Felix D.', attentionKey: 'key-vanja' })
        expect(useHome.getState().terminal).toEqual({ tabId: TAB, paneId: ASKER, title: expect.any(String) })
        expect(toasts.map(t => t.title)).toEqual(['Resuming Felix D. to answer'])
      })

      it('an archived (asleep) asker is woken, then opened', async () => {
        tabs = { [TAB]: leafTab(true) }
        api.openAsker.mockImplementation(async () => { tabs = { [TAB]: leafTab(false) }; return { ok: true, how: 'woken', tabId: TAB, paneId: ASKER, actor: 'Felix D.', note: 'Felix D. was asleep. Its conversation is resuming: answer it there.' } })
        rail()
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(api.openAsker).toHaveBeenCalledTimes(1)
        expect(useHome.getState().terminal?.paneId).toBe(ASKER)
        expect(toasts.map(t => t.title)).toEqual(['Waking Felix D. to answer'])
      })

      it('a pruned pane that cannot be resumed: its lead\'s pane opens and the toast names who takes the answer', async () => {
        tabs = { [LEAD_TAB.id]: LEAD_TAB }
        api.openAsker.mockResolvedValue({ ok: true, how: 'lead', transferred: true, tabId: LEAD_TAB.id, paneId: 'lead-pane', actor: 'Big Lead', note: 'Felix D. has finished and cannot be resumed (it left no conversation to resume). Your answer goes to Big Lead: type it in their pane.' })
        rail()
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(useHome.getState().terminal?.paneId).toBe('lead-pane')
        expect(toasts).toEqual([expect.objectContaining({ title: 'Your answer goes to Big Lead', detail: expect.stringContaining('Felix D. has finished') })])
      })

      it('r2: the lead opened but the item could not be handed over: the toast does not claim the answer goes there', async () => {
        tabs = { [LEAD_TAB.id]: LEAD_TAB }
        api.openAsker.mockResolvedValue({ ok: true, how: 'lead', transferred: false, tabId: LEAD_TAB.id, paneId: 'lead-pane', actor: 'Big Lead', note: 'Felix D. has finished and cannot be resumed. Big Lead leads its project and is open, but this item could not be handed over: tell them your answer, then clear the item yourself.' })
        rail()
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(toasts.map(t => t.title)).toEqual(['Not handed over: tell Big Lead yourself'])
      })

      it('an ask already transferred goes through main again on every Open, then lands on its lead', async () => {
        tabs = { [LEAD_TAB.id]: LEAD_TAB }
        api.openAsker.mockResolvedValue({ ok: true, how: 'lead', transferred: true, tabId: LEAD_TAB.id, paneId: 'lead-pane', actor: 'Big Lead', note: 'This ask now belongs to Big Lead.' })
        rail({ ...ask, answerTo: { paneId: 'lead-pane', name: 'Big Lead' } })
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(api.openAsker).toHaveBeenCalledWith(expect.objectContaining({ paneId: ASKER, attentionKey: 'key-vanja' }))
        expect(useHome.getState().terminal?.paneId).toBe('lead-pane')
      })

      it('a pane with no record, no lead and no transcript: never silent', async () => {
        api.openAsker.mockResolvedValue({ ok: false, how: 'gone', actor: null, note: "Felix D.'s pane is gone and cannot be resumed (no record of its pane was kept). Nobody can take an answer: decide it yourself, then clear the item." })
        rail()
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(useHome.getState().terminal).toBeUndefined()
        expect(toasts).toEqual([expect.objectContaining({ title: 'This agent cannot be opened', detail: expect.stringContaining('decide it yourself') })])
      })

      // 359 N1 (53fe8ddbb, PM ruling 5 Dec): Open docks an agent beside the map from the full tab view too (Home opens
      // first); the full view is only the dock's own button. Was 'the resumed pane is focused in its tab'.
      it('outside Home (tab view): Home opens with the resumed asker docked beside the map, no tab focus', async () => {
        useHome.setState({ open: false })
        api.openAsker.mockImplementation(async () => { tabs = { [TAB]: leafTab(false) }; return { ok: true, how: 'reopened', tabId: TAB, paneId: ASKER, actor: 'Felix D.', note: 'resuming' } })
        rail()
        fireEvent.click(screen.getAllByRole('button', { name: new RegExp(`^${label}$`) })[0])
        await settle()
        expect(api.openAsker).toHaveBeenCalledTimes(1)
        expect(useHome.getState()).toMatchObject({ open: true, terminal: { tabId: TAB, paneId: ASKER } })
        expect(api.setActivePane).not.toHaveBeenCalled()
      })
    })
  })
}
