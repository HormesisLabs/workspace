import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { hermeticEnv } from '../../shared/hermetic-env'
import { windowsTerminalLaunches } from './external-terminal'

const isWin = process.platform === 'win32'

describe('windowsTerminalLaunches', () => {
  it('escapes the `;` Windows Terminal reads as "next command", and normalises the folder', () => {
    expect(windowsTerminalLaunches('C:/Work/a;b').primary).toMatchObject({ file: 'wt.exe', args: ['-d', 'C:\\Work\\a\\;b'] })
    expect(windowsTerminalLaunches('C:\\Work\\My Project').primary.args).toEqual(['-d', 'C:\\Work\\My Project'])
  })

  it('the fallback never spells the folder into a command line', () => {
    const { fallback } = windowsTerminalLaunches('C:\\a & calc\\b', 'C:\\Windows\\System32\\cmd.exe')
    expect(fallback.cwd).toBe('C:\\a & calc\\b')
    expect(fallback.args.join(' ')).toBe('/d /c start "" "C:\\Windows\\System32\\cmd.exe" /K')
  })

  it.skipIf(!isWin)('cmd really starts in a folder with a space and an ampersand', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hw term & '))
    try {
      const comspec = process.env.COMSPEC ?? 'cmd.exe'
      const { fallback } = windowsTerminalLaunches(dir, comspec)
      // The same line, with /B (no window) and a command that ends, in place of /K.
      const args = [...fallback.args.slice(0, 4), '/B', '/WAIT', fallback.args[4], '/d', '/c', 'cd > where.txt']
      spawnSync(fallback.file, args, { cwd: fallback.cwd, windowsHide: true, windowsVerbatimArguments: true, env: hermeticEnv(process.env) })
      expect(readFileSync(join(dir, 'where.txt'), 'utf8').trim().toLowerCase()).toBe(dir.toLowerCase())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
