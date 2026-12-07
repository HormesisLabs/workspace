/**
 * First run F1: consent before Workspace touches the user's Claude/Codex setup.
 *
 * Until 223 a primary instance wrote, on every boot and without asking, an MCP
 * entry into ~/.claude.json, seven hooks into ~/.claude/settings.json, a skill
 * into ~/.claude/skills, and — when Codex was present — ~/.codex/config.toml,
 * hooks.json and ~/.agents/skills. A stranger's first launch changed their
 * CLI config before they had read a word of the app.
 *
 * Now every such write passes the chokepoint in instance.ts, which asks this
 * module (via setGlobalConfigConsentProvider) whether the user has agreed.
 * The agreement is given on the "What Workspace changes" screen, whose list is
 * `describeGlobalConfigChanges()` — the same writers, the same paths — and is
 * reversible: `removeWorkspaceConfig()` takes every one of our entries back
 * out (a copy of each file in userData first) and records the answer as "no".
 *
 * Existing installs keep working: a profile whose config already carries our
 * entries is recorded as consenting (`via: 'existing-install'`) — reading the
 * config is not a write, and the user agreed to it before this screen existed.
 *
 * R2 (357): an answer carries the version of the list it was given to
 * (`GLOBAL_CONFIG_CONSENT_VERSION`). An Allow of an earlier list (1.0.4's, with
 * no version, or an adopted install) keeps its hooks, MCP entry and skill, but
 * does not cover folder trust, which 1.0.6 widened: `hasFolderTrustConsent()`
 * needs this version's Allow. Such a user is asked once, in the update dialog;
 * "Not now" there keeps what they allowed and records that this list was asked.
 *
 * The record lives in userData, never in the shared config.
 */

import { app } from 'electron'
import { existsSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync, mkdirSync } from 'fs'
import { basename, join, dirname, resolve } from 'path'
import { getLogger } from './logger'
import { backfillFolderTrust, removeWrittenFolderTrust } from './accounts/folder-trust'
import { assertPrimaryForGlobalWrite, runAsGlobalCleanup, setGlobalConfigConsentProvider, isSecondaryInstance } from './instance'
import {
  claudeConfigTargets, claudeFolderFiles, getClaudeInstallStatus, installIntoClaude, removeFromClaude, type StatusLineTarget,
} from './claude-config'
import { claudeSkillDir, removeClaudeSkill, syncClaudeSkill } from './claude-skill-sync'
import { destinationReach, forgetClaudeDestinations, pathReach, readClaudeDestinations, type ClaudeDestination } from './claude-destinations'
import { backupFileName, copyPrivateSync, keepConfigCopy, privateDir, REMOVED_FOLDER, SNAPSHOT_FOLDER } from './config-backup'
import { restoreClaudeJson } from './accounts/claude-config-file'
import { DELETE_FILE, rewriteFileAtomic } from './settings-atomic-write'
import {
  codexConfigTargets, getCodexInstallStatus, installIntoCodex, isCodexPresent, removeFromCodex,
} from './codex-config'
import {
  antigravityConfigTargets, installIntoAntigravity, isAntigravityPresent, removeFromAntigravity,
} from './antigravity-config'
import { CODEX_FOLDER_TRUST_LINE, CONSENT_ANSWER_STALE, FOLDER_TRUST_LINE, GLOBAL_CONFIG_CONSENT_VERSION, NODE_MISSING_NOTICE, type ConsentProvider, type GlobalConfigAnswer, type GlobalConfigChange, type GlobalConfigConsentState } from '../../shared/global-config-consent'
import { findNodeCommand } from './mcp-server-entry'
import { clearSetupOutcomes, nodeMissingSince, noteSetupOutcome, setupProblems } from './node-runtime'
import { recaptureLoginEnv, whenLoginEnvReady } from './login-env'

const logger = getLogger('global-config-consent')

interface ConsentRecord {
  granted: boolean
  at: number
  via: 'user' | 'existing-install'
  /** r2 B2: what the user's HOME looked like just before "Allow" wrote to it,
   *  so Remove can return it to exactly that. Absent for an adopted install. */
  snapshot?: HomeSnapshot
  /** R2 (357): the list version this answer was given to. Absent: version 1 (1.0.4 and before, or adopted). */
  version?: number
  /** R2: an earlier Allow was asked about this list version in the update dialog, and the answer was "Not now". */
  updateDeclined?: number
  /** R2 round 2 (Codex 3): the list version the update question was shown for. Main claims it once (`claimConsentUpdate`),
   *  so Esc, a quit with it open or a second window never asks again. */
  updateShown?: number
  /** R2 round 3: a Remove started and has not finished (cut short by a quit, or it left problems). Consent stays revoked;
   *  Settings offers Remove again and never says nothing is there; an Allow takes no new snapshot. Cleared by a Remove
   *  that finishes clean, or by an Allow. */
  removeUnfinished?: boolean
  /** A8 (357 G2b): the CLIs whose files the list named when the user allowed it (Claude's are always there; Codex's only
   *  when Codex was found), and those paths. A Codex installed later is not covered: its files wait for an answer. Absent on
   *  a record from before G2b: settled once at boot from what is in HOME (`settleProviders`); until then Claude only. */
  providers?: ConsentProvider[]
  shown?: string[]
  /** A8: the update dialog was shown for these newly found CLIs (once, like `updateShown`), and the user said Not now. */
  providersAsked?: ConsentProvider[]
  providersDeclined?: ConsentProvider[]
  /** G2b r3 (Reviewer r2 1): every Codex home (CODEX_HOME at the time, else ~/.codex) an Allow on this record covered, so Remove
   *  finishes each one, whichever is in use when it runs. After a Remove that left problems: the homes still to finish.
   *  Absent on a record from before r3: read from its list (`codexHomesOf`). */
  codexHomes?: string[]
  /** G2b r5 (Reviewer r4 2): a Remove of a record from before G2b could not read Codex's config in these homes (no permission, a
   *  disk not connected), so whether Workspace's entry is there is unknown. Every retry asks these homes, whatever
   *  CODEX_HOME is then; the mark clears only once each is read clean, holds Workspace's entry (then cleaned), or is gone. */
  codexUnresolved?: string[]
}

/** One path as it was before Allow; `saved` names its byte copy in the snapshot folder. `provider`: whose file it is
 *  (G2b r2; absent in a snapshot taken before, where the path says, `snapshotProvider`). */
/** `mode` (RC F1): the file's own mode when it was copied; the copy itself is 0600. A snapshot from before RC F1 has none. */
interface PathBefore { path: string; existed: boolean; saved?: string; provider?: ConsentProvider; mode?: number }
interface HomeSnapshot { files: PathBefore[]; dirs: PathBefore[] }

let cached: ConsentRecord | null | undefined

function recordPath(): string {
  return join(app.getPath('userData'), 'global-config-consent.json')
}

function readRecord(): ConsentRecord | null {
  if (cached !== undefined) return cached
  try {
    const raw = JSON.parse(readFileSync(recordPath(), 'utf8')) as Partial<ConsentRecord>
    cached = typeof raw.granted === 'boolean'
      ? {
          granted: raw.granted, at: Number(raw.at) || 0, via: raw.via === 'existing-install' ? 'existing-install' : 'user',
          ...(raw.snapshot ? { snapshot: raw.snapshot } : {}),
          ...(versionOf(raw.version) ? { version: versionOf(raw.version) } : {}),
          ...(versionOf(raw.updateDeclined) ? { updateDeclined: versionOf(raw.updateDeclined) } : {}),
          ...(versionOf(raw.updateShown) ? { updateShown: versionOf(raw.updateShown) } : {}),
          ...(raw.removeUnfinished === true ? { removeUnfinished: true } : {}),
          ...(Array.isArray(raw.providers) ? { providers: providersOf(raw.providers) } : {}),
          ...(Array.isArray(raw.shown) ? { shown: raw.shown.filter((p): p is string => typeof p === 'string') } : {}),
          ...(Array.isArray(raw.providersAsked) ? { providersAsked: providersOf(raw.providersAsked) } : {}),
          ...(Array.isArray(raw.providersDeclined) ? { providersDeclined: providersOf(raw.providersDeclined) } : {}),
          ...(Array.isArray(raw.codexHomes) ? { codexHomes: raw.codexHomes.filter((p): p is string => typeof p === 'string') } : {}),
          ...(Array.isArray(raw.codexUnresolved) ? { codexUnresolved: raw.codexUnresolved.filter((p): p is string => typeof p === 'string') } : {}),
        }
      : null
  } catch {
    cached = null
  }
  return cached
}

function writeRecord(r: ConsentRecord): void {
  const path = recordPath()
  if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(r, null, 2), 'utf8')
  cached = r
}

/** Known CLI names only, each once. */
function providersOf(v: unknown[]): ConsentProvider[] {
  return [...new Set(v.filter((p): p is ConsentProvider => p === 'claude' || p === 'codex' || p === 'antigravity'))]
}

/** A stored version: a whole number from 1 up; anything else is no version (read as 1). */
function versionOf(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : undefined
}

/** A8 (357 G2b): does the Allow on record cover this CLI's files? Claude's are on every list. Codex's and Antigravity's
 *  only when the list the user allowed named them (`providers`). */
function covers(r: ConsentRecord | null, provider: ConsentProvider): boolean {
  if (r?.granted !== true) return false
  if (provider === 'claude') return true
  if (provider === 'codex') return codexHere(r)
  return antigravityHere(r)
}

function antigravityHere(r: ConsentRecord | null): boolean {
  return !!r && (r.providers ?? []).includes('antigravity') && (!r.shown || r.shown.includes(antigravityConfigTargets().mcpConfig))
}

/** G2b r2 (Codex 1): the record names Codex, and its list held Codex's files where they are NOW. CODEX_HOME moved since
 *  (another folder, another config.toml): not covered; those files wait for an answer. A record from before r2 with no
 *  list (`shown`) names no place: it covers Codex where it is. Granted or not: a Remove's "no" record keeps this, so its
 *  retry reaches what the grant reached. */
function codexHere(r: ConsentRecord | null): boolean {
  return !!r && (r.providers ?? []).includes('codex') && (!r.shown || r.shown.includes(codexConfigTargets().config))
}

/** The files an Allow lists for each CLI (`describeGlobalConfigChanges` names these). */
function claudeFiles(): string[] {
  const claude = claudeConfigTargets()
  return [claude.mcpJson, claude.settings, join(claudeSkillDir(), 'SKILL.md')]
}
function codexFiles(): string[] {
  const codex = codexConfigTargets()
  return [codex.config, codex.hooks, join(codex.skill, 'SKILL.md')]
}
function antigravityFiles(): string[] {
  const agy = antigravityConfigTargets()
  return [agy.mcpConfig, join(agy.skill, 'SKILL.md')]
}
function antigravityPaths(): { files: string[]; dirs: string[] } {
  const agy = antigravityConfigTargets()
  const [skillFile, ...skillDirs] = codexSkillPaths()
  const configDir = dirname(agy.mcpConfig)
  return { files: [agy.mcpConfig, skillFile], dirs: [...skillDirs, configDir, dirname(configDir)] }
}

/** The Codex home in use now: CODEX_HOME, else ~/.codex. */
function codexHomeNow(): string {
  return dirname(codexConfigTargets().config)
}

/** What Remove needs to know of where an Allow reached. */
type GrantReach = Pick<ConsentRecord, 'providers' | 'shown' | 'codexHomes' | 'codexUnresolved'>

/**
 * G2b r3 (Reviewer r2 1): every Codex home an Allow on this record covered. Recorded since r3 (`codexHomes`, the whole answer).
 * A record from before: each home whose config.toml and hooks.json its list (`shown`) named; with no list (from before
 * r2), Codex where it is now.
 */
function codexHomesOf(r: GrantReach | null): string[] {
  if (!r) return []
  if (r.codexHomes) return [...new Set(r.codexHomes)]
  if (!(r.providers ?? []).includes('codex')) return []
  if (!r.shown) return [codexHomeNow()]
  const shown = r.shown
  return [...new Set(shown.filter((p) => basename(p) === 'config.toml' && shown.includes(join(dirname(p), 'hooks.json'))).map((p) => dirname(p)))]
}

/** The shared Codex skill (the same for every home) and the folders above it that Allow can make. */
function codexSkillPaths(): string[] {
  const skill = codexConfigTargets().skill
  return [join(skill, 'SKILL.md'), skill, dirname(skill), dirname(dirname(skill))]
}

/** Every path Allow can create or change for Codex in one home, and the folders it creates (deepest first). */
function codexPathsIn(home: string): { files: string[]; dirs: string[] } {
  const [skillFile, ...skillDirs] = codexSkillPaths()
  return { files: [join(home, 'config.toml'), join(home, 'hooks.json'), skillFile], dirs: [...skillDirs, home] }
}

/** A snapshot path without the `.bak` an earlier version's snapshot can name beside it. */
const withoutBak = (path: string): string => (path.endsWith('.bak') ? path.slice(0, -4) : path)

/** Is `path` one of Codex's paths in any of these homes (the shared skill included)? */
function inCodexHomes(path: string, homes: string[]): boolean {
  return homes.some((h) => {
    const { files, dirs } = codexPathsIn(h)
    return files.includes(path) || dirs.includes(path)
  })
}

/** The hooks, MCP entry and skill: an Allow of any version covers them (R2: remove nothing an earlier Allow wrote).
 *  A8 (357 G2b): Codex's only when that Allow listed them; the chokepoint asks with the writer's CLI. */
export function hasGlobalConfigConsent(provider: ConsentProvider = 'claude'): boolean {
  return covers(readRecord(), provider)
}

/** R2 (357): folder trust needs an Allow of THIS list. Declined, removed (from the moment Remove starts: the "no" is on
 *  disk first), unasked, or an Allow of an earlier list (1.0.4's, an adopted install): no trust is written, and Claude and
 *  Codex ask in the pane as they always did. */
export function hasFolderTrustConsent(provider: ConsentProvider = 'claude'): boolean {
  const r = readRecord()
  return covers(r, provider) && (r?.version ?? 1) >= GLOBAL_CONFIG_CONSENT_VERSION
}

/** An Allow of an earlier list: what it covered stays; this list's wider writes wait for an answer. */
function earlierAllow(r: ConsentRecord | null): boolean {
  return r?.granted === true && (r.version ?? 1) < GLOBAL_CONFIG_CONSENT_VERSION
}

/** Asked once: an earlier Allow that has not been asked about this list yet (either answer ends it). */
function askUpdate(r: ConsentRecord | null): boolean {
  return earlierAllow(r) && (r?.updateDeclined ?? 0) < GLOBAL_CONFIG_CONSENT_VERSION
}

/** A8 (357 G2b): Codex is here now, the Allow on record did not list its files, and the user has not said Not now to them. */
function codexUnanswered(r: ConsentRecord | null, codexPresent: boolean): boolean {
  return r?.granted === true && codexPresent && !covers(r, 'codex') && !(r.providersDeclined ?? []).includes('codex')
}

/** A8: the Codex question was shown (claimed once) and is still unanswered: an update-dialog answer may settle it. */
function codexQuestionOpen(r: ConsentRecord | null): boolean {
  return r?.granted === true && (r.providersAsked ?? []).includes('codex') && !covers(r, 'codex') && !(r.providersDeclined ?? []).includes('codex')
}

/** A8: do these paths (a screen's list) name Codex's own files (not the shared ~/.agents skill)? */
function listsCodex(paths: string[] | undefined): boolean {
  if (!paths) return false
  const codex = codexConfigTargets()
  return paths.includes(codex.config) || paths.includes(codex.hooks)
}

/** A8: does this versioned answer settle the Codex question? When the dialog claimed it, yes; when another screen (the
 *  wizard's Connect step over an earlier Allow) listed Codex's files and the user answered there, yes too, so the next
 *  launch does not ask it again. A Codex that turned up after that screen was drawn is not in its list: still open. */
function codexAnsweredBy(r: ConsentRecord | null, answer: GlobalConfigAnswer | undefined): boolean {
  return codexQuestionOpen(r) || (r?.granted === true && !covers(r, 'codex') && !(r.providersDeclined ?? []).includes('codex') && listsCodex(answer?.shown))
}

function antigravityUnanswered(r: ConsentRecord | null, antigravityPresent: boolean): boolean {
  return r?.granted === true && antigravityPresent && !covers(r, 'antigravity') && !(r.providersDeclined ?? []).includes('antigravity')
}
function antigravityQuestionOpen(r: ConsentRecord | null): boolean {
  return r?.granted === true && (r.providersAsked ?? []).includes('antigravity') && !covers(r, 'antigravity') && !(r.providersDeclined ?? []).includes('antigravity')
}
function listsAntigravity(paths: string[] | undefined): boolean {
  return !!paths && paths.includes(antigravityConfigTargets().mcpConfig)
}
function antigravityAnsweredBy(r: ConsentRecord | null, answer: GlobalConfigAnswer | undefined): boolean {
  return antigravityQuestionOpen(r) || (r?.granted === true && !covers(r, 'antigravity') && !(r.providersDeclined ?? []).includes('antigravity') && listsAntigravity(answer?.shown))
}

/** R2 round 2 (Codex 3): main decides who shows the update question, once per list version. The first window to ask
 *  gets true and the record says so before it returns, so Esc, a quit with the dialog open, a relaunch or a second
 *  window never asks again: trust stays off and Settings keeps Allow. Synchronous after the adoption wait, so two
 *  windows asking at once get one true between them. */
export async function claimConsentUpdate(): Promise<boolean> {
  await adopting?.catch(() => false)
  if (isSecondaryInstance()) return false
  const codexPresent = await isCodexPresent().catch(() => false)
  const antigravityPresent = await isAntigravityPresent().catch(() => false)
  // Synchronous from here: two windows asking at once get one true between them.
  const r = readRecord()
  if (!r) return false
  const version = askUpdate(r) && (r.updateShown ?? 0) < GLOBAL_CONFIG_CONSENT_VERSION
  // A8 (357 G2b): Codex or Antigravity installed after a Claude-only Allow is asked about once, in the same dialog.
  const codex = codexUnanswered(r, codexPresent) && !(r.providersAsked ?? []).includes('codex')
  const antigravity = antigravityUnanswered(r, antigravityPresent) && !(r.providersAsked ?? []).includes('antigravity')
  if (!version && !codex && !antigravity) return false
  const newlyAsked: ConsentProvider[] = [
    ...(codex ? ['codex' as const] : []),
    ...(antigravity ? ['antigravity' as const] : []),
  ]
  writeRecord({
    ...r,
    ...(version ? { updateShown: GLOBAL_CONFIG_CONSENT_VERSION } : {}),
    ...(newlyAsked.length ? { providersAsked: providersOf([...(r.providersAsked ?? []), ...newlyAsked]) } : {}),
  })
  logger.info(`global config: the update question is shown (once)${version ? ` for list version ${GLOBAL_CONFIG_CONSENT_VERSION}` : ''}${newlyAsked.length ? `${version ? ' and' : ''} for ${newlyAsked.join(' + ')}, installed after the Allow` : ''}`)
  return true
}

/** An answer from the update dialog counts only for the version it was asked about, and only while that question is
 *  still open: answered meanwhile (Allow in Settings, the other answer) or asked about another version, it is stale. */
function staleUpdateAnswer(answer: GlobalConfigAnswer | undefined): boolean {
  const r = readRecord()
  return answer?.update !== undefined && (answer.update !== GLOBAL_CONFIG_CONSENT_VERSION || !(askUpdate(r) || codexAnsweredBy(r, answer) || antigravityAnsweredBy(r, answer)))
}

/** Wire the chokepoint to this record. Call at boot before any installer. */
export function installGlobalConfigConsentGate(): void {
  setGlobalConfigConsentProvider(hasGlobalConfigConsent)
}

/** An install from before this screen existed counts as agreed, to the list it saw: no version, so the hooks and tools
 *  it already has keep working, and folder trust waits for the update dialog (R2: never this version, silently). Read-only. */
export function adoptExistingInstall(): Promise<boolean> {
  adopting = adopt()
  return adopting
}

/** The boot's adoption while it runs: the first state read waits for it, so an adopted install is asked on this launch. */
let adopting: Promise<boolean> | null = null

async function adopt(): Promise<boolean> {
  if (isSecondaryInstance()) return false
  const prev = readRecord()
  if (prev !== null) {
    if (prev.granted && !prev.providers) await settleProviders()
    return false
  }
  const claude = await getClaudeInstallStatus().catch(() => ({ mcp: 'not-installed', hooks: 'not-installed' }))
  const codex = await getCodexInstallStatus().catch((err): { mcp: 'error'; why?: string } => ({ mcp: 'error', why: String(err) }))
  if (claude.mcp !== 'installed' && claude.hooks !== 'installed' && codex.mcp !== 'installed') return false
  if (codex.mcp === 'error') {
    // G2b r4 (Reviewer r3 2): unknown is not absent. Claude's install is adopted with the CLIs unsettled (Codex not covered),
    // and `settleProviders` decides Codex at a start that can read its config.
    writeRecord({ granted: true, at: Date.now(), via: 'existing-install' })
    logger.warn(`global config: existing Workspace entries found, recorded as agreed (existing-install); Codex unsettled: ${codex.why ?? 'its config can\'t be read'}`)
    return true
  }
  // G2b r2 (Codex 1): the place too, so a CODEX_HOME moved later is not covered by this adoption.
  const withCodex = codex.mcp === 'installed'
  writeRecord({ granted: true, at: Date.now(), via: 'existing-install', providers: withCodex ? ['claude', 'codex'] : ['claude'], shown: [...claudeFiles(), ...(withCodex ? codexFiles() : [])] })
  logger.info('global config: existing Workspace entries found, recorded as agreed (existing-install)')
  return true
}

/** A8 (357 G2b): an Allow recorded before G2b says nothing of which CLIs its list named. Codex counts as covered when
 *  Workspace's entry is in Codex's config already (that Allow, or the boot refresh it covered then, wrote it; R2: remove
 *  nothing an earlier Allow wrote). Otherwise Codex was not on that list, and it is asked about once. Read-only of HOME. */
async function settleProviders(): Promise<void> {
  const codex = await getCodexInstallStatus().catch((err): { mcp: 'error'; why?: string } => ({ mcp: 'error', why: String(err) }))
  const r = readRecord() // again: an answer given while the status was read wins
  if (!r?.granted || r.providers) return
  if (codex.mcp === 'error') {
    // G2b r4 (Reviewer r3 2): unknown is not absent. Left unsettled (Codex not covered meanwhile); the next start asks again.
    logger.warn(`global config: the Allow on record stays unsettled: ${codex.why ?? 'Codex\'s config can\'t be read'}`)
    return
  }
  const withCodex = codex.mcp === 'installed'
  writeRecord({ ...r, providers: withCodex ? ['claude', 'codex'] : ['claude'], shown: [...claudeFiles(), ...(withCodex ? codexFiles() : [])] })
  logger.info(`global config: the Allow on record ${codex.mcp === 'installed' ? 'covers Claude and Codex (Codex has Workspace\'s entry)' : 'covers Claude; Codex has no Workspace entry, so it is asked about once if it is installed'}`)
}

/** A8: the CLIs an Allow covers: the files the screen listed (`shown`), else main's list now. An Allow never narrows the
 *  one before it: G2b r2 (Codex 1) keeps the places it covered too (a record from before r2 covered Codex where it is). */
function providersShown(changes: GlobalConfigChange[], shown: string[] | undefined, prev: ConsentRecord | null): { providers: ConsentProvider[]; shown: string[] } {
  const paths = shown ?? changes.map((c) => c.path)
  const listed: ConsentProvider[] = [
    'claude',
    ...(listsCodex(paths) ? ['codex' as const] : []),
    ...(listsAntigravity(paths) ? ['antigravity' as const] : []),
  ]
  const before = prev?.granted ? prev.providers ?? [] : []
  const shownBefore = prev?.granted ? prev.shown ?? [...(codexHere(prev) ? codexFiles() : []), ...(antigravityHere(prev) ? antigravityFiles() : [])] : []
  return { providers: providersOf([...before, ...listed]), shown: [...new Set([...shownBefore, ...paths])] }
}

/** A14 (357 G2b): which CLI programs are installed, as the new-tab menu finds them (the login PATH). G2b r2 (Codex 4):
 *  looked up afresh (the process cache kept its first answer), and a failed lookup is unknown (`null`), never installed. */
async function installedClis(): Promise<Partial<Record<ConsentProvider, boolean | null>>> {
  try {
    const { probeAvailability } = await import('./agent-adapters')
    const found = await probeAvailability(['claude', 'codex', 'antigravity'])
    const has = (name: string): boolean | null => found.find((a) => a.name === name)?.available ?? null
    const agy = has('antigravity')
    return { claude: has('claude'), codex: has('codex'), ...(agy !== null ? { antigravity: agy } : {}) }
  } catch (err) {
    logger.warn(`global config: the CLI lookup failed; Settings says it couldn't check: ${err}`)
    return { claude: null, codex: null }
  }
}

/**
 * Every path Allow can create or change for one CLI, and the folders it creates. G2a A7: no `.bak` beside them any more:
 * the installers keep their copies in userData (`config-backup.ts`), so a `.bak` in HOME is the user's and Remove never
 * touches one. A snapshot an earlier version took still lists them (`restoreEarlierBackup`).
 */
function trackedPaths(provider: ConsentProvider): { files: string[]; dirs: string[] } {
  if (provider === 'claude') {
    const claude = claudeConfigTargets()
    const skill = claudeSkillDir()
    // Deepest first, so Remove empties children before their parents. Never the home folder itself.
    return { files: claudeFiles(), dirs: [skill, dirname(skill), dirname(claude.settings)] }
  }
  if (provider === 'antigravity') return antigravityPaths()
  return codexPathsIn(codexHomeNow())
}

function snapshotDir(): string {
  return join(app.getPath('userData'), SNAPSHOT_FOLDER)
}

/** One CLI's paths as they are now, the byte copies under `prefix` names in the snapshot folder. */
function pathsBefore(provider: ConsentProvider, prefix: string): HomeSnapshot {
  const dir = snapshotDir()
  const { files, dirs } = trackedPaths(provider)
  return {
    files: files.map((path, i): PathBefore => {
      if (!existsSync(path)) return { path, existed: false, provider }
      const saved = `${prefix}${i}`
      // RC F1 (Codex #2): the copy is 0600 from its first byte; the file's mode is kept beside it, for Remove.
      const mode = statSync(path).mode & 0o777
      copyPrivateSync(path, join(dir, saved))
      return { path, existed: true, saved, provider, mode }
    }),
    dirs: dirs.map((path): PathBefore => ({ path, existed: existsSync(path), provider })),
  }
}

/** Record HOME as it is, before the first write. The byte copies live in userData, never in HOME. G2b r2 (Codex 1): only
 *  the files of the CLIs this Allow covers; a CLI's files are never taken while they are the user's alone. */
function takeSnapshot(providers: ConsentProvider[]): HomeSnapshot {
  const dir = snapshotDir()
  rmSync(dir, { recursive: true, force: true })
  privateDir(dir)
  const claude = pathsBefore('claude', 'f')
  const codex = providers.includes('codex') ? pathsBefore('codex', 'c') : { files: [], dirs: [] }
  const agy = providers.includes('antigravity') ? pathsBefore('antigravity', 'a') : { files: [], dirs: [] }
  const seenFiles = new Set([...claude.files, ...codex.files].map((f) => f.path))
  const seenDirs = new Set([...claude.dirs, ...codex.dirs].map((d) => d.path))
  const agyFiles = agy.files.filter((f) => {
    if (!seenFiles.has(f.path)) return true
    if (f.saved) rmSync(join(dir, f.saved), { force: true })
    return false
  })
  const agyDirs = agy.dirs.filter((d) => !seenDirs.has(d.path))
  return { files: [...claude.files, ...codex.files, ...agyFiles], dirs: [...claude.dirs, ...codex.dirs, ...agyDirs] }
}

function withAntigravityBefore(snap: HomeSnapshot | undefined): HomeSnapshot {
  privateDir(snapshotDir())
  const base = snap ?? { files: [], dirs: [] }
  const now = pathsBefore('antigravity', `a${Date.now().toString(36)}-`)
  const merge = (earlier: PathBefore[], fresh: PathBefore[]): PathBefore[] => {
    const taken = fresh.filter((f) => !earlier.some((e) => e.path === f.path))
    for (const f of fresh) if (f.saved && !taken.includes(f)) rmSync(join(snapshotDir(), f.saved), { force: true })
    return [...earlier, ...taken]
  }
  return { files: merge(base.files, now.files), dirs: merge(base.dirs, now.dirs) }
}

/**
 * G2b r2 (Codex 1): Codex allowed by a later Allow (Codex installed after a Claude-only one, or CODEX_HOME moved): its
 * "before" is taken now, just before Workspace first writes there, so Remove gives back what the user had at this moment
 * (an empty config.toml they made stays). A path that was the user's alone until this Allow gets this "before", over any
 * entry an earlier snapshot had for it (a snapshot from before r2 listed Codex's paths whatever the list said).
 * G2b r3 (Reviewer r2 1): a path Workspace already wrote under an earlier Allow keeps the "before" taken then, the earliest:
 * the skill every home shares, once a first home was allowed, holds Workspace's copy now, and that is not the user's.
 */
function withCodexBefore(snap: HomeSnapshot | undefined, prev: ConsentRecord | null): HomeSnapshot {
  privateDir(snapshotDir())
  const base = snap ?? { files: [], dirs: [] }
  const homesBefore = codexHomesOf(prev)
  const owned = (e: PathBefore): boolean => e.provider === 'codex' || e.provider === 'antigravity' || inCodexHomes(withoutBak(e.path), homesBefore)
  const now = pathsBefore('codex', `c${Date.now().toString(36)}-`)
  const merge = (earlier: PathBefore[], fresh: PathBefore[]): PathBefore[] => {
    const kept = earlier.filter((e) => owned(e) || !fresh.some((f) => f.path === e.path))
    const taken = fresh.filter((f) => !kept.some((e) => e.path === f.path))
    for (const f of fresh) if (f.saved && !taken.includes(f)) rmSync(join(snapshotDir(), f.saved), { force: true })
    return [...kept, ...taken]
  }
  return { files: merge(base.files, now.files), dirs: merge(base.dirs, now.dirs) }
}

/** Where this Remove reaches Codex (G2b r3, Reviewer r2 1). `recorded`: every home the grant covered; `homes`: those it reached
 *  this time (connected, there); `skill`: the shared skill, when the grant covered Codex or Antigravity anywhere. */
interface CodexReach { recorded: string[]; homes: string[]; skill: boolean; antigravity?: boolean }

/** Whose path this snapshot entry is. A snapshot from before G2b r2 names none: Claude's paths are Claude's (a `.bak`
 *  beside one too), and Codex's are Codex's in a home the grant covered; any other path is nobody's, never restored. */
function snapshotProvider(e: PathBefore, codexHomes: string[]): ConsentProvider | null {
  if (e.provider) return e.provider
  const path = withoutBak(e.path)
  const claude = trackedPaths('claude')
  if (claude.files.includes(path) || claude.dirs.includes(path)) return 'claude'
  if (inCodexHomes(path, codexHomes)) return 'codex'
  return null
}

/** G2b r2 (Codex 1): is this entry the Remove's to put back? Claude's always (every grant covers them). Codex's only in a
 *  home the grant covered that this Remove reached (G2b r3: every one of them, not only the one in use now); one it could
 *  not reach waits for the retry, one that is gone (the user deleted it) is never made again. */
function inReach(e: PathBefore, codex: CodexReach): boolean {
  const who = snapshotProvider(e, codex.recorded)
  if (who === 'claude') return true
  const path = withoutBak(e.path)
  if (codexSkillPaths().includes(path)) return codex.skill
  if (who === 'antigravity') return codex.antigravity === true
  if (who !== 'codex') return false
  return inCodexHomes(path, codex.homes)
}

/** Nothing but empty objects/arrays (what our removal leaves in a file it created), or blank text. */
function isEmptyRemainder(text: string): boolean {
  if (text.trim() === '') return true
  try {
    const empty = (v: unknown): boolean =>
      v !== null && typeof v === 'object' && Object.values(v as Record<string, unknown>).every(empty)
    return empty(JSON.parse(text))
  } catch {
    return false
  }
}

/** Same content, ignoring formatting and the empty containers our removal can leave behind. */
function sameContent(a: string, b: string): boolean {
  if (a === b) return true
  const prune = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(prune)
    if (v === null || typeof v !== 'object') return v
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const p = prune(x)
      if (p !== null && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length === 0) continue
      out[k] = p
    }
    return out
  }
  try {
    return JSON.stringify(prune(JSON.parse(a))) === JSON.stringify(prune(JSON.parse(b)))
  } catch {
    return a.trim() === b.trim()
  }
}

/**
 * After the surgical removal: put HOME back as the snapshot found it. A file
 * Allow created is deleted once only empty containers are left (if Claude has
 * since written its own data there, that data stays). A file that existed gets
 * its original bytes back when nothing but our entries changed. A folder Allow
 * created is removed once empty.
 *
 * G2a A7: the saved bytes are written back as they were (a Buffer, never text decoded and encoded again), and a file
 * that already holds them is not rewritten. A `.bak` is the user's and stays as it is (`restoreEarlierBackup`).
 */
async function restoreSnapshot(snap: HomeSnapshot, problems: string[], codex: CodexReach, failed: Set<string> = new Set()): Promise<void> {
  assertPrimaryForGlobalWrite('Restore Claude/Codex settings to before Allow')
  const dir = snapshotDir()
  // G2a r2 (Codex 3): a skill Allow created is the skill removers' to judge, by digest. What they kept (the user's
  // edit, whatever it holds) is never taken by the "only empty containers left" rule below.
  const skills = new Set([join(claudeSkillDir(), 'SKILL.md'), join(codexConfigTargets().skill, 'SKILL.md')])
  const claudeJson = claudeConfigTargets().mcpJson
  for (const f of snap.files) {
    if (!inReach(f, codex)) {
      logger.info(`global config: ${f.path} is not covered by the Allow being removed; left as it is`)
      continue
    }
    try {
      // G2a r3 (Codex r2 2): the removers have run; a skill file still there is one they kept, and stays byte for byte
      // (the text comparison below strips whitespace that means something in Markdown). Only a removed one comes back.
      if (skills.has(f.path) && existsSync(f.path)) continue
      if (f.path.endsWith('.bak')) {
        restoreEarlierBackup(f, dir)
        continue
      }
      const before = f.existed ? readFileSync(join(dir, f.saved!)) : null
      // G1b r3: a file that is gone comes back with the mode it had before Allow; owner-only when it holds the Workspace key
      // (`finalModeFor`). RC F1: the mode stored with the snapshot (its copy is 0600); a snapshot from before RC F1 stores
      // none, and its copy kept the file's mode.
      const newMode = f.existed ? (f.mode ?? statSync(join(dir, f.saved!)).mode & 0o777) : undefined
      // What goes there, decided on the file as it is at the moment of the write (G2b r2, Codex 2): never on an earlier look.
      const decide = (now: Buffer | null): Buffer | 'delete' | null => {
        if (before === null) return now !== null && !skills.has(f.path) && isEmptyRemainder(now.toString('utf8')) ? 'delete' : null
        if (now !== null && now.equals(before)) return null
        return now === null || sameContent(now.toString('utf8'), before.toString('utf8')) ? before : null
      }
      if (before !== null && !existsSync(dirname(f.path))) mkdirSync(dirname(f.path), { recursive: true }) // a skill file Workspace wrote over is deleted, then put back
      if (f.path === claudeJson) {
        // Claude's own lock, as every write to .claude.json takes it; busy past the wait is a problem, nothing written.
        await restoreClaudeJson(f.path, decide, newMode)
        continue
      }
      // Compare-and-swap: read, decide, temp, read again, rename (or delete) only if nobody wrote meanwhile.
      const outcome = rewriteFileAtomic(f.path, (now) => {
        const next = decide(now)
        return { out: next === 'delete' ? DELETE_FILE : next, outcome: 'done' as const }
      }, undefined, newMode)
      if (outcome === 'busy') {
        problems.push(`${f.path}: it kept changing while Workspace put it back; press Remove again`)
        failed.add(withoutBak(f.path))
      }
    } catch (err) {
      problems.push(`${f.path}: ${err instanceof Error ? err.message : String(err)}`)
      failed.add(withoutBak(f.path))
    }
  }
  for (const d of snap.dirs) {
    if (!inReach(d, codex)) continue
    try {
      if (!d.existed && existsSync(d.path) && statSync(d.path).isDirectory() && readdirSync(d.path).length === 0) rmdirSync(d.path)
    } catch (err) {
      problems.push(`${d.path}: ${err instanceof Error ? err.message : String(err)}`)
      failed.add(d.path)
    }
  }
}

/**
 * A `.bak` in a snapshot an earlier version took (before G2a its installers wrote `<file>.bak` in HOME). G2a r2 (Codex 4):
 * its bytes can't tell Allow's copy from a fresh copy the user made of the same file, so the `.bak` there now is never
 * deleted or written over. A backup of the user's that Allow overwrote is not lost: when the `.bak` no longer holds it,
 * its bytes from the snapshot are kept in Workspace's own copies (`config-backups`), and the log says where.
 */
function restoreEarlierBackup(f: PathBefore, dir: string): void {
  if (!f.existed || !f.saved) return
  const before = readFileSync(join(dir, f.saved))
  let now: Buffer | null = null
  try {
    now = readFileSync(f.path)
  } catch { /* gone, or unreadable: the older copy is kept either way */ }
  if (now?.equals(before)) return
  logger.info(`global config: ${f.path} is left as it is; the backup it held before Allow is kept at ${keepConfigCopy(f.path, before)}`)
}

/** Security fix 2 (REVIEW-OUTSIDER-SECURITY-CODEX blocker 2): the Codex hook does more than report (codex-hooks.ts
 *  `codexChildApprovalContext` and the PermissionRequest handler): the consent list says so where the person decides. */
export const CODEX_HOOK_APPROVES_LINE = 'If you trust this hook in Codex, it can approve Workspace MCP calls and matching process-inspection commands in Workspace panes without another Codex prompt.'

/** Exactly what "Allow" writes, file by file — the consent screen's list. */
export async function describeGlobalConfigChanges(): Promise<GlobalConfigChange[]> {
  const claude = claudeConfigTargets()
  const changes: GlobalConfigChange[] = [
    { path: claude.mcpJson, change: `Adds one MCP server, "hormesis-workspace", so Claude sessions can use Workspace tools (open a preview, show a notification, start a sibling agent). ${FOLDER_TRUST_LINE}` },
    { path: claude.settings, change: 'Adds hooks (Notification, Stop, SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PreCompact, PostCompact, StopFailure, PermissionRequest, and PermissionDenied on a Claude Code new enough to accept it) that tell Workspace when an agent starts or finishes a turn, needs you or is waiting for approval.' },
    { path: join(claudeSkillDir(), 'SKILL.md'), change: 'Adds a skill that tells Claude how to use the Workspace tools.' },
  ]
  if (await isCodexPresent().catch(() => false)) {
    const codex = codexConfigTargets()
    changes.push(
      { path: codex.config, change: `Adds the same MCP server and a notify program, so Codex turns show up in Workspace. ${CODEX_FOLDER_TRUST_LINE}` },
      { path: codex.hooks, change: `Adds hooks that report when Codex asks for input or approval. ${CODEX_HOOK_APPROVES_LINE}` },
      { path: join(codex.skill, 'SKILL.md'), change: 'Adds the Workspace skill for Codex.' },
    )
  }
  if (await isAntigravityPresent().catch(() => false)) {
    const agy = antigravityConfigTargets()
    changes.push({
      path: agy.mcpConfig,
      change: 'Adds one MCP server, "hormesis-workspace", so Antigravity sessions can use Workspace tools.',
    })
    const skillPath = join(agy.skill, 'SKILL.md')
    if (!changes.some((c) => c.path === skillPath)) {
      changes.push({ path: skillPath, change: 'Adds the Workspace skill for Antigravity.' })
    }
  }
  return changes
}

/** 411: how long a Node lookup waits for the login PATH (a first boot's capture may still be running). */
const LOGIN_PATH_WAIT_MS = 5_000

export async function globalConfigConsentState(): Promise<GlobalConfigConsentState> {
  await adopting?.catch(() => false)
  const r = readRecord()
  const changes = await describeGlobalConfigChanges()
  const secondary = isSecondaryInstance()
  // 411: before Allow the question is "is there a Node to run with"; after it, "did the install go without" (an
  // install whose own entries still work is not blocked, whatever the lookup says today).
  let nodeMissing = false
  if (!secondary) {
    // Either CLI: working Claude entries never hide a Codex that got none.
    if (r?.granted) nodeMissing = nodeMissingSince() !== null
    else {
      await whenLoginEnvReady(LOGIN_PATH_WAIT_MS).catch(() => null)
      nodeMissing = findNodeCommand() === null
    }
  }
  // Any other failure of the last install of either CLI: the panel must not say "Connected" over it.
  const problems = !secondary && r?.granted ? setupProblems() : []
  const codexPresent = changes.some((c) => c.path === codexConfigTargets().config)
  const antigravityPresent = changes.some((c) => c.path === antigravityConfigTargets().mcpConfig)
  // A8: Codex or Antigravity files in the list, not covered by the Allow on record: untouched, and asked about once.
  const uncovered: ConsentProvider[] = [
    ...(!secondary && r?.granted && codexPresent && !covers(r, 'codex') ? ['codex' as const] : []),
    ...(!secondary && r?.granted && antigravityPresent && !covers(r, 'antigravity') ? ['antigravity' as const] : []),
  ]
  const ask = !secondary && (askUpdate(r) || codexQuestionOpen(r) || antigravityQuestionOpen(r))
  return {
    answer: r === null ? 'unasked' : r.granted ? 'allowed' : 'declined',
    at: r?.at ?? null,
    secondary,
    codexPresent,
    ...(antigravityPresent ? { antigravityPresent: true } : {}),
    changes,
    nodeMissing,
    ...(problems.length ? { problems } : {}),
    ...(!secondary && earlierAllow(r) ? { earlierAllow: true } : {}),
    ...(!secondary && (earlierAllow(r) || uncovered.length) ? { askUpdate: ask } : {}),
    ...(uncovered.length ? { uncovered } : {}),
    ...(!secondary ? { cli: await installedClis() } : {}),
    ...(!secondary && r && !r.granted && r.removeUnfinished ? { removeUnfinished: true } : {}),
  }
}

/**
 * 411 "Check again": read the login PATH afresh (an installer may just have changed it), look for Node, and, once the
 * user has allowed the setup, run both installers whatever the lookup said. With a Node they write what was held
 * back; without one they write nothing and report whether the entries that are there still run, so a Node that has
 * gone since the last install shows as missing too. `repaired` is true only when every CLI that applies is connected;
 * `problems` names what is not, one line per CLI.
 */
export async function recheckNodeRuntime(): Promise<{ found: boolean; repaired: boolean; problems: string[] }> {
  if (isSecondaryInstance()) return { found: true, repaired: false, problems: [] }
  await recaptureLoginEnv(LOGIN_PATH_WAIT_MS).catch(() => null)
  const found = findNodeCommand() !== null
  if (!hasGlobalConfigConsent()) return { found, repaired: false, problems: [] }
  // Each installer records its own outcome (node-runtime); a throw is recorded here.
  await installIntoClaude({ withHooks: true, onlyInstallIfMissing: true }).catch((err) => noteSetupOutcome('claude', { nodeMissing: false, problem: String(err) }))
  // A8 (357 G2b): Codex and Antigravity only under an Allow that listed their files.
  if (hasGlobalConfigConsent('codex')) await installIntoCodex({ onlyInstallIfMissing: true }).catch((err) => noteSetupOutcome('codex', { nodeMissing: false, problem: String(err) }))
  if (hasGlobalConfigConsent('antigravity')) await installIntoAntigravity().catch((err) => noteSetupOutcome('antigravity', { nodeMissing: false, problem: String(err) }))
  // Account profiles carry the same entries in their own config folders.
  if (found) void import('./accounts/accounts-ipc').then((m) => m.accountsHost.provisionAll()).catch((err) => logger.warn('account provisioning after the Node check failed:', err))
  const problems = setupProblems()
  const repaired = found && nodeMissingSince() === null && problems.length === 0
  logger.info(`node check: ${found ? 'found' : 'not found'}; ${repaired ? 'every entry written or already working' : `NOT connected${problems.length ? `: ${problems.join('; ')}` : ''}`}`)
  return { found, repaired, problems }
}

/** "Allow these changes": record the answer, then make them. */
/**
 * G2a r2 (R2 round 3 N1, N2): Allow, Remove and Finish removing run one at a time, in the order pressed (any window,
 * Settings or the wizard). Run side by side, an Allow during a Remove left its entries with "no" on record, and a second
 * Remove deleted the snapshot the first was still restoring from, so the removal could never finish.
 */
let consentQueue: Promise<unknown> | null = null
function oneAtATime<T>(op: () => Promise<T>): Promise<T> {
  // Nothing running: it starts now, so its first synchronous step (Remove's "no" record, R2 round 2) is on disk by the
  // time the call returns, as before. Otherwise it starts when the last one pressed has ended, however that ended.
  const run = consentQueue ? consentQueue.then(() => op()) : op()
  const tail = run.then(() => undefined, () => undefined)
  consentQueue = tail
  void tail.then(() => {
    if (consentQueue === tail) consentQueue = null
  })
  return run
}

export function allowGlobalConfig(answer?: GlobalConfigAnswer): Promise<{ ok: boolean; message?: string; nodeMissing?: boolean; stale?: boolean }> {
  return oneAtATime(() => allowNow(answer))
}

async function allowNow(answer?: GlobalConfigAnswer): Promise<{ ok: boolean; message?: string; nodeMissing?: boolean; stale?: boolean }> {
  if (isSecondaryInstance()) return { ok: false, message: 'This is a separate Workspace instance; its main Workspace owns this setup.' }
  if (staleUpdateAnswer(answer)) {
    logger.info(`global config: an update-dialog Allow for list version ${answer?.update} was stale; nothing changed`)
    return { ok: false, stale: true, message: CONSENT_ANSWER_STALE }
  }
  // The snapshot is taken once, before the first write. An Allow over an earlier one (this list again, 1.0.4's, an
  // adopted install) keeps what that one has, or none: HOME already holds Workspace's entries then, and a snapshot of it
  // would make Remove write the skills back (R2 round 2, Sonnet F1).
  // A Remove that has not finished (round 3) keeps what it had too, a snapshot or none: HOME may still hold Workspace's
  // entries, and its snapshot, if any, still describes HOME before the first Allow.
  // A8 (357 G2b): the grant records which CLIs' files the screen listed. A Codex found later is not covered by it.
  const changes = await describeGlobalConfigChanges()
  if (staleUpdateAnswer(answer)) return { ok: false, stale: true, message: CONSENT_ANSWER_STALE } // answered during that look
  const prev = readRecord()
  const grant = providersShown(changes, answer?.shown, prev)
  const keep = prev?.granted || prev?.removeUnfinished || prev?.snapshot
  let snapshot = keep ? prev?.snapshot : takeSnapshot(grant.providers)
  // G2b r2 (Codex 1): Codex covered here for the first time by this Allow, over one that kept its snapshot: its "before"
  // is taken now, before the first write there.
  const codexNow = codexHere({ granted: true, at: 0, via: 'user', ...grant })
  if (keep && codexNow && !codexHere(prev)) snapshot = withCodexBefore(snapshot, prev)
  const agyNow = antigravityHere({ granted: true, at: 0, via: 'user', ...grant })
  if (keep && agyNow && !antigravityHere(prev)) snapshot = withAntigravityBefore(snapshot)
  // G2b r3 (Reviewer r2 1): every home an Allow covered, this one's included, so Remove finishes each (an unfinished Remove's
  // homes too: Workspace's entries may still be there).
  const codexHomes = [...new Set([...codexHomesOf(prev), ...(codexNow ? [codexHomeNow()] : [])])]
  // RC F2 (Kip RC r2 4): the homes an unfinished Remove could not read stay marked through this Allow (Workspace's entries
  // may still be there); the next Remove asks them again before it reports success. Claude's account folders are on their
  // own ledger (`claude-destinations.ts`), which an Allow never touches.
  const codexUnresolved = prev?.codexUnresolved?.length ? { codexUnresolved: prev.codexUnresolved } : {}
  writeRecord({ granted: true, at: Date.now(), via: 'user', ...(snapshot ? { snapshot } : {}), version: GLOBAL_CONFIG_CONSENT_VERSION, providers: grant.providers, shown: grant.shown, codexHomes, ...codexUnresolved })
  await whenLoginEnvReady(LOGIN_PATH_WAIT_MS).catch(() => null)
  const problems: string[] = []
  const claude: Awaited<ReturnType<typeof installIntoClaude>> = await installIntoClaude({ withHooks: true }).catch((err) => ({ mcp: { status: 'error', message: String(err) }, hooks: { status: 'error', message: String(err) } }))
  // 411: "no Node.js" is one notice with its own Check again, not three failure lines.
  const real = (message?: string) => message !== NODE_MISSING_NOTICE
  if (claude.mcp.status === 'error' && real(claude.mcp.message)) problems.push(`Claude MCP: ${claude.mcp.message ?? 'failed'}`)
  if (claude.hooks.status === 'error' && real(claude.hooks.message)) problems.push(`Claude hooks: ${claude.hooks.message ?? 'failed'}`)
  try {
    syncClaudeSkill({ appPath: app.getAppPath() })
  } catch (err) {
    problems.push(`Claude skill: ${err}`)
  }
  // A8: Codex's and Antigravity's files only when the screen listed them.
  const codex: Awaited<ReturnType<typeof installIntoCodex>> | { mcp: { status: 'error' | 'skipped'; message?: string }; nodeMissing?: boolean } = grant.providers.includes('codex')
    ? await installIntoCodex().catch((err) => ({ mcp: { status: 'error' as const, message: String(err) } }))
    : { mcp: { status: 'skipped' } }
  if (codex.mcp.status === 'error' && real(codex.mcp.message)) problems.push(`Codex: ${codex.mcp.message ?? 'failed'}`)
  const agy: Awaited<ReturnType<typeof installIntoAntigravity>> | { mcp: { status: 'error' | 'skipped'; message?: string }; nodeMissing?: boolean } = grant.providers.includes('antigravity')
    ? await installIntoAntigravity().catch((err) => ({ mcp: { status: 'error' as const, message: String(err) } }))
    : { mcp: { status: 'skipped' } }
  if (agy.mcp.status === 'error' && real(agy.mcp.message)) problems.push(`Antigravity: ${agy.mcp.message ?? 'failed'}`)
  const nodeMissing = claude.nodeMissing === true || codex.nodeMissing === true || agy.nodeMissing === true
  logger.info(`global config allowed by the user (list version ${GLOBAL_CONFIG_CONSENT_VERSION}, ${grant.providers.join(' + ')}); ${nodeMissing ? 'no Node.js found, the entries that need it were not written; ' : ''}${problems.length ? problems.join('; ') : nodeMissing ? 'the rest was made' : 'all changes made'}`)
  // R2: folder trust starts now, for the projects the human added (each agent's own folder at its next start).
  backfillFolderTrust()
  if (nodeMissing) return { ok: false, nodeMissing: true, message: [NODE_MISSING_NOTICE, ...problems].join(' · ') }
  return problems.length ? { ok: false, message: problems.join(' · ') } : { ok: true }
}

/** "Not now": nothing new is written, and Workspace stops asking. From the update dialog (`answer.update`), what the
 *  earlier Allow covered stays and only this list's wider writes are declined. From the first-run screen the answer is
 *  no. R2 round 2 (Codex 3): a stale answer changes nothing: an update answer for another version or a question already
 *  answered, or a first-run Not now over an Allow on record (it never replaces a grant or drops its snapshot). */
export function declineGlobalConfig(answer?: GlobalConfigAnswer): { ok: boolean; message?: string; stale?: boolean } {
  if (isSecondaryInstance()) return { ok: true }
  const prev = readRecord()
  if (answer?.update !== undefined) {
    if (!prev || staleUpdateAnswer(answer)) {
      logger.info(`global config: an update-dialog Not now for list version ${answer.update} was stale; nothing changed`)
      return { ok: false, stale: true, message: CONSENT_ANSWER_STALE }
    }
    // A8 (357 G2b): one dialog, one answer: Not now also leaves a newly found Codex untouched, and it is not asked again
    // (the dialog claimed the question, or the screen answered listed Codex's files).
    const codex = codexAnsweredBy(prev, answer)
    const agy = antigravityAnsweredBy(prev, answer)
    const declinedProviders: ConsentProvider[] = [
      ...(codex ? ['codex' as const] : []),
      ...(agy ? ['antigravity' as const] : []),
    ]
    writeRecord({
      ...prev,
      ...(askUpdate(prev) ? { updateDeclined: GLOBAL_CONFIG_CONSENT_VERSION } : {}),
      ...(declinedProviders.length ? { providersDeclined: providersOf([...(prev.providersDeclined ?? []), ...declinedProviders]) } : {}),
    })
    logger.info(`global config: the user kept their earlier Allow and said Not now to ${askUpdate(prev) ? `list version ${GLOBAL_CONFIG_CONSENT_VERSION} (no folder trust)` : ''}${askUpdate(prev) && declinedProviders.length ? ' and ' : ''}${declinedProviders.length ? `${declinedProviders.join(' + ')} files (untouched)` : ''}`)
    return { ok: true }
  }
  if (prev?.granted) {
    logger.info('global config: a first-run Not now arrived over an Allow on record; nothing changed')
    return { ok: false, stale: true, message: CONSENT_ANSWER_STALE }
  }
  // Round 3: the answer is already no, and a Remove is unfinished; a late Not now must not wipe that mark.
  if (prev?.removeUnfinished) {
    logger.info('global config: a first-run Not now arrived over an unfinished Remove; nothing changed')
    return { ok: false, stale: true, message: CONSENT_ANSWER_STALE }
  }
  writeRecord({ granted: false, at: Date.now(), via: 'user', version: GLOBAL_CONFIG_CONSENT_VERSION })
  logger.info('global config declined by the user')
  return { ok: true }
}

/** The undo: take every Workspace entry back out, then record "no". One at a time with Allow (`oneAtATime`). */
export function removeWorkspaceConfig(): Promise<{ ok: boolean; message?: string }> {
  return oneAtATime(removeNow)
}

async function removeNow(): Promise<{ ok: boolean; message?: string }> {
  if (isSecondaryInstance()) return { ok: false, message: 'This is a separate Workspace instance; its main Workspace owns this setup.' }
  // R2 round 2 (Codex 5): "no" is on disk before anything is taken back, so a quit halfway leaves no Allow: no boot
  // refresh, no folder trust, no update question. The snapshot stays in the record until the end, so pressing Remove
  // again can still finish the restore. The undo itself runs as cleanup, which needs no Allow (primary only).
  const prev = readRecord()
  const snapshot = prev?.snapshot
  // G2b r2 (Codex 1): what the grant reached (its CLIs and where their files were), kept in the "no" record so a retry
  // after a quit reaches exactly that and nothing the user made since. G2b r3: every Codex home it covered.
  let reach: GrantReach = { ...(prev?.providers ? { providers: prev.providers } : {}), ...(prev?.shown ? { shown: prev.shown } : {}), codexHomes: codexHomesOf(prev), ...(prev?.codexUnresolved?.length ? { codexUnresolved: prev.codexUnresolved } : {}) }
  const noRecord = (r: GrantReach): ConsentRecord => ({ granted: false, at: Date.now(), via: 'user', version: GLOBAL_CONFIG_CONSENT_VERSION, ...r, ...(snapshot ? { snapshot } : {}), removeUnfinished: true })
  // Round 3: marked unfinished until it ends clean, so a quit or a failure leaves the retry in Settings.
  writeRecord(noRecord(reach))
  let unresolved: string | undefined
  const legacy = !prev?.providers
  if (legacy || prev?.codexUnresolved?.length) {
    // A record from before G2b names no CLIs: Codex's files are Remove's when Workspace's entry is in its config (that
    // Allow wrote it); a Codex config.toml the user made is never touched. G2b r3 (Reviewer r2 2): that entry is the only
    // evidence, and the cleanup takes it away, so the answer is written down before anything is: a retry after a quit or
    // a failure (hooks.json, say) reaches the same home and redoes what is left.
    // G2b r5 (Reviewer r4 2): the homes an earlier try could not read are asked again, wherever CODEX_HOME points now; a
    // record with none asks the home in use (what such a record covered).
    // RC F2 (Kip RC r2 4): with CLIs on the record (an Allow came after the unfinished Remove), the marks it carried are
    // asked the same way; a home the grant covers anyway is cleaned (or kept) with the grant's own.
    const covered = codexHomesOf(reach)
    const asked = !legacy ? (prev?.codexUnresolved ?? []).filter((h) => !covered.includes(h))
      : prev?.codexUnresolved?.length ? prev.codexUnresolved : [codexHomeNow()]
    const installed: string[] = []
    const unknown: string[] = []
    const why: string[] = []
    for (const home of asked) {
      const status = await getCodexInstallStatus(home).catch((err): { mcp: 'error'; why?: string } => ({ mcp: 'error', why: String(err) }))
      if (status.mcp === 'error') {
        unknown.push(home)
        why.push(status.why ?? `${join(home, 'config.toml')} can't be read`)
      } else if (status.mcp === 'installed') installed.push(home)
    }
    if (unknown.length) unresolved = `Codex: ${why.join('; ')}, so Workspace can't tell whether its entries are there; Codex is left as it is until it can be read`
    if (!legacy) {
      // A mark read clean or gone is settled; one with Workspace's entry is cleaned with the grant's homes; one still
      // unknown stays marked, and this Remove is not finished.
      const granted: GrantReach = { ...reach, codexHomes: [...covered, ...installed] }
      delete granted.codexUnresolved
      reach = { ...granted, ...(unknown.length ? { codexUnresolved: unknown } : {}) }
    } else if (unknown.length) {
      // G2b r4 (Reviewer r3 2): unknown is not absent. Whether Workspace's entry is there is not known: Codex stays undecided
      // (no CLIs on the record), nothing of it is touched, and the retry asks these homes again (r5: by name).
      reach = { codexHomes: [], codexUnresolved: unknown }
    } else {
      // Read clean (or gone: nothing of Workspace there), or Workspace's entry is there: then that home is cleaned.
      reach = installed.length
        ? { providers: ['claude', 'codex'], shown: [...claudeFiles(), ...installed.flatMap((h) => codexPathsIn(h).files)], codexHomes: installed }
        : { providers: ['claude'], shown: claudeFiles(), codexHomes: [] }
    }
    writeRecord(noRecord(reach))
  }
  return runAsGlobalCleanup(() => removeAll(snapshot, reach, unresolved))
}

async function removeAll(snapshot: HomeSnapshot | undefined, reach: GrantReach, unresolved?: string): Promise<{ ok: boolean; message?: string }> {
  // G2b r4 (Reviewer r3 2): an undecided Codex is a problem from the start: the snapshot, the unfinished mark and the record
  // with no CLIs stay for the next Remove.
  const problems: string[] = unresolved ? [unresolved] : []
  // G2b r3 (Reviewer r2 1): Codex's files are Remove's in every home the grant covered (CODEX_HOME may have moved between two
  // Allows), and only there: a Codex config.toml the user made after a Claude-only Allow, or in a home no Allow covered,
  // is never touched.
  const codexHomes = codexHomesOf(reach)
  // The removers' safety copy (the file WITH our entries) goes to userData, not a .bak in HOME.
  const backupDir = join(app.getPath('userData'), REMOVED_FOLDER, String(Date.now()))
  // RC F1 (Codex #2 and #5, Opus A1): 0700 folders, a 0600 copy from the first byte. Synchronous, and it throws: a failed
  // copy reaches its caller, which awaits it or not (folder trust's remover calls it without waiting, and sees the
  // throw). Typed as a promise for the removers that await it.
  const backup = (path: string): Promise<void> => {
    privateDir(join(app.getPath('userData'), REMOVED_FOLDER))
    privateDir(backupDir)
    copyPrivateSync(path, join(backupDir, backupFileName(path))) // G2a r2 (Codex 5): one copy per path, never shared
    return Promise.resolve()
  }
  // G2a r3 (Codex r2 3): the account folders first, so a profile whose settings.json is the user's own can give the
  // user's status line back (its restore state may be the one that holds their command).
  const profiles = await claudeProfileDestinations()
  const claude = await removeFromClaude({ backup, statusLineShares: statusLineShares(realOr(claudeConfigTargets().settings), claudeConfigTargets().settings, profiles.visits) })
    .catch((err) => ({ mcp: 'error', hooks: 'error', statusLine: 'error', message: String(err) }))
  if (claude.mcp === 'error' || claude.hooks === 'error' || claude.statusLine === 'error') problems.push(`Claude: ${claude.message ?? 'failed'}`)
  // G2a A5: every other Claude folder Workspace installed into, a forgotten account's included.
  // G2a r4 (Codex r3 1): a settings.json not done keeps every folder that shares it (and may hold its undo state) listed.
  const unfinished = new Set(claude.hooks === 'error' || claude.statusLine === 'error' ? [realOr(claudeConfigTargets().settings)] : [])
  problems.push(...await removeFromClaudeProfiles(backup, profiles, unfinished))
  try {
    if (removeClaudeSkill() === 'kept') logger.info('global config: the Claude skill was edited by the user and is kept')
  } catch (err) {
    problems.push(`Claude skill: ${err}`)
  }
  // Each home: gone (the user deleted it) holds nothing of Workspace; one it can't reach now (a disk not connected, no
  // permission) or could not clean is reported and stays on the record for the next Remove.
  const reached: string[] = []
  const codexLeft = new Set<string>()
  for (const home of codexHomes) {
    const where = pathReach(home)
    if (where.reach === 'gone') {
      logger.info(`global config: the Codex home ${home} is gone; nothing of Workspace is left there`)
      continue
    }
    if (where.reach === 'unreachable') {
      problems.push(`Codex (${home}): can't be reached (${where.why}); Workspace's entries there are still to remove`)
      codexLeft.add(home)
      continue
    }
    reached.push(home)
    const codex = await removeFromCodex({ backup, home, skill: false }).catch((err) => ({ config: 'error', message: String(err) }))
    if (codex.config === 'error') {
      problems.push(`Codex (${home}): ${codex.message ?? 'failed'}`)
      codexLeft.add(home)
    }
  }
  const antigravityCovered = (reach.providers ?? []).includes('antigravity')
  if (antigravityCovered) {
    const agy = await removeFromAntigravity({ backup, keepSharedSkill: true }).catch((err) => ({ mcp: { status: 'error' as const, message: String(err) } }))
    if (agy.mcp.status === 'error') problems.push(`Antigravity: ${agy.mcp.message ?? 'failed'}`)
  }
  if (codexHomes.length || antigravityCovered) {
    // The skill Codex and Antigravity share: once, when the grant covered either.
    try {
      if (removeClaudeSkill(codexConfigTargets().skill) === 'kept') logger.info('global config: the shared agents skill was edited by the user and is kept')
    } catch (err) {
      problems.push(`Shared skill: ${err}`)
      for (const home of reached) codexLeft.add(home)
    }
  } else {
    logger.info('global config: the Allow being removed did not cover Codex or Antigravity files; they are left as they are')
  }
  try {
    // RC F2 (Kip RC r2 5): the copy is waited for, and one that fails stops the change to that file (its rows stay).
    problems.push(...await removeWrittenFolderTrust(backup))
  } catch (err) {
    problems.push(`Folder trust: ${err}`)
  }
  if (snapshot) {
    const failed = new Set<string>()
    await restoreSnapshot(snapshot, problems, { recorded: codexHomes, homes: reached, skill: codexHomes.length > 0 || antigravityCovered, antigravity: antigravityCovered }, failed)
    // A home whose restore failed (its own files, or the skill they share) is still to finish.
    for (const home of reached) if ([...failed].some((p) => inCodexHomes(p, [home]))) codexLeft.add(home)
    if (!problems.length) rmSync(snapshotDir(), { recursive: true, force: true })
  }
  // Kept while its folder is: a Remove that left problems can be pressed again and still restore, as far as this one,
  // and reaches the Codex homes it did not finish (only those: a finished one is never visited again).
  writeRecord({ granted: false, at: Date.now(), via: 'user', version: GLOBAL_CONFIG_CONSENT_VERSION, ...(problems.length ? { ...reach, codexHomes: codexHomes.filter((h) => codexLeft.has(h)), ...(snapshot ? { snapshot } : {}), removeUnfinished: true } : {}) })
  clearSetupOutcomes() // nothing of Workspace is left to be blocked or broken
  logger.info(`global config removed by the user; ${problems.length ? problems.join('; ') : 'all entries removed'}`)
  return problems.length ? { ok: false, message: problems.join(' · ') } : { ok: true }
}

const realOr = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** One account folder for Remove, with the files it cleans there: a file another folder shares (a settings.json linked
 *  to the user's own, or to another profile's) is cleaned once, by the first folder that has it. */
interface ProfileVisit { d: ClaudeDestination; mcp: boolean; settings: boolean; settingsReal: string }

/** G2a r3 (Codex r2 3): the status-line restore states of the account folders whose settings.json is `real` but whose
 *  visit leaves it out, pointed at `settingsPath` (the path the visit that cleans the file edits). Remove restores from
 *  whichever state holds the user's own command. */
function statusLineShares(real: string, settingsPath: string, visits: ProfileVisit[]): StatusLineTarget[] {
  return visits.filter((v) => !v.settings && v.settingsReal === real && v.d.stateKey).map((v) => ({ settingsPath, stateKey: v.d.stateKey! }))
}

/** G2a A5: the account folders Remove visits: every one Workspace recorded before writing there, and every profile the
 *  account list holds now (a profile provisioned before the record existed). G2a r2 (Sonnet 1): each FILE once, so a
 *  profile whose settings.json is the user's own still has its own MCP registry cleaned. `damaged`: the record could
 *  not be read whole (it is reported, and the folders it could not give are still to be cleaned). */
async function claudeProfileDestinations(): Promise<{ visits: ProfileVisit[]; damaged?: string }> {
  const visits: ProfileVisit[] = []
  const defaults = claudeConfigTargets()
  const seenMcp = new Set([realOr(defaults.mcpJson)])
  const seenSettings = new Set([realOr(defaults.settings)])
  const folders = new Set<string>()
  const add = (d: ClaudeDestination): void => {
    const folder = resolve(dirname(d.settings))
    if (folders.has(folder)) return
    folders.add(folder)
    const mcp = realOr(d.mcpJson)
    const settings = realOr(d.settings)
    visits.push({ d, mcp: !seenMcp.has(mcp), settings: !seenSettings.has(settings), settingsReal: settings })
    seenMcp.add(mcp)
    seenSettings.add(settings)
  }
  const recorded = readClaudeDestinations()
  for (const d of recorded.destinations) add(d)
  try {
    const { accountStore } = await import('./accounts/profiles')
    for (const p of accountStore().snapshot().profiles) {
      if (p.configDir) add({ ...claudeFolderFiles(p.configDir), stateKey: p.id })
    }
  } catch (err) {
    logger.warn(`global config: the account list could not be read; Remove visits the recorded folders only: ${err}`)
  }
  return { visits, ...(recorded.damaged ? { damaged: recorded.damaged } : {}) }
}

/** Workspace's MCP entry (with its API key), hooks and status line out of each account folder. A folder the user deleted
 *  holds nothing of ours; one Remove can't reach (a disk not connected, no permission) or could not clean is reported
 *  and stays on the list for the next Remove (round 3's mark stays set). */
async function removeFromClaudeProfiles(backup: (path: string) => Promise<void>, { visits, damaged }: { visits: ProfileVisit[]; damaged?: string }, unfinished: Set<string>): Promise<string[]> {
  const problems: string[] = []
  const cleaned: ClaudeDestination[] = []
  if (damaged) problems.push(`Claude account folders: ${damaged}. A folder Workspace set up for an account you removed may still hold its entries`)
  for (const { d, mcp, settings, settingsReal } of visits) {
    const folder = dirname(d.settings)
    const reach = destinationReach(folder)
    if (reach.reach === 'gone') {
      logger.info(`global config: ${folder} is gone; nothing of Workspace is left there`)
      cleaned.push(d)
      continue
    }
    if (reach.reach === 'unreachable') {
      problems.push(`Claude (${folder}): can't be reached (${reach.why}); Workspace's entries there are still to remove`)
      continue
    }
    const r = await removeFromClaude({
      backup,
      paths: { mcpJson: d.mcpJson, settings: d.settings },
      parts: { mcp, settings },
      ...(d.stateKey ? { statusLine: { settingsPath: d.settings, stateKey: d.stateKey } } : {}),
      ...(settings ? { statusLineShares: statusLineShares(settingsReal, d.settings, visits) } : {}),
    }).catch((err) => ({ mcp: 'error', hooks: 'error', statusLine: 'error', message: String(err) }))
    if (r.hooks === 'error' || r.statusLine === 'error') unfinished.add(settingsReal)
    if (r.mcp === 'error' || r.hooks === 'error' || r.statusLine === 'error') problems.push(`Claude (${folder}): ${r.message ?? 'failed'}`)
    // Its settings.json is shared with a folder whose Remove did not finish: kept, so the retry still has its undo state.
    else if (!settings && unfinished.has(settingsReal)) logger.info(`global config: ${folder} stays listed until ${settingsReal} is done`)
    else cleaned.push(d)
  }
  try {
    forgetClaudeDestinations(cleaned)
  } catch (err) {
    logger.warn(`global config: the list of cleaned Claude folders could not be saved: ${err}`)
  }
  return problems
}

/** Test seam: forget the cached record. */
export function _resetConsentCacheForTests(): void {
  cached = undefined
  adopting = null
  consentQueue = null
}
