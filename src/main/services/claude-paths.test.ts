import { afterEach, describe, expect, it } from 'vitest'
import { homedir } from 'os'
import { join, dirname } from 'path'
import { claudeConfigDir, claudeMcpJsonPath } from './claude-paths'

/** Run `fn` with process.platform temporarily overridden, then restore. */
function withPlatform(platform: NodeJS.Platform, fn: () => void) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    fn()
  } finally {
    if (original) Object.defineProperty(process, 'platform', original)
  }
}

describe('claude-paths', () => {
  afterEach(() => {
    // withPlatform restores in its finally; this is a belt-and-braces guard.
  })

  it('pins the config dir to ~/.claude on Windows', () => {
    withPlatform('win32', () => {
      expect(claudeConfigDir()).toBe(join(homedir(), '.claude'))
      expect(claudeMcpJsonPath()).toBe(join(homedir(), '.claude', '.claude.json'))
    })
  })

  it('uses the default ~/.claude.json elsewhere', () => {
    withPlatform('darwin', () => {
      expect(claudeConfigDir()).toBeNull()
      expect(claudeMcpJsonPath()).toBe(join(homedir(), '.claude.json'))
    })
    withPlatform('linux', () => {
      expect(claudeConfigDir()).toBeNull()
      expect(claudeMcpJsonPath()).toBe(join(homedir(), '.claude.json'))
    })
  })

  // The core invariant that prevents the config-drift bug: whatever dir
  // pty-manager pins CLAUDE_CONFIG_DIR to must be the dir the MCP json
  // claude-config writes to lives in. If these two ever disagree, a pane
  // reads a different file than the one the installer wrote.
  it('keeps the MCP json inside the pinned config dir', () => {
    for (const platform of ['win32', 'darwin', 'linux'] as NodeJS.Platform[]) {
      withPlatform(platform, () => {
        const dir = claudeConfigDir()
        if (dir) {
          expect(dirname(claudeMcpJsonPath())).toBe(dir)
        }
      })
    }
  })
})
