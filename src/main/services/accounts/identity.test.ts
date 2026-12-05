import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, statSync, writeFileSync, readFileSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fingerprint, identityFromClaudeJson, IdentityReader } from './identity'

const dir = mkdtempSync(join(tmpdir(), 'hw-identity-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const UUID = '01234567-89ab-cdef-0123-456789abcdef'
const ORG = 'fedcba98-7654-3210-fedc-ba9876543210'
const signedIn = { oauthAccount: { accountUuid: UUID, organizationUuid: ORG, emailAddress: 'me@example.com', displayName: 'Me' }, projects: {} }

describe('account fingerprints (§9)', () => {
  it('are stable per install secret and differ across secrets (T9.5)', () => {
    const s1 = Buffer.alloc(32, 1)
    const s2 = Buffer.alloc(32, 2)
    expect(fingerprint(s1, 'claude', UUID)).toBe(fingerprint(s1, 'claude', UUID))
    expect(fingerprint(s1, 'claude', UUID)).toMatch(/^[a-z2-7]{10}$/)
    expect(fingerprint(s1, 'claude', UUID)).not.toBe(fingerprint(s2, 'claude', UUID))
    expect(fingerprint(s1, 'claude', UUID)).not.toBe(fingerprint(s1, 'claude', ORG))
  })

  it('reads the signed-in account as hashes only; no raw id or email leaves', () => {
    const id = identityFromClaudeJson(signedIn, Buffer.alloc(32, 7))
    expect(id).toMatchObject({ state: 'signed-in', fp: expect.stringMatching(/^[a-z2-7]{10}$/), orgFp: expect.stringMatching(/^[a-z2-7]{10}$/) })
    const out = JSON.stringify(id)
    expect(out).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|Me/)
  })

  it('no oauthAccount is signed out; garbage is unknown', () => {
    expect(identityFromClaudeJson({ mcpServers: {} }, Buffer.alloc(32))).toEqual({ state: 'signed-out' })
    expect(identityFromClaudeJson({ oauthAccount: { accountUuid: '' } }, Buffer.alloc(32))).toEqual({ state: 'signed-out' })
    expect(identityFromClaudeJson(null, Buffer.alloc(32))).toEqual({ state: 'unknown' })
  })

  it('IdentityReader keeps one private secret, re-reads only on change, and tolerates a mid-write file', () => {
    const secretPath = join(dir, 'account-identity.key')
    const file = join(dir, '.claude.json')
    const r = new IdentityReader(() => secretPath)
    expect(r.read(join(dir, 'missing.json'))).toEqual({ state: 'signed-out' })
    writeFileSync(file, JSON.stringify(signedIn))
    const first = r.read(file)
    expect(first.state).toBe('signed-in')
    expect(statSync(secretPath).mode & 0o777).toBe(0o600)
    expect(readFileSync(secretPath, 'utf8')).toMatch(/^[0-9a-f]{64}$/)
    // Same secret on a new reader (restart) → same fingerprint.
    expect(new IdentityReader(() => secretPath).read(file)).toEqual(first)
    // Claude mid-write: a half-written file reads as unknown, never as a different account.
    const t = statSync(file)
    writeFileSync(file, '{ half written')
    utimesSync(file, t.atime, t.mtime)
    expect(r.read(file)).toEqual({ state: 'unknown' })
    writeFileSync(file, JSON.stringify({ oauthAccount: { accountUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } }))
    const later = new Date(Date.now() + 5000)
    utimesSync(file, later, later)
    const other = r.read(file)
    expect(other.state === 'signed-in' && first.state === 'signed-in' && other.fp !== first.fp).toBe(true)
  })
})
