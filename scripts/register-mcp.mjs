#!/usr/bin/env node
/**
 * Register the hormesis-workspace MCP server with Claude Code by editing
 * ~/.claude.json. Idempotent — running twice does the right thing.
 *
 * After registration, any `claude` session can use the workspace tools.
 * Project-awareness is automatic via the cwd Claude is launched in.
 */
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const REPO_ROOT = resolve(__dirname, '..')
const SERVER_PATH = join(REPO_ROOT, 'dist', 'mcp-server', 'server.js')

if (!existsSync(SERVER_PATH)) {
  console.error('MCP server bundle not found at:', SERVER_PATH)
  console.error('Run `npm run build:mcp` first.')
  process.exit(1)
}

// Windows panes are pinned to CLAUDE_CONFIG_DIR=~/.claude by the app, so
// claude reads ~/.claude/.claude.json there; macOS/Linux use the default
// ~/.claude.json. Mirror pty-manager / claude-paths.ts so this dev helper
// writes the file claude actually reads.
const CONFIG_PATH =
  process.platform === 'win32'
    ? join(homedir(), '.claude', '.claude.json')
    : join(homedir(), '.claude.json')
let config = {}

if (existsSync(CONFIG_PATH)) {
  try {
    config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
  } catch (err) {
    console.error('Could not parse ~/.claude.json:', err)
    process.exit(1)
  }
  // Backup before mutating
  const backup = `${CONFIG_PATH}.bak.${Date.now()}`
  copyFileSync(CONFIG_PATH, backup)
  console.log(`Backed up existing config to ${backup}`)
}

config.mcpServers = config.mcpServers ?? {}
config.mcpServers['hormesis-workspace'] = {
  // Without `type: "stdio"` claude silently drops the entry.
  type: 'stdio',
  command: 'node',
  args: [SERVER_PATH],
  env: {},
}

writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2))
console.log('✓ Registered hormesis-workspace MCP server.')
console.log('  Server entry:', SERVER_PATH)
console.log('  Restart any running `claude` session to pick up the tools.')
console.log('')
console.log('Try:  workspace.getCurrentProject  workspace.tasks.list  workspace.tasks.add')
