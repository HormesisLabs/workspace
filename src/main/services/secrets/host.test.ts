import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const dir = mkdtempSync(join(tmpdir(), 'hw306-host-'))

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, params: unknown) => Promise<unknown>>(),
  prefixes: new Map<string, (action: string, toastId: string, event: unknown) => Promise<void> | void>(),
  toasts: [] as unknown[],
  resolved: [] as string[],
  queued: [] as Array<{ id: string; text: string; meta: unknown }>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  logs: [] as string[],
  ever: [] as unknown[],
  mainFrame: { id: 'top' },
}))

vi.mock('electron', () => {
  const sender = { mainFrame: h.mainFrame, send: (channel: string, payload: unknown) => { h.ever.push(payload); h.sent.push({ channel, payload }) } }
  const win = { isMinimized: () => false, restore: () => undefined, focus: () => undefined, webContents: sender }
  return {
    app: { getPath: () => dir },
    BrowserWindow: { getAllWindows: () => [win], fromWebContents: (wc: unknown) => (wc === sender ? win : null) },
    ipcMain: { handle: (ch: string, fn: (e: unknown, p: unknown) => Promise<unknown>) => h.handlers.set(ch, fn) },
    // A reversible stand-in for safeStorage: ciphertext never equals or contains the plaintext.
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from([...s].reverse().join('')),
      decryptString: (b: Buffer) => [...b.toString()].reverse().join(''),
    },
    __sender: sender,
  }
})
vi.mock('../logger', () => ({ getLogger: () => ({ info: (m: string) => h.logs.push(m), warn: (m: string) => h.logs.push(m), error: (m: string) => h.logs.push(m), debug: (m: string) => h.logs.push(m) }) }))
vi.mock('../toast', () => ({ pushToast: (p: unknown) => { h.ever.push(p); h.toasts.push(p); return `key-${h.toasts.length}` }, resolveAttentionNotice: (k: string) => h.resolved.push(k) }))
// 439 s1 r2: secrets toast actions are sender-checked (they get the TOAST_ACTION event).
vi.mock('../toast-actions', () => ({ registerSenderCheckedToastActionPrefix: (p: string, fn: (a: string, t: string, e: unknown) => void) => { h.prefixes.set(p, fn); return () => undefined } }))
vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({ PATH: '/bin' }) }))
vi.mock('../pty-manager', () => ({
  ptyManager: {
    getSession: () => ({}),
    queueInput: (id: string, text: string, meta: unknown) => { h.ever.push(text); h.queued.push({ id, text, meta }); return { delivery: Promise.resolve(), decided: Promise.resolve() } },
  },
}))

const { startSecrets, secretsStore, raiseSecretCard } = await import('./host')
const { secretAskOf, secretAskTask } = await import('../../../shared/secret-ask')
const { classifyNeedsYou } = await import('../../../shared/needs-you-class')
const { redactSecrets, resetRedactorForTest } = await import('./redactor')
const { IPC } = await import('../../../shared/ipc-channels')
const electron = await import('electron') as unknown as { __sender: { mainFrame: unknown } }

const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })

afterAll(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.queued.length = 0; h.sent.length = 0 })

startSecrets()

async function newRequest(name: string) {
  const { request } = await secretsStore().request({ projectId: 'p1', projectName: 'Acme', name, purpose: 'call the test API', scope: 'project', destinations: ['exec', 'railway'], railway: { service: 'api' }, requesterPaneId: 'pane-a', requesterSessionId: 'sess-a', requestedBy: 'Nora' })
  return request
}

describe('306 host: the human card, the masked dialog IPC, no value anywhere but the store', () => {
  it('raises a declared secret escalation with Enter/Decline buttons and no value', async () => {
    const r = await newRequest('CARD_KEY')
    expect(raiseSecretCard(r, { again: false })).toEqual({ surfaced: true })
    const card = h.toasts[0] as { agentNotice: Parameters<typeof classifyNeedsYou>[0]; actions: Array<{ action: string }>; ttlMs: number }
    expect(classifyNeedsYou(card.agentNotice)).toMatchObject({ ask: true, kind: 'escalation', need: 'secret' })
    expect(card.ttlMs).toBe(0)
    expect(card.actions.map((a) => a.action)).toEqual([`secrets:enter:${r.id}`, `secrets:decline:${r.id}`])
    expect(raiseSecretCard(r, { again: true })).toEqual({ surfaced: true })
    expect(h.toasts).toHaveLength(1) // already up: no second flash
  })

  it('433: the card is the contract every Needs-you surface reads (its own Enter action, the name exactly in its title)', async () => {
    const r = await newRequest('HW_R2_ACCESS_KEY_ID')
    raiseSecretCard(r, { again: false })
    const card = h.toasts[0] as { title: string; actions: Array<{ action: string }> }
    expect(secretAskOf({ id: 'toast-1', ...card })).toEqual({ toastId: 'toast-1', requestId: r.id, rotate: false })
    expect(secretAskTask(card.title)).toEqual({ name: 'HW_R2_ACCESS_KEY_ID', project: 'Acme' })
  })

  it('Enter secret… sends the dialog metadata only', async () => {
    const r = await newRequest('META_KEY')
    await h.prefixes.get('secrets:enter:')!(`secrets:enter:${r.id}`, 'toast-1', topFrame())
    expect(h.sent).toEqual([{ channel: IPC.SECRETS_PROMPT, payload: expect.objectContaining({ requestId: r.id, name: 'META_KEY', requestedBy: 'Nora', destinations: ['exec', 'railway'] }) }])
  })

  it('refuses a submit from a subframe (a component iframe) and stores nothing', async () => {
    const r = await newRequest('FRAME_KEY')
    const res = await h.handlers.get(IPC.SECRETS_SUBMIT)!(subFrame(), { requestId: r.id, value: FAKE })
    expect(res).toEqual({ ok: false, error: 'Not allowed from this frame.' })
    expect((await secretsStore().getRequest(r.id))?.status).toBe('pending')
  })

  it('a top-frame submit stores encrypted, retires the card, tells the asker by name, and starts redacting', async () => {
    const r = await newRequest('SET_KEY')
    raiseSecretCard(r, { again: false })
    expect(redactSecrets(FAKE)).toBe(FAKE)
    const res = await h.handlers.get(IPC.SECRETS_SUBMIT)!(topFrame(), { requestId: r.id, value: FAKE })
    expect(res).toEqual({ ok: true, name: 'SET_KEY' })
    expect(redactSecrets(`x ${FAKE}`)).toBe('x [secret:SET_KEY]')
    expect(h.resolved).toContain('key-1')
    expect(h.queued).toEqual([{ id: 'sess-a', text: expect.stringContaining('SET_KEY is set'), meta: { source: 'secrets', hookOnly: true } }])
    const disk = readdirSync(join(dir, 'secrets')).map((f) => readFileSync(join(dir, 'secrets', f), 'utf8')).join('\n')
    expect(disk).toContain('SET_KEY')
    expect(disk).not.toContain(FAKE)
    // A short value is refused with a reason, and never echoed.
    const r2 = await newRequest('SHORT_KEY')
    const bad = await h.handlers.get(IPC.SECRETS_SUBMIT)!(topFrame(), { requestId: r2.id, value: 'abc' }) as { ok: boolean; error: string }
    expect(bad.ok).toBe(false)
    expect(bad.error).not.toContain('abc')
  })

  it('Decline closes the request and tells the asker', async () => {
    const r = await newRequest('NO_KEY')
    await h.prefixes.get('secrets:decline:')!(`secrets:decline:${r.id}`, 'toast-1', topFrame())
    expect((await secretsStore().getRequest(r.id))?.status).toBe('declined')
    expect(h.queued[0].text).toMatch(/declined to give NO_KEY/)
  })

  it('nothing it logged, toasted, sent or queued carries the value', () => {
    const everything = JSON.stringify([h.logs, h.ever])
    expect(h.ever.length).toBeGreaterThan(4)
    expect(everything).not.toContain(FAKE)
  })
})
