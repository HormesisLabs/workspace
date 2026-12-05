import { isDeepStrictEqual } from 'util'
import TOML from '@iarna/toml'
import { rewriteCodexConfig } from '../codex-config-file'
import { assertPrimaryForGlobalWrite } from '../instance'

/**
 * 577: the one key Codex keeps per trusted folder, in the form Codex itself writes when you accept its prompt
 * (`[projects."<path>"]` / `trust_level = "trusted"`, measured on 0.166.0). The file is hand-written, so its bytes are
 * spliced and never re-stringified (see codex-config.ts), and every edit is proved by parsing: the result must equal the
 * old document plus or minus that one key, or nothing is written. A broken config.toml stops every Codex in every pane.
 */

export type CodexMarkOutcome = 'added' | 'present' | 'declined' | 'busy' | 'unreadable'

type Doc = Record<string, unknown>
type Projects = Record<string, Record<string, unknown>>

const TRUSTED_LINE = 'trust_level = "trusted"'
const headerOf = (folder: string): string => `[projects.${JSON.stringify(folder)}]`
const projectsOf = (doc: Doc): Projects | undefined => doc.projects as Projects | undefined

/** Every folder's `trust_level` in this file. Text that does not parse has none: Codex stops on it too. Pure. */
export function codexTrustLevels(raw: string): Record<string, unknown> {
  try {
    const levels: Record<string, unknown> = {}
    for (const [folder, entry] of Object.entries(projectsOf(TOML.parse(raw) as Doc) ?? {})) levels[folder] = entry?.trust_level
    return levels
  } catch { return {} }
}

/** `out` parses to `doc` plus exactly this folder's key: nothing else moved. */
function onlyAdded(doc: Doc, out: string, folder: string, entryExisted: boolean): boolean {
  try {
    const after = TOML.parse(out) as Doc
    const projects = projectsOf(after)
    if (projects?.[folder]?.trust_level !== 'trusted') return false
    delete projects[folder].trust_level
    if (!entryExisted) delete projects[folder]
    if (doc.projects === undefined) delete after.projects
    return isDeepStrictEqual(after, doc)
  } catch { return false }
}

/** The text with this folder trusted, or why not. A level already set, `untrusted` included, is the human's and stays. Pure. */
export function addCodexTrust(raw: string, folder: string): { out: string | null; outcome: CodexMarkOutcome } {
  let doc: Doc
  try { doc = TOML.parse(raw) as Doc } catch { return { out: null, outcome: 'unreadable' } }
  const entry = projectsOf(doc)?.[folder]
  if (entry?.trust_level !== undefined) return { out: null, outcome: entry.trust_level === 'trusted' ? 'present' : 'declined' }
  const header = headerOf(folder)
  let out: string
  if (entry) {
    const lines = raw.split('\n')
    const at = lines.findIndex((l) => l.trim() === header)
    if (at < 0) return { out: null, outcome: 'unreadable' } // an inline or dotted form: not ours to rewrite
    lines.splice(at + 1, 0, TRUSTED_LINE)
    out = lines.join('\n')
  } else {
    const body = raw.trimEnd()
    out = `${body ? `${body}\n\n` : ''}${header}\n${TRUSTED_LINE}\n`
  }
  return onlyAdded(doc, out, folder, !!entry) ? { out, outcome: 'added' } : { out: null, outcome: 'unreadable' }
}

/** The text without this folder's `trusted` line, and without its table when that leaves it empty; null: nothing to take back. Pure. */
export function removeCodexTrust(raw: string, folder: string): string | null {
  const lines = raw.split('\n')
  const at = lines.findIndex((l) => l.trim() === headerOf(folder))
  if (at < 0) return null
  let end = at + 1
  while (end < lines.length && !/^[ \t]*\[/.test(lines[end])) end++
  const key = lines.slice(at + 1, end).findIndex((l) => l.trim() === TRUSTED_LINE)
  if (key < 0) return null
  lines.splice(at + 1 + key, 1)
  end--
  if (!lines.slice(at + 1, end).some((l) => l.trim())) lines.splice(at, end - at)
  const out = lines.join('\n')
  try { TOML.parse(out) } catch { return null }
  return out
}

/** Mark one folder trusted for Codex. `afterRead` is the test's way in between the read and the write. */
export function markCodexFolderTrusted(file: string, folder: string, afterRead?: () => void): CodexMarkOutcome {
  assertPrimaryForGlobalWrite('Mark a folder as trusted for Codex', process.env, 'codex')
  return rewriteCodexConfig(file, (raw) => addCodexTrust(raw, folder), afterRead)
}

/** Take back keys this module wrote. A level changed since is no longer what we wrote, and stays. */
export function unmarkCodexFolderTrusted(file: string, folders: string[]): CodexMarkOutcome {
  assertPrimaryForGlobalWrite('Remove the folder trust Workspace added for Codex')
  return rewriteCodexConfig(file, (raw) => {
    const out = folders.reduce<string | null>((text, folder) => removeCodexTrust(text ?? raw, folder) ?? text, null)
    return { out, outcome: 'present' as const }
  })
}
