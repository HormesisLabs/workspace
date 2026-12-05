import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

/**
 * Persistent store for agent-authored UI components ("Tools shelf").
 *
 * When the agent renders a NAMED component, we save its spec here — keyed
 * by (domainId, name) — so it survives the pane being closed AND app
 * restarts. The user can then reopen "my SEO tracker" any time and the
 * agent can re-populate it. This accumulation — a growing library of
 * bespoke tools the agent built for THIS user — is the actual moat
 * (switching cost that compounds with use), distinct from the one-shot
 * generation that everyone can copy.
 *
 * Plain JSON file (atomic temp+rename), no DB migration needed. Path is
 * injectable for tests.
 */

export interface SavedComponent {
  /** Stable key: `${domainId ?? 'global'}::${nameLower}`. */
  key: string
  domainId: string | null
  name: string
  /** The UI spec (validated UISpec shape) — opaque here. */
  spec: unknown
  savedAt: string
  updatedAt: string
}

type Store = Record<string, SavedComponent>

let pathOverride: string | null = null

/** Test seam. */
export function __setComponentStorePathForTest(p: string | null): void {
  pathOverride = p
}

function storePath(getUserData: () => string): string {
  return pathOverride ?? join(getUserData(), 'components.json')
}

function keyFor(domainId: string | null, name: string): string {
  return `${domainId ?? 'global'}::${name.trim().toLowerCase()}`
}

function load(path: string): Store {
  if (!existsSync(path)) return {}
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Store
  } catch {
    return {} // corrupt → start fresh rather than crash
  }
}

function save(path: string, store: Store): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
  renameSync(tmp, path)
}

/** Upsert a named component. Returns the saved record. */
export function saveComponent(
  getUserData: () => string,
  params: { domainId: string | null; name: string; spec: unknown; now: string },
): SavedComponent {
  const path = storePath(getUserData)
  const store = load(path)
  const key = keyFor(params.domainId, params.name)
  const existing = store[key]
  const rec: SavedComponent = {
    key,
    domainId: params.domainId,
    name: params.name,
    spec: params.spec,
    savedAt: existing?.savedAt ?? params.now,
    updatedAt: params.now,
  }
  store[key] = rec
  save(path, store)
  return rec
}

/** List saved components, optionally scoped to a project (null = global).
 *  Pass `undefined` for all. Newest-updated first. */
export function listComponents(
  getUserData: () => string,
  domainId?: string | null,
): SavedComponent[] {
  const store = load(storePath(getUserData))
  let recs = Object.values(store)
  if (domainId !== undefined) recs = recs.filter((r) => r.domainId === domainId)
  return recs.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
}

/** Fetch one saved component by (domainId, name), or null. */
export function getComponent(
  getUserData: () => string,
  domainId: string | null,
  name: string,
): SavedComponent | null {
  const store = load(storePath(getUserData))
  return store[keyFor(domainId, name)] ?? null
}

/** Remove a saved component. Returns true if it existed. */
export function deleteComponent(
  getUserData: () => string,
  domainId: string | null,
  name: string,
): boolean {
  const path = storePath(getUserData)
  const store = load(path)
  const key = keyFor(domainId, name)
  if (!(key in store)) return false
  delete store[key]
  save(path, store)
  return true
}
