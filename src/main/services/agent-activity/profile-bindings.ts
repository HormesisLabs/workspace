import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, openSync, readSync,
  renameSync, unlinkSync, writeFileSync
} from 'node:fs'
import type {
  CreateThroughputProfile, RegisterThroughputProfile, ThroughputProfile,
  ThroughputProfileBinding, ThroughputProvider
} from '../../../shared/throughput-profile'
import { THROUGHPUT_PROFILE_LIMITS as LIMITS } from '../../../shared/throughput-profile'

const PROFILE_ID = /^acct_[a-z0-9_]{8,64}$/
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/

function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error('Expected a plain allowlisted record')
  }
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !allowed.includes(key)) ||
      Object.values(Object.getOwnPropertyDescriptors(value)).some(d => !('value' in d))) {
    throw new Error('Unexpected profile store field')
  }
  return value as Record<string, unknown>
}

function provider(value: unknown): ThroughputProvider {
  if (value !== 'claude' && value !== 'codex') throw new Error('Unsupported provider')
  return value
}

function profileId(value: unknown): string {
  if (typeof value !== 'string' || !PROFILE_ID.test(value)) throw new Error('Invalid opaque profile ID')
  return value
}

function sessionId(value: unknown): string {
  if (typeof value !== 'string' || value.length > LIMITS.nativeSessionIdLength || !SESSION_ID.test(value)) {
    throw new Error('Invalid native session ID')
  }
  return value
}

function label(value: unknown): string {
  if (typeof value !== 'string' || value.length > LIMITS.labelLength || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error('Invalid user-declared label')
  }
  return value.trim()
}

function maximum(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new Error('Invalid declared output tokens per minute')
  }
  return value
}

function key(p: ThroughputProvider, id: string): string { return `${p}:${id}` }

/**
 * Main-process, single-writer registry. No default path, provider IO, or auth discovery.
 * Mutations are synchronous and committed to disk before becoming visible in memory.
 * Invalid/unreadable existing stores throw; callers must not silently replace them.
 */
export class ThroughputProfileBindings {
  private profiles = new Map<string, ThroughputProfile>()
  private bindings = new Map<string, ThroughputProfileBinding>()
  private readonly filePath?: string

  constructor(options: { filePath?: string } = {}) {
    this.filePath = options.filePath
    if (this.filePath !== undefined) {
      if (!this.filePath) throw new Error('Empty profile store path')
      this.load(this.filePath)
    }
  }

  create(input: CreateThroughputProfile): ThroughputProfile {
    const data = record(input, ['label', 'provider', 'declaredMaxOutputTokensPerMinute'])
    return this.register({ ...data, id: `acct_${randomUUID().replace(/-/g, '')}` } as RegisterThroughputProfile)
  }

  /** Identical registration is idempotent. Changed declarations require a new ID. */
  register(input: RegisterThroughputProfile): ThroughputProfile {
    const data = record(input, ['id', 'label', 'provider', 'declaredMaxOutputTokensPerMinute'])
    const candidate: ThroughputProfile = {
      id: profileId(data.id), label: label(data.label), provider: provider(data.provider),
      declaredMaxOutputTokensPerMinute: data.declaredMaxOutputTokensPerMinute === undefined
        ? null : maximum(data.declaredMaxOutputTokensPerMinute),
      registeredAt: Date.now()
    }
    const existing = this.profiles.get(candidate.id)
    if (existing) {
      if (existing.label !== candidate.label || existing.provider !== candidate.provider ||
          existing.declaredMaxOutputTokensPerMinute !== candidate.declaredMaxOutputTokensPerMinute) {
        throw new Error('Conflicting profile registration')
      }
      return { ...existing }
    }
    if (this.profiles.size >= LIMITS.profiles) throw new Error('Profile limit reached')
    const next = new Map(this.profiles).set(candidate.id, candidate)
    this.persist(next, this.bindings)
    this.profiles = next
    return { ...candidate }
  }

  bind(p: ThroughputProvider, nativeSessionId: string, id: string): ThroughputProfileBinding {
    const binding = { provider: provider(p), nativeSessionId: sessionId(nativeSessionId), profileId: profileId(id) }
    const profile = this.profiles.get(binding.profileId)
    if (!profile || profile.provider !== binding.provider) throw new Error('Unknown or mismatched profile')
    const bindingKey = key(binding.provider, binding.nativeSessionId)
    const existing = this.bindings.get(bindingKey)
    if (existing) {
      if (existing.profileId !== binding.profileId) throw new Error('Conflicting session rebind')
      return { ...existing }
    }
    if (this.bindings.size >= LIMITS.bindings) throw new Error('Binding limit reached')
    const next = new Map(this.bindings).set(bindingKey, binding)
    this.persist(this.profiles, next)
    this.bindings = next
    return { ...binding }
  }

  /** No provider-only fallback or identity inference. Unknown/invalid references return null. */
  lookup(p: ThroughputProvider, nativeSessionId: string): ThroughputProfile | null {
    if ((p !== 'claude' && p !== 'codex') || typeof nativeSessionId !== 'string' ||
        nativeSessionId.length > LIMITS.nativeSessionIdLength || !SESSION_ID.test(nativeSessionId)) return null
    const binding = this.bindings.get(key(p, nativeSessionId))
    return binding ? this.getProfile(binding.profileId) : null
  }

  getProfile(id: string): ThroughputProfile | null {
    const found = this.profiles.get(id)
    return found ? { ...found } : null
  }

  listProfiles(): ThroughputProfile[] { return [...this.profiles.values()].map(p => ({ ...p })) }

  private load(path: string): void {
    let fd: number
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    let source: string
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > LIMITS.fileBytes) throw new Error('Invalid or oversized profile store')
      // A fixed buffer also bounds reads if a file grows after fstat.
      const bytes = Buffer.alloc(LIMITS.fileBytes + 1)
      let size = 0
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, null)
        if (!count) break
        size += count
      }
      if (size > LIMITS.fileBytes) throw new Error('Oversized profile store')
      source = bytes.subarray(0, size).toString('utf8')
    } finally { closeSync(fd) }
    const data = record(JSON.parse(source), ['version', 'profiles', 'bindings'])
    if (data.version !== 1 || !Array.isArray(data.profiles) || !Array.isArray(data.bindings) ||
        data.profiles.length > LIMITS.profiles || data.bindings.length > LIMITS.bindings) {
      throw new Error('Invalid profile store schema or cardinality')
    }
    const profiles = new Map<string, ThroughputProfile>()
    for (const raw of data.profiles) {
      const p = record(raw, ['id', 'label', 'provider', 'declaredMaxOutputTokensPerMinute', 'registeredAt'])
      if (typeof p.registeredAt !== 'number' || !Number.isSafeInteger(p.registeredAt) || p.registeredAt < 0) {
        throw new Error('Invalid profile declaration timestamp')
      }
      const profile: ThroughputProfile = {
        id: profileId(p.id), label: label(p.label), provider: provider(p.provider),
        declaredMaxOutputTokensPerMinute: p.declaredMaxOutputTokensPerMinute === null
          ? null : maximum(p.declaredMaxOutputTokensPerMinute),
        registeredAt: p.registeredAt
      }
      if (profiles.has(profile.id)) throw new Error('Duplicate persisted profile')
      profiles.set(profile.id, profile)
    }
    const bindings = new Map<string, ThroughputProfileBinding>()
    for (const raw of data.bindings) {
      const b = record(raw, ['provider', 'nativeSessionId', 'profileId'])
      const binding = { provider: provider(b.provider), nativeSessionId: sessionId(b.nativeSessionId), profileId: profileId(b.profileId) }
      const bindingKey = key(binding.provider, binding.nativeSessionId)
      if (profiles.get(binding.profileId)?.provider !== binding.provider || bindings.has(bindingKey)) {
        throw new Error('Invalid or duplicate persisted binding')
      }
      bindings.set(bindingKey, binding)
    }
    this.profiles = profiles
    this.bindings = bindings
  }

  private persist(profiles: Map<string, ThroughputProfile>, bindings: Map<string, ThroughputProfileBinding>): void {
    if (this.filePath === undefined) return
    const json = JSON.stringify({ version: 1, profiles: [...profiles.values()], bindings: [...bindings.values()] })
    if (Buffer.byteLength(json, 'utf8') > LIMITS.fileBytes) throw new Error('Profile store byte limit reached')
    const temporary = `${this.filePath}.${randomUUID()}.tmp`
    const fd = openSync(temporary, 'wx', 0o600)
    try {
      try { writeFileSync(fd, json, 'utf8'); fsyncSync(fd) } finally { closeSync(fd) }
      renameSync(temporary, this.filePath)
    } finally {
      try { unlinkSync(temporary) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
}
