import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 587: the human's side of a file secret, through host.ts as Electron wires it (Electron, the toast, the logger and the
 * pty manager are stand-ins, as in host.test.ts). The card names the file to choose; the dialog lists what the agent's
 * proposed path matches (names only, top frame only); Save hands main a PATH and main reads the file then, not before.
 * Nothing the agent can read (its message, logs, toasts, the IPC traffic) holds a byte of the key. Synthetic keys only.
 */

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw587-host-')))
const downloads = join(dir, 'Downloads')
mkdirSync(downloads)
const ISSUER = '69a6de7e-1234-47e3-e053-5b8c7c11a4d1'
const PEM = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
writeFileSync(join(downloads, 'AuthKey_ABC123DEFG.p8'), PEM)
writeFileSync(join(downloads, 'AuthKey_HUGE000001.p8'), Buffer.alloc(1024 * 1024 + 1, 65))

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, params: unknown) => Promise<unknown>>(),
  prefixes: new Map<string, (action: string, toastId: string, event: unknown) => Promise<void> | void>(),
  toasts: [] as unknown[],
  queued: [] as Array<{ id: string; text: string }>,
  sent: [] as Array<{ channel: string; payload: unknown }>,
  logs: [] as string[],
  ever: [] as unknown[],
  mainFrame: { id: 'top' },
  userData: '',
}))
h.userData = dir

vi.mock('electron', () => {
  const sender = { mainFrame: h.mainFrame, send: (channel: string, payload: unknown) => { h.ever.push(payload); h.sent.push({ channel, payload }) } }
  const win = { isMinimized: () => false, restore: () => undefined, focus: () => undefined, webContents: sender }
  return {
    app: { getPath: () => h.userData },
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
vi.mock('../toast', () => ({ pushToast: (p: unknown) => { h.ever.push(p); h.toasts.push(p); return `key-${h.toasts.length}` }, resolveAttentionNotice: () => undefined, onAttentionResolved: () => undefined }))
vi.mock('../toast-actions', () => ({ registerSenderCheckedToastActionPrefix: (p: string, fn: (a: string, t: string, e: unknown) => void) => { h.prefixes.set(p, fn); return () => undefined } }))
vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({ PATH: '/bin' }) }))
vi.mock('../pty-manager', () => ({
  ptyManager: {
    getSession: () => ({}),
    queueInput: (id: string, text: string) => { h.ever.push(text); h.queued.push({ id, text }); return { delivery: Promise.resolve(), decided: Promise.resolve() } },
  },
}))

const { startSecrets, secretsStore, raiseSecretCard } = await import('./host')
const { secretFilesRootFor } = await import('./secret-files')
const { secretAskTask } = await import('../../../shared/secret-ask')
const { redactSecrets, resetRedactorForTest } = await import('./redactor')
const { IPC } = await import('../../../shared/ipc-channels')
const electron = await import('electron') as unknown as { __sender: { mainFrame: unknown } }

const topFrame = () => ({ sender: electron.__sender, senderFrame: h.mainFrame })
const subFrame = () => ({ sender: electron.__sender, senderFrame: { id: 'iframe' } })

// A crash left a copy behind in this instance's private root: start-up sweeps it.
const root = secretFilesRootFor(dir)
mkdirSync(join(root, 'run-left-by-a-crash', 'ASC_KEY'), { recursive: true, mode: 0o700 })
writeFileSync(join(root, 'run-left-by-a-crash', 'ASC_KEY', 'AuthKey_OLD.p8'), 'stale', { mode: 0o600 })
startSecrets()

afterAll(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }); rmSync(root, { recursive: true, force: true }) })
beforeEach(() => { h.toasts.length = 0; h.queued.length = 0; h.sent.length = 0 })

function expectNoKey(haystack: string) {
  const body = PEM.split('\n').filter((l) => l && !l.startsWith('-----')).join('')
  expect(haystack.includes(PEM.trim())).toBe(false)
  for (let i = 0; i + 16 <= body.length; i += 4) if (haystack.includes(body.slice(i, i + 16))) throw new Error('key material reached an agent-visible surface')
}

async function ascRequest(name: string) {
  const { request } = await secretsStore().request({
    projectId: 'p1', projectName: 'ToneHill', name, purpose: 'upload TestFlight builds', scope: 'project', destinations: ['exec'],
    requesterPaneId: 'pane-a', requesterSessionId: 'sess-a', requestedBy: 'Will', type: 'app-store-connect', proposedPath: join(downloads, 'AuthKey_*.p8'),
  })
  return request
}

describe('587 host: the human chooses the file; main reads it only on Save', () => {
  it('start-up swept the copy a crash left behind', () => {
    expect(existsSync(join(root, 'run-left-by-a-crash'))).toBe(false)
  })

  it('the card asks for the key file and keeps the 433 contract; the dialog gets the type and the proposed path', async () => {
    const r = await ascRequest('ASC_KEY')
    raiseSecretCard(r, { again: false })
    const card = h.toasts[0] as { title: string; actions: Array<{ label: string; action: string }> }
    expect(card.actions[0]).toEqual(expect.objectContaining({ label: 'Choose key file…', action: `secrets:enter:${r.id}` }))
    expect(secretAskTask(card.title)).toEqual({ name: 'ASC_KEY', project: 'ToneHill' })
    await h.prefixes.get('secrets:enter:')!(`secrets:enter:${r.id}`, 'toast-1', topFrame())
    expect(h.sent.find((s) => s.channel === IPC.SECRETS_PROMPT)?.payload).toMatchObject({ requestId: r.id, type: 'app-store-connect', proposedPath: join(downloads, 'AuthKey_*.p8') })
  })

  it('candidates: names and sizes of what the proposal matches, for the top frame and a surfaced request only', async () => {
    const r = (await secretsStore().pendingRequests()).find((x) => x.name === 'ASC_KEY')!
    const list = h.handlers.get(IPC.SECRETS_FILE_CANDIDATES)!
    expect(await list(subFrame(), { requestId: r.id })).toMatchObject({ ok: false })
    expect(await list(topFrame(), { requestId: 'never-surfaced' })).toMatchObject({ ok: false })
    const ok = await list(topFrame(), { requestId: r.id }) as { ok: true; candidates: Array<{ name: string; tooLarge?: boolean }> }
    expect(ok.candidates.map((c) => c.name).sort()).toEqual(['AuthKey_ABC123DEFG.p8', 'AuthKey_HUGE000001.p8'])
    expect(ok.candidates.find((c) => c.name === 'AuthKey_HUGE000001.p8')?.tooLarge).toBe(true)
    expectNoKey(JSON.stringify(ok))
  })

  it('Save: top frame only, over 1 MB refused, a typed value refused; then stored, the asker told by name, and no byte of the key anywhere', async () => {
    const r = (await secretsStore().pendingRequests()).find((x) => x.name === 'ASC_KEY')!
    const submit = h.handlers.get(IPC.SECRETS_SUBMIT_FILE)!
    expect(await submit(subFrame(), { requestId: r.id, path: join(downloads, 'AuthKey_ABC123DEFG.p8'), fields: { ISSUER_ID: ISSUER } })).toMatchObject({ ok: false })
    expect(await submit(topFrame(), { requestId: r.id, path: join(downloads, 'AuthKey_HUGE000001.p8'), fields: { KEY_ID: 'HUGE000001', ISSUER_ID: ISSUER } })).toMatchObject({ ok: false, error: expect.stringContaining('1 MB') })
    expect(await h.handlers.get(IPC.SECRETS_SUBMIT)!(topFrame(), { requestId: r.id, value: 'fake-value-587-NOT-REAL' })).toMatchObject({ ok: false })
    expect(await secretsStore().has('p1', 'ASC_KEY')).toBe(false)

    expect(await submit(topFrame(), { requestId: r.id, path: join(downloads, 'AuthKey_ABC123DEFG.p8'), fields: { ISSUER_ID: ISSUER } })).toEqual({ ok: true, name: 'ASC_KEY' })
    const told = h.queued.at(-1)!.text
    expect(told).toContain('$ASC_KEY')
    expect(told).toContain('$ASC_KEY_KEY_ID')
    expect(told).toContain('$ASC_KEY_ISSUER_ID')
    expect(told).toContain('temporary')
    // The redactor learned the key at Save: a print of it anywhere becomes the name.
    expect(redactSecrets(`oops ${PEM}`)).toContain('[secret:ASC_KEY]')
    const audit = readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8')
    const stored = readFileSync(join(dir, 'secrets', 'store.json'), 'utf8')
    expectNoKey([JSON.stringify(h.ever), h.logs.join('\n'), audit, stored].join('\n'))
    expect(await secretsStore().has('p1', 'ASC_KEY')).toBe(true)
  })
})
