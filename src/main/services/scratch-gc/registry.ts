/**
 * Scratch registry — who created which `/private/tmp/hw-*` dir.
 *
 * `workspace.resources.registerScratch({ path })` records the calling PTY
 * session as the owner. The GC deletes an hw-dir only when its owner is
 * recorded and gone; anything unregistered is reported, never deleted. The
 * registry is a small JSON file under userData, rewritten atomically. Pure
 * core (`RegistryCore`) so the rules are tested without a disk.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import { isUnder } from './selector'
import { tmpRootFor } from '../lane-copy/plan'

export interface ScratchRegistration {
  path: string
  ownerSessionId: string
  /** Optional lane label the agent gave (`hw-<lane>-<HHMMSS>`), for the report. */
  label?: string
  /** s2: the lane this copy serves (`workspace.lanes` id). 311-r2: recorded only; a closed lane alone no longer removes the copy. */
  laneId?: string
  /** The pane that owns it (177 janitor): a copy whose pane is gone is reaped without waiting for the idle clock.
   *  311: registerScratch records it too (it used to record the PTY session only, which a restart replaces). */
  ownerPaneId?: string
  /** 311: the owning agent's name as the human sees it (e.g. "the agent — Agent"), for the report and the Health line. */
  ownerName?: string
  /** `workspace.resources.laneCopy` only: `test` shares the toolchain store, `build` has its own clone. */
  laneClass?: 'test' | 'build'
  /** The candidate or repo it was cut from. */
  base?: string
  /** The toolchain store hash its `node_modules` links to; the store is reaped when no registration names it. */
  storeSha?: string
  registeredAt: number
}

export interface RegistryFile {
  version: 1
  entries: ScratchRegistration[]
}

export interface RegisterInput {
  path: string
  ownerSessionId: string | null
  label?: string
  laneId?: string
  ownerPaneId?: string | null
  ownerName?: string | null
  laneClass?: 'test' | 'build'
  base?: string
  storeSha?: string
  /**
   * 311-r2 (VERDICT-311 F1): a registration is now what makes a copy removable, so it must prove ownership.
   * Is the RECORDED owner of an existing registration still there (its PTY session live, or its pane open)? Absent = no.
   */
  ownerActive?: (existing: ScratchRegistration) => boolean
  /** 311-r2: the directory's birth time (ms), and when the caller's session started; a path born before it is not the caller's. */
  pathBornAt?: number | null
  callerStartedAt?: number | null
}

export type RegisterResult =
  | { ok: true; entry: ScratchRegistration; replaced: boolean }
  | { ok: false; error: string }

const MAX_ENTRIES = 2_000
const LABEL_MAX = 80

export class RegistryCore {
  constructor(private entries: ScratchRegistration[], private readonly scratchRoots: readonly string[] | (() => string[]), private readonly now: () => number = Date.now) {}

  list(): ScratchRegistration[] { return [...this.entries] }

  ownerOf(path: string): ScratchRegistration | undefined {
    return this.entries.find((e) => e.path === normalizePath(path))
  }

  register(input: RegisterInput): RegisterResult {
    if (!input.ownerSessionId) return { ok: false, error: 'registerScratch needs the calling pane: run it from a workspace agent (HORMESIS_PANE_ID), not from outside' }
    if (typeof input.path !== 'string' || !input.path.trim()) return { ok: false, error: 'path required' }
    const path = normalizePath(input.path.trim())
    if (!path.startsWith('/')) return { ok: false, error: 'path must be absolute' }
    if (path.split('/').some((seg) => seg === '..')) return { ok: false, error: 'path must not contain ".."' }
    const roots = typeof this.scratchRoots === 'function' ? this.scratchRoots() : this.scratchRoots
    if (!roots.some((r) => isUnder(path, r) && path !== normalizePath(r))) {
      return { ok: false, error: `only scratch under ${roots.join(' or ')} can be registered (name yours ${tmpRootFor()}/hw-<lane>-<HHMMSS>)` }
    }
    const at = this.entries.findIndex((e) => e.path === path)
    const existing = at >= 0 ? this.entries[at] : undefined
    const sameOwner = !!existing && existing.ownerSessionId === input.ownerSessionId
    // 311-r2 (VERDICT-311 F1): another pane may not take over a copy whose owner is still there.
    if (existing && !sameOwner) {
      let active = false
      try { active = input.ownerActive?.(existing) === true } catch { active = true }
      if (active) return { ok: false, error: `${path} is already registered to ${existing.ownerName ?? existing.ownerPaneId ?? existing.ownerSessionId}, whose session or pane is still open: only its owner may re-register it` }
    }
    // 311-r2: a path that existed before the caller's session started was not made by the caller (the owner re-registering its own is fine).
    if (!sameOwner && typeof input.pathBornAt === 'number' && typeof input.callerStartedAt === 'number' && input.pathBornAt < input.callerStartedAt) {
      return { ok: false, error: `${path} was created before your session started (${new Date(input.pathBornAt).toISOString()} < ${new Date(input.callerStartedAt).toISOString()}): register only a directory you created` }
    }
    const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, LABEL_MAX) : undefined
    const askedLane = typeof input.laneId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,79}$/.test(input.laneId) ? input.laneId : undefined
    // 311-r2: the lane stays what it was unless its own owner changes it (a dead owner's successor inherits it).
    const laneId = existing?.laneId && !sameOwner ? existing.laneId : askedLane ?? (sameOwner ? existing?.laneId : undefined)
    const ownerPaneId = typeof input.ownerPaneId === 'string' && input.ownerPaneId.trim() ? input.ownerPaneId.trim().slice(0, 80) : undefined
    const ownerName = typeof input.ownerName === 'string' && input.ownerName.trim() ? input.ownerName.trim().slice(0, LABEL_MAX) : undefined
    const laneClass = input.laneClass === 'test' || input.laneClass === 'build' ? input.laneClass : undefined
    const base = typeof input.base === 'string' && input.base.startsWith('/') ? input.base : undefined
    const storeSha = typeof input.storeSha === 'string' && /^[0-9a-f]{64}$/.test(input.storeSha) ? input.storeSha : undefined
    const entry: ScratchRegistration = {
      path, ownerSessionId: input.ownerSessionId,
      ...(label ? { label } : {}), ...(laneId ? { laneId } : {}), ...(ownerPaneId ? { ownerPaneId } : {}), ...(ownerName ? { ownerName } : {}),
      ...(laneClass ? { laneClass } : {}), ...(base ? { base } : {}), ...(storeSha ? { storeSha } : {}),
      registeredAt: this.now(),
    }
    const replaced = at >= 0
    if (replaced) this.entries[at] = entry
    else this.entries.push(entry)
    if (this.entries.length > MAX_ENTRIES) this.entries = this.entries.slice(-MAX_ENTRIES)
    return { ok: true, entry, replaced }
  }

  /**
   * 311: give registrations made before 311 (session only — 119 of the founder's 120 on 3 Oct) their owning pane, while
   * their PTY session still maps to one. A pane id survives restarts; a session id does not, so this is the only moment
   * the 2 h "pane closed or archived" rule can learn whose copy it is. Never overwrites a recorded pane. Returns how many.
   */
  adoptOwnerPanes(resolve: (ownerSessionId: string) => { paneId: string; name: string | null } | null): number {
    let n = 0
    this.entries = this.entries.map((e) => {
      if (e.ownerPaneId) return e
      let hit: { paneId: string; name: string | null } | null = null
      try { hit = resolve(e.ownerSessionId) } catch { hit = null }
      if (!hit?.paneId) return e
      n++
      const name = !e.ownerName && hit.name ? hit.name.slice(0, LABEL_MAX) : undefined
      return { ...e, ownerPaneId: hit.paneId.slice(0, 80), ...(name ? { ownerName: name } : {}) }
    })
    return n
  }

  /** Drop entries whose dir is gone (the host tells us which still exist). */
  prune(exists: (path: string) => boolean): number {
    const before = this.entries.length
    this.entries = this.entries.filter((e) => exists(e.path))
    return before - this.entries.length
  }

  remove(path: string): boolean {
    const p = normalizePath(path)
    const before = this.entries.length
    this.entries = this.entries.filter((e) => e.path !== p)
    return this.entries.length !== before
  }

  toFile(): RegistryFile { return { version: 1, entries: this.entries } }
}

export const normalizePath = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, '') : p)

export function parseRegistryFile(raw: string | null | undefined): ScratchRegistration[] {
  if (!raw) return []
  try {
    const data = JSON.parse(raw) as Partial<RegistryFile>
    if (data?.version !== 1 || !Array.isArray(data.entries)) return []
    return data.entries.filter((e): e is ScratchRegistration =>
      !!e && typeof e.path === 'string' && typeof e.ownerSessionId === 'string' && typeof e.registeredAt === 'number')
  } catch {
    return []
  }
}

/** File-backed registry: loads once, writes atomically after every change. */
export class ScratchRegistry {
  private core: RegistryCore
  constructor(private readonly file: string, scratchRoots: readonly string[] | (() => string[]), now: () => number = Date.now) {
    let raw: string | null = null
    try { raw = existsSync(file) ? readFileSync(file, 'utf8') : null } catch { raw = null }
    this.core = new RegistryCore(parseRegistryFile(raw), scratchRoots, now)
  }
  list(): ScratchRegistration[] { return this.core.list() }
  ownerOf(path: string): ScratchRegistration | undefined { return this.core.ownerOf(path) }
  register(input: RegisterInput): RegisterResult {
    const r = this.core.register(input)
    if (r.ok) this.save()
    return r
  }
  /** 311: see RegistryCore.adoptOwnerPanes — one atomic write when anything was adopted. */
  adoptOwnerPanes(resolve: (ownerSessionId: string) => { paneId: string; name: string | null } | null): number {
    const n = this.core.adoptOwnerPanes(resolve)
    if (n) this.save()
    return n
  }
  prune(exists: (path: string) => boolean): number {
    const n = this.core.prune(exists)
    if (n) this.save()
    return n
  }
  remove(path: string): boolean {
    const r = this.core.remove(path)
    if (r) this.save()
    return r
  }
  private save(): void {
    const tmp = `${this.file}.tmp`
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(tmp, JSON.stringify(this.core.toFile(), null, 2), 'utf8')
      renameSync(tmp, this.file)
    } catch {
      try { unlinkSync(tmp) } catch { /* nothing to clean */ }
    }
  }
}
