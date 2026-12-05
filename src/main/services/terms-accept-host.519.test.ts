import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 519: the human's buttons and the human's setting, and nothing else. Every button names its choice of training (the
 * founder, card v3: "one should be able to choose training on or off"); main does exactly what was clicked. Agents reach the HTTP API and the MCP server, the
 * human reaches the app window: the toast actions run only for the app window's own frame, the setting is an IPC of
 * that window only, and no route or tool names any of it. "All N" stops at the first pane that is not as expected.
 */

const toasts: Array<Record<string, unknown>> = []
const appWindow = { webContents: null as unknown, mainFrame: { id: 'main' } }
appWindow.webContents = appWindow
vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent-519-test' },
  BrowserWindow: { fromWebContents: (wc: unknown) => (wc === appWindow ? { webContents: appWindow } : null) },
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./toast', () => ({ pushToast: (t: Record<string, unknown>) => { toasts.push(t); return true }, resolveIncidentNotice: () => {} }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: (id: string) => ({ leaf: { id: `pane-${id}`, userTitle: `Agent ${id}` }, tabId: 't1' }), getTabDisplayName: () => null } }))
vi.mock('./claude-discovery', () => ({ foregroundClaudePid: async () => null }))
let termsAuto: { enabled: boolean; training: 'ON' | 'OFF' | null; changedAt: number | null } = { enabled: false, training: null, changedAt: null }
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({ termsAuto: () => termsAuto, setTermsAuto: (next: { enabled: boolean; training: 'ON' | 'OFF' | null }) => (termsAuto = { ...next, changedAt: 1 }) }) }))
const dialogs = new Map<string, string>()
const written: Array<[string, string]> = []
vi.mock('./pty-manager', () => ({
  ptyManager: {
    sessionsOnDialog: (kind: string) => [...dialogs].filter(([, k]) => k === kind).map(([id]) => id),
    agentDialog: (id: string) => (dialogs.has(id) ? { kind: dialogs.get(id), label: '', since: 0 } : null),
    write: (id: string, d: string) => written.push([id, d]),
    readScreen: async () => null, inputRevision: () => 0, sessionStartAt: () => undefined, getPid: () => null,
  },
}))

import { TERMS_ACCEPT_ACTION, TERMS_AUTO_DEFAULTS, TERMS_AUTO_IPC, TERMS_AUTO_LABEL, parseTermsAction, termsAcceptAction, termsAcceptAllAction, termsAcceptAllLabel, termsAcceptHow, termsAcceptLabel, type TermsTraining } from '../../shared/terms-accept'
import { runToastAction } from './toast-actions'
import { classifyToast } from './attention-policy-host'
import { PaneScreen } from './claude-screen'
import { STABLE_GAP_MS, TERMS_DOWN, TERMS_ENTER, TERMS_UP, type TermsAcceptPorts } from './terms-accept'
import { OUTCOME_TTL_MS, AUTO_SETTLE_MS, acceptAllTerms, acceptTermsForPane, registerTermsAccept, termsScreenOpened } from './terms-accept-host'

/** The known terms screen, its pointer on `at` (ON is the default). */
const termsScreen = (at: TermsTraining) => '\x1b[2J\x1b[H' + ['', '  Updates to Consumer Terms and Policies', '', "  Please select how you'd like to continue", '  Your choice takes effect immediately upon confirmation.', '',
  `  ${at === 'ON' ? '❯' : ' '} 1. Accept terms · Help improve our AI models: ON`, `  ${at === 'OFF' ? '❯' : ' '} 2. Accept terms · Help improve our AI models: OFF`, '', '  Enter to confirm · Esc to cancel'].join('\r\n')
/** A pane on that screen: ↑/↓ move the pointer, Enter answers; the session starts on Enter or never. `keys` records
 *  what reached it. */
function readyPane(sessionStarts: boolean, keys: string[] = []): TermsAcceptPorts {
  const screen = new PaneScreen(120, 50)
  screen.feed(termsScreen('ON'))
  let clock = 1_000, up = true, startAt: number | undefined, rev = 0
  return {
    screen: async () => screen.read(),
    send: (k) => {
      keys.push(k)
      rev++
      if (up && (k === TERMS_DOWN || k === TERMS_UP)) screen.feed(termsScreen(k === TERMS_DOWN ? 'OFF' : 'ON'))
      if (k === TERMS_ENTER) { up = false; screen.feed('\x1b[2J\x1b[H> '); if (sessionStarts) startAt = clock }
    },
    inputRevision: () => rev, sessionStartAt: () => startAt, termsUp: () => up, claudeVersion: async () => '2.1.312',
    now: () => clock, sleep: async (ms) => { clock += ms; await screen.read() },
  }
}

const handlers = new Map<string, (e: unknown, input: unknown) => unknown>()
registerTermsAccept({ handle: (ch: string, fn: (e: unknown, input: unknown) => unknown) => { handlers.set(ch, fn) } } as never)
const fromApp = { sender: appWindow, senderFrame: appWindow.mainFrame }
const fromElsewhere = { sender: { other: true }, senderFrame: {} }

beforeEach(() => { toasts.length = 0; written.length = 0; dialogs.clear(); termsAuto = { enabled: false, training: null, changedAt: null } })
afterEach(() => { vi.useRealTimers() })

describe('519 · only the human answers the terms screen', () => {
  it('the button runs only for the app window: no event, or another sender, is refused and sends nothing', async () => {
    dialogs.set('s1', 'terms')
    expect(await runToastAction(termsAcceptAction('s1', 'ON'), 'toast-1')).toEqual({ ok: false, reason: 'not sent from the app window' })
    expect(await runToastAction(termsAcceptAction('s1', 'OFF'), 'toast-1', fromElsewhere)).toEqual({ ok: false, reason: 'Only the app window can accept terms' })
    expect(await runToastAction(termsAcceptAllAction('ON'), 'toast-1', fromElsewhere)).toEqual({ ok: false, reason: 'Only the app window can accept terms' })
    expect(written).toEqual([])
  })

  it('from the app window it answers with the real outcome (here: an unknown Claude version, so nothing is sent)', async () => {
    dialogs.set('s1', 'terms')
    const r = await runToastAction(termsAcceptAction('s1', 'OFF'), 'toast-1', fromApp)
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/not one this screen was measured on: open the pane\. Nothing was sent\.$/) })
    expect(written).toEqual([])
  })

  it('card v3: an action that does not name training on or off is refused, and nothing is sent', async () => {
    dialogs.set('s1', 'terms')
    for (const action of [`${TERMS_ACCEPT_ACTION}s1`, `${TERMS_ACCEPT_ACTION}MAYBE:s1`, `${TERMS_ACCEPT_ACTION}ON:`, 'terms:accept-all:', 'terms:accept-all:on']) {
      expect(await runToastAction(action, 'toast-1', fromApp)).toEqual({ ok: false, reason: 'Choose training on or off: nothing was sent.' })
    }
    expect(written).toEqual([])
  })

  it('the setting: OFF by default with no training chosen; it turns on only once on or off is chosen; only the app window', async () => {
    expect(TERMS_AUTO_DEFAULTS).toEqual({ enabled: false, training: null, changedAt: null })
    expect(handlers.get(TERMS_AUTO_IPC.get)!(fromElsewhere, null)).toEqual({ enabled: false, training: null, changedAt: null })
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromElsewhere, { training: 'ON' })).toMatchObject({ ok: false, settings: { enabled: false, training: null } })
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromApp, { enabled: 'yes' })).toMatchObject({ ok: false })
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromApp, { training: 'on' })).toMatchObject({ ok: false, settings: { training: null } })
    // No hidden default: on is refused until a choice is made.
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromApp, { enabled: true })).toEqual({ ok: false, error: 'Choose training on or off first', settings: { enabled: false, training: null, changedAt: null } })
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromApp, { training: 'OFF' })).toMatchObject({ ok: true, settings: { enabled: false, training: 'OFF' } })
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromApp, { enabled: true })).toMatchObject({ ok: true, settings: { enabled: true, training: 'OFF' } })
    expect(handlers.get(TERMS_AUTO_IPC.set)!(fromApp, { training: 'ON' })).toMatchObject({ ok: true, settings: { enabled: true, training: 'ON' } })
  })

  it('no HTTP route and no MCP tool names the action or the setting (agents reach only those)', () => {
    const root = join(__dirname, '..', '..', '..')
    const words = /terms:accept|terms-auto|termsAuto|setTermsAuto|TERMS_ACCEPT|TERMS_AUTO|acceptTermsForPane|acceptAllTerms|terms-accept/
    for (const f of ['src/main/services/api-server.ts', 'mcp-server/server.ts']) expect(readFileSync(join(root, f), 'utf8')).not.toMatch(words)
    // The setter and the runner are reached from the host alone (and the dialog listener's opened-screen hook).
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name) && /setTermsAuto\(|acceptTermsForPane\(|acceptAllTerms\(|termsScreenOpened\(/.test(readFileSync(p, 'utf8'))) callers.push(p.slice(root.length + 1))
      }
    }
    walk(join(root, 'src/main'))
    expect(callers.sort()).toEqual(['src/main/services/accounts/profiles.ts', 'src/main/services/agent-liveness-wiring.ts', 'src/main/services/terms-accept-host.ts'])
  })

  it('All N: one pane at a time, longest-waiting first; stops at the first that is not as expected', async () => {
    for (const id of ['a', 'b', 'c']) dialogs.set(id, 'terms')
    const order: string[] = []
    const r = await acceptAllTerms('OFF', async (id, training) => { order.push(`${id}:${training}`); return id === 'b' ? { ok: false, reason: 'Terms screen changed: open the pane. Nothing was sent.' } : { ok: true, reason: 'ok' } })
    expect(order).toEqual(['a:OFF', 'b:OFF'])
    expect(r).toEqual({ ok: false, reason: 'Accepted 1 of 3, training off. Stopped at Agent b: Terms screen changed: open the pane. Nothing was sent.' })
    // 519 rig (28 Oct): the row that was clicked left with its pane's screen before All ended, so where All stopped is
    // said on that pane (its Needs-you row is the one still up).
    expect(toasts).toEqual([expect.objectContaining({ title: 'Agent b: terms not accepted', detail: r.reason, source: { tabId: 't1', paneId: 'pane-b' } })])
    const all = await acceptAllTerms('ON', async () => ({ ok: true, reason: 'ok' }))
    expect(all).toEqual({ ok: true, reason: 'Accepted 3 of 3, training on; every session started' })
  })

  it('every outcome no row is left to show reaches the screen at once (the rig found sticky warnings kept on the board)', async () => {
    // His click accepted with the session started; accepted with no session; All stopped after one pane. The attention
    // policy shows at once only a confirmation of his own action (attention-policy-host.ts classifyToast `local`); a
    // sticky warning there is "routine", kept on the board, and the renderer also drops a sticky one of the tab on screen.
    dialogs.set('s3', 'terms')
    expect(await acceptTermsForPane('s3', 'button', 'ON', readyPane(true))).toMatchObject({ ok: true })
    expect(await acceptTermsForPane('s3', 'button', 'OFF', readyPane(false))).toMatchObject({ ok: false, noticed: true, reason: expect.stringMatching(/^Accepted, training off; session not started/) })
    dialogs.delete('s3')
    for (const id of ['a', 'b']) dialogs.set(id, 'terms')
    await acceptAllTerms('ON', async (id) => (id === 'a' ? { ok: true, reason: 'ok' } : { ok: false, reason: 'Terms screen changed: open the pane. Nothing was sent.' }))
    expect(toasts.map((t) => t.title)).toEqual(["Agent s3: Claude's new terms accepted, training on", 'Agent s3: terms accepted, training off — not finished', 'Agent b: terms not accepted'])
    for (const t of toasts) expect(classifyToast(t as never)).toMatchObject({ local: true })
    expect(toasts.slice(1).every((t) => t.ttlMs === OUTCOME_TTL_MS)).toBe(true)
    expect(OUTCOME_TTL_MS).toBeGreaterThanOrEqual(30_000)
  })

  it('All stopped at the first pane: every row is still up and the clicked one says why, so no second notice', async () => {
    for (const id of ['a', 'b']) dialogs.set(id, 'terms')
    const r = await acceptAllTerms('ON', async () => ({ ok: false, reason: 'Terms screen changed: open the pane. Nothing was sent.' }))
    expect(r).toMatchObject({ ok: false, reason: expect.stringMatching(/^Accepted 0 of 2/) })
    expect(toasts).toEqual([])
  })

  it('All stopped at a pane whose own run already posted its notice (accepted, session not started): no second one', async () => {
    for (const id of ['a', 'b']) dialogs.set(id, 'terms')
    await acceptAllTerms('ON', async (id) => (id === 'a' ? { ok: true, reason: 'ok' } : { ok: false, reason: 'Accepted, training on; session not started', noticed: true }))
    expect(toasts).toEqual([])
  })

  it('the setting OFF: a terms screen that appears is left alone; ON: it is answered after the screen settles, with its choice', async () => {
    vi.useFakeTimers()
    dialogs.set('s9', 'terms')
    termsScreenOpened('s9')
    await vi.advanceTimersByTimeAsync(AUTO_SETTLE_MS * 2)
    expect(toasts).toEqual([])
    termsAuto = { enabled: true, training: 'OFF', changedAt: 1 }
    termsScreenOpened('s9')
    await vi.advanceTimersByTimeAsync(AUTO_SETTLE_MS + 10)
    vi.useRealTimers()
    await new Promise((r) => setTimeout(r, 50))
    // Unknown version here: nothing is sent, and the founder hears why it did not run by itself.
    expect(written).toEqual([])
    expect(toasts.at(-1)).toMatchObject({ severity: 'warn', title: 'Agent s9: terms not accepted automatically (training off)' })
  })

  it('a second click while one runs on the same pane is refused (never two sequences in one pane)', async () => {
    dialogs.set('s2', 'terms')
    let release!: () => void
    const slow = new Promise<null>((r) => { release = () => r(null) })
    const ports = { screen: () => slow, send: () => {}, inputRevision: () => 0, sessionStartAt: () => undefined, termsUp: () => true, claudeVersion: async () => '2.1.312', now: () => 0, sleep: async () => {} }
    const first = acceptTermsForPane('s2', 'button', 'ON', ports)
    await new Promise((r) => setTimeout(r, 0))
    expect(await acceptTermsForPane('s2', 'button', 'OFF', ports)).toEqual({ ok: false, reason: "Already answering Agent s2's terms screen" })
    release()
    expect(await first).toMatchObject({ ok: false })
  })

  it('the action strings name the choice and the pane (the renderer finds the row by them)', () => {
    expect(termsAcceptAction('a b', 'ON')).toBe(`${TERMS_ACCEPT_ACTION}ON:a%20b`)
    expect(parseTermsAction(termsAcceptAction('a:b', 'OFF'))).toEqual({ all: false, training: 'OFF', sessionId: 'a:b' })
    expect(parseTermsAction(termsAcceptAllAction('ON'))).toEqual({ all: true, training: 'ON', sessionId: null })
    expect(parseTermsAction(`${TERMS_ACCEPT_ACTION}a`)).toBeNull()
  })

  it('the founder, card v3 ("one should be able to choose training on or off"): both choices, worded alike', () => {
    expect([termsAcceptLabel('ON'), termsAcceptLabel('OFF')]).toEqual(['Accept, training on', 'Accept, training off'])
    expect([termsAcceptAllLabel(3, 'ON'), termsAcceptAllLabel(3, 'OFF')]).toEqual(['All 3, training on', 'All 3, training off'])
    expect(TERMS_AUTO_LABEL).toBe('Accept new Claude terms automatically')
    expect(termsAcceptHow('OFF')).toBe('Workspace picks "Help improve our AI models: OFF", checks the screen shows OFF, then accepts.')
  })

  it('the button sends exactly the choice it names: OFF moves the pointer down first, ON answers the default', async () => {
    dialogs.set('s4', 'terms')
    const off: string[] = [], on: string[] = []
    expect(await acceptTermsForPane('s4', 'button', 'OFF', readyPane(true, off))).toMatchObject({ ok: true, reason: 'Accepted, training off; session started' })
    expect(await acceptTermsForPane('s4', 'button', 'ON', readyPane(true, on))).toMatchObject({ ok: true, reason: 'Accepted, training on; session started' })
    expect(off).toEqual([TERMS_DOWN, TERMS_ENTER])
    expect(on).toEqual([TERMS_ENTER])
  })
})

/**
 * Kip G.'s review (28 Oct), R2: the setting's own run stops when the setting is turned off or its choice changed while it
 * runs, before its next key: during the settle pause before Enter, during a screen read, before the arrow. A button is the
 * human's own click: the setting does not touch it.
 */
describe("519 r4 · turning the setting off stops its run in flight", () => {
  const on = (training: 'ON' | 'OFF') => { termsAuto = { enabled: true, training, changedAt: 1 } }
  const setting = (patch: Record<string, unknown>) => handlers.get(TERMS_AUTO_IPC.set)!(fromApp, patch)

  it('turned off during the second screen read (X-r3): no Enter', async () => {
    for (const want of ['ON', 'OFF'] as const) {
      dialogs.set('s9', 'terms'); on(want)
      const keys: string[] = []
      const p = readyPane(true, keys)
      const read = p.screen
      let n = 0
      p.screen = async () => { const snap = await read(); if (++n === (want === 'ON' ? 2 : 3)) setting({ enabled: false }); return snap }
      expect(await acceptTermsForPane('s9', 'auto', want, p)).toEqual({ ok: false, reason: 'The setting changed while the pane was being answered: nothing was accepted.' })
      expect(keys).not.toContain(TERMS_ENTER)
    }
  })

  it('turned off during the settle pause before Enter: no Enter', async () => {
    dialogs.set('s9', 'terms'); on('OFF')
    const keys: string[] = []
    const p = readyPane(true, keys)
    const sleep = p.sleep
    p.sleep = async (ms) => { await sleep(ms); if (ms === STABLE_GAP_MS) setting({ enabled: false }) }
    expect(await acceptTermsForPane('s9', 'auto', 'OFF', p)).toMatchObject({ ok: false })
    expect(keys).toEqual([TERMS_DOWN])
  })

  it('its choice changed mid-run (OFF to ON): the run for OFF stops before its arrow', async () => {
    dialogs.set('s9', 'terms'); on('OFF')
    const keys: string[] = []
    const p = readyPane(true, keys)
    const read = p.screen
    p.screen = async () => { const snap = await read(); setting({ training: 'ON' }); return snap }
    expect(await acceptTermsForPane('s9', 'auto', 'OFF', p)).toMatchObject({ ok: false })
    expect(keys).toEqual([])
  })

  it('turned off and on again mid-run still stops it (the run belongs to the setting as it was)', async () => {
    dialogs.set('s9', 'terms'); on('ON')
    const keys: string[] = []
    const p = readyPane(true, keys)
    const read = p.screen
    p.screen = async () => { const snap = await read(); setting({ enabled: false }); setting({ enabled: true }); return snap }
    expect(await acceptTermsForPane('s9', 'auto', 'ON', p)).toMatchObject({ ok: false })
    expect(keys).toEqual([])
  })

  it("the setting does not touch a button's run (the click is its own authorization)", async () => {
    dialogs.set('s9', 'terms'); on('OFF')
    const keys: string[] = []
    const p = readyPane(true, keys)
    const read = p.screen
    p.screen = async () => { const snap = await read(); setting({ enabled: false }); return snap }
    expect(await acceptTermsForPane('s9', 'button', 'OFF', p)).toMatchObject({ ok: true })
    expect(keys).toEqual([TERMS_DOWN, TERMS_ENTER])
  })

  it('an automatic run with the setting already off, or on with the other choice, sends nothing', async () => {
    dialogs.set('s9', 'terms')
    for (const before of [() => { termsAuto = { enabled: false, training: 'ON', changedAt: 1 } }, () => on('OFF')]) {
      before()
      const keys: string[] = []
      expect(await acceptTermsForPane('s9', 'auto', 'ON', readyPane(true, keys))).toMatchObject({ ok: false })
      expect(keys).toEqual([])
    }
  })
})
