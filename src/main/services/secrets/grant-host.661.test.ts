import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** 661 r2: the grant card (a stored secret gains a destination) is answered by the HUMAN only: the app's top frame,
 *  on a card main itself raised. An agent's HTTP route can only ask. The harness is hana-host.443's. Fakes only. */
const dir = mkdtempSync(join(tmpdir(), 'hw661-host-'))

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, params: unknown) => Promise<unknown>>(),
  prefixes: new Map<string, (action: string, toastId: string, e: unknown) => Promise<void> | void>(),
  toasts: [] as Array<{ agentNotice?: { incidentId?: string }; title?: string; actions?: Array<{ label: string; action: string }> }>,
  open: new Set<string>(),
  listeners: [] as Array<(key: string) => void>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  mainFrame: { id: 'top' },
}))

vi.mock('electron', () => {
  const sender = { mainFrame: h.mainFrame, send: (channel: string, payload: unknown) => { h.sent.push({ channel, payload }) } }
  const win = { isMinimized: () => false, restore: () => undefined, focus: () => undefined, webContents: sender }
  return {
    app: { getPath: () => dir },
    BrowserWindow: { getAllWindows: () => [win], fromWebContents: (wc: unknown) => (wc === sender ? win : null) },
    ipcMain: { handle: (ch: string, fn: (e: unknown, p: unknown) => Promise<unknown>) => h.handlers.set(ch, fn) },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s: string) => Buffer.from([...s].reverse().join('')),
      decryptString: (b: Buffer) => [...b.toString()].reverse().join(''),
    },
    __sender: sender,
  }
})
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined }) }))
vi.mock('../toast', () => {
  const retire = (k: string) => { h.open.delete(k); for (const l of h.listeners) l(k) }
  return {
    pushToast: (p: { agentNotice?: { incidentId?: string } }) => { h.toasts.push(p); const key = `key:${p.agentNotice?.incidentId}`; h.open.add(key); return key },
    resolveAttentionNotice: retire,
    onAttentionResolved: (fn: (k: string) => void) => { h.listeners.push(fn); return () => undefined },
    __retire: retire,
  }
})
vi.mock('../toast-actions', () => ({ registerSenderCheckedToastActionPrefix: (p: string, fn: (a: string, t: string, e: unknown) => void) => { h.prefixes.set(p, fn); return () => undefined } }))
vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({ PATH: '/bin' }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSession: () => ({}), queueInput: () => ({ delivery: Promise.resolve(), decided: Promise.resolve() }) } }))

const { startSecrets, secretsStore, raiseSecretCard, submitSecret } = await import('./host')
const { secretAskOf, secretAskTask } = await import('../../../shared/secret-ask')
const { IPC } = await import('../../../shared/ipc-channels')
const electron = await import('electron') as unknown as { __sender: unknown }
const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.sent.length = 0 })


const FAKE = 'fake-grant-TEST-0000-NOT-REAL'
const who = { projectId: 'p661', projectName: 'ToneHill', purpose: 'write it to .env for the review script', scope: 'project' as const, requesterPaneId: 'pane-w', requesterSessionId: 'sess-w', requestedBy: 'Will G.' }
let n = 0
async function storedThenAsked() {
  const name = `ASC_ID_${++n}`
  const { request } = await secretsStore().request({ ...who, name, destinations: ['exec'] })
  expect(await submitSecret(request.id, FAKE)).toMatchObject({ ok: true })
  const asked = await secretsStore().askGrant({ ...who, name, destinations: ['exec', 'env-file'] })
  if (!asked?.ok) throw new Error('no grant ask')
  return { name, request: asked.request }
}
const destinations = async (name: string) => (await secretsStore().list('p661')).secrets.find((s) => s.name === name)?.destinations
const ipc = (ch: string, e: unknown, p: unknown) => h.handlers.get(ch)!(e, p)

describe('661: the grant card is the human\'s to answer', () => {
  beforeEach(() => { startSecrets() })

  it('the card: "New use for NAME · Project", Allow / Details / Decline, read by every Needs-you surface', async () => {
    const { name, request } = await storedThenAsked()
    expect(raiseSecretCard(request)).toEqual({ surfaced: true })
    const card = h.toasts.at(-1)!
    expect(card.title).toBe(`New use for ${name} · ToneHill`)
    expect(card.actions?.map((a) => a.label)).toEqual(['Allow', 'Details…', 'Decline'])
    expect(secretAskOf({ id: 't1', title: card.title, actions: card.actions })).toMatchObject({ requestId: request.id, rotate: false })
    expect(secretAskTask(card.title)).toEqual({ name, project: 'ToneHill' })
    expect(JSON.stringify(card)).not.toContain(FAKE)
    // Details opens main's dialog with what would be added, never a value field's worth of data.
    await h.prefixes.get('secrets:enter:')!(`secrets:enter:${request.id}`, 't1', topFrame())
    expect(h.sent.find((s) => s.channel === IPC.SECRETS_PROMPT)?.payload).toMatchObject({ kind: 'grant', name, adds: ['env-file'] })
  })

  it('only the top frame, on a card main raised, can allow: a subframe, a foreign sender and an unraised request change nothing', async () => {
    const { name, request } = await storedThenAsked()
    // Not raised yet: even the top frame cannot allow a request id main never showed.
    expect(await ipc(IPC.SECRETS_ALLOW, topFrame(), { requestId: request.id })).toEqual({ ok: false, error: 'Unknown request.' })
    raiseSecretCard(request)
    for (const e of [{}, subFrame(), { sender: {}, senderFrame: h.mainFrame }, { sender: electron.__sender }]) {
      await h.prefixes.get('secrets:allow:')!(`secrets:allow:${request.id}`, 't1', e)
      expect(await ipc(IPC.SECRETS_ALLOW, e, { requestId: request.id })).toEqual({ ok: false, error: 'Not allowed from this frame.' })
    }
    expect(await destinations(name)).toEqual(['exec'])
    expect(await ipc(IPC.SECRETS_ALLOW, topFrame(), { requestId: request.id })).toEqual({ ok: true })
    expect(await destinations(name)).toEqual(['exec', 'env-file'])
    // Answered: its card is gone and a second Allow does nothing.
    expect(await ipc(IPC.SECRETS_ALLOW, topFrame(), { requestId: request.id })).toMatchObject({ ok: false })
  })

  it('Allow from the card\'s own button works; Decline leaves the grant as it was', async () => {
    const a = await storedThenAsked()
    raiseSecretCard(a.request)
    await h.prefixes.get('secrets:allow:')!(`secrets:allow:${a.request.id}`, 't1', topFrame())
    expect(await destinations(a.name)).toEqual(['exec', 'env-file'])
    const d = await storedThenAsked()
    raiseSecretCard(d.request)
    await h.prefixes.get('secrets:decline:')!(`secrets:decline:${d.request.id}`, 't2', topFrame())
    expect(await destinations(d.name)).toEqual(['exec'])
    expect((await secretsStore().getRequest(d.request.id))?.status).toBe('declined')
  })
})
