import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** 443 r1 (PM rules 2, 3, 5): the founder's secret card is truthful (`surfaced`), comes back after it was lost and after a
 *  restart, and he can replace a stored value himself. The harness is host.test.ts's, with a toast stand-in that keeps
 *  open cards and tells listeners when one is retired (as toast.ts `onAttentionResolved`). */
const dir = mkdtempSync(join(tmpdir(), 'hw443-host-'))

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, params: unknown) => Promise<unknown>>(),
  prefixes: new Map<string, (action: string, toastId: string, e: unknown) => Promise<void> | void>(),
  toasts: [] as Array<{ agentNotice?: { incidentId?: string }; title?: string }>,
  open: new Set<string>(),
  listeners: [] as Array<(key: string) => void>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  mainFrame: { id: 'top' },
  told: [] as Array<{ to: string; text: string }>,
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
vi.mock('../pty-manager', () => ({ ptyManager: { getSession: () => ({}), queueInput: (to: string, text: string) => { h.told.push({ to, text }); return { delivery: Promise.resolve(), decided: Promise.resolve() } } } }))

const { startSecrets, secretsStore, raiseSecretCard, reraisePendingSecretCards, submitSecret } = await import('./host')
const { IPC } = await import('../../../shared/ipc-channels')
const toast = await import('../toast') as unknown as { __retire: (k: string) => void }
const electron = await import('electron') as unknown as { __sender: unknown }
const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })

afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.sent.length = 0 })

let n = 0
const ask = async (name = `TOKEN_${++n}`, who = { pane: 'pane-a', session: 'sess-a', agent: 'Nora' }) => secretsStore().request({
  projectId: 'p443', projectName: 'Roboshop', name, purpose: 'post the ads report', scope: 'project', destinations: ['exec'],
  requesterPaneId: who.pane, requesterSessionId: who.session, requestedBy: who.agent,
})
const incidents = () => h.toasts.map((t) => t.agentNotice?.incidentId)

describe('443 r1: the secret card is truthful and comes back', () => {
  it('rule 2: a re-request while the card is up flashes nothing; once the card is retired elsewhere it is raised again, as a new incident', async () => {
    const { request } = await ask()
    expect(raiseSecretCard(request, { again: false })).toEqual({ surfaced: true })
    expect(raiseSecretCard(request, { again: true }), 'its card is up: no second flash').toEqual({ surfaced: true })
    expect(incidents()).toEqual([`secret:${request.id}`])
    // Retired by someone else (before r1: archived-asks handing it to a lead; or any sweep).
    toast.__retire(`key:secret:${request.id}`)
    expect(raiseSecretCard(request, { again: true })).toEqual({ surfaced: true })
    expect(incidents(), 'raised again, as a NEW incident (pushToast folds a 24 h repeat into a card that is gone)').toEqual([`secret:${request.id}`, `secret:${request.id}:2`])
    expect(h.open.has(`key:secret:${request.id}:2`)).toBe(true)
  })

  it('rule 3: at start, every pending, unexpired request is raised again; set or expired ones are not', async () => {
    const pending = (await ask()).request
    const done = (await ask()).request
    expect((await submitSecret(done.id, 'fake-sk-TEST-443-NOT-REAL')).ok).toBe(true)
    h.toasts.length = 0
    await reraisePendingSecretCards()
    expect(incidents()).toContain(`secret:${pending.id}`)
    expect(incidents().some((i) => i?.startsWith(`secret:${done.id}`))).toBe(false)
  })
})

describe('443 r1 rule 5: the founder replaces a stored value himself', () => {
  beforeEach(() => { startSecrets() })
  it('lists names only, and Replace value… opens the masked dialog for a rotation in his name (no agent, no card)', async () => {
    const { request } = await ask('META_ADS_TOKEN')
    expect((await submitSecret(request.id, 'fake-sk-TEST-0443-OLD-VALUE')).ok).toBe(true)
    const list = await h.handlers.get(IPC.SECRETS_LIST_FOUNDER)!(topFrame(), { projectId: 'p443' }) as { secrets: Array<Record<string, unknown>> }
    expect(list.secrets.map((s) => s.name)).toContain('META_ADS_TOKEN')
    expect(JSON.stringify(list)).not.toContain('OLD-VALUE')
    h.toasts.length = 0; h.sent.length = 0
    expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(), { projectId: 'p443', name: 'META_ADS_TOKEN' })).toEqual({ ok: true })
    const prompt = h.sent.find((s) => s.channel === IPC.SECRETS_PROMPT)?.payload as { kind: string; name: string; requestId: string; requestedBy: string }
    expect(prompt).toMatchObject({ kind: 'rotate', name: 'META_ADS_TOKEN', requestedBy: 'you' })
    expect(h.toasts, 'no card: he is already looking at the dialog').toEqual([])
    expect((await submitSecret(prompt.requestId, 'fake-sk-TEST-0443-NEW-VALUE')).ok).toBe(true)
    expect((await secretsStore().list('p443')).secrets.find((s) => s.name === 'META_ADS_TOKEN')?.last4).toBe('ALUE')
  })
  it('r2 ruling 2: an agent\'s open rotation is superseded by his Replace, and that agent is told', async () => {
    const name = 'NORA_ROTATE_443'
    const { request } = await ask(name)
    expect((await submitSecret(request.id, 'fake-sk-TEST-0443-OLD-VALUE')).ok).toBe(true)
    const nora = await secretsStore().rotate('p443', name, { paneId: 'pane-n', sessionId: 'sess-nora', agent: 'Nora', projectName: 'Roboshop' })
    expect(nora.ok).toBe(true)
    h.sent.length = 0; h.told.length = 0
    expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(), { projectId: 'p443', name })).toEqual({ ok: true })
    const prompt = h.sent.find((s) => s.channel === IPC.SECRETS_PROMPT)?.payload as { requestId: string; requestedBy: string }
    expect(prompt).toMatchObject({ requestedBy: 'you', requestId: nora.ok ? nora.request.id : '' })
    expect(h.told.find((t) => t.to === 'sess-nora')?.text).toMatch(new RegExp(`The human is replacing ${name}'s value themselves`))
  })

  it('r2 ruling 3: a shared key\'s row is listed as shared, and its Replace opens the founder\'s shared rotation', async () => {
    const name = 'SHARED_443'
    const { request } = await ask(name)
    expect((await submitSecret(request.id, 'fake-sk-TEST-0443-SHARED-VALUE')).ok).toBe(true)
    expect((await secretsStore().orgPromote('p443', name, { projects: ['p443', 'p-other'] })).ok).toBe(true)
    const list = await h.handlers.get(IPC.SECRETS_LIST_FOUNDER)!(topFrame(), { projectId: 'p443' }) as { secrets: Array<Record<string, unknown>> }
    expect(list.secrets.find((s) => s.name === name)).toMatchObject({ org: true, shared: 2 })
    h.sent.length = 0
    expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(), { projectId: 'p443', name })).toEqual({ ok: true })
    expect(h.sent.find((s) => s.channel === IPC.SECRETS_PROMPT)?.payload).toMatchObject({ kind: 'rotate', name, org: true, requestedBy: 'you' })
  })

  it('refuses a subframe, an unknown name and a bad request', async () => {
    expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(subFrame(), { projectId: 'p443', name: 'META_ADS_TOKEN' })).toMatchObject({ ok: false })
    expect(await h.handlers.get(IPC.SECRETS_LIST_FOUNDER)!(subFrame(), { projectId: 'p443' })).toHaveProperty('error')
    expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(), { projectId: 'p443', name: 'NOPE' })).toMatchObject({ ok: false })
    expect(await h.handlers.get(IPC.SECRETS_REPLACE)!(topFrame(), { projectId: 'p443' })).toMatchObject({ ok: false, error: 'Bad request.' })
  })
})
