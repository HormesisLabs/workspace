import { lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, statSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'path'
import { app } from 'electron'

/**
 * G2a A5 (357 pre-release): every Claude config folder Workspace installs into besides the user's own (an account
 * profile, created or imported), recorded in userData BEFORE the first write there. Remove reads this list, not the
 * account list: a profile the human forgot keeps its folder, and with it Workspace's MCP entry (the API key), hooks and
 * status line, so it must still be cleaned. A destination Remove cleans is dropped from the list; one it can't reach
 * stays, so pressing Remove again tries it again.
 *
 * `stateKey` names the status line's restore state in userData (the profile id): without it Remove can still take
 * Workspace's status line out, but not chain the user's own back.
 *
 * G2a r2 (Codex 1): a list that is there but can't be read is never read as empty. Remove reports it (the removal stays
 * unfinished), nothing rewrites it, and no new folder is written to while it is unreadable: the file stays as evidence.
 */

export interface ClaudeDestination {
  /** The folder's MCP registry (Claude's JSON config file). */
  mcpJson: string
  /** The folder's `settings.json` (hooks, status line). */
  settings: string
  stateKey?: string
}

interface Ledger { destinations: ClaudeDestination[] }

function ledgerFile(): string {
  return join(app.getPath('userData'), 'claude-config-destinations.json')
}

const same = (a: ClaudeDestination, b: ClaudeDestination): boolean => resolve(a.settings) === resolve(b.settings)

function valid(d: unknown): d is ClaudeDestination {
  const x = d as Partial<ClaudeDestination> | null
  return !!x && typeof x.mcpJson === 'string' && typeof x.settings === 'string' && (x.stateKey === undefined || typeof x.stateKey === 'string')
}

const errText = (err: unknown): string => err instanceof Error ? err.message : String(err)

/** The list. `damaged` says why a list that is there could not be read whole; the entries that could be are still given. */
export function readClaudeDestinations(): { destinations: ClaudeDestination[]; damaged?: string } {
  const file = ledgerFile()
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { destinations: [] } // none yet
    return { destinations: [], damaged: `${file} can't be read: ${errText(err)}` }
  }
  let raw: Partial<Ledger> | null
  try {
    raw = JSON.parse(text) as Partial<Ledger> | null
  } catch (err) {
    return { destinations: [], damaged: `${file} is not valid JSON: ${errText(err)}` }
  }
  if (!raw || !Array.isArray(raw.destinations)) return { destinations: [], damaged: `${file} holds no list of folders` }
  const destinations = raw.destinations.filter(valid)
  const bad = raw.destinations.length - destinations.length
  return bad ? { destinations, damaged: `${file} has ${bad} entr${bad === 1 ? 'y' : 'ies'} that can't be read` } : { destinations }
}

function save(destinations: ClaudeDestination[]): void {
  const file = ledgerFile()
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ destinations }, null, 2), 'utf8')
  renameSync(tmp, file)
}

/** Note a destination before writing there. A known one gains a `stateKey` it lacked; nothing else is rewritten. Throws
 *  when the list can't be read or saved: the caller writes nothing Remove could not find later. */
export function recordClaudeDestination(d: ClaudeDestination): void {
  const { destinations: list, damaged } = readClaudeDestinations()
  if (damaged) throw new Error(`Workspace's list of the Claude folders it set up is damaged (${damaged}); nothing was written to ${dirname(d.settings)}`)
  const known = list.find((x) => same(x, d))
  if (known && (known.stateKey || !d.stateKey)) return
  if (known) known.stateKey = d.stateKey
  else list.push({ mcpJson: d.mcpJson, settings: d.settings, ...(d.stateKey ? { stateKey: d.stateKey } : {}) })
  save(list)
}

/** After Remove: what it cleaned goes from the list; what it could not reach stays for the next Remove. A damaged list is
 *  left as it is. */
export function forgetClaudeDestinations(cleaned: ClaudeDestination[]): void {
  const { destinations: list, damaged } = readClaudeDestinations()
  if (damaged) return
  const left = list.filter((x) => !cleaned.some((c) => same(c, x)))
  if (left.length !== list.length) save(left)
}

let volumesRoot = '/Volumes'

/** Test seam: where disks are mounted (macOS: `/Volumes`). Null puts the real one back. */
export function _setVolumesRootForTests(dir: string | null): void {
  volumesRoot = dir ?? '/Volumes'
}

/** The mount folder of the disk `path` is on, when it is under the disks folder (`/Volumes/<name>`). */
function diskOf(path: string): string | null {
  const rel = relative(volumesRoot, resolve(path))
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return join(volumesRoot, rel.split(sep)[0])
}

/** As many links as macOS follows on one path (MAXSYMLINKS). */
const MAX_LINKS = 32

/** `path`, and where each link on its way says it leads (a link whose target is gone still names it), so a link into a
 *  disk that is not connected is seen as being on that disk. G2a r3 (Codex r2 1). G2a r4 (Codex r3 3): `unresolved` says
 *  why the links could not be followed to the end (too many, or one that can't be read); the path is then never "gone". */
function pathsBehindLinks(path: string, depth = 0): { paths: string[]; unresolved?: string } {
  const full = resolve(path)
  if (depth > MAX_LINKS) return { paths: [full], unresolved: `more than ${MAX_LINKS} links lead to it` }
  const parts = full.split(sep)
  let at = parts[0] || sep
  for (let i = 1; i < parts.length; i++) {
    at = join(at, parts[i])
    let target: string
    try {
      if (!lstatSync(at).isSymbolicLink()) continue
      target = resolve(dirname(at), readlinkSync(at))
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') break // missing from here on: no link further down
      return { paths: [full], unresolved: `${at}: ${errText(err)}` }
    }
    const rest = pathsBehindLinks(join(target, ...parts.slice(i + 1)), depth + 1)
    return { paths: [full, ...rest.paths], ...(rest.unresolved ? { unresolved: rest.unresolved } : {}) }
  }
  return { paths: [full] }
}

/**
 * Can Remove get at a recorded folder or file? G2a r2 (Sonnet 2, Codex 1, PM ruling): only "no such file" means it is
 * gone, and then only when it is not on a disk that is not connected (`/Volumes/<name>` itself missing): a folder the
 * user deleted holds nothing of Workspace. Any other error (no permission, an I/O error) means it can't be reached now.
 * G2a r3 (Codex r2 1): "on a disk" follows links, so an MCP registry linked into a disk that is unplugged is unreachable.
 */
export function pathReach(path: string): { reach: 'present' } | { reach: 'gone' } | { reach: 'unreachable'; why: string } {
  try {
    statSync(path)
    return { reach: 'present' }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') return { reach: 'unreachable', why: errText(err) }
  }
  const behind = pathsBehindLinks(path)
  for (const p of behind.paths) {
    const disk = diskOf(p)
    if (!disk) continue
    try {
      statSync(disk)
    } catch {
      return { reach: 'unreachable', why: `the disk ${disk} is not connected` }
    }
  }
  if (behind.unresolved) return { reach: 'unreachable', why: `the links to it can't be followed to the end (${behind.unresolved})` }
  return { reach: 'gone' }
}

/** A recorded folder's reach (`pathReach`). */
export const destinationReach = pathReach
