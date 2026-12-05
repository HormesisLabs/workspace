import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'fs'
import { createHash, randomBytes } from 'crypto'
import { dirname, join } from 'path'
import { homedir } from 'os'
import { app } from 'electron'
import { assertPrimaryForGlobalWrite } from './instance'
import type { ConsentProvider } from '../../shared/global-config-consent'
import { SHIPPED_SKILL_DIGESTS } from './skill-shipped-digests'

/**
 * Syncs our bundled SKILL.md to `~/.claude/skills/hormesis-workspace/SKILL.md`
 * (and, for Codex, `~/.agents/skills/hormesis-workspace/SKILL.md`) so any agent
 * session the user spawns auto-loads it and knows how to drive the workspace via
 * MCP. Runs at Allow and on each consented boot.
 *
 * Idempotent + content-hashed: if the user's installed copy already matches
 * the bundled bytes we skip the write entirely (no inode churn, no atime
 * surprise for file watchers).
 *
 * Atomic write via temp+rename so a crash mid-write can't leave a truncated
 * skill on disk that breaks Claude's frontmatter parser.
 *
 * G2a A6 (357 pre-release): refresh and Remove touch only the file Workspace wrote. Each write is recorded first in a
 * ledger in userData (the file's SHA-256 and the folders the write made), and a copy counts as Workspace's only when its
 * bytes match a recorded write, the bundled file, or a SKILL.md Workspace shipped before the ledger existed
 * (`skill-shipped-digests.ts`). An edited SKILL.md is the user's: it is neither refreshed nor removed. Remove deletes the
 * one file, never the folder with what else is in it, and a folder Workspace made goes only once it is empty.
 */

export interface SyncResult {
  /** 'wrote' = installed for the first time or updated; 'skipped' = identical
   *  bytes already on disk; 'kept' = the copy there is not one Workspace wrote
   *  (the user edited it), so it stays as it is; 'missing-source' = bundled
   *  SKILL.md not found (dev path mismatch or packaging regression — logged,
   *  otherwise no-op). */
  status: 'wrote' | 'skipped' | 'kept' | 'missing-source'
  targetPath: string
}

interface SyncOptions {
  /** App root (in dev: project root; in packaged: app.asar path). */
  appPath: string
  /** Another target dir: Codex's skill folder, or a test/secondary's own folder. */
  targetDirOverride?: string
  /** The write ledger; default `<userData>/workspace-skill-writes.json`. Null: none (only shipped digests count). */
  ledgerFile?: string | null
  /** RC F2 (Kip RC r2 3): the override is that CLI's shared skill folder (Codex's `~/.agents/skills`), written only under
   *  its consent, asked here in the synchronous step that writes. Unset with an override: a test's or a secondary's own. */
  consent?: ConsentProvider
}

const SKILL_NAME = 'hormesis-workspace'
const SKILL_FILE = 'SKILL.md'
const LEDGER_NAME = 'workspace-skill-writes.json'

/** One SKILL.md Workspace wrote: the digest of the bytes it wrote, and the folders that write created (deepest first). */
interface SkillWrite { sha256: string; madeDirs: string[] }
interface SkillLedger { files: Record<string, SkillWrite> }

function defaultTargetDir(): string {
  return join(homedir(), '.claude', 'skills', SKILL_NAME)
}

function defaultLedgerFile(): string | null {
  try {
    return join(app.getPath('userData'), LEDGER_NAME)
  } catch {
    return null // no Electron app (a plain unit test): only shipped digests count
  }
}

function ledgerFileOf(opt: string | null | undefined): string | null {
  return opt === undefined ? defaultLedgerFile() : opt
}

function readLedger(file: string | null): SkillLedger {
  if (!file) return { files: {} }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<SkillLedger>
    return raw && typeof raw.files === 'object' && raw.files !== null ? { files: raw.files } : { files: {} }
  } catch {
    return { files: {} }
  }
}

/** Temp + rename in userData, so a crash leaves the old ledger or the new one. */
function writeLedger(file: string | null, ledger: SkillLedger): void {
  if (!file) return
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
  renameSync(tmp, file)
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** Bytes Workspace wrote: a recorded write, the bundled file, or a SKILL.md Workspace shipped before the ledger. */
function isWorkspaceCopy(bytes: Buffer, entry: SkillWrite | undefined, bundled?: string): boolean {
  const d = sha256(bytes)
  return d === entry?.sha256 || d === bundled || SHIPPED_SKILL_DIGESTS.has(d)
}

/** This build's SKILL.md digest: a copy with exactly these bytes is what Workspace writes, recorded or not. */
function bundledDigest(appPath?: string): string | undefined {
  try {
    return sha256(readFileSync(join(appPath ?? app.getAppPath(), 'resources', 'skill', SKILL_FILE)))
  } catch {
    return undefined
  }
}

/** The folders a `mkdir -p` of `dir` would make, deepest first. */
function missingDirs(dir: string): string[] {
  const out: string[] = []
  for (let d = dir; !existsSync(d) && dirname(d) !== d; d = dirname(d)) out.push(d)
  return out
}

export function syncClaudeSkill(opts: SyncOptions): SyncResult {
  // Bundled location: resources/skill/SKILL.md. Same path in dev and packaged
  // — electron-builder's `files:` includes `resources/skill/**` so the file
  // ends up inside app.asar at the same relative path.
  const sourcePath = join(opts.appPath, 'resources', 'skill', SKILL_FILE)
  // The global skill folder is shared config; an explicit override (E2E, a
  // secondary's own userData) is not.
  if (!opts.targetDirOverride) assertPrimaryForGlobalWrite('Claude skill install')
  else if (opts.consent) assertPrimaryForGlobalWrite(`${opts.consent === 'codex' ? 'Codex' : 'Claude'} skill install`, process.env, opts.consent)
  const targetDir = opts.targetDirOverride ?? defaultTargetDir()
  const targetPath = join(targetDir, SKILL_FILE)

  if (!existsSync(sourcePath)) {
    return { status: 'missing-source', targetPath }
  }

  const sourceBytes = readFileSync(sourcePath)
  const digest = sha256(sourceBytes)
  const ledgerFile = ledgerFileOf(opts.ledgerFile)
  const ledger = readLedger(ledgerFile)
  const entry = ledger.files[targetPath]
  let present = false
  if (existsSync(targetPath)) {
    present = true
    let targetBytes: Buffer
    try {
      targetBytes = readFileSync(targetPath)
    } catch {
      return { status: 'kept', targetPath } // can't be read, so it can't be shown to be ours: left as it is
    }
    if (targetBytes.equals(sourceBytes)) {
      // Ours now, whoever wrote it (an install from before the ledger): recorded, so Remove can take it back.
      if (entry?.sha256 !== digest) {
        ledger.files[targetPath] = { sha256: digest, madeDirs: entry?.madeDirs ?? [] }
        writeLedger(ledgerFile, ledger)
      }
      return { status: 'skipped', targetPath }
    }
    if (!isWorkspaceCopy(targetBytes, entry, digest)) return { status: 'kept', targetPath }
  }

  // Recorded BEFORE the write: a crash after the rename must not leave bytes no ledger or shipped digest knows. The
  // folders a first write makes are recorded with it; a refresh keeps the ones its first write made.
  const madeDirs = present ? entry?.madeDirs ?? [] : missingDirs(dirname(targetPath))
  ledger.files[targetPath] = { sha256: digest, madeDirs }
  writeLedger(ledgerFile, ledger)
  mkdirSync(dirname(targetPath), { recursive: true })
  const tmpPath = writeNewTemp(dirname(targetPath), sourceBytes)
  try {
    renameSync(tmpPath, targetPath)
  } catch (err) {
    rmSync(tmpPath, { force: true })
    throw err
  }
  return { status: 'wrote', targetPath }
}

/**
 * G2a r2 (Codex 2): the temp file beside the skill is one this write creates (`wx`: never an existing file), under a name
 * no one else uses, so a file of the user's (a `SKILL.md.tmp` draft) is never truncated or renamed over SKILL.md.
 * A write that fails removes only its own temp file.
 */
function writeNewTemp(dir: string, bytes: Buffer): string {
  for (let attempt = 0; ; attempt++) {
    const tmp = join(dir, `.${SKILL_FILE}.hw-${process.pid}-${randomBytes(6).toString('hex')}.tmp`)
    let fd: number
    try {
      fd = openSync(tmp, 'wx', 0o644)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && attempt < 8) continue
      throw err
    }
    try {
      for (let off = 0; off < bytes.length;) off += writeSync(fd, bytes, off)
    } catch (err) {
      closeSync(fd)
      rmSync(tmp, { force: true })
      throw err
    }
    closeSync(fd)
    return tmp
  }
}

/** Where the Claude skill lives, for the consent screen. */
export function claudeSkillDir(): string {
  return defaultTargetDir()
}

/**
 * Undo of syncClaudeSkill (F1, G2a A6): deletes SKILL.md only when its bytes are a copy Workspace wrote, and nothing
 * else in its folder. Then each folder Workspace's write made goes, deepest first, once it is empty; an install from
 * before the ledger leaves its folders (Allow's snapshot removes the ones it created). 'kept': the user's edited copy
 * stays.
 */
export function removeClaudeSkill(targetDir: string = defaultTargetDir(), opts: { ledgerFile?: string | null; appPath?: string } = {}): 'removed' | 'absent' | 'kept' {
  assertPrimaryForGlobalWrite('Remove the Workspace skill')
  const target = join(targetDir, SKILL_FILE)
  const ledgerFile = ledgerFileOf(opts.ledgerFile)
  const ledger = readLedger(ledgerFile)
  const entry = ledger.files[target]
  let outcome: 'removed' | 'absent' | 'kept' = 'absent'
  if (existsSync(target)) {
    if (!isWorkspaceCopy(readFileSync(target), entry, bundledDigest(opts.appPath))) outcome = 'kept'
    else {
      unlinkSync(target)
      outcome = 'removed'
    }
  }
  // G2a r2 (Codex 3): only folders the ledger says Workspace made; with no record, no folder is Workspace's to remove.
  if (outcome !== 'kept' && entry) {
    for (const dir of entry.madeDirs) {
      try {
        if (existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dir).length === 0) rmdirSync(dir)
      } catch { /* not empty after all, or not ours to remove: it stays */ }
    }
  }
  if (entry) {
    delete ledger.files[target]
    writeLedger(ledgerFile, ledger)
  }
  return outcome
}
