import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 439 slice 1: the Electron side of shared keys. The allow card follows 433's Needs-you contract; the founder's Org
 * page acts only over renderer IPC from the app's top frame; nothing logged, toasted, sent or queued holds a value.
 * Made-up values only.
 */
const FAKE = 'fake-sk-ORG-0000-NOT-REAL'
const FAKE2 = 'fake-sk-ORG-1111-NOT-REAL'
const dir = mkdtempSync(join(tmpdir(), 'hw439-host-'))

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

const { startSecrets, secretsStore, raiseSecretCard } = await import('./host')
const { secretAskOf, secretAskTask } = await import('../../../shared/secret-ask')
const { classifyNeedsYou } = await import('../../../shared/needs-you-class')
const { resetRedactorForTest } = await import('./redactor')
const { IPC } = await import('../../../shared/ipc-channels')
const { FEATURES } = await import('../../../shared/feature-flags')
const { orgDisplayName } = await import('../../../shared/secrets')
/** D5: neutral in the public build, the founder's name in the founder build. */
const ORG_NAME = orgDisplayName(FEATURES.founderTools)
const electron = await import('electron') as unknown as { __sender: { mainFrame: unknown } }

const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })
const ipc = (ch: string, frame: unknown, params?: unknown) => h.handlers.get(ch)!(frame, params)

afterAll(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.queued.length = 0; h.sent.length = 0; h.resolved.length = 0 })

startSecrets()

/** A project key the founder typed in p1, then shared from the Org page (IPC). */
async function sharedKey(name: string, share: unknown = { projects: ['p2'] }) {
  const { request } = await secretsStore().request({ projectId: 'p1', projectName: 'Roboshop', name, purpose: 'voiceovers', scope: 'project', destinations: ['exec'], requesterPaneId: 'pane-n', requesterSessionId: 'sess-n', requestedBy: 'Nora' })
  await ipc(IPC.SECRETS_SUBMIT, topFrame(), { requestId: request.id, value: FAKE })
  expect(await ipc(IPC.ORG_PROMOTE, topFrame(), { projectId: 'p1', name, share })).toEqual({ ok: true })
}
async function askFromBirdBite(name: string) {
  const a = await secretsStore().askOrg({ projectId: 'p2', projectName: 'BirdBite', name, purpose: 'trailer voiceover', scope: 'project', destinations: ['exec'], requesterPaneId: 'pane-z', requesterSessionId: 'sess-z', requestedBy: 'Zoe' })
  if (!a?.ok) throw new Error('no ask')
  return a.request
}

describe('439 host: the allow card, the Org page IPC', () => {
  it('the allow card is a declared secret escalation on 433\'s contract: Enter routes to main, the name exactly in its title', async () => {
    await sharedKey('CARD_ORG_KEY')
    const r = await askFromBirdBite('CARD_ORG_KEY')
    expect(raiseSecretCard(r, { again: false })).toEqual({ surfaced: true })
    const card = h.toasts[0] as { title: string; agentNotice: Parameters<typeof classifyNeedsYou>[0]; actions: Array<{ label: string; action: string }> }
    expect(classifyNeedsYou(card.agentNotice)).toMatchObject({ ask: true, kind: 'escalation', need: 'secret' })
    expect(card.actions).toEqual([
      { label: 'Allow for BirdBite', action: `secrets:allow:${r.id}`, accent: true },
      { label: 'Details…', action: `secrets:enter:${r.id}` },
      { label: 'Decline', action: `secrets:decline:${r.id}` },
    ])
    expect(secretAskOf({ id: 't1', ...card })).toEqual({ toastId: 't1', requestId: r.id, rotate: false })
    expect(secretAskTask(card.title)).toEqual({ name: 'CARD_ORG_KEY', project: 'BirdBite' })
    // Every surface's Enter opens the dialog's allow choice in main (metadata only).
    await h.prefixes.get('secrets:enter:')!(`secrets:enter:${r.id}`, 'toast-1', topFrame())
    expect(h.sent).toEqual([{ channel: IPC.SECRETS_PROMPT, payload: expect.objectContaining({ requestId: r.id, kind: 'allow', name: 'CARD_ORG_KEY', projectName: 'BirdBite' }) }])
  })

  it('Allow on the card grants that project, retires the card and tells the asker by name', async () => {
    await sharedKey('ALLOW_ORG_KEY')
    const r = await askFromBirdBite('ALLOW_ORG_KEY')
    raiseSecretCard(r, { again: false })
    await h.prefixes.get('secrets:allow:')!(`secrets:allow:${r.id}`, 'toast-1', topFrame())
    expect((await secretsStore().getRequest(r.id))?.status).toBe('set')
    expect(h.resolved).toContain('key-1')
    expect(h.queued.filter((q) => q.id === 'sess-z')).toEqual([{ id: 'sess-z', text: expect.stringContaining('shared key ALLOW_ORG_KEY is allowed for this project'), meta: { source: 'secrets', hookOnly: true } }])
    expect(await secretsStore().checkUse('p2', ['ALLOW_ORG_KEY'], 'exec', { paneId: 'pane-z', agent: 'Zoe' })).toMatchObject({ ok: true })
  })

  it('the dialog\'s "Share with all projects and allow" (IPC) widens the share; Decline tells the asker it was declined', async () => {
    await sharedKey('WIDE_ORG_KEY')
    const r = await askFromBirdBite('WIDE_ORG_KEY')
    // r2: only a request main surfaced can be allowed; here the human opened its dialog (a 433 surface's Enter).
    expect(await ipc(IPC.SECRETS_ALLOW, topFrame(), { requestId: r.id, shareAll: true })).toEqual({ ok: false, error: 'Unknown request.' })
    await h.prefixes.get('secrets:enter:')!(`secrets:enter:${r.id}`, 'toast-1', topFrame())
    expect(await ipc(IPC.SECRETS_ALLOW, topFrame(), { requestId: r.id, shareAll: true })).toEqual({ ok: true })
    expect((await secretsStore().orgSnapshot()).keys.find((k) => k.name === 'WIDE_ORG_KEY')?.share).toBe('all')
    await sharedKey('NO_ORG_KEY')
    const d = await askFromBirdBite('NO_ORG_KEY')
    await h.prefixes.get('secrets:decline:')!(`secrets:decline:${d.id}`, 'toast-1', topFrame())
    expect(h.queued.at(-1)?.text).toMatch(/declined the shared key NO_ORG_KEY/)
  })

  it('r2 (Hana #1): every Allow entry is the one guarded function: card action and IPC refuse a subframe, a foreign webContents, an unsurfaced id and a nameless toast', async () => {
    await sharedKey('GUARD_ORG_KEY')
    const r = await askFromBirdBite('GUARD_ORG_KEY')
    const foreign = { sender: { mainFrame: h.mainFrame }, senderFrame: h.mainFrame }
    // Not surfaced yet: even the top frame cannot allow it.
    await h.prefixes.get('secrets:allow:')!(`secrets:allow:${r.id}`, 'toast-1', topFrame())
    expect((await secretsStore().getRequest(r.id))?.status).toBe('pending')
    raiseSecretCard(r, { again: false })
    for (const e of [subFrame(), foreign, undefined]) {
      await h.prefixes.get('secrets:allow:')!(`secrets:allow:${r.id}`, 'toast-1', e)
      expect(await ipc(IPC.SECRETS_ALLOW, e, { requestId: r.id })).toEqual({ ok: false, error: 'Not allowed from this frame.' })
    }
    await h.prefixes.get('secrets:allow:')!(`secrets:allow:${r.id}`, '', topFrame())
    // Enter and Decline aliases from a subframe do nothing either.
    await h.prefixes.get('secrets:decline:')!(`secrets:decline:${r.id}`, 'toast-1', subFrame())
    await h.prefixes.get('secrets:enter:')!(`secrets:enter:${r.id}`, 'toast-1', foreign)
    expect(h.sent).toEqual([])
    expect((await secretsStore().getRequest(r.id))?.status).toBe('pending')
    await h.prefixes.get('secrets:allow:')!(`secrets:allow:${r.id}`, 'toast-1', topFrame())
    expect((await secretsStore().getRequest(r.id))?.status).toBe('set')
  })

  it('every Org channel refuses a subframe and changes nothing', async () => {
    await sharedKey('FRAME_ORG_KEY')
    await askFromBirdBite('FRAME_ORG_KEY')
    const before = JSON.stringify(await secretsStore().orgSnapshot())
    for (const [ch, params] of [
      [IPC.ORG_KEYS, undefined], [IPC.ORG_USAGE, { name: 'FRAME_ORG_KEY' }],
      [IPC.ORG_PROMOTE, { projectId: 'p1', name: 'FRAME_ORG_KEY', share: 'all' }], [IPC.ORG_SHARE, { name: 'FRAME_ORG_KEY', share: 'all' }],
      [IPC.ORG_ROTATE, { name: 'FRAME_ORG_KEY' }], [IPC.ORG_REVOKE, { name: 'FRAME_ORG_KEY' }],
    ] as const) expect(await ipc(ch, subFrame(), params)).toEqual({ ok: false, error: 'Not allowed.' })
    expect(JSON.stringify(await secretsStore().orgSnapshot())).toBe(before)
    expect(h.sent).toEqual([])
  })

  it('the Keys tab snapshot carries names, projects and last 4 only; rotate opens the masked dialog and the new value reaches every project', async () => {
    await sharedKey('ROT_ORG_KEY', 'all')
    const snap = await ipc(IPC.ORG_KEYS, topFrame()) as { ok: true; orgName: string; keys: Array<{ name: string; last4: string }> }
    expect(snap).toMatchObject({ ok: true, orgName: ORG_NAME })
    expect(snap.keys.find((k) => k.name === 'ROT_ORG_KEY')).toMatchObject({ last4: FAKE.slice(-4) })
    expect(JSON.stringify(snap)).not.toContain(FAKE)
    expect(await ipc(IPC.ORG_ROTATE, topFrame(), { name: 'ROT_ORG_KEY' })).toEqual({ ok: true })
    const meta = h.sent.at(-1)?.payload as { requestId: string; kind: string; org?: boolean }
    expect(meta).toMatchObject({ kind: 'rotate', org: true, name: 'ROT_ORG_KEY', projectName: ORG_NAME })
    expect(await ipc(IPC.SECRETS_SUBMIT, topFrame(), { requestId: meta.requestId, value: FAKE2 })).toEqual({ ok: true, name: 'ROT_ORG_KEY' })
    expect(await secretsStore().checkUse('p1', ['ROT_ORG_KEY'], 'exec', { paneId: 'pane-n', agent: 'Nora' })).toMatchObject({ ok: true, values: { ROT_ORG_KEY: FAKE2 } })
  })

  it('revoke from the Org page removes the key everywhere and retires its open allow cards', async () => {
    await sharedKey('GONE_ORG_KEY')
    const r = await askFromBirdBite('GONE_ORG_KEY')
    raiseSecretCard(r, { again: false })
    expect(await ipc(IPC.ORG_REVOKE, topFrame(), { name: 'GONE_ORG_KEY' })).toEqual({ ok: true, queued: false })
    expect(h.resolved).toContain('key-1')
    expect((await secretsStore().getRequest(r.id))?.status).toBe('revoked')
    expect(await secretsStore().checkUse('p1', ['GONE_ORG_KEY'], 'exec', { paneId: 'pane-n', agent: 'Nora' })).toMatchObject({ ok: false, status: 404 })
  })

  it('nothing it logged, toasted, sent or queued carries a value; the store file holds ciphertext only', () => {
    const everything = JSON.stringify([h.logs, h.ever])
    expect(h.ever.length).toBeGreaterThan(4)
    expect(everything).not.toContain(FAKE)
    expect(everything).not.toContain(FAKE2)
    const disk = readdirSync(join(dir, 'secrets')).map((f) => readFileSync(join(dir, 'secrets', f), 'utf8')).join('\n')
    expect(disk).toContain('orgSecrets')
    expect(disk).not.toContain(FAKE)
    expect(disk).not.toContain(FAKE2)
  })
})
