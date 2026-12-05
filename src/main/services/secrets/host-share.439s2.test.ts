import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 439 s2: the Electron side of a lead's share. The human hears it as information ("the agent shared ELEVENLABS_API_KEY with
 * BirdBite", Undo), never as a card; Undo, from the toast or the Keys tab, and "Founder only" answer only the app's top
 * frame; the sharing lead hears an Undo. Copied harness of org-host.439.test.ts. Made-up values only.
 */
const FAKE = 'fake-sk-SHARE-0000-NOT-REAL'
const dir = mkdtempSync(join(tmpdir(), 'hw439s2-host-'))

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

const { startSecrets, secretsStore, secretsApiHost } = await import('./host')
const { resetRedactorForTest } = await import('./redactor')
const { IPC } = await import('../../../shared/ipc-channels')
const { ORG_PROJECT, SECRET_UNDO_SHARE_ACTION } = await import('../../../shared/secrets')
const electron = await import('electron') as unknown as { __sender: { mainFrame: unknown } }

const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })
const ipc = (ch: string, frame: unknown, params?: unknown) => h.handlers.get(ch)!(frame, params)
const host = secretsApiHost({ caller: () => ({ paneId: null, sessionId: null, projectId: null }), project: () => ({ ok: false, error: 'none' }) as never })

afterAll(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.queued.length = 0; h.resolved.length = 0 })

startSecrets()

/** A Roboshop key the founder typed, then shared by Roboshop's lead (the store call the share route makes). */
async function leadShares(name: string) {
  const { request } = await secretsStore().request({ projectId: 'p1', projectName: 'Roboshop', name, purpose: 'voiceovers', scope: 'project', destinations: ['exec'], requesterPaneId: 'pane-u', requesterSessionId: 'sess-u', requestedBy: 'Uma D.' })
  await ipc(IPC.SECRETS_SUBMIT, topFrame(), { requestId: request.id, value: FAKE })
  const r = await secretsStore().agentShare({ projectId: 'p1', name, toProjects: ['p2'], agent: 'Uma D.', paneId: 'pane-u', sessionId: 'sess-u', projectNames: { p1: 'Roboshop', p2: 'BirdBite' } })
  if (!r.ok) throw new Error(r.error)
  host.sharedNotice!(r.record, { p1: 'Roboshop', p2: 'BirdBite' })
  return r.record
}

describe('439 s2 host: the share toast, Undo, founder only', () => {
  it('the human is told, as information: "Uma D. shared ELEVENLABS_API_KEY with BirdBite" with Undo; no card, no value', async () => {
    const rec = await leadShares('ELEVENLABS_API_KEY')
    expect(h.toasts).toHaveLength(1)
    const t = h.toasts[0] as { severity: string; title: string; detail: string; ttlMs: number; agentNotice?: unknown; actions: Array<{ label: string; action: string }> }
    expect(t.title).toBe('Uma D. shared ELEVENLABS_API_KEY with BirdBite')
    expect(t.severity).toBe('info')
    expect(t.agentNotice).toBeUndefined() // not a Needs-you ask: nothing waits on the human
    expect(t.ttlMs).toBeGreaterThan(0)
    expect(t.actions).toEqual([{ label: 'Undo', action: `${SECRET_UNDO_SHARE_ACTION}${rec.id}` }])
    expect(t.detail).toMatch(/From Roboshop/)
    expect(JSON.stringify(h.ever)).not.toContain(FAKE)
  })

  it('Undo from the toast: ignored from any frame but the app\'s top frame; from it, undone, the toast retired, the lead told', async () => {
    const rec = await leadShares('UNDO_TOAST_KEY')
    const action = h.prefixes.get(SECRET_UNDO_SHARE_ACTION)!
    await action(`${SECRET_UNDO_SHARE_ACTION}${rec.id}`, 'toast-1', subFrame())
    expect((await secretsStore().orgSnapshot()).keys.map((k) => k.name)).toContain('UNDO_TOAST_KEY')
    await action(`${SECRET_UNDO_SHARE_ACTION}${rec.id}`, 'toast-1', topFrame())
    const snap = await secretsStore().orgSnapshot()
    expect(snap.keys.map((k) => k.name)).not.toContain('UNDO_TOAST_KEY')
    expect(snap.projectKeys.map((k) => k.name)).toContain('UNDO_TOAST_KEY')
    expect(h.resolved).toContain('key-1')
    expect(h.queued).toContainEqual(expect.objectContaining({ id: 'sess-u', text: expect.stringMatching(/The human undid your share of UNDO_TOAST_KEY with p2/) }))
  })

  it('the Keys tab\'s Undo and "Founder only" answer only the top frame', async () => {
    const rec = await leadShares('UNDO_TAB_KEY')
    expect(await ipc(IPC.ORG_UNDO_SHARE, subFrame(), { id: rec.id })).toMatchObject({ ok: false })
    expect(await ipc(IPC.ORG_FOUNDER_ONLY, subFrame(), { projectId: ORG_PROJECT, name: 'UNDO_TAB_KEY', on: true })).toMatchObject({ ok: false })
    expect((await secretsStore().orgSnapshot()).keys.find((k) => k.name === 'UNDO_TAB_KEY')?.founderOnly).toBeUndefined()
    expect(await ipc(IPC.ORG_FOUNDER_ONLY, topFrame(), { projectId: ORG_PROJECT, name: 'UNDO_TAB_KEY', on: true })).toEqual({ ok: true })
    expect((await secretsStore().orgSnapshot()).keys.find((k) => k.name === 'UNDO_TAB_KEY')?.founderOnly).toBe(true)
    expect(await ipc(IPC.ORG_UNDO_SHARE, topFrame(), { id: rec.id })).toEqual({ ok: true })
    expect(await ipc(IPC.ORG_UNDO_SHARE, topFrame(), { id: 'nope' })).toMatchObject({ ok: false, error: 'Unknown share.' })
  })

  it('who may share fails closed: with no live pane record, nobody is a lead', () => {
    expect(host.isLead!('pane-u')).toBe(false)
  })
})
