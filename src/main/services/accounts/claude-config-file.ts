import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync, type BigIntStats } from 'fs'
import { randomBytes } from 'crypto'
import { basename, dirname, join } from 'path'
import { assertPrimaryForGlobalWrite } from '../instance'
import { getLogger } from '../logger'
import { exclusiveTemp, finalModeFor } from '../settings-atomic-write'
import { fsyncDir } from '../durable-fs'

/**
 * 545, 577: how Workspace writes a Claude `.claude.json` beside a running Claude. A rename stops a torn file, not a lost
 * update, so every write takes Claude's own lock and reads the file again under it (577 r2: carry and seeding did not).
 * One try on the main thread; busy goes round on a timer, never a wait on the main thread.
 */

const logger = getLogger('claude-config-file')

/** The agent must find the key when it reads its config, so the wait outlasts Claude's start (its command is typed 250 ms
 *  after the PTY opens). */
export const BUSY_RETRIES = 40
export const BUSY_RETRY_MS = 50

export type MarkOutcome = 'added' | 'present' | 'busy' | 'unreadable'

/** Claude's own rule for its `.claude.json.lock` (proper-lockfile): a lock older than this was left by a run that ended,
 *  since a live holder refreshes its lock's time well inside it. Workspace holds the lock for one synchronous step. */
export const STALE_LOCK_MS = 10_000

/** In a lock folder Workspace holds: its owner token (G2b r3). A takeover's pin, while it decides. */
const OWNER = 'hw-owner-'
const PIN = 'hw-pin-'

/** A lock folder Workspace made and holds, and the token it wrote into it. */
interface HeldLock { path: string; owner: string }

const errCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code
const token = (): string => randomBytes(8).toString('hex')

/** Which folder is at `path` now: a folder made later at the same path is another one (its inode and birth time). */
function folderAt(path: string): BigIntStats | null {
  try {
    return statSync(path, { bigint: true })
  } catch {
    return null
  }
}
const sameFolder = (a: BigIntStats | null, b: BigIntStats | null): boolean =>
  !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs

/** How long ago a path last changed; a path that is gone counts as old. */
function ageOf(path: string): number {
  try {
    return Date.now() - statSync(path).mtimeMs
  } catch {
    return Infinity
  }
}

/** Make the lock folder (fails when one is there) and write Workspace's owner token into it. G2b r3 (Reviewer r2 3): the token
 *  says whose it is, so the release takes away only Workspace's own; and a folder with something in it can't be removed by
 *  a writer that takes locks over by path (Claude's own stale rule is an rmdir), so nobody takes it while Workspace holds it. */
function makeLock(lock: string): HeldLock | 'exists' | null {
  try {
    mkdirSync(lock)
  } catch (err) {
    if (errCode(err) === 'EEXIST') return 'exists'
    throw err
  }
  const made = folderAt(lock)
  const owner = join(lock, `${OWNER}${token()}`)
  try {
    writeFileSync(owner, `${process.pid}\n`, { flag: 'wx' })
  } catch {
    return null // the folder went meanwhile: not Workspace's
  }
  if (!sameFolder(made, folderAt(lock))) {
    // Taken away and made again between the two steps (a writer that judged an older folder): the token is in theirs.
    try { unlinkSync(owner) } catch { /* gone with it */ }
    return null
  }
  return { path: lock, owner }
}

/** Let go of a lock Workspace holds: only while its token is still in the folder at that path. One taken over meanwhile (a
 *  second Workspace found it older than STALE_LOCK_MS) is the other writer's now and stays. */
function releaseLock(held: HeldLock): void {
  try {
    unlinkSync(held.owner)
  } catch (err) {
    logger.warn(`${held.path} is no longer Workspace's (${errCode(err) === 'ENOENT' ? 'another writer took it over' : String(err)}); left to the writer that holds it`)
    return
  }
  try {
    rmdirSync(held.path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') logger.warn(`${held.path} was not let go (${errCode(err) ?? String(err)}); Claude's stale rule takes it after ${STALE_LOCK_MS / 1000} s`)
  }
}

/** The folder a takeover moved out of the way: only Workspace's own tokens and pins are in it. */
function clearAside(aside: string): void {
  try {
    for (const name of readdirSync(aside)) if (name.startsWith('hw-')) unlinkSync(join(aside, name))
    rmdirSync(aside)
  } catch (err) {
    logger.warn(`${aside}, a lock taken over, could not be cleared: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/**
 * A lock folder left by a run that ended (older than Claude's rule, which a live holder never reaches: it refreshes the
 * time, and Workspace holds one for a single synchronous step) is taken over, as Claude itself does on its next save, so a
 * crash does not block Allow and Remove for ever (G2b r2). G2b r3 (Reviewer r2 3): only the folder Workspace judged. A pin in it
 * keeps anyone from removing it meanwhile (and makes it look fresh to Claude's rule); if the folder at that path is no
 * longer the one judged (another writer took it over first and holds a fresh one), or another Workspace is pinning it, this
 * one lets go. Then the pinned folder itself moves aside in one step, never a folder made at the path since, and a new one
 * is made: that fails if anyone made one meanwhile.
 */
function takeOverStale(lock: string): HeldLock | null {
  const judged = folderAt(lock)
  if (!judged) return null // let go meanwhile: the next try takes it
  const age = Date.now() - Number(judged.mtimeMs)
  if (age < STALE_LOCK_MS) return null
  const pin = join(lock, `${PIN}${token()}`)
  try {
    writeFileSync(pin, `${process.pid}\n`, { flag: 'wx' })
  } catch {
    return null
  }
  const letGo = (): null => {
    try { unlinkSync(pin) } catch { /* moved with the folder */ }
    return null
  }
  if (!sameFolder(folderAt(lock), judged)) return letGo()
  let names: string[]
  try {
    names = readdirSync(lock)
  } catch {
    return letGo()
  }
  for (const name of names) {
    const path = join(lock, name)
    if (path === pin) continue
    // A run that died holding it left its token; a takeover that died, its pin. Anything else: not a lock Workspace judges.
    if (!name.startsWith(OWNER) && !name.startsWith(PIN)) return letGo()
    if (name.startsWith(PIN) && ageOf(path) < STALE_LOCK_MS) return letGo() // another Workspace is taking it over now
  }
  const aside = `${lock}.hw-stale-${token()}`
  try {
    renameSync(lock, aside)
  } catch {
    return letGo()
  }
  const held = makeLock(lock)
  clearAside(aside)
  if (held === 'exists' || held === null) return null // another writer made one meanwhile: theirs
  logger.warn(`${lock} was ${Math.round(age / 1000)} s old, left by a run that ended; taken over`)
  return held
}

/** One lock folder: made now, or a stale one taken over; null is busy. */
function takeLock(lock: string): HeldLock | null {
  const made = makeLock(lock)
  return made === 'exists' ? takeOverStale(lock) : made
}

/** The lock Claude takes around every `.claude.json` save (`<file>.lock`, a folder made with mkdir), on the path as named
 *  and on the real file, so a lock held on either side of a link stops us. A link higher up the path changes the name and
 *  not the folder, and taking one lock twice would read as busy for ever, so the name is compared by its real folder. */
export function withConfigLock<T>(file: string, fn: (real: string) => T): T | 'busy' {
  const named = join(realpathSync(dirname(file)), basename(file))
  const real = existsSync(file) ? realpathSync(file) : named
  const held: HeldLock[] = []
  try {
    for (const lock of new Set([`${named}.lock`, `${real}.lock`])) {
      const taken = takeLock(lock)
      if (!taken) return 'busy'
      held.push(taken)
    }
    return fn(real)
  } finally {
    for (const lock of held.reverse()) releaseLock(lock)
  }
}

/** Temp beside the real file, then rename: a reader sees the old file or the new one, a link stays a link. G2b r2 (PM
 *  rule): the temp is exclusive, private until flushed, and takes the file's mode (0600 when it holds the key). */
export function replaceFile(file: string, text: string | Buffer): void {
  assertPrimaryForGlobalWrite('Write a Claude config file')
  const real = realpathSync(file)
  const tmp = exclusiveTemp(real, text, finalModeFor(real, text))
  try {
    renameSync(tmp, real)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
  fsyncDir(dirname(real))
}

/** A file another writer made between Workspace's look and its create: left as it is, and said. */
function madeMeanwhile(file: string): 'busy' {
  logger.warn(`${file} appeared meanwhile, made by another writer; left as it is (the next try reads it)`)
  return 'busy'
}

/** A file that is not there yet, made whole under the lock: the bytes go to an exclusive temp, flushed, then appear under
 *  the name in one step, so a run that dies leaves no empty or half-written `.claude.json` (G2b r2, Codex 3). The step is
 *  a hard link, which fails if the name exists: never over a file another writer made.
 *  G2b r4 (Reviewer r3 4): a volume without hard links (some network and FAT ones) has no such step: an exclusive create of the
 *  name and then its bytes leaves an empty or partial file to a run that dies in between, or to a reader. So nothing is
 *  made there: an error before the name exists, the temp taken away. Claude makes its own file at its first start, and
 *  every later write is a temp and a rename, which such volumes have. */
function publishNew(file: string, bytes: string | Buffer, mode = 0o600): 'added' | 'busy' {
  const tmp = exclusiveTemp(file, bytes, mode) // G1b r3: `mode`, a file Remove puts back (`restoreClaudeJson`)
  try {
    try {
      linkSync(tmp, file)
    } catch (err) {
      const code = errCode(err)
      if (code === 'EEXIST') return madeMeanwhile(file)
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'ENOSYS' || code === 'EXDEV') {
        throw new Error(`${file} not made: its volume can't make a file in one step (no hard links, ${code}); Claude makes it at its first start, and Workspace adds to it then`)
      }
      throw err
    }
    fsyncDir(dirname(file))
    return 'added'
  } finally {
    rmSync(tmp, { force: true })
  }
}

/** Make the file, private, under the lock. Never over one another writer made: that is busy, and the next try finds it. */
export function createConfigFile(file: string, text: string): 'added' | 'busy' {
  assertPrimaryForGlobalWrite('Make a Claude config file')
  return withConfigLock(file, (): 'added' | 'busy' => publishNew(file, text))
}

/**
 * G2b r2 (Codex 2): put a `.claude.json` back to the bytes Workspace kept from before Allow, under Claude's lock. `decide`
 * gets the file as it is under that lock (null: none) and says what goes there (`'delete'` takes it away), or null to leave
 * it. Every BUSY_RETRY_MS while Claude holds its lock, BUSY_RETRIES times; still busy: an error, and nothing was written.
 * `newMode` (G1b r3): a file that is gone comes back with the mode it had before Allow, owner-only when it holds the key.
 */
export async function restoreClaudeJson(file: string, decide: (now: Buffer | null) => Buffer | 'delete' | null, newMode?: number): Promise<'written' | 'deleted' | 'unchanged'> {
  assertPrimaryForGlobalWrite('Restore a Claude config file (.claude.json)')
  for (let left = BUSY_RETRIES; ; left--) {
    const outcome = withConfigLock(file, (real): 'written' | 'deleted' | 'unchanged' | 'busy' => {
      const now = existsSync(real) ? readFileSync(real) : null
      const next = decide(now)
      if (next === null) return 'unchanged'
      if (next === 'delete') {
        if (now === null) return 'unchanged'
        unlinkSync(real)
        return 'deleted'
      }
      if (now === null) {
        mkdirSync(dirname(real), { recursive: true })
        return publishNew(real, next, finalModeFor(real, next, newMode)) === 'added' ? 'written' : 'busy' // G1b r3: its mode before Allow
      }
      replaceFile(real, next)
      return 'written'
    })
    if (outcome !== 'busy') return outcome
    if (left <= 0) throw new Error(`${file} stayed locked while Claude saved it; press Remove again in a moment`)
    await new Promise<void>((resolve) => { setTimeout(resolve, BUSY_RETRY_MS).unref?.() })
  }
}

/** What one locked rewrite of a `.claude.json` did. `error`: the file is not a JSON object, and it is left as it is. */
export type ClaudeJsonOutcome = 'written' | 'unchanged' | 'busy' | { error: string }

/**
 * A12 (357 G2b): one read-modify-write of a `.claude.json` beside a running Claude. Under Claude's own lock the file is
 * read again and `edit` gets what is there now ({} when there is no file); its result is written temp + rename, or a new
 * file is made private with `wx`. Null from `edit` leaves the file alone. So a key Claude (or anyone) saved while Workspace
 * waited (a backup, a version probe) is kept: before A12 the installer and Remove wrote the copy they had read before
 * that wait. One try, no wait: `rewriteClaudeJson` goes round on a timer while Claude holds its lock.
 */
export function rewriteClaudeJsonOnce(file: string, edit: (json: Record<string, unknown>) => Record<string, unknown> | null): ClaudeJsonOutcome {
  assertPrimaryForGlobalWrite('Write a Claude config file (.claude.json)')
  if (!existsSync(file)) {
    const next = edit({})
    if (!next) return 'unchanged'
    return createConfigFile(file, JSON.stringify(next, null, 2)) === 'added' ? 'written' : 'busy' // made meanwhile: read it next try
  }
  return withConfigLock(file, (real): ClaudeJsonOutcome => {
    let json: unknown
    try { json = JSON.parse(readFileSync(real, 'utf8')) } catch (err) {
      return { error: `${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}` }
    }
    if (json === null || typeof json !== 'object' || Array.isArray(json)) return { error: `${file} is not a JSON object` }
    const next = edit(json as Record<string, unknown>)
    if (!next) return 'unchanged'
    replaceFile(real, JSON.stringify(next, null, 2))
    return 'written'
  })
}

/** A12: `rewriteClaudeJsonOnce`, again every BUSY_RETRY_MS while Claude holds its lock (BUSY_RETRIES times), never a wait
 *  on the main thread. Still busy after that: `busy`, and nothing was written. */
export async function rewriteClaudeJson(file: string, edit: (json: Record<string, unknown>) => Record<string, unknown> | null): Promise<ClaudeJsonOutcome> {
  for (let left = BUSY_RETRIES; ; left--) {
    const outcome = rewriteClaudeJsonOnce(file, edit)
    if (outcome !== 'busy' || left <= 0) return outcome
    await new Promise<void>((resolve) => { setTimeout(resolve, BUSY_RETRY_MS).unref?.() })
  }
}

/** Busy is retried on a timer, so the first try runs before this returns. Still busy after that: no write. */
export function whenNotBusy(attempt: () => MarkOutcome, settled: (outcome: MarkOutcome) => void, left = BUSY_RETRIES): void {
  let outcome: MarkOutcome
  try { outcome = attempt() } catch (err) {
    logger.warn(`config not written: ${err instanceof Error ? err.message : String(err)}`)
    return
  }
  if (outcome === 'busy' && left > 0) { setTimeout(() => whenNotBusy(attempt, settled, left - 1), BUSY_RETRY_MS).unref?.(); return }
  // On a timer nothing above this catches: a full disk at the ledger must not reach the process.
  try { settled(outcome) } catch (err) { logger.warn(`config write not recorded: ${err instanceof Error ? err.message : String(err)}`) }
}
