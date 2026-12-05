import { readFile } from 'fs/promises'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'fs'
import { createHash } from 'crypto'
import { dirname, join, resolve } from 'path'
import { app } from 'electron'
import { fsyncDir } from './durable-fs'
import { exclusiveTemp, holdsWorkspaceKey, ownerOnly } from './settings-atomic-write'

/**
 * G2a A7 (357 pre-release): Workspace's own copy of a user's Claude or Codex config file, taken before Workspace changes
 * it, lives in userData, never beside the file. Before this every installer wrote `<file>.bak` in HOME: it replaced a
 * backup the user kept under that name, and Remove then had to guess which `.bak` was whose. A `.bak` in HOME is now
 * always the user's, and Workspace neither writes nor deletes one.
 *
 * One copy per file, the latest (what the `.bak` was), private (0600: Claude's JSON config carries the Workspace API key).
 * The copy is async where the caller awaited its `.bak` before (577 r2: whatever waits comes before the fresh read).
 */

const FOLDER = 'config-backups'
/** Allow's "before" copies of the user's files (`global-config-consent.ts` takeSnapshot). */
export const SNAPSHOT_FOLDER = 'global-config-snapshot'
/** Remove's safety copies, one folder per Remove (`global-config-removed/<ts>/`). */
export const REMOVED_FOLDER = 'global-config-removed'

/**
 * The name a copy of `file` is kept under: a hash of its whole path, then the path with its separators replaced so a
 * person can find it. G2a r2 (Codex 5): the hash keeps two paths apart that read the same once `/` is `_`
 * (`a_b/profile` and `a/b_profile`). Remove's own copies use it too.
 */
export function backupFileName(file: string): string {
  const path = resolve(file)
  const hash = createHash('sha256').update(path).digest('hex').slice(0, 12)
  return `${hash}_${path.replace(/[\\/:]/g, '_').slice(-150)}`
}

/** Where the copy of `file` is kept. */
export function configBackupPath(file: string): string {
  return join(app.getPath('userData'), FOLDER, backupFileName(file))
}

function prepare(file: string): string {
  privateDir(join(app.getPath('userData'), FOLDER))
  return configBackupPath(file)
}

/**
 * RC F1 (Codex #2, Opus A1): a folder for Workspace's copies, 0700 whether it is made now or an earlier version made it.
 * RC F1 r2 (REVIEW-RC-FIX-F1-CODEX 2): on POSIX it is checked afterwards, and a folder that is not a directory, or that others
 * can still enter, throws: no copy goes into it. Windows: mode bits are advisory, so neither the chmod nor the check applies.
 */
export function privateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform === 'win32') return dir
  chmodSync(dir, 0o700)
  const st = statSync(dir)
  if (!st.isDirectory() || (st.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a private folder (mode ${(st.mode & 0o777).toString(8)}); no copy is kept there`)
  }
  return dir
}

/**
 * RC F1 (Codex #2, Opus A1): `bytes` become the copy at `to` through a fresh file made with O_EXCL at 0600 (`exclusiveTemp`),
 * then renamed over it. No byte is ever in a file anyone else can read, whatever the umask, the source's mode or the mode
 * of a copy already there (never written into). A copy holds what the user's config held, the Workspace key included.
 * A copy file took the source's mode before, so a 0644 config gave a 0644 copy until a chmod after it.
 */
export function writePrivateCopy(to: string, bytes: Buffer): void {
  const tmp = exclusiveTemp(to, bytes, 0o600)
  try {
    renameSync(tmp, to)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
  fsyncDir(dirname(to))
}

/** Copy `from` to `to`, private from the first byte (`writePrivateCopy`). Throws when it can't: the caller sees it. */
export function copyPrivateSync(from: string, to: string): void {
  writePrivateCopy(to, readFileSync(from))
}

/** Copy `file` as it is now into userData before a write changes it. */
export async function backupConfigFile(file: string): Promise<void> {
  const to = prepare(file)
  writePrivateCopy(to, await readFile(file))
}

/** The same, for a caller whose read, merge and write run in one tick (578). */
export function backupConfigFileSync(file: string): void {
  copyPrivateSync(file, prepare(file))
}

/** Keep `bytes` as the copy of `file` (bytes Workspace holds and must not lose: a user's older backup that an earlier
 *  version overwrote, G2a r2 Codex 4). */
export function keepConfigCopy(file: string, bytes: Buffer): string {
  const to = prepare(file)
  writePrivateCopy(to, bytes)
  return to
}

/** A copy an earlier version left readable by others: owner-only when it holds the key, or `always`. Links and folders are skipped. */
function tighten(file: string, always: boolean): void {
  const st = lstatSync(file)
  if (!st.isFile() || (st.mode & 0o077) === 0) return
  if (always || holdsWorkspaceKey(readFileSync(file))) chmodSync(file, ownerOnly(st.mode & 0o777))
}

/** Every entry of `dir`. Throws when it can't be read (RC F1 r2: a folder it can't list is a problem, not an empty one). */
function entries(dir: string): string[] {
  return readdirSync(dir).map((name) => join(dir, name))
}

const why = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * RC F1 (Codex #2): at start, the copies an earlier version kept get what new copies get. Their folders become 0700.
 * Remove's copies and the config backups become 0600: nothing reads their mode. A snapshot copy becomes owner-only when it
 * holds the key. A key-free one keeps its mode, because a snapshot from before RC F1 stores no mode of its own and Remove
 * gives the file back the copy's (`global-config-consent.ts` restoreSnapshot). A keyed file is restored owner-only anyway.
 * Never throws. RC F1 r2 (REVIEW-RC-FIX-F1-CODEX 2): every folder or copy it can't inspect, list or tighten is in the list it
 * returns, which the caller logs; only a folder that is not there is nothing to do.
 */
export function makeKeptCopiesPrivate(): string[] {
  const root = app.getPath('userData')
  const problems: string[] = []
  const each = (dir: string, always: boolean): void => {
    let paths: string[]
    try { paths = entries(dir) } catch (err) { problems.push(`${dir}: ${why(err)}`); return }
    for (const path of paths) {
      try {
        if (lstatSync(path).isDirectory()) {
          if (dir.endsWith(REMOVED_FOLDER)) { privateDir(path); each(path, true) }
          continue
        }
        tighten(path, always)
      } catch (err) {
        problems.push(`${path}: ${why(err)}`)
      }
    }
  }
  for (const [folder, always] of [[SNAPSHOT_FOLDER, false], [REMOVED_FOLDER, true], [FOLDER, true]] as const) {
    const dir = join(root, folder)
    try {
      if (!lstatSync(dir).isDirectory()) { problems.push(`${dir}: not a folder`); continue }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') problems.push(`${dir}: ${why(err)}`)
      continue // not there: nothing kept
    }
    try { privateDir(dir) } catch (err) { problems.push(`${dir}: ${why(err)}`) } // its copies are still tightened
    each(dir, always)
  }
  return problems
}
