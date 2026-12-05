import { invalidateConversationPathCache } from '../conversation-path-cache'
import { validModel } from '../../../shared/agent-model'
import { accessSync, closeSync, constants as fsConstants, fstatSync, linkSync, openSync, readSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync } from 'fs'
import { randomUUID } from 'crypto'
import { cloneFileSync } from '../clone-file'
import { basename, dirname, join, resolve as resolvePath, sep } from 'path'
import { assertPrimaryForGlobalWrite } from '../instance'
import type { AgentPaneState } from '../../../shared/agent-busy'
import type { AccountProfile, AccountSwitchResult } from '../../../shared/accounts'
import { lowQuotaVerdict, type AccountHeadroom } from './account-headroom'
import { SCHEDULED_MOVE_REASONS, clearMoveCooldown, moveCooldownUnreadable, moveCooldownUntil, noteFailedRelease } from './move-cooldown'

/**
 * Move a Claude agent to another account WITH ITS CONTEXT (founder,
 * 2026-09-15). Manual only; automatic spillover is gated on the provider
 * policy answer (S0).
 *
 * Claude Code keeps a conversation under its config directory, so a move is:
 *
 *   1. REFUSE unless the turn has ended: agent idle or awaiting you, nothing
 *      typed since it last spoke (an unsent draft would be lost with the
 *      process), and no in-process subagent still running.
 *   2. Release the pane's PTY and wait for Claude to exit, so every line it
 *      writes on the way out is in the transcript.
 *   3. COPY the conversation into the target account: the session `.jsonl`,
 *      its `<session>/` folder (subagent transcripts). Copies only; the source
 *      is left untouched. A destination copy is replaced only by a NEWER
 *      source (moving back to an account refreshes its stale copy).
 *   4. Relaunch the SAME pane (same tab, same pane id, same graph node) with
 *      `CLAUDE_CONFIG_DIR=<target> claude --resume <id>`.
 *
 * The first turn on the new account has no prompt cache: it re-reads the whole
 * conversation and costs that account's quota. The result says so.
 */

/** 193: nothing to carry over, so no cache cost either. */
export const NEVER_STARTED_NOTICE = 'It had never started a conversation, so it started fresh on the new account; nothing needed carrying over.'
export const CACHE_NOTICE = 'The first reply on the new account re-reads the whole conversation without a prompt cache, so it uses more of that account’s quota.'

export interface LiveSnapshot {
  state: AgentPaneState
  /** Unsent composer text (pty-manager, WS-027 key classification). */
  draft: boolean
  /** 640/720: stopped at its usage limit or a sign-in prompt (it reads `idle`: moving it is the remedy). */
  capacityStop?: { kind: 'usage' | 'model' | 'login' }
}

export type Refusal = { code: 'turn' | 'draft' | 'subagent'; message: string }

/** 720: what a queued move waits on, in the few plain words its chip shows. Pure. */
export const WAIT_WORDS = {
  draft: 'unsent typed text',
  subagent: 'a subagent is running',
  working: 'the agent is working',
  blocked: 'a prompt on screen needs an answer',
  starting: 'the agent is still starting',
  queued: 'waiting for a free agent slot',
  atLimit: 'at its usage limit: moving now',
} as const

export function waitWords(refusal: Refusal, state?: AgentPaneState): string {
  if (refusal.code !== 'turn') return WAIT_WORDS[refusal.code]
  return state === 'working' || state === 'blocked' || state === 'starting' || state === 'queued' ? WAIT_WORDS[state] : refusal.message
}

export const DRAFT_REFUSAL = 'someone typed a message in this pane that has not been sent; moving restarts the agent and discards it'
/** 331 (571 × 578): a pane queued for an agent slot starts by itself; a move now would leave it asleep, without its brief. */
export const QUEUED_REFUSAL = 'the agent is waiting for a free agent slot and has not started yet; it can move once it has started'

/** Why a LIVE pane cannot move right now, or null. Pure. A draft is not a
 *  refusal when the human explicitly chose to discard it; `monitoring` is not
 *  one when the caller (move-when-idle) has told the agent its monitors will
 *  need re-arming after the resume. */
export function switchRefusal(live: LiveSnapshot | null, subagentsRunning: boolean, opts: { discardDraft?: boolean; allowMonitoring?: boolean } = {}): Refusal | null {
  if (!live) return null
  // D30: its turn is over, but moving restarts the agent, and a restart stops
  // its own background work (a Monitor, loop or pending wakeup) — say so
  // rather than wait for a turn end that already happened.
  if (live.state === 'monitoring' && !opts.allowMonitoring) {
    return { code: 'turn', message: 'the agent is at its prompt with its own background work running (a monitor, loop or pending wakeup); moving restarts the agent and stops that work, so stop it first' }
  }
  if (live.state !== 'idle' && live.state !== 'awaiting' && live.state !== 'monitoring') {
    return {
      code: 'turn',
      message: live.state === 'starting'
        ? 'the agent is still starting; try again once it is ready'
        : live.state === 'queued'
          ? QUEUED_REFUSAL
          : live.state === 'blocked'
            ? 'a prompt on its screen needs an answer; answer it, then move it'
          : `the agent is ${live.state}; move it after its turn ends`,
    }
  }
  if (live.draft && !opts.discardDraft) return { code: 'draft', message: DRAFT_REFUSAL }
  if (subagentsRunning) return { code: 'subagent', message: 'a subagent this agent started is still running; move it after the subagent finishes' }
  return null
}

/** Last timestamped JSONL entry, independent of filesystem touch/copy times.
 * Read backwards in chunks, retaining split records (including large messages).
 * Incomplete trailing writes and records without timestamps are ignored. */
export function conversationLastEntryAt(path: string): number | null {
  const fd = openSync(path, 'r')
  try {
    let end = fstatSync(fd).size
    let pending = Buffer.alloc(0)
    while (end > 0) {
      const start = Math.max(0, end - 64 * 1024)
      const buffer = Buffer.alloc(end - start)
      const bytes = readSync(fd, buffer, 0, buffer.length, start)
      const chunk = Buffer.concat([buffer.subarray(0, bytes), pending])
      const boundary = start === 0 ? -1 : chunk.indexOf(10)
      if (start > 0 && boundary === -1) {
        pending = chunk
      } else {
        const lines = chunk.subarray(boundary + 1).toString('utf8').split('\n')
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const entry = JSON.parse(lines[i])
            const at = typeof entry?.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN
            if (Number.isFinite(at)) return at
          } catch { /* partial or non-JSON line */ }
        }
        pending = chunk.subarray(0, boundary)
      }
      end = start
    }
    return null
  } finally {
    closeSync(fd)
  }
}

/** The names a move writes or once wrote beside a conversation file: backups (`<name>.bak-<ms>-<uuid>`, chained before 686),
 *  a temporary file (`<name>.hw-move-<uuid>.tmp`, before 686), and 686 r3's staging (`.hw-move-<uuid>`, its `.jsonl`, the
 *  set-aside `-old` folder). Only a name that ENDS in them is ours: a real file with such a token in its middle is data. */
const BACKUP_SUFFIX = String.raw`\.bak-\d{10,}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`
const ARTIFACT = new RegExp(`(?:${BACKUP_SUFFIX})+$|\\.hw-move-[0-9a-f-]{8,}\\.tmp$|^\\.hw-move-[0-9a-f-]{8,}(?:-old)?(?:\\.jsonl|\\.json)?$`)
/** 686: a name this copy wrote beside a conversation file itself. It is not conversation data, so it is never copied as
 *  such. Before 686 each move copied the previous moves' backups and backed them up again, chaining the suffixes; on the
 *  founder's PM a subagent file reached 253 bytes, and the next move's temporary name (302) failed with ENAMETOOLONG on
 *  every try (release344, 23 Nov). */
export const isWorkspaceCopyArtifact = (name: string): boolean => ARTIFACT.test(name)

const walkFiles = (root: string, rel = ''): string[] => {
  const out: string[] = []
  for (const name of readdirSync(join(root, rel))) {
    if (isWorkspaceCopyArtifact(name)) continue
    const r = rel ? join(rel, name) : name
    const s = lstatSync(join(root, r))
    if (s.isSymbolicLink()) throw new Error('Conversation copy refuses symbolic links')
    if (s.isDirectory()) out.push(...walkFiles(root, r)); else if (s.isFile()) out.push(r)
  }
  return out
}

/** 569: should the source file replace the destination's on a wake adoption? A conversation file by its last timestamped
 *  entry (a tie keeps the pinned copy); any other file by mtime/size. */
function replaces(src: string, dst: string): boolean {
  if (!existsSync(dst)) return true
  const s = statSync(src), d = statSync(dst)
  const sourceAt = src.endsWith('.jsonl') ? conversationLastEntryAt(src) : null
  const targetAt = dst.endsWith('.jsonl') ? conversationLastEntryAt(dst) : null
  if (sourceAt !== null || targetAt !== null) return (sourceAt ?? -Infinity) > (targetAt ?? -Infinity)
  return !(d.mtimeMs > s.mtimeMs || (d.mtimeMs === s.mtimeMs && d.size === s.size))
}

/** 686: a backup name kept within the file system's 255-byte limit (APFS, ext4): the stem is shortened, the suffix kept. */
const backupName = (path: string): string => {
  const suffix = `.bak-${Date.now()}-${randomUUID()}`, room = 255 - Buffer.byteLength(suffix)
  let base = basename(path)
  while (Buffer.byteLength(base) > room) base = base.slice(0, -1)
  return join(dirname(path), base + suffix)
}

/** 720: a size in the words a notice uses. */
export const sizeWords = (bytes: number): string => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`
const sizeOf = (path: string): string | null => { try { return sizeWords(statSync(path).size) } catch { return null } }

/** 720 (founder, 28 Nov: "the conversation couldn't be copied"): a copy error in plain words, the system's own kept after. */
export function copyFailureWords(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const code = /\b(ENOSPC|EDQUOT|ENAMETOOLONG|EACCES|EPERM|EXDEV|EEXIST|EROFS|ETIMEDOUT)\b|(No space left|File name too long|Permission denied)/.exec(message)?.[0]
  const plain: Record<string, string> = {
    ENOSPC: 'the disk is full', 'No space left': 'the disk is full', EDQUOT: 'the disk quota is used up',
    ENAMETOOLONG: 'a file name is too long', 'File name too long': 'a file name is too long',
    EACCES: 'a file or folder may not be read or written', EPERM: 'a file or folder may not be read or written', 'Permission denied': 'a file or folder may not be read or written',
    EXDEV: 'the two account folders are on different disks', EEXIST: 'a file appeared at the destination meanwhile', EROFS: 'the destination disk is read-only', ETIMEDOUT: 'the copy took too long',
  }
  return code ? `${plain[code]}: ${message}` : message
}

/** Names in `targetDir` that belong to this conversation: its transcript, its folder, and anything named after them
 *  (backups, an archived `.jsonl.gz` and its metadata, a partial copy an earlier move left). */
const conversationEntries = (targetDir: string, sessionId: string): string[] =>
  existsSync(targetDir) ? readdirSync(targetDir).filter((n) => n === sessionId || n.startsWith(`${sessionId}.`)) : []

/** 686 r6: every name for this conversation in ANY project folder of an account, read only (`readdir`). Asked before the
 *  conversation is looked up, because the lookup restores an archived copy it finds (the agent's r5 #3), and asked when the pane
 *  has no transcript yet (a partial copy is still there). Null when there is none; else the refusal, in words. */
export function accountConversationProblem(configDir: string, sessionId: string, account = 'the target account'): string | null {
  const projects = join(configDir, 'projects')
  let folders: string[]
  try { folders = existsSync(projects) ? readdirSync(projects) : [] } catch (err) { return err instanceof Error ? err.message : String(err) }
  for (const folder of folders) {
    let there: string[]
    try { there = conversationEntries(join(projects, folder), sessionId) } catch { continue } // a file, not a folder
    if (!there.length) continue
    const dir = join(projects, folder)
    const size = sizeOf(join(dir, `${sessionId}.jsonl`))
    if (there.includes(`${sessionId}.jsonl`) || there.some((n) => n.startsWith(`${sessionId}.jsonl.gz`))) return `${account} already has this conversation${size ? ` (a ${size} copy)` : ''} (${dir}); a move only copies into an empty destination: move ${join(dir, sessionId)}* aside to retry`
    return `${account === 'the target account' ? '' : `on ${account}, `}an earlier move left files in ${dir} (${there.slice(0, 3).join(', ')}${there.length > 3 ? ` +${there.length - 3}` : ''}); move them aside to retry`
  }
  return null
}

/** 686 r5 (the PM's final rule after the agent's r4 review): may this conversation be moved to the target account, and can it be?
 *  - A move copies ONLY into an empty destination: no file or folder named for this conversation in the target's project
 *    folder. Workspace never deletes anything there, so a partial copy an earlier move left makes the destination
 *    non-empty, and the move says so plainly.
 *  - The conversation must come from the pane's own account: a copy the lookup found on the target account is refused.
 *  - Every source file must be readable and every source folder searchable; the target's nearest existing folder must be a
 *    writable, searchable folder. The source is only read.
 *  Asked before the release and again right before the copy. Null when it may go; else why not, in words. */
export function conversationMoveProblem(transcript: string, sessionId: string, targetConfigDir: string, targetFolder = basename(dirname(transcript))): string | null {
  const targetDir = join(targetConfigDir, 'projects', targetFolder)
  try {
    if (resolvePath(transcript).startsWith(resolvePath(targetConfigDir) + sep)) return `the conversation found is already on the target account (${transcript}); it has its own history there`
    const srcFolder = join(dirname(transcript), sessionId)
    if (lstatSync(transcript).isSymbolicLink()) return 'the conversation is a symbolic link'
    accessSync(transcript, fsConstants.R_OK)
    if (existsSync(srcFolder)) {
      const walk = (d: string) => { accessSync(d, fsConstants.R_OK | fsConstants.X_OK); for (const n of readdirSync(d)) { if (isWorkspaceCopyArtifact(n)) continue; const c = join(d, n), s = lstatSync(c); if (s.isSymbolicLink()) throw new Error('Conversation copy refuses symbolic links'); if (s.isDirectory()) walk(c); else accessSync(c, fsConstants.R_OK) } }
      walk(srcFolder)
    }
    let dir = targetDir
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir)
    if (!lstatSync(dir).isDirectory()) return `${dir} is not a folder`
    // 720: a clone cannot cross disks, and finding that out after the release would restart the agent for nothing.
    if (process.platform === 'darwin' && statSync(dir).dev !== statSync(transcript).dev) return 'the two account folders are on different disks, so the conversation cannot be copied'
    accessSync(dir, fsConstants.W_OK | fsConstants.X_OK)
    return accountConversationProblem(targetConfigDir, sessionId)
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Copy one conversation from the config dir holding `transcript` into `targetConfigDir`. `transcript` is
 * `<cfg>/projects/<folder>/<id>.jsonl`; the same folder name is used on the target so `--resume` from the pane's cwd finds
 * it. Wake recovery may supply the already-verified destination cwd folder. Returns the files written.
 *
 * `move` (686 r5): into an EMPTY destination only (`conversationMoveProblem`), from ONE listing of the source taken now (a
 * move takes it after the release; a file the source gains later stays there, the source is never touched). The
 * conversation's folder is created (never an existing one) and filled first, every file cloned to a private name and linked
 * into place (686 r6: nothing at the destination is ever written over); the transcript goes LAST, the same way: its link is
 * the commit point and never replaces a transcript that appeared meanwhile.
 * Workspace never deletes anything at the destination: a failure before the commit leaves the partial copy, which makes the
 * destination non-empty (the next move says so). Only the private name is unlinked; after the commit that can fail and the
 * move still stands.
 *
 * `adopt` (569, wake adoption into the pinned account): file by file the newer copy wins (a tie keeps the pinned copy), each
 * replaced file keeps one backup beside it, and every write is a private copy renamed into place.
 */
export function copyConversation(transcript: string, sessionId: string, targetConfigDir: string, targetFolder = basename(dirname(transcript)), mode: 'move' | 'adopt' = 'move'): { copied: string[]; target: string } {
  const targetDir = join(targetConfigDir, 'projects', targetFolder)
  const target = join(targetDir, `${sessionId}.jsonl`)
  if (transcript === target) return { copied: [], target }
  const srcFolder = join(dirname(transcript), sessionId), dstFolder = join(targetDir, sessionId)
  const copied: string[] = []
  const times = (from: string, to: string) => { const s = statSync(from); utimesSync(to, s.atime, s.mtime) }
  // Invalidate before copying, including partial-copy failures.
  invalidateConversationPathCache(sessionId)
  if (mode === 'adopt') {
    const files = existsSync(srcFolder) ? walkFiles(srcFolder) : []
    const one = (src: string, dst: string) => {
      if (!replaces(src, dst)) return
      mkdirSync(dirname(dst), { recursive: true })
      const tmp = join(dirname(dst), `.hw-move-${randomUUID()}.tmp`)
      try {
        cloneFileSync(src, tmp); times(src, tmp)
        if (existsSync(dst)) cloneFileSync(dst, backupName(dst))
        renameSync(tmp, dst)
      } finally { if (existsSync(tmp)) unlinkSync(tmp) }
      copied.push(dst)
    }
    for (const r of files) one(join(srcFolder, r), join(dstFolder, r))
    one(transcript, target)
    return { copied, target }
  }
  const problem = conversationMoveProblem(transcript, sessionId, targetConfigDir, targetFolder)
  if (problem) throw new Error(problem)
  mkdirSync(targetDir, { recursive: true })
  const files = existsSync(srcFolder) ? walkFiles(srcFolder) : []
  // 686 r6: every name at the destination is created exclusively: folders by a plain mkdir, files by a link from a private
  // clone. A name that appeared since the check (EEXIST) stops the move and nothing is overwritten (the agent's r5 #1: `cp -c`
  // replaced a file another writer made between its existence check and its copy). What was already published stays.
  const install = (src: string, dst: string, privateName: string) => {
    const staged = join(targetDir, privateName)
    try {
      cloneFileSync(src, staged); times(src, staged)
      linkSync(staged, dst)
    } finally {
      try { if (existsSync(staged)) unlinkSync(staged) } catch { /* a private name; never a file of this conversation */ }
    }
  }
  if (files.length) {
    mkdirSync(dstFolder)
    const made = new Set<string>([dstFolder])
    for (const r of files) {
      const dst = join(dstFolder, r)
      const parents: string[] = []
      for (let d = dirname(dst); !made.has(d); d = dirname(d)) parents.unshift(d)
      for (const d of parents) { mkdirSync(d); made.add(d) }
      install(join(srcFolder, r), dst, `.hw-move-${randomUUID()}.tmp`)
      copied.push(dst)
    }
  }
  const staged = join(targetDir, `.hw-move-${randomUUID()}.jsonl`)
  try {
    cloneFileSync(transcript, staged); times(transcript, staged)
    // Right before the commit: nothing of this conversation but what this move wrote (the agent's r4 #3).
    const ours = files.length ? [sessionId] : []
    const stranger = conversationEntries(targetDir, sessionId).filter((n) => !ours.includes(n))
    if (stranger.length) throw new Error(`${stranger.join(', ')} appeared in ${targetDir} while the conversation was being copied`)
    linkSync(staged, target)
  } catch (err) {
    try { if (existsSync(staged)) unlinkSync(staged) } catch { /* a private name; the error below is the copy's */ }
    throw err
  }
  // Committed. The private name is only a second link to it; a failure to remove it changes nothing (the agent's r4 #4).
  try { unlinkSync(staged) } catch { /* harmless: never a file of this conversation */ }
  copied.push(target)
  return { copied, target }
}

/** Why an agent must not be moved onto `profile`: its folder is gone, or it is
 *  not signed in (it would resume on Claude's first-run screen). Pure. */
export function moveTargetProblem(
  profile: AccountProfile,
  spawnTarget: (id: string) => { ok: true } | { ok: false; error: string },
  signInProblem: (profile: AccountProfile) => string | null,
): string | null {
  const t = spawnTarget(profile.id)
  return t.ok ? signInProblem(profile) : t.error
}

export interface SwitchPane {
  tabId: string
  paneId: string
  sessionId: string
  cwd: string
  claudeSessionId?: string
  accountProfileId: string
  /** No running agent: archived, failed, absent, or a suspended shell. */
  dormant: boolean
  /** A bare shell with a deferred resume; rebind it without firing that resume. */
  suspended?: boolean
  /** 686b r5: the tab store's archive flag on the leaf, set only when the pane was archived. `dormant` is also true
   *  for a pane whose PTY is gone, which every release causes, so it cannot tell an archive the person made. */
  archived?: boolean
}

export interface SwitchDeps {
  /** 720: read, if nothing has yet, whether a `blocked` agent is stopped at its limit (`limit-stop-refresh.ts`). */
  refreshStop?(pane: SwitchPane): Promise<void>
  findPane(ref: { paneId?: string; sessionId?: string }): SwitchPane | null
  resolveAccount(ref: string): AccountProfile | null
  getAccount(id: string): AccountProfile | null
  claudeDirFor(profile: AccountProfile): string
  /** Null when an agent can run on `profile` now; else why not (e.g. its folder is gone). */
  targetProblem(profile: AccountProfile): string | null
  /** Just before relaunching on `profile`: carry folder trust (no dialog on resume). */
  prepareTarget(profile: AccountProfile): void
  /** 578: the target folder gets Workspace's whole hook set. Null: it has it, or nothing more can be done; else why the move must stop. */
  ensureHooks(profile: AccountProfile): Promise<string | null>
  /** 686 r2: checked right before the release: why this move must not restart the agent now (an automatic move of a pane
   *  kept alive), or null. */
  releaseRefusal?(paneId: string): string | null
  live(sessionId: string): LiveSnapshot | null
  subagentsRunning(claudeSessionId: string, cwd: string): Promise<boolean>
  resolveTranscript(claudeSessionId: string, cwd: string): Promise<string | null>
  /** How much of the target's week is left (account-facts); null/absent = unknown, no gate. */
  headroom?(profileId: string): AccountHeadroom | null
  /** Two directories signed in as the same Claude account (account-groups): a move between them is pointless. */
  sameAccount?(a: string, b: string): boolean
  /** The conversation id the pane's LIVE claude process has open (lsof), when the recorded one is stale
   *  after a resume that started a fresh conversation. Called before the release. */
  liveClaudeSessionId?(pane: SwitchPane): Promise<string | null>
  /** Is this conversation written under ANY account's projects root? False means
   *  the pane never started one: its id was pre-assigned at spawn (193). */
  conversationOnDisk?(claudeSessionId: string): boolean
  /** Has the agent in this PTY taken a turn of its own (hooks)? Any turn writes
   *  a transcript, so a live pane that took one is not "never started" even if
   *  its recorded id is stale (158). Absent = assume it has. */
  agentTurnSeen?(sessionId: string): boolean
  /** Persist a corrected conversation id on the pane record. */
  recordClaudeSessionId?(pane: SwitchPane, claudeSessionId: string): void
  /** 644 r2: hold the messages waiting for this PTY across its replacement (the inbox's replacement hold, with an account
   *  move's words) and say how many there are. Null: one is being handed to the agent right now. `restore` gives them to
   *  the session the pane has afterwards; when that terminal is gone the inbox keeps them (never dropped). Absent: no inbox. */
  holdInbox?(sessionId: string): { count: number; restore(target: string): void } | null
  /** Release the PTY without an exit broadcast and wait for the process to go. */
  releaseAndWait(sessionId: string): Promise<void>
  /** Pin the leaf to `profileId`; relaunch it unless dormant. Returns the new PTY id. */
  relaunch(pane: SwitchPane, profileId: string, model?: string): { ok: true; sessionId?: string } | { ok: false; error: string; busy?: true }
  remapGraph(paneId: string, sessionId: string): void
  journal(paneId: string, text: string): void
  log(message: string): void
}

export type SwitchResult = AccountSwitchResult

/** Serialises moves per pane: a double click must not release a PTY twice. */
const inFlight = new Set<string>()

/**
 * `discardDraft` is the HUMAN's explicit "Move anyway (the draft is discarded)"
 * from the pane menu. The agent/API path never sets it: an agent must not be
 * able to throw away what a human typed.
 */
export async function switchAccount(input: { paneId?: string; sessionId?: string; account?: unknown; model?: unknown; discardDraft?: boolean; allowMonitoring?: boolean; confirmLowQuota?: number; callerHoldsInbox?: boolean; reason?: string; stillWanted?: () => string | null }, deps: SwitchDeps): Promise<SwitchResult> {
  // Moving a conversation copies transcripts between shared Claude config dirs (F4-r2).
  // 686b r3 (the agent's r2 #3): a secondary instance may not move anything; that is a refusal before any release, not a failure.
  try { assertPrimaryForGlobalWrite('Move a conversation to another account') } catch (err) {
    return { ok: false, code: 'refused', error: `not moved: ${err instanceof Error ? err.message : String(err)}` }
  }
  if (input.model !== undefined && !validModel(input.model)) return { ok: false, code: 'refused', error: 'model: expected a CLI model name' }
  const model = input.model as string | undefined
  if (!model && (typeof input.account !== 'string' || !input.account.trim())) return { ok: false, code: 'refused', error: '`account` (id or label) is required' }
  const pane = deps.findPane({ paneId: input.paneId, sessionId: input.sessionId })
  if (!pane) return { ok: false, code: 'refused', error: 'pane not found (pass paneId or sessionId of a Claude pane)' }
  const target = typeof input.account === 'string' && input.account.trim() ? deps.resolveAccount(input.account) : deps.getAccount(pane.accountProfileId)
  if (!target) return { ok: false, code: 'refused', error: `unknown account "${input.account}" (see workspace.accounts.list)` }
  if (!model && target.id === pane.accountProfileId) return { ok: false, code: 'refused', error: `this agent already runs on "${target.label}"` }
  // 685: a move to another folder of the same account changes nothing while this folder's sign-in works, with or
  // without a model change (review r1: a model change used to skip this). Only a model change in place keeps the folder.
  const siblingMove = target.id !== pane.accountProfileId && deps.sameAccount?.(pane.accountProfileId, target.id)
  if (siblingMove) return { ok: false, code: 'refused', error: `not moved: "${target.label}" is the same Claude account this agent already runs on (two directories, one sign-in); nothing would change` }
  const from = deps.getAccount(pane.accountProfileId)
  if (!from) return { ok: false, code: 'refused', error: `this agent's current account (${pane.accountProfileId}) no longer exists` }
  if (!pane.claudeSessionId) return { ok: false, code: 'refused', error: 'this pane has no identified Claude conversation to move' }
  if (inFlight.has(pane.paneId)) return { ok: false, code: 'in-progress', error: 'a move for this pane is already in progress' }
  // 686b r2: a scheduled move never releases a pane whose last move failed after its release, until the wait ends. Asked
  // here, next to the in-flight guard, so no other scheduler can release it between a failure and its record.
  const scheduled = typeof input.reason === 'string' && SCHEDULED_MOVE_REASONS.has(input.reason)
  const resting = scheduled ? moveCooldownUntil(pane.paneId, Date.now()) : null
  if (resting !== null) {
    const at = `${new Date(resting).toISOString().slice(11, 16)}Z`
    // 686b r4 (the agent's r3 #1): the saved waits could not be read; nothing scheduled runs until they can.
    const why = moveCooldownUnreadable() ? 'the saved move waits could not be read yet' : 'its last move failed after it was stopped'
    return { ok: false, code: 'cooldown', retryAfter: resting, error: `not moved: ${why}; a scheduled move tries again after ${at}` }
  }
  const problem = deps.targetProblem(target)
  if (problem) return { ok: false, code: 'refused', error: `not moved: ${problem}` }
  // Never onto an account that is nearly out of its week without the human's explicit OK (158 incident).
  // 606: an asleep agent is only rebound and uses nothing while asleep: it always moves (a pane queued
  // for an agent slot is not dormant here, it starts by itself, so it stays gated).
  const gate = target.id === pane.accountProfileId || pane.dormant ? { ok: true as const } : lowQuotaVerdict(deps.headroom?.(target.id), target.label, input.confirmLowQuota)
  if (!gate.ok) return { ok: false, code: 'refused', error: `not moved: ${gate.error}`, lowQuota: { percentLeft: gate.percentLeft, resetsAt: gate.resetsAt } }

  inFlight.add(pane.paneId)
  // 686b r2 (the agent's #3): whether the agent was really released decides what a failure is. An asleep pane is never
  // released, so its failures are `failed`, never `released`; a failure after a real release starts the pane's wait.
  let releasedPhase = false
  let relaunchedSomewhere = false
  const failedAfter = (r: SwitchResult & { ok: false }): SwitchResult => {
    if (!releasedPhase) return { ...r, code: r.code === 'released' ? 'failed' : r.code }
    return { ...r, code: 'released', retryAfter: noteFailedRelease(pane.paneId, Date.now()) }
  }
  /** 686b r3 (the agent's #3): bring a released agent back where it was, unless a successor is already installed on the leaf
   *  (a relaunch that threw after its spawn): then that one is the pane's only session and no second one starts. */
  const rollback = (): { sessionId?: string; error?: string } => {
    // 686b r4 (the agent's r3 #4): an adopted successor gets the graph's session remap, as a relaunch's own does.
    const adopt = (sessionId: string) => {
      relaunchedSomewhere = true
      try { deps.remapGraph(pane.paneId, sessionId) } catch { /* the pane runs; its graph line catches up */ }
      return { sessionId }
    }
    const current = () => deps.findPane({ paneId: pane.paneId })
    const installed = () => { const now = current()?.sessionId; return now && now !== pane.sessionId ? now : null }
    // 686b r4 (the agent's r3 #3): the pane as it is NOW decides. One the person archived while it was released stays asleep.
    // r5 (the agent's r4 blocker): only the archive flag says so; a released pane has no PTY, and that is what we restore.
    const now = current()
    if (!now || (now.archived === true && pane.archived !== true)) return {}
    const already = installed()
    if (already) return adopt(already)
    if (pane.dormant) return {}
    let back: ReturnType<SwitchDeps['relaunch']>
    try { back = deps.relaunch(pane, from.id) } catch (err) {
      const after = installed()
      if (after) return adopt(after)
      return { error: err instanceof Error ? err.message : String(err) }
    }
    if (!back.ok) return { error: back.error }
    relaunchedSomewhere = true
    if (back.sessionId) { try { deps.remapGraph(pane.paneId, back.sessionId) } catch { /* the pane runs; its graph line catches up */ } }
    return { sessionId: back.sessionId }
  }
  // 644 r2 (soak N on release338; the founder's 334 log 17 Nov 06:24:49): the release dropped every message waiting for the
  // agent (pty-manager release → draftInbox.dropPane). They are held from just before the release and carried into the
  // relaunched session; any other outcome gives them back to the pane's current session, where the inbox keeps them.
  let held: { count: number; restore(target: string): void } | null = null
  let carried = false
  const carry = (sessionId: string | undefined): void => {
    if (!held || carried || !sessionId) return
    carried = true
    held.restore(sessionId)
  }
  const done = (r: SwitchResult, successor?: string): SwitchResult => {
    carry(successor ?? deps.findPane({ paneId: pane.paneId })?.sessionId ?? pane.sessionId)
    if (!held || held.count === 0) return r
    return r.ok ? { ...r, heldMessages: held.count } : { ...r, error: `${r.error}; its ${held.count} waiting message(s) are kept for it`, heldMessages: held.count }
  }
  try {
    // 720: an agent that just stopped at its limit still reads `blocked` until something has read its transcript.
    if (!pane.dormant) await deps.refreshStop?.(pane)
    const live = pane.dormant ? null : deps.live(pane.sessionId)
    if (!pane.dormant && !live) return { ok: false, code: 'refused', error: 'the pane has no live agent session; restart it first' }
    const opts = { discardDraft: input.discardDraft === true, allowMonitoring: input.allowMonitoring === true }
    const flag = (r: Refusal) => ({ code: r.code, ...(r.code === 'draft' ? { draft: true } : r.code === 'turn' ? { busy: true } : {}) })
    const refusal = switchRefusal(live, !pane.dormant && (await deps.subagentsRunning(pane.claudeSessionId, pane.cwd)), opts)
    if (refusal) return { ok: false, error: `not moved: ${refusal.message}`, ...flag(refusal) }

    // Find the conversation BEFORE anything is released: a move that cannot copy must not restart the agent
    // (158 incident: six agents were released, failed "transcript not found", and relaunched for nothing).
    // The recorded id can be stale after a resume that started a fresh conversation (the pane record still
    // names the id it was launched with); the live process knows the real one.
    // 686 r6: the destination is looked at first, read only. The lookup below restores an archived copy it finds, so on
    // the target account it would change the destination before refusing (the agent's r5 #3). A model change on the same
    // account copies nothing.
    const crossAccount = target.id !== pane.accountProfileId
    const destination = (id: string) => crossAccount ? accountConversationProblem(deps.claudeDirFor(target), id, `"${target.label}"`) : null
    const early = destination(pane.claudeSessionId)
    if (early) return { ok: false, code: 'refused', error: `not moved: ${early}; the agent stays on "${from.label}" and was not restarted` }
    let claudeSessionId = pane.claudeSessionId
    let transcript = await deps.resolveTranscript(claudeSessionId, pane.cwd)
    if (!transcript && !pane.dormant && deps.liveClaudeSessionId) {
      const liveId = await deps.liveClaudeSessionId(pane).catch(() => null)
      const liveProblem = liveId && liveId !== claudeSessionId ? destination(liveId) : null
      if (liveProblem) return { ok: false, code: 'refused', error: `not moved: ${liveProblem}; the agent stays on "${from.label}" and was not restarted` }
      if (liveId && liveId !== claudeSessionId) {
        const t = await deps.resolveTranscript(liveId, pane.cwd)
        if (t) {
          transcript = t
          claudeSessionId = liveId
          deps.recordClaudeSessionId?.(pane, liveId)
          deps.log(`pane ${pane.paneId}: recorded conversation ${pane.claudeSessionId.slice(0, 8)} is stale; the live process is on ${liveId.slice(0, 8)} (record updated)`)
          pane.claudeSessionId = liveId
        }
      }
    }
    // 193: an id pre-assigned at spawn that nothing ever wrote is not a lost
    // conversation: the pane never started one. There is nothing to carry, so
    // it starts fresh on the new account (relaunch falls back to a fresh start
    // for an id that exists nowhere). Not a failure.
    const neverStarted = !transcript && deps.conversationOnDisk !== undefined
      && !deps.conversationOnDisk(pane.claudeSessionId) && !deps.conversationOnDisk(claudeSessionId)
      && (pane.dormant || deps.agentTurnSeen?.(pane.sessionId) === false)
    if (!transcript && !neverStarted) return { ok: false, code: 'refused', error: `not moved: its conversation (${claudeSessionId.slice(0, 8)}…) could not be found on disk; the agent stays on "${from.label}" and was not restarted` }

    if (model && !transcript) return { ok: false, code: 'refused', error: 'Model unchanged: the existing conversation could not be resolved; refusing a fresh conversation' }

    // 578: Claude reads its hooks when it starts. A folder that cannot be given them stops the move here, with the agent
    // still running where it was; the checks below then cover anything that changed during the repair.
    if (target.id !== pane.accountProfileId) {
      const hooksProblem = await deps.ensureHooks(target)
      if (hooksProblem) return { ok: false, code: 'refused', error: `not moved: ${hooksProblem}; the agent stays on "${from.label}" and was not restarted` }
    }

    // 686 r5: a move to another account is asked while the agent still runs. A destination holding anything of this
    // conversation, a copy the lookup found on the target account itself (the agent's r4 #2), an unreadable source file or a
    // target folder that cannot be written or searched refuses the move before the release, and nothing restarts. Nothing
    // is written yet. (A model change on the same account copies nothing.)
    // 686 r6: with no transcript yet (an id pre-assigned at spawn), the destination must still be empty.
    const problem = transcript && crossAccount ? conversationMoveProblem(transcript, claudeSessionId, deps.claudeDirFor(target)) : destination(claudeSessionId)
    if (problem) return { ok: false, code: 'refused', error: `not moved: ${problem}; the agent stays on "${from.label}" and was not restarted` }

    // 685 (review r1): the hook repair above awaited; folders can sign in or run out meanwhile. Right before the release:
    // a sibling move still needs this folder's sign-in to have run out, and the target must still take work.
    const lateProblem = (): string | null => {
      if (target.id !== pane.accountProfileId) {
        if (deps.sameAccount?.(pane.accountProfileId, target.id)) return `"${from.label}" works again and "${target.label}" is the same account; nothing would change`
        const late = deps.targetProblem(target)
        if (late) return late
      }
      // 685 r3 (review r2 item 1): the caller's own condition (the sign-in notice's recovery: the source still expired,
      // the destination still a working folder of the SAME account), which the generic checks above cannot know.
      try { return input.stillWanted?.() ?? null } catch (err) { return err instanceof Error ? err.message : String(err) }
    }
    const before = lateProblem()
    if (before) return { ok: false, code: 'refused', error: `not moved: ${before}; the agent stays on "${from.label}" and was not restarted` }
    // Waking/suspending during the transcript read changes what we may release.
    const current = deps.findPane({ paneId: pane.paneId })
    if (!current || current.sessionId !== pane.sessionId || current.dormant !== pane.dormant || current.suspended !== pane.suspended || current.accountProfileId !== pane.accountProfileId || current.claudeSessionId !== claudeSessionId) {
      return { ok: false, busy: true, code: 'pane-changed', error: 'not moved: the pane changed while preparing the move; try at its next idle boundary' }
    }
    // Re-check right before the point of no return: the human may have typed
    // during the subagent read.
    if (!pane.dormant) {
      const again = switchRefusal(deps.live(pane.sessionId), false, opts)
      if (again) return { ok: false, error: `not moved: ${again.message}`, ...flag(again) }
      // 686 r2 (the agent's r1 #4): a keep-alive set while the move prepared holds it too (an automatic move never restarts it).
      const kept = deps.releaseRefusal?.(pane.paneId)
      if (kept) return { ok: false, code: 'refused', error: kept }
      // A caller that already holds them (the limit notice's recovery) carries them itself.
      if (!input.callerHoldsInbox && deps.holdInbox) {
        held = deps.holdInbox(pane.sessionId)
        if (!held) return { ok: false, busy: true, code: 'delivering', error: 'not moved: a message is being handed to it right now; try at its next idle boundary' }
      }
      try {
        await deps.releaseAndWait(pane.sessionId)
        releasedPhase = true
      } catch (err) {
        // 686b r3 (the agent's #2): a teardown that throws AFTER the hangup (pty-manager marks it `hungUp`) still stopped the
        // agent: bring it back where it was and start the wait. One that threw before stopping it changed nothing.
        if ((err as { hungUp?: unknown } | null)?.hungUp !== true && deps.live(pane.sessionId) !== null) throw err
        releasedPhase = true
        const back = rollback()
        const why = err instanceof Error ? err.message : String(err)
        return done(failedAfter({ ok: false, code: 'released', error: back.error ? `not moved: stopping the agent failed partway (${why}), and restarting it on "${from.label}" failed too (${back.error})` : `not moved: stopping the agent failed partway (${why}); it was brought back on "${from.label}"` }), back.sessionId)
      }
    }

    const released = deps.findPane({ paneId: pane.paneId })
    if (!released || released.claudeSessionId !== claudeSessionId || released.accountProfileId !== pane.accountProfileId) {
      return done(releasedPhase ? failedAfter({ ok: false, busy: true, code: 'released', error: 'not moved: the conversation changed while the agent stopped; retry the move' }) : { ok: false, busy: true, code: 'pane-changed', error: 'not moved: the conversation changed while the move prepared; try at its next idle boundary' })
    }
    // 685 r3 (review r2 item 1): the release awaited too. The same checks once more, at the last point before anything is
    // copied (nothing below awaits until the relaunch). A move no longer wanted copies nothing: the agent starts again
    // where it was, with its waiting messages.
    const after = lateProblem()
    if (after) {
      // 686b × 685: released, then no longer wanted. It goes back where it was through the same rollback as a failed copy
      // (an installed successor or an archive the person made is kept), and as any failure after a real release it starts
      // the pane's wait (an asleep pane was never released: `failed`).
      const back = releasedPhase ? rollback() : {}
      deps.log(`pane ${pane.paneId}: move to ${target.id} stopped after the release: ${after}`)
      return done(failedAfter({ ok: false, code: 'released', error: `not moved: ${after}; nothing was copied and the agent ${pane.dormant ? 'stays' : back.sessionId ? 'started again' : 'could not start again'} on "${from.label}"` }), back.sessionId)
    }
    let copied = 0
    const copyStarted = Date.now()
    try {
      // 686 r5: one listing of the conversation as the stopped agent left it, checked again (the destination may have
      // changed meanwhile), copied into the empty destination with the transcript last.
      if (transcript && crossAccount) copied = copyConversation(transcript, claudeSessionId, deps.claudeDirFor(target)).copied.length
    } catch (err) {
      // Nothing was pinned yet: bring the agent back where it was (686b r3: never a second session; a throw is a failure).
      const back = releasedPhase ? rollback() : {}
      // 720: plain words with the size and the time, and the restart said: it is never silent.
      const size = transcript ? sizeOf(transcript) : null
      const seconds = Math.round((Date.now() - copyStarted) / 1000)
      const why = `${copyFailureWords(err)}${size ? `; the conversation is ${size}` : ''}, after ${seconds} s`
      const stays = pane.dormant || !releasedPhase ? `the agent stays on "${from.label}"` : `the agent stays on "${from.label}" and was restarted there`
      deps.log(`pane ${pane.paneId}: copying conversation ${claudeSessionId} to ${target.id} failed after the release: ${why}${back.error ? `; restart failed: ${back.error}` : ''}`)
      return done(failedAfter({ ok: false, code: 'released', error: back.error ? `not moved: copying the conversation failed (${why}), and restarting it on "${from.label}" failed too (${back.error})` : `not moved: copying the conversation failed (${why}); ${stays}` }), back.sessionId)
    }

    try {
      deps.prepareTarget(target)
    } catch (err) {
      deps.log(`folder trust carry to ${target.id} failed: ${err instanceof Error ? err.message : String(err)}`)
    }
    const relaunched = model ? deps.relaunch(pane, target.id, model) : deps.relaunch(pane, target.id)
    // 331: refused before anything was released (a delivery in flight): the pane stays as it was, retried at its next boundary.
    if (!relaunched.ok && relaunched.busy) return done(failedAfter({ ok: false, busy: true, code: 'delivering', error: `not moved: ${relaunched.error}; the agent stays on "${from.label}"` }))
    if (!relaunched.ok) return done(failedAfter({ ok: false, code: 'released', error: `the conversation was copied but the pane could not restart on "${target.label}": ${relaunched.error}` }))
    relaunchedSomewhere = true
    if (relaunched.sessionId) deps.remapGraph(pane.paneId, relaunched.sessionId)
    const notice = model && target.id === from.id ? `Model changed to ${model}; the same conversation resumes.` : neverStarted ? NEVER_STARTED_NOTICE : CACHE_NOTICE
    const line = `Moved from "${from.label}" to "${target.label}" at ${new Date().toISOString()}. ${notice}`
    deps.journal(pane.paneId, `\r\n\x1b[2m[Workspace] ${line}\x1b[0m\r\n`)
    deps.log(`pane ${pane.paneId} conversation ${claudeSessionId}: ${from.id} → ${target.id} (${copied} files copied)`)
    clearMoveCooldown(pane.paneId)
    return done({ ok: true, paneId: pane.paneId, sessionId: relaunched.sessionId, from: from.label, to: target.label, fromId: from.id, toId: target.id, copied, notice, ...(pane.dormant ? { dormant: true } : {}), ...(neverStarted ? { neverStarted: true } : {}) }, relaunched.sessionId)
  } catch (err) {
    // 686b r2 (the agent's #4): anything that throws becomes a failure by phase; released and not running anywhere: bring it back.
    const why = err instanceof Error ? err.message : String(err)
    // 686b r3 (the agent's #3): a target relaunch that threw after installing its PTY leaves that PTY as the pane's one session.
    const back = releasedPhase && !relaunchedSomewhere ? rollback() : {}
    return done(failedAfter({ ok: false, code: 'released', error: `not moved: ${why}` }), back.sessionId)
  } finally {
    // A throw after the hold: back to the pane's current session (kept there, never dropped).
    if (held && !carried) {
      try { carry(deps.findPane({ paneId: pane.paneId })?.sessionId ?? pane.sessionId) } catch { carry(pane.sessionId) }
    }
    inFlight.delete(pane.paneId)
  }
}
