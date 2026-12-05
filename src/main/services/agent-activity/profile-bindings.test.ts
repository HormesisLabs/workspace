import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ThroughputProfileBindings } from './profile-bindings'
import { THROUGHPUT_PROFILE_LIMITS as LIMITS } from '../../../shared/throughput-profile'
import type { RegisterThroughputProfile } from '../../../shared/throughput-profile'

const dirs: string[] = []
function path(): string {
  // Test writes remain inside the candidate; no user application data is accessed.
  const dir = mkdtempSync(join(process.cwd(), '.profile-bindings-test-'))
  dirs.push(dir)
  return join(dir, 'profiles.json')
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const input = { id: 'acct_explicit_123', label: 'Declared work profile', provider: 'claude' as const }

describe('explicit throughput profile bindings', () => {
  it('creates opaque compatible IDs and defaults maximum and unknown associations to null', () => {
    const store = new ThroughputProfileBindings()
    const profile = store.create({ label: 'My profile', provider: 'codex' })
    expect(profile.id).toMatch(/^acct_[a-z0-9_]{8,64}$/)
    expect(profile.declaredMaxOutputTokensPerMinute).toBeNull()
    expect(store.lookup('codex', 'native')).toBeNull()
    expect(store.getProfile('unknown')).toBeNull()
    store.bind('codex', 'native', profile.id)
    expect(store.lookup('codex', 'native')).toEqual(profile)
    expect(store.lookup('claude', 'native')).toBeNull()
  })

  it('requires a known matching provider and rejects conflicting immutable declarations and bindings', () => {
    const store = new ThroughputProfileBindings()
    const first = store.register(input)
    const second = store.create({ provider: 'claude', label: 'Another key, same provider' })
    expect(store.register(input)).toEqual(first)
    expect(() => store.register({ ...input, label: 'Changed' })).toThrow(/Conflicting/)
    expect(() => store.register({ ...input, declaredMaxOutputTokensPerMinute: 20 })).toThrow(/Conflicting/)
    expect(() => store.bind('claude', 'session', 'acct_unknown_123')).toThrow(/Unknown/)
    expect(() => store.bind('codex', 'session', first.id)).toThrow(/mismatched/)
    const binding = store.bind('claude', 'session', first.id)
    expect(store.bind('claude', 'session', first.id)).toEqual(binding)
    expect(() => store.bind('claude', 'session', second.id)).toThrow(/rebind/)
    expect(store.lookup('claude', 'session')?.id).toBe(first.id)
    expect(store.lookup('claude', 'unbound-session')).toBeNull()
    expect(JSON.stringify(store.listProfiles())).not.toMatch(/quota|independent/)
  })

  it('namespaces identical native IDs by provider and returns defensive copies', () => {
    const store = new ThroughputProfileBindings()
    const a = store.register(input)
    const b = store.create({ provider: 'codex', label: 'Personal' })
    const binding = store.bind('claude', 'session', a.id)
    store.bind('codex', 'session', b.id)
    Object.assign(a, { label: 'Mutated', provider: 'codex' })
    Object.assign(binding, { profileId: b.id })
    Object.assign(store.lookup('claude', 'session')!, { label: 'Mutated' })
    Object.assign(store.listProfiles()[0], { label: 'Mutated' })
    expect(store.lookup('claude', 'session')?.label).toBe(input.label)
    expect(store.lookup('codex', 'session')?.id).toBe(b.id)
  })

  it.each(['apiKey', 'credentials', 'prompt', 'accessToken', 'authDirectory', 'accountId', 'quota'])('rejects extra %s fields before writing', field => {
    const filePath = path()
    const store = new ThroughputProfileBindings({ filePath })
    store.register(input)
    const before = readFileSync(filePath, 'utf8')
    expect(() => store.register({ ...input, [field]: 'SECRET' })).toThrow(/Unexpected/)
    expect(() => store.create({ label: 'Work', provider: 'codex', [field]: 'SECRET' })).toThrow(/Unexpected/)
    expect(readFileSync(filePath, 'utf8')).toBe(before)
    expect(before).not.toContain('SECRET')
  })

  it('rejects malformed labels, IDs, maxima and providers without leaking inputs in errors', () => {
    const store = new ThroughputProfileBindings()
    for (const invalid of [
      { id: 'sk-SECRET' }, { label: '' }, { label: 'a'.repeat(81) }, { label: 'a\nb' },
      { provider: 'unknown' }, { declaredMaxOutputTokensPerMinute: NaN },
      { declaredMaxOutputTokensPerMinute: Infinity }, { declaredMaxOutputTokensPerMinute: -1 },
      { declaredMaxOutputTokensPerMinute: 0 }, { declaredMaxOutputTokensPerMinute: '100' }
    ]) expect(() => store.register({ ...input, ...invalid } as RegisterThroughputProfile)).toThrow()
    store.register(input)
    for (const id of ['', '../auth.json', 'native prompt', 'x'.repeat(257)]) {
      expect(() => store.bind('claude', id, input.id)).toThrow(/Invalid native/)
      expect(store.lookup('claude', id)).toBeNull()
    }
    const getter = Object.defineProperty({ ...input }, 'label', { get: () => { throw new Error('SECRET getter invoked') } })
    expect(() => store.register(getter)).toThrow('Unexpected profile store field')
  })

  it('survives restart and makes repeated registration/binding true no-write operations', () => {
    const filePath = path()
    const declared = { ...input, declaredMaxOutputTokensPerMinute: 12000 }
    const first = new ThroughputProfileBindings({ filePath })
    const profile = first.register(declared)
    first.bind('claude', 'native-session', profile.id)
    const before = readFileSync(filePath, 'utf8')
    const inode = statSync(filePath).ino
    const restarted = new ThroughputProfileBindings({ filePath })
    expect(restarted.lookup('claude', 'native-session')).toEqual(profile)
    expect(restarted.register(declared)).toEqual(profile)
    restarted.bind('claude', 'native-session', profile.id)
    expect(statSync(filePath).ino).toBe(inode)
    expect(readFileSync(filePath, 'utf8')).toBe(before)
    expect(statSync(filePath).mode & 0o777).toBe(0o600)
    const other = restarted.create({ label: 'Other', provider: 'claude' })
    expect(() => restarted.bind('claude', 'native-session', other.id)).toThrow(/rebind/)
  })

  it('enforces cardinality without evicting immutable bindings, allowing idempotent calls at capacity', () => {
    const store = new ThroughputProfileBindings()
    store.register(input)
    for (let i = 1; i < LIMITS.profiles; i++) store.create({ label: `Profile ${i}`, provider: 'claude' })
    expect(() => store.create({ label: 'Overflow', provider: 'claude' })).toThrow(/Profile limit/)
    expect(store.register(input).id).toBe(input.id)
    for (let i = 0; i < LIMITS.bindings; i++) store.bind('claude', `session-${i}`, input.id)
    expect(() => store.bind('claude', 'overflow', input.id)).toThrow(/Binding limit/)
    expect(store.bind('claude', 'session-0', input.id).profileId).toBe(input.id)
    expect(store.lookup('claude', 'session-0')?.id).toBe(input.id)
    expect(store.lookup('claude', 'overflow')).toBeNull()
  })

  it('fails closed on malformed, oversized, extra-field, duplicate, or inconsistent persisted records', () => {
    const filePath = path()
    const store = new ThroughputProfileBindings({ filePath })
    store.register(input)
    store.bind('claude', 'session', input.id)
    const valid = JSON.parse(readFileSync(filePath, 'utf8'))
    const variants = [
      '{', 'x'.repeat(LIMITS.fileBytes + 1),
      JSON.stringify({ ...valid, prompt: 'SECRET' }),
      JSON.stringify({ ...valid, version: 2 }),
      JSON.stringify({ ...valid, profiles: [...valid.profiles, ...valid.profiles] }),
      JSON.stringify({ ...valid, bindings: [...valid.bindings, ...valid.bindings] }),
      JSON.stringify({ ...valid, profiles: [{ ...valid.profiles[0], apiKey: 'SECRET' }] }),
      JSON.stringify({ ...valid, bindings: [{ ...valid.bindings[0], provider: 'codex' }] }),
      JSON.stringify({ ...valid, bindings: [{ ...valid.bindings[0], profileId: 'acct_unknown_123' }] }),
      JSON.stringify({ ...valid, profiles: Array(LIMITS.profiles + 1).fill(valid.profiles[0]) }),
      JSON.stringify({ ...valid, bindings: Array(LIMITS.bindings + 1).fill(valid.bindings[0]) })
    ]
    for (const source of variants) {
      writeFileSync(filePath, source)
      expect(() => new ThroughputProfileBindings({ filePath })).toThrow()
      expect(readFileSync(filePath, 'utf8')).toBe(source)
    }
  })

  it('does not expose failed writes or create missing directories, and rejects symlink reads', () => {
    const filePath = path()
    const store = new ThroughputProfileBindings({ filePath: join(filePath, 'missing.json') })
    expect(() => store.register(input)).toThrow()
    expect(store.listProfiles()).toEqual([])
    const actual = new ThroughputProfileBindings({ filePath })
    actual.register(input)
    const linked = `${filePath}.link`
    symlinkSync(filePath, linked)
    expect(() => new ThroughputProfileBindings({ filePath: linked })).toThrow()
    // A failed binding save preserves previously registered state in memory.
    rmSync(filePath)
    rmSync(dirs[dirs.length - 1], { recursive: true })
    expect(() => actual.bind('claude', 'session', input.id)).toThrow()
    expect(actual.lookup('claude', 'session')).toBeNull()
    expect(actual.getProfile(input.id)?.label).toBe(input.label)
  })
})
