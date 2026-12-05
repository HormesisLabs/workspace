import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'

/**
 * G1b A15, round 2 (PM ruling on REVIEW-G1B-CODEX): the installed MCP entry keeps the Workspace key in its env, and
 * the key is never rotated, so a running MCP server keeps working. Instead every file Workspace writes that holds the
 * key (`.claude.json`, a profile's, Codex's config.toml, an older `.bak` beside one) is owner-only: 0600, or a
 * stricter mode it already has. An existing world-readable `.claude.json` is tightened only when it holds the key. Real installers,
 * api-auth and config writers on temp folders, umask 022. Modules are re-imported per test (no test-only export).
 */

const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-g1b-a15-home-'))
  process.env.HOME = HOME
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-g1b-a15-ud-')) }
})

vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, isPackaged: false, getAppPath: () => join(USER_DATA, 'app') } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))

const KEY = 'b'.repeat(64) // the key this install already has
const KEY_FILE = join(USER_DATA, 'api-key')
const SERVER = join(USER_DATA, 'server.js') // an installed server that routes by pane (F4d)
const CLAUDE_JSON = join(HOME, '.claude.json')
const PROFILE = join(HOME, '.claude-accounts', 'acct_g1b')
const previousUmask = process.umask(0o022)

afterAll(() => {
  process.umask(previousUmask)
  rmSync(HOME, { recursive: true, force: true })
  rmSync(USER_DATA, { recursive: true, force: true })
})

async function fresh(): Promise<{ claude: typeof import('./claude-config'); auth: typeof import('./api-auth') }> {
  vi.resetModules()
  return { claude: await import('./claude-config'), auth: await import('./api-auth') }
}

const mode = (p: string): number => statSync(p).mode & 0o777
const entry = (args: string[]) => ({ type: 'stdio', command: process.execPath, args, env: { HORMESIS_API_KEY: KEY } })
const claudePaths = { mcpJson: CLAUDE_JSON, settings: join(HOME, '.claude', 'settings.json') }

beforeEach(() => {
  for (const f of [CLAUDE_JSON, `${CLAUDE_JSON}.bak`]) rmSync(f, { force: true })
  rmSync(PROFILE, { recursive: true, force: true })
  writeFileSync(KEY_FILE, KEY, { mode: 0o600 })
  writeFileSync(SERVER, 'const k = process.env.HORMESIS_API_KEY_PATH\n')
})

describe('G1b A15: files that hold the Workspace key are owner-only', () => {
  it('an upgraded 0644 ~/.claude.json with a working entry is tightened, not rewritten; the key is not rotated', async () => {
    const text = JSON.stringify({ numStartups: 3, mcpServers: { 'hormesis-workspace': entry([SERVER]) } })
    writeFileSync(CLAUDE_JSON, text, { mode: 0o644 })
    const { claude, auth } = await fresh()
    const r = await claude.installIntoClaude({ withHooks: false, onlyInstallIfMissing: true, paths: claudePaths })
    expect(r.mcp.status).toBe('unchanged')
    expect(mode(CLAUDE_JSON)).toBe(0o600)
    expect(readFileSync(CLAUDE_JSON, 'utf8')).toBe(text)
    // No rotation: a running MCP server that read this key keeps working.
    expect(auth.getApiKey()).toBe(KEY)
    expect(readFileSync(KEY_FILE, 'utf8')).toBe(KEY)
  })

  it('adding the entry to a 0644 ~/.claude.json publishes it 0600; no .bak is written beside it (G2a)', async () => {
    writeFileSync(CLAUDE_JSON, JSON.stringify({ numStartups: 1 }), { mode: 0o644 })
    const { claude } = await fresh()
    const r = await claude.installIntoClaude({ withHooks: false, paths: claudePaths })
    expect(r.mcp.status).toBe('installed')
    expect(mode(CLAUDE_JSON)).toBe(0o600)
    expect(JSON.parse(readFileSync(CLAUDE_JSON, 'utf8')).mcpServers['hormesis-workspace'].env).toEqual({ HORMESIS_API_KEY: KEY })
    expect(existsSync(`${CLAUDE_JSON}.bak`)).toBe(false)
  })

  it('rewriting an outdated keyed entry: the file and an older 0644 .bak that holds the key are 0600', async () => {
    const old = JSON.stringify({ mcpServers: { 'hormesis-workspace': entry([join(USER_DATA, 'gone.js')]) } })
    writeFileSync(CLAUDE_JSON, old, { mode: 0o644 })
    writeFileSync(`${CLAUDE_JSON}.bak`, old, { mode: 0o644 }) // what an earlier version's installer left
    const { claude } = await fresh()
    const r = await claude.installIntoClaude({ withHooks: false, paths: claudePaths })
    expect(r.mcp.status).toBe('updated')
    expect(mode(CLAUDE_JSON)).toBe(0o600)
    expect(readFileSync(`${CLAUDE_JSON}.bak`, 'utf8')).toContain(KEY)
    expect(mode(`${CLAUDE_JSON}.bak`)).toBe(0o600)
  })

  it('a stricter mode stays stricter', async () => {
    writeFileSync(CLAUDE_JSON, JSON.stringify({ mcpServers: { 'hormesis-workspace': entry([SERVER]) } }), { mode: 0o400 })
    const { claude } = await fresh()
    await claude.installIntoClaude({ withHooks: false, onlyInstallIfMissing: true, paths: claudePaths })
    expect(mode(CLAUDE_JSON)).toBe(0o400)
  })

  it('a profile .claude.json Workspace creates is 0600 under umask 022, and carries the key', async () => {
    const { claude } = await fresh()
    mkdirSync(PROFILE, { recursive: true })
    const mcpJson = join(PROFILE, '.claude.json')
    await claude.installIntoClaude({ withHooks: false, paths: { mcpJson, settings: join(PROFILE, 'settings.json') } })
    expect(mode(mcpJson)).toBe(0o600)
    expect(JSON.parse(readFileSync(mcpJson, 'utf8')).mcpServers['hormesis-workspace'].env).toEqual({ HORMESIS_API_KEY: KEY })
  })

  it('folder trust and carried defaults (replaceFile): a keyed .claude.json becomes 0600, a key-free one keeps 0644', async () => {
    vi.resetModules()
    const { replaceFile } = await import('./accounts/claude-config-file')
    const keyed = JSON.stringify({ projects: {}, mcpServers: { 'hormesis-workspace': entry([SERVER]) } }, null, 2)
    writeFileSync(CLAUDE_JSON, keyed, { mode: 0o644 })
    replaceFile(CLAUDE_JSON, keyed)
    expect(mode(CLAUDE_JSON)).toBe(0o600)
    const other = join(HOME, 'other.json')
    writeFileSync(other, '{}', { mode: 0o644 })
    replaceFile(other, JSON.stringify({ projects: {} }))
    expect(mode(other)).toBe(0o644)
  })

  it('Codex config.toml (rewriteCodexConfig): keyed output is 0600, key-free output keeps its mode', async () => {
    vi.resetModules()
    const { rewriteCodexConfig } = await import('./codex-config-file')
    const toml = join(HOME, 'config.toml')
    writeFileSync(toml, 'model = "o4"\n', { mode: 0o644 })
    rewriteCodexConfig(toml, (raw) => ({ out: `${raw}\n[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node"\nenv = { HORMESIS_API_KEY = "${KEY}" }\nenv_vars = ["HORMESIS_API_PORT", "HORMESIS_API_KEY_PATH"]\n`, outcome: 'w' }))
    expect(mode(toml)).toBe(0o600)
    const plain = join(HOME, 'plain.toml')
    writeFileSync(plain, 'model = "o4"\n', { mode: 0o644 })
    rewriteCodexConfig(plain, (raw) => ({ out: `${raw}env_vars = ["HORMESIS_API_KEY_PATH"]\n`, outcome: 'w' }))
    expect(mode(plain)).toBe(0o644)
  })

  it('what counts as holding the key: a value under HORMESIS_API_KEY, in JSON or TOML; never the _PATH name', async () => {
    const leaf = './key-holding-files' // through a variable: the module is new, so the RED run on the base still loads this file
    const m = (await import(leaf)) as typeof import('./key-holding-files')
    expect(m.holdsApiKey(`{"env": {"HORMESIS_API_KEY": "${KEY}"}}`)).toBe(true)
    expect(m.holdsApiKey(`env = { HORMESIS_API_KEY = "${KEY}" }`)).toBe(true)
    expect(m.holdsApiKey('env_vars = ["HORMESIS_API_KEY_PATH"]')).toBe(false)
    expect(m.holdsApiKey(`{"HORMESIS_API_KEY_PATH": "${'/x'.repeat(20)}"}`)).toBe(false)
    expect(m.holdsApiKey('{"numStartups": 3}')).toBe(false)
    expect(existsSync(KEY_FILE)).toBe(true)
  })

  // G1b r6 (REVIEW-G1B-R5-CODEX): a value under the name, in every TOML string form, is the key; only the name itself is not.
  it('a value assigned to HORMESIS_API_KEY in every TOML string form counts; the name in env_vars does not', async () => {
    const leaf = './key-holding-files'
    const m = (await import(leaf)) as typeof import('./key-holding-files')
    expect(m.holdsApiKey(`env = { HORMESIS_API_KEY = """${KEY}""" }`)).toBe(true)
    expect(m.holdsApiKey(`env = { HORMESIS_API_KEY = '''${KEY}''' }`)).toBe(true)
    expect(m.holdsApiKey(`[mcp_servers.hormesis-workspace.env]\nHORMESIS_API_KEY = """\n${KEY.slice(0, 32)}\\\n  ${KEY.slice(32)}"""\n`)).toBe(true)
    expect(m.holdsApiKey(`[mcp_servers.hormesis-workspace.env]\nHORMESIS_API_KEY = '''\n${KEY}'''\n`)).toBe(true)
    expect(m.holdsApiKey(`mcp_servers.hormesis-workspace.env.HORMESIS_API_KEY = '${KEY}'`)).toBe(true)
    expect(m.holdsApiKey(`"HORMESIS_API_KEY" = "${KEY}"`)).toBe(true)
    expect(m.holdsApiKey('env_vars = ["HORMESIS_API_KEY", "HORMESIS_API_KEY_PATH"]')).toBe(false)
    expect(m.holdsApiKey('env_vars = [\n  "HORMESIS_API_PORT",\n  "HORMESIS_API_KEY_PATH",\n]\n')).toBe(false)
  })

  // REVIEW-G1B-R5-CODEX's table: a file put back where none is (Remove's rewriteFileAtomic with the saved 0644 as newMode).
  it('Kip\'s table: JSON, TOML quoted, TOML triple-quoted basic and literal hold the key (0600); the key-path name alone keeps 0644', async () => {
    vi.resetModules()
    const { rewriteFileAtomic } = await import('./settings-atomic-write')
    const Q3 = '"'.repeat(3)
    const L3 = "'".repeat(3)
    const toml = (value: string) => `[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node"\nenv_vars = ["HORMESIS_API_PORT", "HORMESIS_API_KEY_PATH"]\n\n[mcp_servers.hormesis-workspace.env]\nHORMESIS_API_KEY = ${value}\n`
    const rows: Array<[string, string, number]> = [
      ['JSON with the key', JSON.stringify({ mcpServers: { 'hormesis-workspace': entry([SERVER]) } }), 0o600],
      ['TOML, quoted', toml(`"${KEY}"`), 0o600],
      ['TOML, triple-quoted basic', toml(`${Q3}${KEY}${Q3}`), 0o600],
      ['TOML, triple-quoted literal', toml(`${L3}${KEY}${L3}`), 0o600],
      ['TOML, the key-path name only', '[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node"\nenv_vars = ["HORMESIS_API_PORT", "HORMESIS_API_KEY_PATH"]\n', 0o644],
    ]
    for (const [i, [row, bytes, want]] of rows.entries()) {
      const file = join(HOME, `restored-${i}`)
      rmSync(file, { force: true })
      expect(rewriteFileAtomic(file, () => ({ out: bytes, outcome: 'w' }), undefined, 0o644), row).toBe('w')
      expect(readFileSync(file, 'utf8'), row).toBe(bytes)
      expect(mode(file), row).toBe(want)
    }
  })

  it('when in doubt, 0600: bytes holding Workspace\'s own key value anywhere; a Workspace entry that does not parse', async () => {
    const { auth } = await fresh()
    const w = await import('./settings-atomic-write')
    expect(w.holdsWorkspaceKey(`{"env": {"OTHER": "${KEY}"}}`)).toBe(false) // nothing noted yet in this module instance
    expect(auth.getApiKey()).toBe(KEY) // api-auth notes the key it hands out
    expect(w.holdsWorkspaceKey(`{"env": {"OTHER": "${KEY}"}}`)).toBe(true)
    expect(w.holdsWorkspaceKey(`# ${KEY}\nmodel = "o4"\n`)).toBe(true)
    expect(w.holdsWorkspaceKey('[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node\nenv = {')).toBe(true) // unparsable
    expect(w.holdsWorkspaceKey('{"mcpServers": {"hormesis-workspace": {"env": {"HORMESIS_API\\u005fKEY": "x"}}}}')).toBe(true) // escaped name
    expect(w.holdsWorkspaceKey('[mcp_servers.hormesis-workspace]\ncommand = "/usr/bin/node"\n')).toBe(false) // parses, no key
    expect(w.holdsWorkspaceKey('model = "o4"\nbroken = = =')).toBe(false) // no Workspace entry: its own mode
  })
})
