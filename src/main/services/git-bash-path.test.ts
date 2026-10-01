import { describe, expect, it } from 'vitest'
import { win32 } from 'path'
import { isWslLauncher, pickGitBashPath, type GitBashProbe } from './git-bash-path'

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const WSL_BASH = 'C:\\WINDOWS\\system32\\bash.exe'
const LOCAL = 'C:\\Users\\u\\AppData\\Local'
const ALIAS_BASH = `${LOCAL}\\Microsoft\\WindowsApps\\bash.exe`
// The default Windows PATH order: System32 before Git.
const DEFAULT_PATH = [
  'C:\\WINDOWS\\system32',
  'C:\\WINDOWS',
  'C:\\WINDOWS\\System32\\Wbem',
  'C:\\Program Files\\Git\\cmd',
  `${LOCAL}\\Microsoft\\WindowsApps`,
].join(';')

/** A fake disk: `files` exist, compared the way Windows does (case-insensitive). */
function probe(files: string[], over: Partial<GitBashProbe> = {}): GitBashProbe {
  const disk = new Set(files.map((f) => win32.normalize(f).toLowerCase()))
  return {
    pathVar: DEFAULT_PATH,
    systemRoot: 'C:\\WINDOWS',
    localAppData: LOCAL,
    exists: (p) => disk.has(win32.normalize(p).toLowerCase()),
    ...over,
  }
}

describe('pickGitBashPath', () => {
  it('picks Git Bash over the WSL launcher when System32 comes first in PATH', () => {
    const pick = pickGitBashPath(probe([WSL_BASH, 'C:\\Program Files\\Git\\cmd\\git.exe', GIT_BASH]))
    expect(pick.path).toBe(GIT_BASH)
  })

  it('falls back to a common install root when git is not on PATH', () => {
    const pick = pickGitBashPath(probe([WSL_BASH, ALIAS_BASH, GIT_BASH], { pathVar: 'C:\\WINDOWS\\system32' }))
    expect(pick.path).toBe(GIT_BASH)
  })

  it('never returns a WSL launcher, and reports the ones it refused', () => {
    const pick = pickGitBashPath(probe([WSL_BASH, ALIAS_BASH]))
    expect(pick.path).toBeNull()
    expect(pick.skipped).toEqual([WSL_BASH, ALIAS_BASH])
  })

  it('ignores an inherited override that points at the WSL launcher', () => {
    const pick = pickGitBashPath(probe([WSL_BASH, GIT_BASH], { override: WSL_BASH }))
    expect(pick.path).toBe(GIT_BASH)
  })

  it('respects a valid override', () => {
    const custom = 'D:\\tools\\Git\\bin\\bash.exe'
    expect(pickGitBashPath(probe([custom, GIT_BASH], { override: custom })).path).toBe(custom)
  })

  it('uses a bare bash.exe on PATH only after the Git-derived and common-root candidates', () => {
    const msys = 'D:\\msys64\\usr\\bin'
    const pathVar = `${msys};C:\\WINDOWS\\system32`
    expect(pickGitBashPath(probe([`${msys}\\bash.exe`, GIT_BASH], { pathVar })).path).toBe(GIT_BASH)
    expect(pickGitBashPath(probe([`${msys}\\bash.exe`, WSL_BASH], { pathVar })).path).toBe(`${msys}\\bash.exe`)
  })
})

describe('isWslLauncher', () => {
  it('matches System32, its 32-bit views and the WindowsApps alias, in any case', () => {
    expect(isWslLauncher('c:\\windows\\System32\\bash.exe', 'C:\\WINDOWS')).toBe(true)
    expect(isWslLauncher('C:\\Windows\\Sysnative\\bash.exe')).toBe(true)
    expect(isWslLauncher('C:\\Windows\\SysWOW64\\bash.exe')).toBe(true)
    expect(isWslLauncher(ALIAS_BASH)).toBe(true)
  })

  it('does not match Git or MSYS bash', () => {
    expect(isWslLauncher(GIT_BASH)).toBe(false)
    expect(isWslLauncher('C:\\Program Files\\Git\\usr\\bin\\bash.exe')).toBe(false)
    expect(isWslLauncher('D:\\msys64\\usr\\bin\\bash.exe')).toBe(false)
  })
})
