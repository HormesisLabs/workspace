import { describe, it, expect } from 'vitest'
import { buildHookCommand, nodeCandidatePaths, existingHookWorks } from './claude-config'

/**
 * Tests for the pure node-resolution + hook-command logic.
 *
 * The headline regression: the hook command must invoke an ABSOLUTE Node path,
 * never a bare `node`. A bare `node` fails silently on machines where node
 * isn't on the consumer's PATH (standalone claude.exe installs), so the toast
 * never fires and no error surfaces. The same resolver backs the MCP command,
 * so nodeCandidatePaths must also cover Windows (the old list was Unix-only).
 */
describe('buildHookCommand', () => {
  const SCRIPT = 'C:\\Users\\me\\AppData\\Roaming\\hormesis-workspace\\hook-toast.js'
  const NODE = 'C:\\Program Files\\nodejs\\node.exe'

  it('invokes an absolute node path, not a bare `node`', () => {
    const cmd = buildHookCommand(NODE, SCRIPT, 'notification')
    // JSON.stringify quotes and escapes backslashes for the shell token.
    expect(cmd).toContain(JSON.stringify(NODE))
    // Regression guard: must not start with a bare `node ` token.
    expect(cmd).not.toMatch(/^node\s/)
  })

  it('has the exact shape `${node} ${script} ${kind} # ${HOOK_MARKER}`', () => {
    expect(buildHookCommand(NODE, SCRIPT, 'stop')).toBe(
      `${JSON.stringify(NODE)} ${JSON.stringify(SCRIPT)} stop # hormesis-workspace-toast`,
    )
  })

  it('passes the kind through as an argument', () => {
    expect(buildHookCommand(NODE, SCRIPT, 'notification')).toContain(' notification # ')
    expect(buildHookCommand(NODE, SCRIPT, 'stop')).toContain(' stop # ')
  })

  it('carries the HOOK_MARKER so re-install can find and replace the block', () => {
    expect(buildHookCommand(NODE, SCRIPT, 'stop')).toContain('# hormesis-workspace-toast')
  })

  it('quotes paths that contain spaces (Program Files)', () => {
    // The whole quoted token must include the space, not split on it.
    expect(buildHookCommand(NODE, SCRIPT, 'stop')).toContain('"C:\\\\Program Files\\\\nodejs')
  })
})

describe('existingHookWorks', () => {
  // Guards the boot-time install from clobbering a WORKING hook with
  // resolveNodeCommand()'s bare-`node` fallback (which kills toasts silently).
  const NODE = '/usr/local/bin/node'
  const SCRIPT = '/Users/me/appdata/hook-toast.js'
  const entry = (cmd: string) => [{ matcher: '*', hooks: [{ type: 'command', command: cmd }] }]
  const good = entry(buildHookCommand(NODE, SCRIPT, 'notification'))
  // Both file checks are injected: the default executability check asks the
  // host's disk, and /usr/local/bin/node is absent on a CI runner (687).
  const executable = (): boolean => true

  it('is true when the node path is absolute and both paths exist', () => {
    expect(existingHookWorks(good, () => true, executable)).toBe(true)
  })

  it('is false when the resolved node path no longer exists (node upgraded away)', () => {
    expect(existingHookWorks(good, (p) => p !== NODE, executable)).toBe(false)
  })

  it('is false for a bare `node` command — the exact broken state we must overwrite', () => {
    const bare = entry(`node ${JSON.stringify(SCRIPT)} notification # hormesis-workspace-toast`)
    expect(existingHookWorks(bare, () => true, executable)).toBe(false)
  })

  it('is false when there is no hormesis hook at all', () => {
    expect(existingHookWorks(entry('echo hi'), () => true, executable)).toBe(false)
    expect(existingHookWorks(undefined, () => true, executable)).toBe(false)
  })
})

describe('nodeCandidatePaths', () => {
  it('offers Windows install locations (closes the gap that also broke MCP)', () => {
    const paths = nodeCandidatePaths('win32', {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    })
    expect(paths).toContain('C:\\Program Files\\nodejs\\node.exe')
    expect(paths).toContain('C:\\Program Files (x86)\\nodejs\\node.exe')
    expect(paths).toContain('C:\\Users\\me\\AppData\\Local\\Programs\\nodejs\\node.exe')
  })

  it('skips Windows candidates whose env var is unset', () => {
    const paths = nodeCandidatePaths('win32', {})
    expect(paths).toEqual([])
  })

  it('offers the classic Unix locations', () => {
    const paths = nodeCandidatePaths('linux', {})
    expect(paths).toContain('/usr/local/bin/node')
    expect(paths).toContain('/opt/homebrew/bin/node')
    expect(paths).toContain('/usr/bin/node')
  })
})

/**
 * THE STUB-NODE TRAP (2026-08-04).
 *
 * A test run with a temp userData dir wrote its own paths into the REAL
 * ~/.claude/settings.json, including a 10-byte non-executable file named
 * `node`. Because the guard only asked whether that path EXISTED, it reported
 * the install healthy and refused to repair it on every boot — while every
 * Stop / Notification / PostToolUse hook died with "Permission denied".
 *
 * Existence and executability are different questions, and only the second one
 * predicts whether the hook will run.
 */
describe('existingHookWorks: a node that exists but cannot be executed', () => {
  const STUB = '/tmp/hw-userdata-test/node'
  const SCRIPT = '/tmp/hw-userdata-test/hook-toast.js'
  const cmd = [
    {
      matcher: '*',
      hooks: [
        { type: 'command', command: `${JSON.stringify(STUB)} ${JSON.stringify(SCRIPT)} stop # hormesis-workspace-toast` },
      ],
    },
  ]

  it('is false — so the reinstall path runs and repairs it', () => {
    // Everything exists; the node file is simply not executable.
    expect(existingHookWorks(cmd, () => true, () => false)).toBe(false)
  })

  it('is true when the node is both present and executable', () => {
    expect(existingHookWorks(cmd, () => true, () => true)).toBe(true)
  })
})
