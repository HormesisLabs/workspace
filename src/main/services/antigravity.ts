import { lstat, open, readdir, realpath, rm } from 'fs/promises'
import { statSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, dirname, isAbsolute, join, resolve } from 'path'
import type { LastMessage } from './agent-last-message'

// Provisional CLI contract from lane 544 RESEARCH; real-binary gate must verify it.
export const ANTIGRAVITY_INSTALL_HINT = 'Install Antigravity CLI from https://antigravity.google/cli and sign in yourself in a terminal.'
export const antigravityRoot = () => join(homedir(), '.gemini', 'antigravity-cli', 'brain')
/** The folder name mkdtemp(join(tmpdir(), 'hw-agy-')) makes: the prefix and six random characters. */
const AGY_TEMP_DIR = /^hw-agy-[A-Za-z0-9]{6}$/
/** A pane's private agy log folder goes when the pane exits: `dir` is the exact folder pty-manager's mkdtempSync returned.
 *  It is removed only when ALL hold: an absolute path, directly inside the real tmpdir() (realpath of both, so no symlinked
 *  ancestor), named hw-agy-XXXXXX, and a real directory (lstat, never a symlink). Anything else is left alone. Resolves true
 *  when it removed the folder. Kept here, out of pty-manager, which names shared config locations
 *  (global-config-writers.guard: a file that names shared config must not also write to disk). */
export async function removeAntigravityTempDir(dir: string | undefined): Promise<boolean> {
  if (!dir || !isAbsolute(dir) || !AGY_TEMP_DIR.test(basename(dir))) return false
  try {
    const [parent, tmp] = await Promise.all([realpath(dirname(dir)), realpath(tmpdir())])
    if (parent !== tmp) return false
    const st = await lstat(dir)
    if (st.isSymbolicLink() || !st.isDirectory()) return false
    await rm(dir, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function buildAntigravityCommand(opts: { brief?: string; conversationId?: string } = {}): string {
  if (opts.brief !== undefined) throw new Error('Antigravity first briefs must use queueInput, never the shell launch line')
  if (opts.conversationId) {
    if (!UUID.test(opts.conversationId)) throw new Error('Antigravity requires an exact conversation UUID')
    return `agy --conversation ${opts.conversationId}`
  }
  return 'agy'
}
/** 593: what an agy start takes to open trusted in `folder`, for that start only. Measured on 1.5.3: `--settings` keys are
 *  never saved; `trustedWorkspaces` there replaces the saved list for the session, while other saved keys (`model`) stay;
 *  a key counts only for its exact real path. This is typed into a shell: a quote would end the argument, and a control
 *  character (DEL and the C1 range included, which JSON leaves as they are) edits the line as it is typed. Such a name
 *  gets null, so agy asks. */
export function antigravityTrustFlag(folder: string): string | null {
  if (/['\x00-\x1f\x7f-\x9f]/.test(folder)) return null
  return ` --settings '${JSON.stringify({ trustedWorkspaces: [folder] })}'`
}
export function antigravityPromptReady(text: string): boolean {
  const clean = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
  if (/sign in|log in|allow|permission|trust|approve|accept.*\?/i.test(clean)) return false
  return /(?:^|\n)\s*[>❯]\s*$/.test(clean)
}
export function antigravityComposer(screen: { lines: string[]; cursorY: number } | null): string | null {
  if (!screen) return null
  let row = screen.cursorY
  while (row >= Math.max(0, screen.cursorY - 40) && !/^\s*[>❯]/.test(screen.lines[row] ?? '')) row--
  if (row < Math.max(0, screen.cursorY - 40)) return null
  const line = screen.lines[row] ?? ''
  const prompt = line.match(/^\s*[>❯] ?(.*)$/)
  if (!prompt || /^\d+[.)]\s/.test(prompt[1])) return null
  const context = screen.lines.slice(Math.max(0, row - 3), screen.cursorY + 1).join('\n')
  if (/sign in|log in|allow|permission|trust|approve|accept.*\?/i.test(context)) return null
  return [prompt[1], ...screen.lines.slice(row + 1, screen.cursorY + 1)].map(line => line.trimEnd()).join('\n').trimEnd()
}
export function antigravityTranscriptPath(id: string, root = antigravityRoot()): string | null {
  return UUID.test(id) ? join(root, id, '.system_generated', 'logs', 'transcript.jsonl') : null
}
export interface AntigravityConversation { conversationId: string; transcriptPath: string }
/** No recursive walk, credential files, protobufs, or old transcript reads. Refuse symlink escapes. */
export async function discoverAntigravity(opts: { root?: string; cwd: string; since: number; transcriptPath?: string; excludeIds?: Set<string>; logPath?: string }): Promise<AntigravityConversation | null> {
  const root = opts.root ?? antigravityRoot()
  const cwd = await realpath(opts.cwd).catch(() => resolve(opts.cwd))
  let ids: string[], canonicalRoot: string
  try { canonicalRoot = await realpath(root); ids = await readdir(root) } catch { return null }
  let loggedId: string | undefined
  if (opts.logPath) {
    try {
      const st = await lstat(opts.logPath)
      if (!st.isFile() || st.isSymbolicLink() || st.birthtimeMs < opts.since) return null
      const file = await open(opts.logPath, 'r')
      let log: string
      try { const b = Buffer.alloc(1024 * 1024); const r = await file.read(b, 0, b.length, 0); log = b.subarray(0, r.bytesRead).toString('utf8') } finally { await file.close() }
      const ids = [...new Set([...log.matchAll(/\] Created conversation ([0-9a-f-]{36}) \(backend=/g)].map(m => m[1]))]
      const workspace = /Creating CLI server backend: product=antigravity workspaceDirs=\[([^\]\n]+)\]/.exec(log)?.[1]
      if (ids.length !== 1 || !UUID.test(ids[0]) || !workspace || await realpath(workspace).catch(() => resolve(workspace)) !== cwd) return null
      loggedId = ids[0]
    } catch { return null }
  }
  const matches: AntigravityConversation[] = []
  for (const id of ids.slice(0, 4096)) {
    if (opts.excludeIds?.has(id) || (loggedId && id !== loggedId)) continue
    const path = antigravityTranscriptPath(id, root)
    if (!path || (opts.transcriptPath && resolve(opts.transcriptPath) !== resolve(path))) continue
    try {
      const dir = await lstat(join(root, id))
      if (!dir.isDirectory() || dir.birthtimeMs < opts.since) continue
      if (await realpath(path) !== antigravityTranscriptPath(id, canonicalRoot)) continue
      const st = await lstat(path)
      if (!st.isFile() || st.birthtimeMs < opts.since) continue
      const file = await open(path, 'r')
      let text: string
      try { const b = Buffer.alloc(64 * 1024); const r = await file.read(b, 0, b.length, 0); text = b.subarray(0, r.bytesRead).toString('utf8') } finally { await file.close() }
      const rows = text.split('\n').flatMap(line => { try { return [JSON.parse(line)] } catch { return [] } })
      const paths: string[] = rows.flatMap(row => [row.cwd, ...(Array.isArray(row.workspacePaths) ? row.workspacePaths : [])]).filter(p => typeof p === 'string')
      const canonicalPaths = await Promise.all(paths.slice(0, 32).map(p => realpath(p).catch(() => resolve(p))))
      if (!loggedId && !canonicalPaths.includes(cwd)) continue
      matches.push({ conversationId: id, transcriptPath: path })
    } catch { /* missing, replaced, or unreadable is not identity */ }
  }
  return matches.length === 1 ? matches[0] : null
}

const activity = new Map<string, { checked: number; stamp: string; changed: number }>()
/** Growth is activity evidence, not proof that the provider completed a turn. */
export function antigravityGrowing(path: string | undefined, now: number): boolean {
  if (!path) return false
  const prior = activity.get(path)
  if (prior && now - prior.checked < 1000) return now - prior.changed < 2000
  try {
    const st = statSync(path), stamp = `${st.ino}:${st.size}:${st.mtimeMs}`
    const changed = prior && prior.stamp !== stamp ? now : prior?.changed ?? st.mtimeMs
    activity.delete(path)
    activity.set(path, { checked: now, stamp, changed })
    if (activity.size > 512) activity.delete(activity.keys().next().value!)
    return now - changed < 2000
  } catch { activity.delete(path); return false }
}
export function extractAntigravityMessage(rows: any[]): LastMessage {
  let text: string | null = null, timestamp: number | null = null, turnStartedAt: number | null = null
  let prompt = -1, answer = -1
  rows.forEach((row, i) => {
    const at = typeof (row.created_at ?? row.timestamp) === 'string' ? Date.parse(row.created_at ?? row.timestamp) : NaN
    if (row.type === 'USER_INPUT') { prompt = i; turnStartedAt = Number.isFinite(at) ? at : null }
    if (row.type === 'PLANNER_RESPONSE' && typeof row.content === 'string') { answer = i; text = row.content; timestamp = Number.isFinite(at) ? at : null }
  })
  // PLANNER_RESPONSE may be commentary. Quiet/growth can drive the map, never a completion receipt.
  return { text, timestamp, turnStartedAt, fromCurrentTurn: answer < 0 ? null : answer > prompt, turnEnded: prompt > answer ? false : null }
}
