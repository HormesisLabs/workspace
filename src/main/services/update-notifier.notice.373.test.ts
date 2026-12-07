import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlatform } from './platform.testutil'

/**
 * 373 (369's fresh-install test): "Update available — v1.0.1" was filed to the digest (`attention: release → digest`), so
 * a new user was never told an update was downloading; "Update ready" (Restart now) was held there too. The updater's own
 * notices go out at once, in the app, quietly (no OS banner). Driven through the real update-notifier (electron-updater
 * stubbed) and the real attention policy with its defaults.
 *
 * r2 (Nils V.'s review, P2): "at once" must still reach someone. The startup check answers before the window's page has
 * loaded (369: 0.2 s before the renderer hydrated), and a page that HAS loaded does not listen yet either: the toast
 * stack subscribes in a React effect. r1 waited for did-finish-load + 1 s only when the page was still loading and sent
 * at once just after. Now the notice waits for the page's own TOAST_LISTENING signal (the real toast-listener here).
 */

const signature = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('./update-signature', () => ({ verifyMacUpdate: signature.verify }))
const { updater, app, handle, toasts } = vi.hoisted(() => ({
  updater: { on: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn(), autoDownload: true, autoInstallOnAppQuit: true },
  app: { isPackaged: true, getVersion: vi.fn(() => '1.0.0'), on: vi.fn(), once: vi.fn(), quit: vi.fn() },
  handle: vi.fn(),
  toasts: [] as Array<Record<string, unknown>>,
}))
// A window whose page Chromium reports as loaded: r1 took that for "can show".
vi.mock('electron', () => ({ app, ipcMain: { handle }, BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { isLoading: () => false, once: () => {} } }] } }))
vi.mock('fs', async (orig) => {
  const real = await orig<typeof import('fs')>()
  const api = { ...real, existsSync: (p: string) => p.endsWith('app-update.yml') || real.existsSync(p) }
  return { ...api, default: api }
})
vi.mock('electron-updater', () => ({ autoUpdater: updater, default: { autoUpdater: updater } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))
vi.mock('./toast', () => ({ pushToast: vi.fn((p: Record<string, unknown>) => { toasts.push(p) }) }))
vi.mock('./tab-store', () => ({ tabStore: { restartAgentPanes: vi.fn() } }))

import { AttentionPolicyHost } from './attention-policy-host'
import { ATTENTION_DEFAULTS } from '../../shared/attention-policy'

usePlatform('darwin') // the updater is macOS-only by design; these tests are about that behaviour
beforeEach(() => {
  vi.stubGlobal('__HW_OFFICIAL_UPDATES__', true)
  vi.resetModules(); vi.clearAllMocks(); toasts.length = 0; vi.stubEnv('HORMESIS_E2E', '0')
  signature.verify.mockResolvedValue(undefined)
  updater.checkForUpdates.mockResolvedValue(undefined)
  ;(process as { resourcesPath?: string }).resourcesPath = '/nonexistent/373/Resources'
})

const route = (p: Record<string, unknown>) => {
  // 12:00 on a weekday: not off-hours, normal mode.
  const h = new AttentionPolicyHost({ policy: () => ATTENTION_DEFAULTS, save: async () => ({}), audit: () => {}, now: () => new Date(2026, 9, 8, 12, 0).getTime(), emitDigest: () => {} })
  return h.apply(p as never)
}

/** A window's page as main sees it (webContents): its events, and whether it is gone. */
function page() {
  const on = new Map<string, Array<(...a: unknown[]) => void>>()
  const add = (ev: string, cb: (...a: unknown[]) => void) => { on.set(ev, [...(on.get(ev) ?? []), cb]) }
  const wc = { destroyed: false, isDestroyed: () => wc.destroyed, on: add, once: add, emit: (ev: string, ...a: unknown[]) => { for (const cb of on.get(ev) ?? []) cb({}, ...a) } }
  return wc
}
/** The updater started, with the SAME toast-listener instance it uses (modules are reset per test). */
async function started() {
  const listener = await import('./toast-listener')
  await (await import('./update-notifier')).startUpdateNotifier()
  const fire = (ev: string, version: string) => updater.on.mock.calls.find((c) => c[0] === ev)![1]({ version })
  const shown = (title: string) => toasts.filter((t) => t.title === title)
  return { fire, shown, listening: (wc: ReturnType<typeof page>, on = true) => listener.noteToastListener(wc as never, on) }
}

it("460 default:release: update availability and readiness enter the digest without an interrupt", async () => {
  const u = await started()
  u.listening(page())
  u.fire('update-available', '1.0.1')
  u.fire('update-downloaded', '1.0.1')
  await vi.waitFor(() => expect(u.shown('Update ready — v1.0.1')).toHaveLength(1))
  const available = u.shown('Update available — v1.0.1')[0]
  const ready = u.shown('Update ready — v1.0.1')[0]
  for (const t of [available, ready]) {
    const r = route(t)
    expect(r.decision.channel, String(t.title)).toBe('digest')
    expect(r.payload, String(t.title)).toBeNull()
  }
  expect((ready.actions as Array<{ action: string }>).map((a) => a.action)).toContain('restart-and-install')
})

it('a release event that is not the app\'s own update keeps the digest default', () => {
  expect(route({ severity: 'info', title: 'founder.282 built', attentionClass: 'release' }).decision.channel).toBe('digest')
})

describe('373 r2: an update notice goes out when a page listens for it, once', () => {
  it('found before the page has loaded, while it loads, and just after it loaded: held, however long, until the page says it listens', async () => {
    vi.useFakeTimers()
    const u = await started()
    u.fire('update-available', '1.0.2')
    // No delay stands in for the signal: page loading, loaded, loaded for a minute.
    for (const ms of [0, 200, 1_000, 60_000]) {
      await vi.advanceTimersByTimeAsync(ms)
      expect(u.shown('Update available — v1.0.2'), `after ${ms} ms without a listener`).toHaveLength(0)
    }
    u.listening(page())
    expect(u.shown('Update available — v1.0.2')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(u.shown('Update available — v1.0.2'), 'once').toHaveLength(1)
    vi.useRealTimers()
  })

  it('a page already listening: shown in the same tick', async () => {
    const u = await started()
    u.listening(page())
    u.fire('update-available', '1.0.3')
    expect(u.shown('Update available — v1.0.3')).toHaveLength(1)
  })

  it('"available" and "ready" both found before anyone listens: both shown, in order, once each', async () => {
    const u = await started()
    u.fire('update-available', '1.0.4')
    u.fire('update-downloaded', '1.0.4')
    await vi.waitFor(() => expect(signature.verify).toHaveBeenCalled())
    await Promise.resolve(); await Promise.resolve()
    expect(toasts).toHaveLength(0)
    const wc = page()
    u.listening(wc); u.listening(wc)
    expect(toasts.map((t) => t.title)).toEqual(['Update available — v1.0.4', 'Update ready — v1.0.4'])
  })

  it('the page reloads (its listener died with the old document): held again until the new page listens', async () => {
    const u = await started()
    const wc = page()
    u.listening(wc)
    wc.emit('did-start-navigation', 'file:///index.html', false, true)
    u.fire('update-available', '1.0.5')
    expect(u.shown('Update available — v1.0.5')).toHaveLength(0)
    u.listening(wc)
    expect(u.shown('Update available — v1.0.5')).toHaveLength(1)
  })

  it('an in-page navigation or a sub-frame load is not a reload; unsubscribing and a closed window are', async () => {
    const u = await started()
    const wc = page()
    u.listening(wc)
    wc.emit('did-start-navigation', 'file:///index.html#x', true, true)
    wc.emit('did-start-navigation', 'https://example.test/frame', false, false)
    u.fire('update-available', '1.0.6')
    expect(u.shown('Update available — v1.0.6'), 'still listening').toHaveLength(1)
    u.listening(wc, false)
    u.fire('update-available', '1.0.7')
    expect(u.shown('Update available — v1.0.7'), 'unsubscribed').toHaveLength(0)
    const closed = page(); closed.destroyed = true
    u.listening(closed)
    expect(u.shown('Update available — v1.0.7'), 'a destroyed page is no listener').toHaveLength(0)
    u.listening(page())
    expect(u.shown('Update available — v1.0.7')).toHaveLength(1)
  })
})
