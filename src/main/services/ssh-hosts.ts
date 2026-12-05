import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { randomUUID } from 'crypto'
import type { SshHost } from '../../shared/types'

/**
 * Saved SSH hosts — a persisted list of remote instances the user can
 * one-click connect to (optionally launching claude inside tmux so the remote
 * session survives disconnects + app restarts). Global (not per-project),
 * keyed by id. Plain JSON file with atomic temp+rename; no DB migration.
 *
 * The renderer builds the actual `ssh` argv from a host (target + tmux + claude
 * + cwd) and spawns through the normal pane plumbing — this store just persists
 * the definitions so they're one click away.
 */

type Store = Record<string, SshHost>

let pathOverride: string | null = null

/** Test seam. */
export function __setSshHostsPathForTest(p: string | null): void {
  pathOverride = p
}

function storePath(getUserData: () => string): string {
  return pathOverride ?? join(getUserData(), 'ssh-hosts.json')
}

function load(path: string): Store {
  if (!existsSync(path)) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Store
  } catch {
    return {} // corrupt → start fresh rather than crash
  }
}

function persist(path: string, store: Store): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
  renameSync(tmp, path)
}

export function listSshHosts(getUserData: () => string): SshHost[] {
  const store = load(storePath(getUserData))
  return Object.values(store).sort((a, b) => a.label.localeCompare(b.label))
}

/** Upsert a host. With no `id` (or unknown id), inserts a new one. */
export function saveSshHost(
  getUserData: () => string,
  params: { id?: string; host: Omit<SshHost, 'id' | 'createdAt' | 'updatedAt'>; now: string },
): SshHost {
  const path = storePath(getUserData)
  const store = load(path)
  const id = params.id && store[params.id] ? params.id : params.id || randomUUID()
  const existing = store[id]
  const rec: SshHost = {
    ...params.host,
    label: params.host.label?.trim() || params.host.target,
    id,
    createdAt: existing?.createdAt ?? params.now,
    updatedAt: params.now,
  }
  store[id] = rec
  persist(path, store)
  return rec
}

export function deleteSshHost(getUserData: () => string, id: string): boolean {
  const path = storePath(getUserData)
  const store = load(path)
  if (!(id in store)) return false
  delete store[id]
  persist(path, store)
  return true
}
