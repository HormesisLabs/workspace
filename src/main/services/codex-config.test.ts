import { describe, it, expect, vi } from 'vitest'
import TOML from '@iarna/toml'

// codex-config imports electron (app.getPath) + api-auth at module scope for
// the installer half; the pure merge under test here doesn't touch either.
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getAppPath: () => '/tmp', isPackaged: false },
}))
vi.mock('./api-auth', () => ({
  getApiKey: () => 'test-key',
  getApiKeyPath: () => '/tmp/key',
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, debug: () => {}, warn: () => {}, error: () => {} }),
}))

import { mergeCodexConfig, type CodexMcpEntry } from './codex-config'

const DESIRED: CodexMcpEntry = {
  command: '/usr/local/bin/node',
  args: ['/Applications/HW.app/dist/mcp-server/server.js'],
  env: { HORMESIS_API_KEY: 'abc123' },
}
const NOTIFY = ['/usr/local/bin/node', '/Users/me/appdata/codex-notify.js']
// Pretend every referenced path exists — the "existing entry works" rule
// is exercised explicitly below with a controllable predicate.
const allExist = () => true
const noneExist = () => false

describe('mergeCodexConfig — preserves the user’s hand-written file', () => {
  // ~/.codex/config.toml is hand-written and commonly commented (unlike the
  // machine-generated ~/.claude.json). Re-stringifying the parsed document
  // would silently delete every comment on first install — these lock that out.
  const HAND_TUNED = [
    '# my hand-tuned codex config',
    'model = "o3"          # reasoning model',
    'approval_policy = "on-request"',
    '',
    '# work profile — do not touch',
    '[profiles.work]',
    'model = "o3-mini"',
    '',
  ].join('\n')

  it('keeps every comment and untouched key on first install', () => {
    const r = mergeCodexConfig(HAND_TUNED, DESIRED, NOTIFY, { fileExists: noneExist })
    expect(r.mcp).toBe('installed')
    expect(r.out).not.toBeNull()
    // The exact comment bytes survive.
    expect(r.out).toContain('# my hand-tuned codex config')
    expect(r.out).toContain('# reasoning model')
    expect(r.out).toContain('# work profile — do not touch')
    // And the data still parses to the user's values + ours.
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.model).toBe('o3')
    expect(parsed.approval_policy).toBe('on-request')
    expect(parsed.profiles.work.model).toBe('o3-mini')
    expect(parsed.mcp_servers['hormesis-workspace'].command).toBe(DESIRED.command)
    expect(parsed.notify).toEqual(NOTIFY)
  })

  it('keeps comments across a re-install that rotates the node path', () => {
    const first = mergeCodexConfig(HAND_TUNED, DESIRED, NOTIFY, { fileExists: noneExist })
    const rotated: CodexMcpEntry = { ...DESIRED, command: '/opt/homebrew/bin/node' }
    const second = mergeCodexConfig(first.out!, rotated, NOTIFY, { fileExists: noneExist })
    expect(second.mcp).toBe('updated')
    expect(second.out).toContain('# my hand-tuned codex config')
    expect(second.out).toContain('# work profile — do not touch')
    const parsed = TOML.parse(second.out!) as Record<string, any>
    expect(parsed.mcp_servers['hormesis-workspace'].command).toBe('/opt/homebrew/bin/node')
    // Our block was replaced, not duplicated.
    expect(second.out!.match(/\[mcp_servers\.hormesis-workspace\]/g)).toHaveLength(1)
    expect(parsed.profiles.work.model).toBe('o3-mini')
  })

  it('round-trips a Windows command path through the raw splice', () => {
    const win: CodexMcpEntry = {
      command: 'C:\\Program Files\\nodejs\\node.exe',
      args: ['C:\\Users\\me\\AppData\\server.js'],
      env: { HORMESIS_API_KEY: 'k' },
    }
    const r = mergeCodexConfig(HAND_TUNED, win, null, { fileExists: noneExist })
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.mcp_servers['hormesis-workspace'].command).toBe('C:\\Program Files\\nodejs\\node.exe')
    expect(parsed.mcp_servers['hormesis-workspace'].args[0]).toBe('C:\\Users\\me\\AppData\\server.js')
  })
})

describe('mergeCodexConfig', () => {
  it('installs the MCP entry + notify into an empty config', () => {
    const r = mergeCodexConfig('', DESIRED, NOTIFY, { fileExists: noneExist })
    expect(r.mcp).toBe('installed')
    expect(r.notify).toBe('installed')
    expect(r.out).not.toBeNull()
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.mcp_servers['hormesis-workspace']).toEqual(DESIRED)
    expect(parsed.notify).toEqual(NOTIFY)
  })

  it('never touches other keys (model, profile, foreign mcp servers)', () => {
    const raw = [
      'model = "o4-mini"',
      'approval_policy = "on-request"',
      '',
      '[mcp_servers.other-server]',
      'command = "deno"',
      'args = ["run", "server.ts"]',
    ].join('\n')
    const r = mergeCodexConfig(raw, DESIRED, NOTIFY, { fileExists: noneExist })
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.model).toBe('o4-mini')
    expect(parsed.approval_policy).toBe('on-request')
    expect(parsed.mcp_servers['other-server']).toEqual({
      command: 'deno',
      args: ['run', 'server.ts'],
    })
    expect(parsed.mcp_servers['hormesis-workspace']).toEqual(DESIRED)
  })

  it('is idempotent — a second merge of its own output writes nothing', () => {
    const first = mergeCodexConfig('', DESIRED, NOTIFY, { fileExists: noneExist })
    const second = mergeCodexConfig(first.out!, DESIRED, NOTIFY, { fileExists: noneExist })
    expect(second.out).toBeNull()
    expect(second.mcp).toBe('unchanged')
    expect(second.notify).toBe('unchanged')
  })

  it('onlyInstallIfMissing preserves a working existing entry (even if different)', () => {
    const raw = [
      '[mcp_servers.hormesis-workspace]',
      'command = "/opt/node/bin/node"',
      'args = ["/hand/tuned/server.js"]',
    ].join('\n')
    const r = mergeCodexConfig(raw, DESIRED, null, {
      onlyInstallIfMissing: true,
      fileExists: allExist,
    })
    expect(r.out).toBeNull()
    expect(r.mcp).toBe('unchanged')
  })

  it('onlyInstallIfMissing still rewrites a BROKEN entry (bare command / missing args[0])', () => {
    const raw = [
      '[mcp_servers.hormesis-workspace]',
      'command = "node"',
      'args = ["/gone/server.js"]',
    ].join('\n')
    const r = mergeCodexConfig(raw, DESIRED, null, {
      onlyInstallIfMissing: true,
      fileExists: noneExist,
    })
    expect(r.mcp).toBe('updated')
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.mcp_servers['hormesis-workspace']).toEqual(DESIRED)
  })

  it('refreshes the api key when it rotated', () => {
    const first = mergeCodexConfig('', DESIRED, null, { fileExists: noneExist })
    const rotated = { ...DESIRED, env: { HORMESIS_API_KEY: 'new-key' } }
    // Not onlyInstallIfMissing (explicit install action) — key drift rewrites.
    const r = mergeCodexConfig(first.out!, rotated, null, { fileExists: noneExist })
    expect(r.mcp).toBe('updated')
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.mcp_servers['hormesis-workspace'].env.HORMESIS_API_KEY).toBe('new-key')
  })

  it('leaves a user-configured notify program alone', () => {
    const raw = 'notify = ["notify-send", "Codex"]'
    const r = mergeCodexConfig(raw, DESIRED, NOTIFY, { fileExists: noneExist })
    expect(r.notify).toBe('skipped')
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.notify).toEqual(['notify-send', 'Codex'])
  })

  it('updates a notify entry that is OURS (points at codex-notify.js)', () => {
    const raw = 'notify = ["/old/node", "/old/path/codex-notify.js"]'
    const r = mergeCodexConfig(raw, DESIRED, NOTIFY, { fileExists: noneExist })
    expect(r.notify).toBe('updated')
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.notify).toEqual(NOTIFY)
  })

  it('round-trips a real-world config.toml (quoted dotted keys with backslashes)', () => {
    // Shape observed on an actual Windows Codex install — project trust
    // entries use single-quoted dotted keys containing backslashes, which
    // is exactly the kind of thing a sloppy TOML writer would mangle.
    const raw = [
      "[projects.'c:\\users\\user']",
      'trust_level = "trusted"',
      '',
      "[projects.'c:\\users\\user\\autopost']",
      'trust_level = "trusted"',
      '',
      '[windows]',
      'sandbox = "unelevated"',
    ].join('\n')
    const r = mergeCodexConfig(raw, DESIRED, NOTIFY, { fileExists: noneExist })
    const parsed = TOML.parse(r.out!) as Record<string, any>
    expect(parsed.projects['c:\\users\\user']).toEqual({ trust_level: 'trusted' })
    expect(parsed.projects['c:\\users\\user\\autopost']).toEqual({ trust_level: 'trusted' })
    expect(parsed.windows).toEqual({ sandbox: 'unelevated' })
    expect(parsed.mcp_servers['hormesis-workspace']).toEqual(DESIRED)
  })

  it('reports an error (and writes nothing) on invalid TOML', () => {
    const r = mergeCodexConfig('this is [not toml', DESIRED, NOTIFY, { fileExists: noneExist })
    expect(r.mcp).toBe('error')
    expect(r.out).toBeNull()
    expect(r.error).toMatch(/not valid TOML/)
  })
})
