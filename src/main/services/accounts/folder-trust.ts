import { appendFileSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, dirname, join, resolve, sep } from 'path'
import { getLogger } from '../logger'
import { assertPrimaryForGlobalWrite, runAsGlobalCleanup } from '../instance'
import { pathReach } from '../claude-destinations'
import { BUSY_RETRIES, BUSY_RETRY_MS, createConfigFile, replaceFile, whenNotBusy, withConfigLock, type MarkOutcome } from './claude-config-file'
import { codexTrustLevels, markCodexFolderTrusted, unmarkCodexFolderTrusted } from './codex-folder-trust'
import { mergeFolderTrust } from './provision'
import { installCarriedTrustGate } from './carried-trust'

/**
 * 545, widened by 577. Claude: every folder Workspace starts a Claude agent in is marked trusted in that pane's account
 * before the agent starts, wherever the cwd came from (founder, 5 Nov 2026: "I want to never have to press yes I trust
 * this folder manually for claude"). The only exceptions are the home folder and what is above it, where Workspace does
 * not start Claude at all (`claudeStartFolder`). Measured on Claude 2.1.318: the key is looked up on the real path, a
 * cwd's own key is enough in a plain folder, a subfolder of a repository and a worktree, and `false` is not a human's
 * no: "No" and Esc exit and write nothing, while Claude itself saves `false` for a folder it ran in without a dialog.
 *
 * Codex: `trusted` runs the folder's own settings (`codex-folder-trust.ts`, `accounts/CLAUDE.md`), so the key is the exact
 * start folder only. 697b (founder, card 5a5f45e6: "an agent started by workspace always trusts the damned folder"): any
 * registered project, an agent's registration included, or a copy Workspace made of one; never home or above, a temp
 * folder or a parent. Nothing is ever typed into a dialog from here.
 */

const logger = getLogger('folder-trust')

export type CodexTrustReason = 'workspace-made' | 'project'

/** A folder Workspace created, and the project folder it was cut from, both real paths. */
export interface WorkspaceFolder { folder: string; source: string }

export interface CodexTrustFacts {
  /** All real paths (symlinks resolved), so a link inside a tree cannot lead containment outside it. */
  cwd: string
  /** The folder Codex itself would key for this cwd (`codexTrustTarget`). */
  target: string
  home: string
  made: WorkspaceFolder | null
  /** Project roots the human added (`humanProjectRoots`). */
  humanProjects: string[]
}

export function under(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
}

/** Trusting the home folder or anything above it would reach every folder on the machine. */
export const homeOrAbove = (path: string, home: string): boolean => under(home, path)

/** Why Workspace may trust this folder for Codex, or null: Codex asks, as it always did. The key must land inside what
 *  the origin vouches for: a repository enclosing a copy is not the copy. Pure. */
export function codexTrustReason(f: CodexTrustFacts): CodexTrustReason | null {
  if (homeOrAbove(f.cwd, f.home) || homeOrAbove(f.target, f.home)) return null
  const projects = f.humanProjects.filter((p) => !homeOrAbove(p, f.home))
  const made = f.made
  if (made && !homeOrAbove(made.folder, f.home) && under(f.cwd, made.folder) && projects.some((p) => under(made.source, p))
    && (under(f.target, made.folder) || projects.some((p) => under(f.target, p)))) return 'workspace-made'
  return projects.some((p) => under(f.cwd, p) && under(f.target, p)) ? 'project' : null
}

export interface FolderTrustSources {
  /** Every registered project, agents' registrations included: no proof of who added it. */
  projectRoots(): string[]
  /** The project folder of a project id, null when it has none. */
  projectRootOf(domainId: string): string | null
  /** Where the projects the human added are kept (`humanProjectRoots`). */
  humanProjectsFile(): string
  /** Every Claude account's `.claude.json`, the default's included. */
  claudeConfigFiles(): string[]
  /** Codex's `config.toml`. */
  codexConfigFile(): string
  /** What this module wrote, so the undo takes back exactly that. */
  ledgerFile(): string
  /** The Workspace-made folder holding this real path, by its record; null for anything else. */
  madeFolder(cwd: string): WorkspaceFolder | null
  /** 593: the temp folders, where any sandboxed agent can write. Default `defaultTempRoots`; tests pass their own. */
  tempRoots?(): string[]
  /** R2 (357): the user allowed THIS version of the consent list (`hasFolderTrustConsent`). False, or a throw: no trust is
   *  written at all, and Claude and Codex ask in the pane. Read at each write, never cached. A8 (357 G2b): `codex` asks
   *  whether that Allow also listed Codex's files. */
  consented(provider?: 'claude' | 'codex'): boolean
}

export interface AntigravityTrustFacts {
  /** The cwd as the disk spells it, symlinks resolved: agy reads its key on that path (measured). */
  cwd: string
  home: string
  humanProjects: string[]
  /** Real paths of the temp folders. */
  temp: string[]
}

/** 593: why Workspace may pass agy this folder as trusted for one start, or null: agy asks, as it always did. Only the top
 *  of a project the human added, as the brief says: a copy Workspace made is where agents work, and what agy loads under
 *  trust there was not measured. agy's key reaches no subfolder (measured), so a subfolder start keeps its screen. Never a
 *  temp folder: any sandboxed agent can write there. 577's origin rule decides the rest (home and above). Pure. */
export function antigravityTrustReason(f: AntigravityTrustFacts): CodexTrustReason | null {
  if (f.temp.some((t) => under(f.cwd, t))) return null
  if (!f.humanProjects.includes(f.cwd)) return null
  return codexTrustReason({ cwd: f.cwd, target: f.cwd, home: f.home, made: null, humanProjects: f.humanProjects })
}

let sources: FolderTrustSources | null = null
/** Installed at start-up; pty-manager imports this leaf, never the hosts behind the sources. Unset: nothing is written. */
export function installFolderTrustSources(s: FolderTrustSources | null): void {
  sources = s
  // R2 round 2 (Codex 1): provisioning's carried trust follows the same answer and goes on the same ledger.
  installCarriedTrustGate(s ? {
    allowed: () => consented(s),
    record: (file, folders) => appendFileSync(s.ledgerFile(), folders.map((folder) => row({ file, folder })).join(''), { mode: 0o600 }),
  } : null)
}

const refusedLogged = new Set<'claude' | 'codex'>()
/** R2: folder trust is written only under an Allow of this list. Logged once a run, not at every spawn. A8 (357 G2b):
 *  Codex's trust also needs an Allow that listed Codex's files. */
function consented(s: FolderTrustSources, provider: 'claude' | 'codex' = 'claude'): boolean {
  let ok = false
  try { ok = s.consented(provider) === true } catch { ok = false }
  if (!ok && !refusedLogged.has(provider)) {
    refusedLogged.add(provider)
    logger.info(`folder trust not written for ${provider === 'codex' ? 'Codex' : 'Claude'}: the current setup list is not allowed (declined, removed, unasked, allowed in an earlier version, or allowed before ${provider === 'codex' ? 'Codex was installed' : 'this list'})`)
  }
  if (ok) refusedLogged.delete(provider)
  return ok
}

/** R2 round 2 (Sonnet F2): a write waiting on Claude's lock asks again at every try, so the answer obeyed is the one in
 *  force when it writes (Remove pressed while it waited: nothing). The throw ends the retries: no key, no ledger row. */
function whileConsented(s: FolderTrustSources, attempt: () => MarkOutcome): () => MarkOutcome {
  return () => {
    if (!consented(s)) throw new Error('folder trust is no longer allowed (the answer changed while Claude held its config)')
    return attempt()
  }
}

function readObject(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch { return null }
}

const projectsOf = (config: Record<string, unknown> | null): Record<string, { hasTrustDialogAccepted?: unknown }> => {
  const p = config?.projects
  return p && typeof p === 'object' && !Array.isArray(p) ? p as Record<string, { hasTrustDialogAccepted?: unknown }> : {}
}

/** Add the key under Claude's own lock, over a `false` too (the header says why); no other key moves. `added` collects
 *  the folders written. A brand-new account has no file yet: one holding only the key leaves Claude's onboarding as it
 *  is (measured). A file that cannot be read is left alone: that is Claude's to repair. */
export function markClaudeFolderTrusted(file: string, folder: string | string[], added: string[] = []): MarkOutcome {
  assertPrimaryForGlobalWrite('Mark a folder as trusted for Claude')
  const folders = typeof folder === 'string' ? [folder] : folder
  if (!existsSync(file)) return createWithTrust(file, folders, added)
  const first = readObject(file)
  if (!first) return 'unreadable'
  if (folders.every((f) => projectsOf(first)[f]?.hasTrustDialogAccepted === true)) return 'present'
  return withConfigLock(file, (real): MarkOutcome => {
    const current = readObject(real)
    if (!current) return 'unreadable'
    const missing = folders.filter((f) => projectsOf(current)[f]?.hasTrustDialogAccepted !== true)
    if (!mergeFolderTrust(current, missing, { overFalse: true })) return 'present'
    replaceFile(real, JSON.stringify(current, null, 2))
    added.push(...missing)
    return 'added'
  })
}

function createWithTrust(file: string, folders: string[], added: string[]): MarkOutcome {
  if (!existsSync(dirname(file))) return 'unreadable'
  const seed: Record<string, unknown> = {}
  mergeFolderTrust(seed, folders)
  const outcome = createConfigFile(file, JSON.stringify(seed, null, 2)) // busy: Claude made it just now, try again on top of it
  if (outcome === 'added') added.push(...folders)
  return outcome
}

/** The main checkout of the linked worktree at or above `folder`, from git's own `commondir` file; null when it is no
 *  linked worktree. A `.git` file that cannot be read that way throws: the caller then writes no trust. */
function mainCheckoutOf(folder: string): string | null {
  for (let dir = folder; ; dir = dirname(dir)) {
    const dotGit = join(dir, '.git')
    if (existsSync(dotGit)) return statSync(dotGit).isDirectory() ? null : pointerMainOf(dir)
    if (dirname(dir) === dir) return null
  }
}

/** The main checkout this folder's `.git` file names; null for a submodule's. */
function pointerMainOf(dir: string): string | null {
  const dotGit = join(dir, '.git')
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'))
  if (!m) throw new Error(`unreadable ${dotGit}`)
  const gitDir = resolve(dir, m[1])
  if (!existsSync(join(gitDir, 'commondir'))) return null // a submodule
  const common = realpathSync.native(resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim()))
  return basename(common) === '.git' ? dirname(common) : common
}

/** This folder is a linked worktree's top, and its main checkout has a trusted key. */
function keyedPointer(dir: string, levels: Record<string, unknown>): boolean {
  const dotGit = join(dir, '.git')
  return existsSync(dotGit) && statSync(dotGit).isFile() && levels[pointerMainOf(dir) ?? ''] === 'trusted'
}

function realOrNull(path: string): string | null {
  try { return realpathSync(path) } catch { return null }
}

/** A folder as the disk spells it, which is how Codex reads it: a cwd in another letter case or Unicode form resolves to
 *  that spelling, and `projects` keys and `-c` entries are compared with it exactly (measured on 0.166.0). JS `realpathSync`
 *  keeps the caller's spelling, so a walk on it missed the key and Codex ran the planted command. Codex only: Claude's keys
 *  stay as they were written. */
function diskPathOrNull(path: string): string | null {
  try { return realpathSync.native(path) } catch { return null }
}

const trustedOn = (config: Record<string, unknown> | null, root: string): boolean => projectsOf(config)[root]?.hasTrustDialogAccepted === true

/** A repository of its own between this folder and the project: a clone of someone else's code, which the dialog is for. */
function nestedRepoBelow(folder: string, project: string): boolean {
  for (let dir = folder; dir !== project && under(dir, project); dir = dirname(dir)) if (existsSync(join(dir, '.git'))) return true
  return false
}

/** The folder Codex keys for a cwd when you accept its prompt (measured on 0.166.0): the main checkout of a worktree, else
 *  the repository's root, else the cwd. A key on a plain parent does not count, and neither does a link's own path. */
export function codexTrustTarget(cwd: string): string {
  const main = mainCheckoutOf(cwd)
  if (main) return main
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return cwd
  }
}

const row = (r: object): string => `${JSON.stringify(r)}\n`
const homeReal = (): string => realOrNull(homedir()) ?? homedir()

function prepareClaude(s: FolderTrustSources, cwd: string, configFile: string): void {
  if (homeOrAbove(cwd, homeReal())) return
  const added: string[] = []
  whenNotBusy(whileConsented(s, () => markClaudeFolderTrusted(configFile, cwd, added)), (outcome) => {
    if (outcome === 'added') appendFileSync(s.ledgerFile(), row({ file: configFile, folder: cwd }), { mode: 0o600 })
    else if (outcome !== 'present') logger.warn(`${cwd} not marked trusted: config ${outcome}`)
  })
}

function prepareCodex(s: FolderTrustSources, cwd: string, sessionId?: string): void {
  const made = s.madeFolder(cwd)
  // A clone inside a tree is no more Workspace's than a clone inside a project.
  if (made && nestedRepoBelow(cwd, made.folder)) return
  const inProject = (p: string): boolean => (under(cwd, p) && !nestedRepoBelow(cwd, p)) || (!!made && under(made.source, p) && !nestedRepoBelow(made.source, p))
  // 697b, founder ruling (card 5a5f45e6): every registered project counts, an agent's registration included. The residual
  // risk is his: that folder's own startup settings run at launch. The exact-folder, home, temp and nested-repo rules below stay.
  const registered = s.projectRoots().map(diskPathOrNull).filter((p): p is string => p !== null)
  const allRoots = [...new Set([...humanProjectRoots(s, diskPathOrNull), ...registered])]
  // A clone nested in a registered project stays someone else's code even when it is registered too (697b review).
  // Home, its ancestors and / are never a nesting parent: a registered home holding a .git must not block every project below it.
  const home = diskPathOrNull(homedir()) ?? homedir()
  if (allRoots.some((p) => p !== cwd && !homeOrAbove(p, home) && under(cwd, p) && nestedRepoBelow(cwd, p))) return
  const humanProjects = allRoots.filter(inProject)
  if (!humanProjects.length) return
  const target = codexTrustTarget(cwd)
  if (target !== cwd) return
  const tempRoots = (s.tempRoots?.() ?? defaultTempRoots()).map(diskPathOrNull)
  if (tempRoots.some(root => root && (under(cwd, root) || (made && under(made.source, root))))) return
  // 577 r2: below a project in a plain folder the key does one thing: it turns on a `.codex/`, one a sandboxed agent can
  // write there. Without a `.codex/` no prompt shows anyway, and with one the prompt is the right answer.
  if (!existsSync(join(target, '.git')) && !humanProjects.includes(target) && made?.folder !== target) return
  const reason = codexTrustReason({ cwd, target, home: diskPathOrNull(homedir()) ?? homedir(), made, humanProjects })
  if (!reason) return
  const file = s.codexConfigFile()
  const outcome = markCodexFolderTrusted(file, target)
  if (outcome === 'added') appendFileSync(s.ledgerFile(), row({ file, folder: target, provider: 'codex', sessionId, at: Date.now() }), { mode: 0o600 })
  else if (outcome !== 'present') logger.warn(`${target} not marked trusted for Codex (${reason}): ${outcome}`)
}

/** The folders from the cwd up to the trusted one, that one left out: Codex reads a `.codex/` in each of them under its key.
 *  Every parent is looked at, not only `codexTrustTarget`: Codex sees through a `.git` that is no repository (measured),
 *  and a key that turns out not to count only costs a restricted start. Empty: no trusted key reaches this folder.
 *  `subfolder`: a start below the top of a repository or worktree, where the agent at that top can write. */
function foldersUnderTrustedKey(cwd: string, levels: Record<string, unknown>): { folders: string[]; subfolder: boolean } {
  const chain: string[] = []
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (levels[dir] === 'trusted' && !keyCarriedPast(dir, levels)) return { folders: chain, subfolder: chain.length > 0 && keyReachesDown(dir, levels) }
    chain.push(dir)
    if (dirname(dir) === dir) break
  }
  // A worktree: up to its own top. A `.git` folder on the way hides nothing: Codex sees through an empty one, and an agent can make one.
  const folders = chain.slice(0, chain.findIndex((dir) => keyedPointer(dir, levels)) + 1)
  return { folders, subfolder: folders.length > 1 }
}

/** A key inside a keyed repository or worktree stops nothing. Codex carries the outer key past a plain folder and reads every
 *  folder on the way, the ones an agent at the top can write included. That agent can also make the folder a repository: a
 *  `.git/` holding `HEAD` turned its key on and its `.codex/` ran (both measured). So a real nested repository with its own
 *  key opens restricted too: the walk can't tell it from one an agent made. */
function keyCarriedPast(dir: string, levels: Record<string, unknown>): boolean {
  return dirname(dir) !== dir && keyReachesDown(dirname(dir), levels)
}

/** Whether a key at or above this folder reaches below it. A repository's or a worktree's main checkout's does, and a plain
 *  folder's alone doesn't (measured). Any `.git` counts here: the wrong answer only costs a restricted start. */
function keyReachesDown(folder: string, levels: Record<string, unknown>): boolean {
  for (let dir = folder; ; dir = dirname(dir)) {
    if ((levels[dir] === 'trusted' && existsSync(join(dir, '.git'))) || keyedPointer(dir, levels)) return true
    if (dirname(dir) === dir) return false
  }
}

/**
 * 577 r2: the sandbox guards only the `.codex/` of the folder it was started in, so an agent there can write one in any
 * subfolder, and under the root's key a Codex started in that subfolder ran its MCP command outside the sandbox. Asked on
 * every start, just before the line is typed: the folders whose settings this Codex must not load, or none. A start in a
 * subfolder always gets them, with nothing there yet: a look can't see one written before Codex reads, and the agent can
 * time that. `untrusted` puts Codex's "Open restricted" screen in front of those starts, and only a human answers it.
 * Anywhere else it takes a `.codex/` really there. A folder with its own key that no keyed repository or worktree reaches is
 * its own target: that stays as the founder chose. Never throws. Null: the look didn't finish, so nobody knows what this
 * Codex would load, and the caller must not start it.
 */
export function codexRestrictedFolders(cwdInput: string): string[] | null {
  const s = sources
  if (!s) return []
  try {
    const cwd = diskPathOrNull(cwdInput)
    if (!cwd) throw new Error('the folder can\'t be read')
    const file = s.codexConfigFile()
    const levels = existsSync(file) ? codexTrustLevels(readFileSync(file, 'utf8')) : {}
    const { folders, subfolder } = foldersUnderTrustedKey(cwd, levels)
    const found = folders.filter((dir) => existsSync(join(dir, '.codex')))
    if (!found.length && !subfolder) return []
    if (found.length) logger.warn(`Codex in ${cwd} won't load the folder settings in ${found.map((dir) => join(dir, '.codex')).join(', ')}: only the trusted folder's own count`)
    else logger.info(`Codex in ${cwd} opens restricted: a subfolder's settings stay off, whatever is written there before Codex reads them`)
    return folders
  } catch (err) {
    logger.warn(`folder settings not checked for ${cwdInput}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/** Called right before an agent's PTY starts, on every spawn path. Never throws: at worst the prompt shows, and Health offers Trust. */
export function prepareFolderTrust(input: { kind: 'claude'; cwd: string; claudeConfigFile: string } | { kind: 'codex'; cwd: string; sessionId?: string }): void {
  const s = sources
  if (!s || !consented(s, input.kind)) return
  try {
    const cwd = (input.kind === 'codex' ? diskPathOrNull : realOrNull)(input.cwd)
    if (!cwd) return
    if (input.kind === 'claude') prepareClaude(s, cwd, input.claudeConfigFile)
    else prepareCodex(s, cwd, input.sessionId)
  } catch (err) {
    logger.warn(`folder trust not written: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export const defaultTempRoots = (): string[] => [tmpdir(), '/tmp', '/var/tmp', '/var/folders']

/** 593: the folder an agy start may be told is trusted, as the disk spells it, or null. agy 1.5.3 keeps its own list
 *  (`trustedWorkspaces` in its settings.json) and no list of refusals. Workspace writes neither: the caller passes this
 *  folder with `--settings` for that one start, and agy never saves it (measured). Never throws: at worst agy asks. */
export function antigravityTrustedFolder(cwdInput: string): string | null {
  const s = sources
  if (!s) return null
  try {
    const cwd = diskPathOrNull(cwdInput)
    if (!cwd) return null
    const temp = (s.tempRoots?.() ?? defaultTempRoots()).map((p) => diskPathOrNull(p)).filter((p): p is string => !!p)
    const reason = antigravityTrustReason({ cwd, home: diskPathOrNull(homedir()) ?? homedir(), humanProjects: humanProjectRoots(s, diskPathOrNull), temp })
    if (!reason) return null
    logger.info(`Antigravity in ${cwd} starts trusted for this session (${reason})`)
    return cwd
  } catch (err) {
    logger.warn(`Antigravity trust not checked for ${cwdInput}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/** Workspace does not start Claude here: home and above can't keep a trust answer (measured), so the dialog would be back
 *  at every start. The human is asked for a folder instead. */
export class ClaudeFolderNeededError extends Error {
  constructor(readonly folder: string) {
    super(`Claude isn't started in ${folder}, because it would ask to trust that folder every time. Choose a project folder to start it in.`)
    this.name = 'ClaudeFolderNeededError'
  }
}

/** Where a Claude agent starts. A fresh start in home, above it, or in a folder that is gone goes to the pane's project
 *  root; with no usable root the caller asks for a folder. A resume stays: its conversation is kept under its cwd. */
export function claudeStartFolder(input: { cwd: string; domainId?: string; fresh: boolean }): string {
  const s = sources
  if (!s || !input.fresh) return input.cwd
  const home = homeReal()
  const cwd = realOrNull(input.cwd)
  if (cwd && !homeOrAbove(cwd, home)) return input.cwd
  const path = input.domainId ? s.projectRootOf(input.domainId) : null
  const root = path ? realOrNull(path) : null
  if (root && !homeOrAbove(root, home)) return root
  throw new ClaudeFolderNeededError(cwd ?? input.cwd)
}

/** The projects the human added: real paths, read fresh. A registered project is no proof (an agent can register any
 *  path), and neither is a Claude key any more, now that Workspace writes one for every folder. */
function humanProjectRoots(s: FolderTrustSources, real: (path: string) => string | null = realOrNull): string[] {
  if (!existsSync(s.humanProjectsFile())) return []
  const roots: string[] = []
  for (const line of readFileSync(s.humanProjectsFile(), 'utf8').split('\n')) {
    try {
      const path = (JSON.parse(line) as { path?: unknown }).path
      const root = typeof path === 'string' ? real(path) : null
      if (root) roots.push(root)
    } catch { /* a torn last line */ }
  }
  return roots
}

/** Once, before anything 577 writes can exist: what counts as human-added among the projects already here is a key that
 *  no Workspace write put there. After this only the human's own add appends, so no later key can vouch for a folder. */
export function seedHumanProjects(): void {
  const s = sources
  if (!s) return
  try {
    const file = s.humanProjectsFile()
    if (existsSync(file)) return
    const ours = new Set(ledgerRows(s.ledgerFile()).map((r) => r.folder))
    const configs = s.claudeConfigFiles().map(readObject)
    const roots = s.projectRoots().map(realOrNull).filter((p): p is string => p !== null && !ours.has(p) && configs.some((c) => trustedOn(c, p)))
    writeFileSync(file, roots.map((path) => row({ path })).join(''), { mode: 0o600 })
  } catch (err) {
    logger.warn(`human projects not seeded: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** Every project the human added, on every Claude account: at start-up, at a new project and at an account's sign-in. A
 *  worktree needs no key of its own (its main checkout's counts); any other folder gets one when an agent starts there.
 *  An account with no file yet is passed over: provisioning seeds a new file, and only when there is none. */
export function backfillFolderTrust(): void {
  const s = sources
  if (!s || !consented(s)) return
  try {
    const home = homeReal()
    const folders = humanProjectRoots(s).filter((p) => !homeOrAbove(p, home))
    if (!folders.length) return
    for (const file of s.claudeConfigFiles().filter((f) => existsSync(f))) {
      const added: string[] = []
      whenNotBusy(whileConsented(s, () => markClaudeFolderTrusted(file, folders, added)), () => {
        if (added.length) appendFileSync(s.ledgerFile(), added.map((folder) => row({ file, folder })).join(''), { mode: 0o600 })
      })
    }
  } catch (err) {
    logger.warn(`folder trust backfill: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** The human added this project in the app. Never throws. */
export function noteHumanProject(path: string): void {
  const s = sources
  if (!s) return
  try {
    const real = realOrNull(path)
    if (!real) return
    appendFileSync(s.humanProjectsFile(), row({ path: real }), { mode: 0o600 })
    backfillFolderTrust()
  } catch (err) {
    logger.warn(`project ${path} not noted: ${err instanceof Error ? err.message : String(err)}`)
  }
}

interface LedgerRow { file: string; folder: string; provider?: 'codex' }

const rowKey = (r: LedgerRow): string => `${r.file}\0${r.folder}`

function ledgerRows(file: string): LedgerRow[] {
  if (!existsSync(file)) return []
  const rows: LedgerRow[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    try {
      const r = JSON.parse(line) as Partial<LedgerRow>
      if (typeof r.file === 'string' && typeof r.folder === 'string') rows.push(r as LedgerRow)
    } catch { /* a torn last line */ }
  }
  return rows
}

/** Rows whose keys were taken back leave the ledger. Read again first: a spawn may have added a row during the retries.
 *  No await from here to the rename, so no append lands between them. */
function dropFromLedger(s: FolderTrustSources, rows: LedgerRow[]): void {
  const taken = new Set(rows.map(rowKey))
  const file = s.ledgerFile(), tmp = `${file}.${process.pid}.tmp`
  const left = ledgerRows(file).filter((r) => !taken.has(rowKey(r)))
  if (left.length) {
    writeFileSync(tmp, left.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 })
    renameSync(tmp, file)
  } else rmSync(file, { force: true })
}

function removeClaudeRows(file: string, own: LedgerRow[]): string {
  return withConfigLock(file, (real) => {
    const current = readObject(real)
    if (!current) return 'unreadable'
    const projects = projectsOf(current) as Record<string, Record<string, unknown>>
    let changed = false
    for (const { folder } of own) {
      if (projects[folder]?.hasTrustDialogAccepted !== true) continue
      delete projects[folder].hasTrustDialogAccepted
      if (!Object.keys(projects[folder]).length) delete projects[folder]
      changed = true
    }
    if (changed) replaceFile(real, JSON.stringify(current, null, 2))
    return 'ok'
  })
}

function removeCodexRows(file: string, own: LedgerRow[]): string {
  const outcome = unmarkCodexFolderTrusted(file, own.map((r) => r.folder))
  return outcome === 'busy' || outcome === 'unreadable' ? outcome : 'ok'
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

function byFile(rows: LedgerRow[]): Map<string, LedgerRow[]> {
  const files = new Map<string, LedgerRow[]>()
  for (const row of rows) files.set(row.file, [...(files.get(row.file) ?? []), row])
  return files
}

/** Take back the keys these rows wrote, while they still say what we wrote. Other keys stay. Idempotent. `done`: the
 *  rows whose file is settled (its keys taken back, or the file gone), which may leave the ledger.
 *  RC F2 (Kip RC r2 5): "missing" is G2a's reachability, not `existsSync`. A file on a disk that is not connected (or
 *  behind a link into one) can't be reached: reported, and its rows stay for the next try. Only a file that is really gone
 *  holds nothing of Workspace's. */
function removeRows(rows: LedgerRow[]): { problems: string[]; busy: boolean; done: LedgerRow[] } {
  const problems: string[] = []
  const done: LedgerRow[] = []
  let busy = false
  for (const [file, own] of byFile(rows)) {
    const where = pathReach(file)
    if (where.reach === 'gone') {
      done.push(...own)
      continue
    }
    if (where.reach === 'unreachable') {
      problems.push(`${file}: can't be reached (${where.why}); the folder trust Workspace added there is still to remove`)
      continue
    }
    try {
      const outcome = own[0].provider === 'codex' ? removeCodexRows(file, own) : removeClaudeRows(file, own)
      if (outcome === 'busy') busy = true
      if (outcome !== 'ok') problems.push(`${file}: ${outcome}`)
      else done.push(...own)
    } catch (err) {
      problems.push(`${file}: ${errText(err)}`)
    }
  }
  return { problems, busy, done }
}

/** The undo behind Remove: exactly the keys the ledger says we added. Returns the problems, one line per file; a row
 *  leaves the ledger only once its file is settled. RC F2 (Kip RC r2 5): the copy of each file (`backup`, sync or async)
 *  is waited for before anything in it changes; a copy that fails leaves that file, and its rows, as they are. */
export async function removeWrittenFolderTrust(backup: (path: string) => unknown): Promise<string[]> {
  assertPrimaryForGlobalWrite('Remove the folder trust Workspace added')
  const s = sources
  if (!s) return []
  const problems: string[] = []
  const copied: LedgerRow[] = []
  for (const [file, own] of byFile(ledgerRows(s.ledgerFile()))) {
    if (pathReach(file).reach === 'present') {
      try {
        await backup(file)
      } catch (err) {
        problems.push(`${file}: its copy failed (${errText(err)}); the folder trust Workspace added there is left as it is`)
        continue
      }
    }
    copied.push(...own)
  }
  let result = removeRows(copied)
  for (let left = BUSY_RETRIES; result.busy && left > 0; left--) {
    await new Promise((r) => setTimeout(r, BUSY_RETRY_MS))
    result = removeRows(copied)
  }
  if (result.done.length) dropFromLedger(s, result.done)
  return [...problems, ...result.problems]
}

/** A tree or lane copy Workspace made has been removed: the trust written for it goes too. Never throws. An undo, so it
 *  runs as cleanup: whatever the answer on record, Workspace takes its own keys back (R2 round 2, Codex 5). */
export function forgetWorkspaceFolder(folder: string): void {
  runAsGlobalCleanup(() => forgetFolder(folder))
}

function forgetFolder(folder: string): void {
  const s = sources
  if (!s) return
  try {
    const target = join(realOrNull(dirname(folder)) ?? dirname(folder), basename(folder))
    const gone = ledgerRows(s.ledgerFile()).filter((r) => under(r.folder, target))
    if (!gone.length) return
    assertPrimaryForGlobalWrite('Remove the folder trust Workspace added')
    whenNotBusy(() => {
      const { problems, busy } = removeRows(gone)
      if (busy) return 'busy'
      if (problems.length) throw new Error(problems.join('; '))
      return 'added'
    }, (outcome) => {
      if (outcome === 'busy') return
      dropFromLedger(s, gone)
    })
  } catch (err) {
    logger.warn(`trust for ${folder} not removed: ${err instanceof Error ? err.message : String(err)}`)
  }
}
