import { trackTempDir } from '../test-support/temp-dirs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAuthEmailReader, emailFromCodexAuth, readCodexAuthText, type ReadAuthText } from './codex-auth-email'
import { CodexUsageReader } from './codex-usage'
import { CODEX_LOGIN_TTL_MS } from '../../shared/codex-usage'

/**
 * 212 (PM ruling): only `email` leaves the module. The fixture is shaped like Codex's auth.json and full of FAKE
 * secrets; each one is a canary that must appear nowhere — not in what is returned, not in anything logged.
 */
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (payload: unknown) => `${b64({ alg: 'RS256', kid: 'FAKE-KID-canary' })}.${b64(payload)}.FAKE-SIGNATURE-canary`
const CLAIMS = { email: 'alexmo@mail.test', email_verified: true, sub: 'auth0|FAKE-SUB-canary', exp: 4102444800,
  'https://api.openai.com/auth': { chatgpt_account_id: 'FAKE-ACCOUNT-canary', chatgpt_plan_type: 'pro', user_id: 'FAKE-USER-canary' } }
const AUTH = (idToken: unknown = jwt(CLAIMS)) => JSON.stringify({ OPENAI_API_KEY: 'sk-FAKE-APIKEY-canary',
  tokens: { id_token: idToken, access_token: 'FAKE-ACCESS-canary', refresh_token: 'FAKE-REFRESH-canary', account_id: 'FAKE-ACCOUNT-canary' },
  last_refresh: '2026-09-25T10:00:00Z' })
const CANARY = /canary|FAKE|sk-|RS256|auth0|chatgpt_|pro\b|refresh|access/

const spies = () => (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

describe('emailFromCodexAuth: only the email claim leaves', () => {
  it('returns the email — a bare string, nothing else — and logs nothing', () => {
    const logged = spies()
    const out = emailFromCodexAuth(AUTH())
    expect(out).toBe('alexmo@mail.test')
    expect(typeof out).toBe('string')
    expect(JSON.stringify(out)).not.toMatch(CANARY)
    for (const s of logged) expect(s).not.toHaveBeenCalled()
  })

  it('anything not a plausible email claim is null, never a guess or a partial token', () => {
    const logged = spies()
    const cases = [
      'not json', '', 'null', '{}', JSON.stringify({ tokens: {} }), AUTH(42), AUTH('only.two'), AUTH('a.b.c.d'), AUTH('x.%%%.y'),
      AUTH(jwt({ sub: 'FAKE-SUB-canary' })), AUTH(jwt({ email: 12 })), AUTH(jwt({ email: 'FAKE-ACCESS-canary' })),
      AUTH(jwt({ email: `${'a'.repeat(250)}@x.io` })), AUTH(jwt(null)),
    ]
    for (const c of cases) expect(emailFromCodexAuth(c), c.slice(0, 60)).toBeNull()
    for (const s of logged) expect(s).not.toHaveBeenCalled()
  })
})

describe('readCodexAuthText', () => {
  it('reads <home>/auth.json; missing or oversized is null', async () => {
    const home = trackTempDir(mkdtempSync(join(tmpdir(), 'hw212-auth-')))
    expect(await readCodexAuthText(home)).toBeNull()
    writeFileSync(join(home, 'auth.json'), AUTH())
    expect(emailFromCodexAuth((await readCodexAuthText(home))!)).toBe('alexmo@mail.test')
    writeFileSync(join(home, 'auth.json'), 'x'.repeat(300 * 1024))
    expect(await readCodexAuthText(home)).toBeNull()
  })
})

describe('CodexAuthEmailReader: at most once per home per 10 min', () => {
  const T0 = 1_000_000
  it('one file read per home per window, a miss cached too; concurrent askers share it', async () => {
    const read = vi.fn<ReadAuthText>(async (home) => (home.endsWith('none') ? null : AUTH()))
    const r = new CodexAuthEmailReader(read)
    await Promise.all([r.get('/h/.codex', T0), r.get('/h/.codex', T0)])
    expect(await r.get('/h/.codex', T0 + CODEX_LOGIN_TTL_MS - 1)).toBe('alexmo@mail.test')
    expect(read).toHaveBeenCalledTimes(1)
    expect(await r.get('/h/.codex-none', T0)).toBeNull()
    expect(await r.get('/h/.codex-none', T0 + 60_000)).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
    await r.get('/h/.codex', T0 + CODEX_LOGIN_TTL_MS)
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('the Codex chip gets the email only for a CLI-confirmed ChatGPT login', () => {
  const homeWith = () => {
    const home = trackTempDir(mkdtempSync(join(tmpdir(), 'hw212-usage-')))
    mkdirSync(join(home, '.codex', 'sessions'), { recursive: true })
    writeFileSync(join(home, '.codex', 'auth.json'), AUTH())
    return home
  }
  it('ChatGPT login → the email; the snapshot carries no other field of the file', async () => {
    const home = homeWith()
    const snap = await new CodexUsageReader({ home, env: {}, login: { get: async () => ({ kind: 'chatgpt' }) }, authEmail: new CodexAuthEmailReader() }).read(Date.now())
    expect(snap.homes[0].login).toEqual({ kind: 'email', email: 'alexmo@mail.test' })
    expect(JSON.stringify(snap)).not.toMatch(/canary|FAKE|sk-/)
  })
  it.each([['signed-out'], ['api-key'], ['unknown']] as const)('%s → the file is not read, the chip keeps its words', async (kind) => {
    const home = homeWith()
    const get = vi.fn(async () => 'x@y.io')
    const snap = await new CodexUsageReader({ home, env: {}, login: { get: async () => ({ kind }) }, authEmail: { get } }).read(Date.now())
    expect(get).not.toHaveBeenCalled()
    expect(snap.homes[0].login).toEqual({ kind })
  })
  it('no email in the token → the fallback "ChatGPT login" stays', async () => {
    const home = homeWith()
    writeFileSync(join(home, '.codex', 'auth.json'), AUTH(jwt({ sub: 'FAKE-SUB-canary' })))
    const snap = await new CodexUsageReader({ home, env: {}, login: { get: async () => ({ kind: 'chatgpt' }) }, authEmail: new CodexAuthEmailReader() }).read(Date.now())
    expect(snap.homes[0].login).toEqual({ kind: 'chatgpt' })
  })
})
