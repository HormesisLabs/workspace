import { readFile, readdir, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import { getLogger } from './logger'

/**
 * Background-agent discovery. Claude Code's persistent agents live as
 * markdown files at ~/.claude/agents/<name>.md — frontmatter has the
 * agent name + description + tools, body is the system prompt.
 *
 * We parse just enough to surface them in the workspace pill: name,
 * one-line description, optional tools list. We don't try to detect
 * "is it currently running" here — that's a process-tree question
 * answered by claude-discovery + tab-store correlation in the
 * renderer.
 */

const logger = getLogger('background-agents')
const AGENTS_DIR = join(homedir(), '.claude', 'agents')

export interface RegisteredAgent {
  name: string
  /** First line of description, ≤200 chars. Null if not present. */
  description: string | null
  /** Comma-separated tool list from frontmatter, when present. */
  tools: string | null
  /** Absolute path to the .md file. */
  configPath: string
  /** mtime so the UI can decide whether to re-render. */
  mtimeMs: number
}

/**
 * Very small YAML-ish frontmatter parser — handles the common forms
 * Claude Code uses (key: value, with quoted values). No full YAML
 * dependency to keep this lean.
 */
function parseFrontmatter(text: string): Record<string, string> {
  const fm: Record<string, string> = {}
  const match = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n/)
  if (!match) return fm
  for (const raw of match[1].split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const key = line.slice(0, idx).trim()
    let value = line.slice(idx + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    fm[key] = value
  }
  return fm
}

export async function listRegisteredAgents(): Promise<RegisteredAgent[]> {
  if (!existsSync(AGENTS_DIR)) return []
  let entries: string[]
  try {
    entries = await readdir(AGENTS_DIR)
  } catch (err) {
    logger.debug(`readdir failed ${AGENTS_DIR}: ${err}`)
    return []
  }
  const out: RegisteredAgent[] = []
  for (const file of entries) {
    if (!file.endsWith('.md')) continue
    const fullPath = join(AGENTS_DIR, file)
    try {
      const [text, st] = await Promise.all([readFile(fullPath, 'utf8'), stat(fullPath)])
      const fm = parseFrontmatter(text)
      const name = fm.name ?? file.replace(/\.md$/, '')
      const descLine =
        fm.description?.split('\n')[0].slice(0, 200) ?? null
      out.push({
        name,
        description: descLine,
        tools: fm.tools ?? null,
        configPath: fullPath,
        mtimeMs: st.mtimeMs,
      })
    } catch (err) {
      logger.debug(`failed to parse ${fullPath}: ${err}`)
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}
