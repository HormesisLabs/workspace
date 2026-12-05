import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'

/**
 * 306 r3 (F4): the boot unlock is SUCCESS-ONLY. A store holding a value this machine cannot decrypt (here: a fake
 * ciphertext the fake keychain rejects) stays locked for the session: the redactor stays blocked, the human is told,
 * and only revoking the undecryptable secret unlocks it. No real keychain, no real value.
 */
const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw306-unlock-')))
const h = vi.hoisted(() => ({ toasts: [] as Array<{ title: string; detail?: string }> }))

vi.mock('electron', () => ({
  app: { getPath: () => dir },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`ok:${s}`),
    decryptString: (b: Buffer) => { const t = b.toString(); if (!t.startsWith('ok:')) throw new Error('bad ciphertext'); return t.slice(3) },
  },
}))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined }) }))
vi.mock('../toast', () => ({ pushToast: (p: { title: string; detail?: string }) => { h.toasts.push(p); return 'k' }, resolveAttentionNotice: () => undefined }))
vi.mock('../toast-actions', () => ({ registerToastActionPrefix: () => () => undefined }))
vi.mock('../database', () => ({ getDb: () => ({}), domains: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => undefined } }))
vi.mock('../login-env', () => ({ getCachedLoginEnv: () => ({}) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSession: () => undefined, queueInput: () => ({ delivery: Promise.resolve() }) } }))

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
mkdirSync(join(dir, 'secrets'), { recursive: true })
const rec = (name: string, enc: string) => ({ projectId: 'p1', name, enc, last4: 'REAL', createdAt: '', updatedAt: '', lastUsedAt: null, consumers: [], scope: 'project', requesterPaneId: null, destinations: ['exec'], purpose: 'p', requestedBy: 'Nora' })
writeFileSync(join(dir, 'secrets', 'store.json'), JSON.stringify({
  version: 1, requests: [],
  secrets: [rec('GOOD_KEY', Buffer.from(`ok:${FAKE}`).toString('base64')), rec('STALE_KEY', Buffer.from('from-another-machine').toString('base64'))],
}))

const { beginSecretsRedaction, secretsApiHost, secretsStore } = await import('./host')
const { redactionBlocked, redactionPending, redactSecrets, whenRedactionReady, resetRedactorForTest } = await import('./redactor')
afterAll(() => resetRedactorForTest())

describe('306 r3 host: success-only unlock', () => {
  it('a store with an undecryptable value stays LOCKED after boot, turns secrets off and tells the human', async () => {
    beginSecretsRedaction()
    expect(redactionPending()).toBe(true)
    expect(await whenRedactionReady(5000)).toBe(false)
    expect({ pending: redactionPending(), blocked: redactionBlocked() }).toEqual({ pending: false, blocked: true })
    // r4: no blanket filter; the decryptable value is still known and redacted by name.
    expect(redactSecrets(`resumed ${FAKE} ok`)).toBe('resumed [secret:GOOD_KEY] ok')
    expect(h.toasts.map((t) => t.title)).toEqual(['Secret store locked: secrets are off'])
    expect(await secretsStore().checkUse('p1', ['GOOD_KEY'], 'exec', { paneId: 'p', agent: 'Nora' })).toMatchObject({ ok: false, status: 503, error: expect.stringMatching(/secrets are off/) })
    expect(h.toasts[0].detail).toMatch(/STALE_KEY/)
    expect(JSON.stringify(h.toasts)).not.toContain(FAKE)
  })

  it('revoking the undecryptable secret unlocks; the decryptable one is redacted by name from then on', async () => {
    const host = secretsApiHost({ caller: () => ({ paneId: 'p', sessionId: null, projectId: 'p1' }), project: () => ({ ok: true, projectId: 'p1', via: 'pane' }) })
    // The revoke is queued while locked; it clears the lock, so it is applied as an ordinary unlocked write.
    expect(await secretsStore().revoke('p1', 'STALE_KEY', { paneId: 'p', agent: 'Nora' })).toMatchObject({ revoked: true, queued: false })
    host.afterRevoke?.()
    await vi.waitFor(() => expect(redactionBlocked()).toBe(false))
    const disk = JSON.parse(readFileSync(join(dir, 'secrets', 'store.json'), 'utf8')) as { secrets: Array<{ projectId: string; name: string; enc: string }> }
    expect(disk.secrets).toEqual([expect.objectContaining({ projectId: 'p1', name: 'GOOD_KEY', enc: Buffer.from(`ok:${FAKE}`).toString('base64') })])
    expect(await secretsStore().checkUse('p1', ['GOOD_KEY'], 'exec', { paneId: 'p', agent: 'Nora' })).toMatchObject({ ok: true })
  })
})
