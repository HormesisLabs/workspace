import { trackTempDir } from '../test-support/temp-dirs'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'
import { CodexLoginReader, parseCodexLoginStatus, type RunLoginStatus } from './codex-login'
import { CodexUsageReader } from './codex-usage'
import { CODEX_LOGIN_TTL_MS } from '../../shared/codex-usage'

/**
 * 206 (PM ruling): the Codex chip names its account from the CLI's own `codex login status`, never from
 * ~/.codex/auth.json (tokens); cached, at most once per 10 min per home; "ChatGPT login" when it names no email.
 */
describe('parseCodexLoginStatus', () => {
  it('reads the lines codex-cli 0.156.1 prints (measured 25 Sep)', () => {
    expect(parseCodexLoginStatus('Logged in using ChatGPT\n', 0)).toEqual({ kind: 'chatgpt' })
    expect(parseCodexLoginStatus('Not logged in\n', 1)).toEqual({ kind: 'signed-out' })
  })

  it('takes an email when the CLI names one', () => {
    expect(parseCodexLoginStatus('Logged in using ChatGPT (alexmo@mail.test)', 0)).toEqual({ kind: 'email', email: 'alexmo@mail.test' })
  })

  it('an API-key login keeps nothing of the key it prints', () => {
    const login = parseCodexLoginStatus('Logged in using an API key - sk-proj-***********************Zx9Q', 0)
    expect(login).toEqual({ kind: 'api-key' })
    expect(JSON.stringify(login)).not.toMatch(/sk-|Zx9Q/)
  })

  it('anything else is unknown, never a guess', () => {
    expect(parseCodexLoginStatus('', null)).toEqual({ kind: 'unknown' })
    expect(parseCodexLoginStatus('error: unexpected argument', 2)).toEqual({ kind: 'unknown' })
    expect(parseCodexLoginStatus('Logged in using a passkey', 0)).toEqual({ kind: 'unknown' })
  })
})

describe('CodexLoginReader', () => {
  const T0 = 1_000_000
  const counting = (text = 'Logged in using ChatGPT', code: number | null = 0) => {
    const run = vi.fn<RunLoginStatus>(async () => ({ code, text }))
    return { run, reader: new CodexLoginReader(run) }
  }

  it('runs the CLI at most once per home per 10 min', async () => {
    const { run, reader } = counting()
    expect(await reader.get('/h/.codex', T0)).toEqual({ kind: 'chatgpt' })
    await reader.get('/h/.codex', T0 + 60_000)
    await reader.get('/h/.codex', T0 + CODEX_LOGIN_TTL_MS - 1)
    expect(run).toHaveBeenCalledTimes(1)
    await reader.get('/h/.codex', T0 + CODEX_LOGIN_TTL_MS)
    expect(run).toHaveBeenCalledTimes(2)
    await reader.get('/h/.codex-work', T0)
    expect(run.mock.calls.map(c => c[0])).toEqual(['/h/.codex', '/h/.codex', '/h/.codex-work'])
  })

  it('concurrent askers (two windows, focus + poll) share one run', async () => {
    const { run, reader } = counting()
    await Promise.all([reader.get('/h/.codex', T0), reader.get('/h/.codex', T0), reader.get('/h/.codex', T0)])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a failed run (no codex on PATH) is unknown and is not retried inside the window', async () => {
    const run = vi.fn<RunLoginStatus>(async () => { throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }) })
    const reader = new CodexLoginReader(run)
    expect(await reader.get('/h/.codex', T0)).toEqual({ kind: 'unknown' })
    expect(await reader.get('/h/.codex', T0 + 30_000)).toEqual({ kind: 'unknown' })
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('the Codex usage snapshot carries the login', () => {
  it('asks per home by its absolute path, and main reads no credential file to do it', async () => {
    const home = trackTempDir(mkdtempSync(join(tmpdir(), 'hw206-codex-')))
    mkdirSync(join(home, '.codex', 'sessions'), { recursive: true })
    const auth = join(home, '.codex', 'auth.json')
    writeFileSync(auth, '{"tokens":{"id_token":"SECRET"}}')
    const get = vi.fn(async () => ({ kind: 'chatgpt' as const }))
    const snap = await new CodexUsageReader({ home, env: {}, login: { get } }).read(Date.now())
    expect(snap.homes).toHaveLength(1)
    expect(snap.homes[0].login).toEqual({ kind: 'chatgpt' })
    expect(get).toHaveBeenCalledWith(join(home, '.codex'), expect.any(Number))
    expect(JSON.stringify(snap)).not.toContain('SECRET')
  })

  it('neither module names auth.json outside a comment', () => {
    for (const f of ['src/main/services/codex-login.ts', 'src/main/services/codex-usage.ts']) {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      expect(code, f).not.toMatch(/auth\.json|['"`]auth['"`]/)
    }
  })
})
