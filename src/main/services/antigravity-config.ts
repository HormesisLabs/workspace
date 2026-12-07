import { existsSync, mkdirSync } from 'fs'
import { readFile } from 'fs/promises'
import { homedir } from 'os'
import { dirname, isAbsolute, join } from 'path'
import { isDeepStrictEqual } from 'util'
import { app } from 'electron'
import { getAvailability, probeAvailability } from './agent-adapters'
import { backupConfigFile } from './config-backup'
import { pathReach } from './claude-destinations'
import { removeClaudeSkill, syncClaudeSkill } from './claude-skill-sync'
import { assertPrimaryForGlobalWrite } from './instance'
import { restrictIfKeyed } from './key-holding-files'
import { getLogger } from './logger'
import { staleWorkspaceKey, WORKSPACE_KEY_ENV } from './mcp-entry-key'
import { mcpServerCommand, reclaimsDevServerEntry, resolveNodeCommand } from './mcp-server-entry'
import { isUsableNode, noteSetupOutcome } from './node-runtime'
import { writeSettingsAtomic } from './settings-atomic-write'
import { NODE_MISSING_NOTICE } from '../../shared/global-config-consent'

const logger = getLogger('antigravity-config')

const WORKSPACE_MCP_NAME = 'hormesis-workspace'

export interface AntigravityMcpEntry {
  command: string
  args: string[]
  env?: Record<string, string>
  disabled?: boolean
}

export type AntigravityMergeStatus = 'installed' | 'updated' | 'unchanged' | 'skipped' | 'removed' | 'error'

export interface AntigravityInstallReport {
  mcp: { status: AntigravityMergeStatus; message?: string }
  skill?: { status: AntigravityMergeStatus; message?: string }
  nodeMissing?: boolean
}

export interface AntigravityRemoveReport {
  mcp: { status: AntigravityMergeStatus; message?: string }
  skill?: { status: AntigravityMergeStatus; message?: string }
}

function mcpConfigPath(): string {
  return join(homedir(), '.gemini', 'config', 'mcp_config.json')
}

function sharedSkillDir(): string {
  return join(homedir(), '.agents', 'skills', 'hormesis-workspace')
}

export function antigravityConfigTargets(): { mcpConfig: string; skill: string } {
  return { mcpConfig: mcpConfigPath(), skill: sharedSkillDir() }
}

export async function isAntigravityPresent(): Promise<boolean> {
  try {
    const avail = typeof probeAvailability === 'function'
      ? await probeAvailability(['antigravity'])
      : await getAvailability()
    return avail.some((a) => a.name === 'antigravity' && a.available)
  } catch {
    return false
  }
}

function parseMcpConfig(raw: string, path: string): { ok: true; doc: Record<string, unknown>; servers: Record<string, unknown> } | { ok: false; message: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { ok: false, message: `${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}` }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: `${path} root must be a JSON object` }
  }
  const doc = parsed as Record<string, unknown>
  if (doc.mcpServers !== undefined && (!doc.mcpServers || typeof doc.mcpServers !== 'object' || Array.isArray(doc.mcpServers))) {
    return { ok: false, message: `${path} mcpServers must be a JSON object` }
  }
  const servers = (doc.mcpServers as Record<string, unknown> | undefined) ?? {}
  return { ok: true, doc, servers }
}

function entryWorks(e: Partial<AntigravityMcpEntry> | undefined): boolean {
  return !!e?.command && isAbsolute(e.command) && existsSync(e.command) && !!e.args?.[0] && existsSync(e.args[0])
}

export async function installIntoAntigravity(opts: { force?: boolean; backup?: (path: string) => Promise<void> } = {}): Promise<AntigravityInstallReport> {
  assertPrimaryForGlobalWrite('Install Workspace into Antigravity (mcp_config.json, skill)', process.env, 'antigravity')
  const backup = opts.backup ?? backupConfigFile
  const file = mcpConfigPath()
  const skillDir = sharedSkillDir()

  const nodeCmd = resolveNodeCommand()
  if (!isUsableNode(nodeCmd)) {
    noteSetupOutcome('antigravity', { nodeMissing: true, problem: NODE_MISSING_NOTICE })
    return { mcp: { status: 'skipped', message: NODE_MISSING_NOTICE }, nodeMissing: true }
  }

  const desired = mcpServerCommand()
  const entry: AntigravityMcpEntry = {
    command: desired.command,
    args: [...desired.args],
    env: { ...desired.env },
    disabled: false,
  }

  let mcpStatus: AntigravityMergeStatus = 'unchanged'
  let mcpMessage: string | undefined

  try {
    const where = pathReach(file)
    if (where.reach === 'unreachable') {
      throw new Error(`${file} can't be reached (${where.why})`)
    }

    let doc: Record<string, unknown> = {}
    let servers: Record<string, unknown> = {}
    let existed = false
    let rawBefore = ''

    if (where.reach === 'present') {
      existed = true
      rawBefore = await readFile(file, 'utf8')
      const parsed = parseMcpConfig(rawBefore, file)
      if (!parsed.ok) {
        noteSetupOutcome('antigravity', { nodeMissing: false, problem: parsed.message })
        return { mcp: { status: 'error', message: parsed.message } }
      }
      doc = parsed.doc
      servers = { ...parsed.servers }
    }

    const existing = servers[WORKSPACE_MCP_NAME] as Partial<AntigravityMcpEntry> | undefined
    const desiredKey = desired.env[WORKSPACE_KEY_ENV]

    if (!existing) {
      servers[WORKSPACE_MCP_NAME] = entry
      mcpStatus = 'installed'
    } else if (
      opts.force ||
      !entryWorks(existing) ||
      (existing.args?.[0] && reclaimsDevServerEntry(existing.args[0], desired.args[0], { packaged: app.isPackaged, platform: process.platform }))
    ) {
      if (isDeepStrictEqual(existing, entry)) {
        mcpStatus = 'unchanged'
      } else {
        servers[WORKSPACE_MCP_NAME] = entry
        mcpStatus = 'updated'
      }
    } else if (desiredKey && staleWorkspaceKey(existing.env, desiredKey)) {
      servers[WORKSPACE_MCP_NAME] = {
        ...existing,
        env: { ...(existing.env ?? {}), [WORKSPACE_KEY_ENV]: desiredKey },
      }
      mcpStatus = 'updated'
    } else {
      mcpStatus = 'unchanged'
    }

    if (mcpStatus === 'installed' || mcpStatus === 'updated') {
      if (existed) await backup(file)
      mkdirSync(dirname(file), { recursive: true })
      const next = JSON.stringify({ ...doc, mcpServers: servers }, null, 2) + '\n'
      writeSettingsAtomic(file, next)
    } else if (existed) {
      restrictIfKeyed(file, rawBefore)
    }
  } catch (err) {
    mcpStatus = 'error'
    mcpMessage = err instanceof Error ? err.message : String(err)
  }

  let skillResult: { status: AntigravityMergeStatus; message?: string } | undefined
  if (mcpStatus !== 'error') {
    try {
      const synced = syncClaudeSkill({
        appPath: app.getAppPath(),
        targetDirOverride: skillDir,
        consent: 'antigravity',
      })
      skillResult = {
        status: synced.status === 'wrote' ? 'installed' : synced.status === 'skipped' || synced.status === 'kept' ? 'unchanged' : 'skipped',
      }
    } catch (err) {
      skillResult = { status: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }

  const problem = mcpStatus === 'error'
    ? mcpMessage ?? 'MCP install failed'
    : skillResult?.status === 'error'
      ? skillResult.message ?? 'Skill install failed'
      : null
  noteSetupOutcome('antigravity', { nodeMissing: false, problem })

  logger.info(`installIntoAntigravity: mcp=${mcpStatus}${skillResult ? ` skill=${skillResult.status}` : ''}`)
  return {
    mcp: { status: mcpStatus, ...(mcpMessage ? { message: mcpMessage } : {}) },
    ...(skillResult ? { skill: skillResult } : {}),
  }
}

export async function removeFromAntigravity(opts: { backup?: (path: string) => Promise<void>; keepSharedSkill?: boolean } = {}): Promise<AntigravityRemoveReport> {
  assertPrimaryForGlobalWrite('Remove Workspace from Antigravity (mcp_config.json, skill)', process.env, 'antigravity')
  const backup = opts.backup ?? backupConfigFile
  const file = mcpConfigPath()
  const skillDir = sharedSkillDir()

  let mcpStatus: AntigravityMergeStatus = 'unchanged'
  let mcpMessage: string | undefined

  try {
    const where = pathReach(file)
    if (where.reach === 'unreachable') {
      throw new Error(`${file} can't be reached (${where.why})`)
    }
    if (where.reach === 'present') {
      const raw = await readFile(file, 'utf8')
      const parsed = parseMcpConfig(raw, file)
      if (!parsed.ok) {
        return { mcp: { status: 'error', message: parsed.message } }
      }
      if (WORKSPACE_MCP_NAME in parsed.servers) {
        await backup(file)
        const nextServers = { ...parsed.servers }
        delete nextServers[WORKSPACE_MCP_NAME]
        const next = JSON.stringify({ ...parsed.doc, mcpServers: nextServers }, null, 2) + '\n'
        writeSettingsAtomic(file, next)
        mcpStatus = 'removed'
      }
    }
  } catch (err) {
    mcpStatus = 'error'
    mcpMessage = err instanceof Error ? err.message : String(err)
  }

  let skillResult: { status: AntigravityMergeStatus; message?: string }
  if (opts.keepSharedSkill) {
    skillResult = { status: 'skipped' }
  } else {
    try {
      const res = removeClaudeSkill(skillDir)
      skillResult = { status: res === 'removed' ? 'removed' : 'unchanged' }
    } catch (err) {
      skillResult = { status: 'error', message: err instanceof Error ? err.message : String(err) }
    }
  }

  logger.info(`removeFromAntigravity: mcp=${mcpStatus} skill=${skillResult.status}`)
  return {
    mcp: { status: mcpStatus, ...(mcpMessage ? { message: mcpMessage } : {}) },
    skill: skillResult,
  }
}

export async function getAntigravityInstallStatus(): Promise<{ present: boolean; mcpConfigured: boolean; skillConfigured: boolean; why?: string }> {
  const present = await isAntigravityPresent()
  const file = mcpConfigPath()
  const skillFile = join(sharedSkillDir(), 'SKILL.md')
  const skillConfigured = existsSync(skillFile)
  let mcpConfigured = false
  let why: string | undefined

  const where = pathReach(file)
  if (where.reach === 'unreachable') {
    return { present, mcpConfigured: false, skillConfigured, why: `${file} can't be reached (${where.why})` }
  }
  if (where.reach === 'present') {
    try {
      const parsed = parseMcpConfig(await readFile(file, 'utf8'), file)
      if (parsed.ok) mcpConfigured = WORKSPACE_MCP_NAME in parsed.servers
      else why = parsed.message
    } catch (err) {
      why = err instanceof Error ? err.message : String(err)
    }
  }

  return { present, mcpConfigured, skillConfigured, ...(why ? { why } : {}) }
}
