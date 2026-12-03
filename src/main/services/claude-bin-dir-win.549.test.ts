import { describe, expect, it } from 'vitest'
import { win32 } from 'path'
import { findClaudeCodeBinDirWin } from './claude-bin-dir-win'

/** A fake Windows disk: the files that exist (any case), directories derived from them. */
function disk(files: string[]) {
  const set = new Set(files.map((f) => win32.normalize(f).toLowerCase()))
  const dirs = new Set<string>()
  for (const f of set) for (let d = win32.dirname(f); d !== win32.dirname(d); d = win32.dirname(d)) dirs.add(d)
  const exists = (p: string) => set.has(win32.normalize(p).toLowerCase()) || dirs.has(win32.normalize(p).toLowerCase())
  const readdir = (p: string) => {
    const base = win32.normalize(p).toLowerCase()
    if (!dirs.has(base)) throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' })
    const names = new Map<string, boolean>()
    for (const entry of [...set, ...dirs]) {
      if (win32.dirname(entry) === base) names.set(win32.basename(entry), dirs.has(entry))
    }
    return [...names].map(([name, isDir]) => ({ name, isDirectory: () => isDir }))
  }
  return { exists, readdir }
}

const USER = 'C:\\Users\\ada'
const env = { USERPROFILE: USER, APPDATA: `${USER}\\AppData\\Roaming`, LOCALAPPDATA: `${USER}\\AppData\\Local` }

describe('549 #130: claude.exe from the native installer (%USERPROFILE%\\.local\\bin)', () => {
  it('finds the native installer\'s claude.exe, which has no <version> folder', () => {
    const fs = disk([`${USER}\\.local\\bin\\claude.exe`])
    expect(findClaudeCodeBinDirWin({ env: { ...env, Path: 'C:\\Windows\\System32' }, ...fs }).dir?.toLowerCase())
      .toBe(`${USER}\\.local\\bin`.toLowerCase())
  })

  it('prefers the native CLI over the desktop app\'s bundled copy (that one cannot see the CLI login outside its sandbox)', () => {
    const fs = disk([
      `${USER}\\.local\\bin\\claude.exe`,
      `${USER}\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc\\LocalCache\\Roaming\\Claude\\claude-code\\2.1.100\\claude.exe`,
    ])
    expect(findClaudeCodeBinDirWin({ env, ...fs }).dir?.toLowerCase()).toBe(`${USER}\\.local\\bin`.toLowerCase())
  })

  it('falls back to a claude.exe on PATH before giving up', () => {
    const fs = disk(['D:\\tools\\claude\\claude.exe'])
    const found = findClaudeCodeBinDirWin({ env: { ...env, Path: 'C:\\Windows;;D:\\tools\\claude' }, ...fs })
    expect(found.dir).toBe('D:\\tools\\claude')
  })

  it('549 r2: the PATH fallback skips the Store alias folder and the desktop app\'s folder', () => {
    const apps = `${USER}\\AppData\\Local\\Microsoft\\WindowsApps`
    const desktop = `${USER}\\AppData\\Local\\AnthropicClaude`
    const fs = disk([`${apps}\\claude.exe`, `${desktop}\\claude.exe`])
    expect(findClaudeCodeBinDirWin({ env: { ...env, Path: `C:\\Windows;${apps};${desktop}` }, ...fs }).dir).toBeNull()
    const real = disk([`${apps}\\claude.exe`, 'D:\\tools\\claude.exe'])
    expect(findClaudeCodeBinDirWin({ env: { ...env, Path: `${apps};D:\\tools` }, ...real }).dir).toBe('D:\\tools')
  })

  it('keeps the versioned layouts: newest <version>\\claude.exe wins', () => {
    const fs = disk([
      `${USER}\\AppData\\Roaming\\Claude\\claude-code\\2.1.99\\claude.exe`,
      `${USER}\\AppData\\Roaming\\Claude\\claude-code\\2.1.181\\claude.exe`,
    ])
    expect(findClaudeCodeBinDirWin({ env, ...fs }).dir).toBe(`${USER}\\AppData\\Roaming\\Claude\\claude-code\\2.1.181`)
  })

  it('finds the newer desktop app data outside the package, one build folder under the version', () => {
    const dir = `${USER}\\AppData\\Local\\Claude-Data\\claude_abc\\claude-code\\2.1.334\\1e0f0968`
    expect(findClaudeCodeBinDirWin({ env, ...disk([`${dir}\\claude.exe`]) }).dir?.toLowerCase()).toBe(dir.toLowerCase())
  })

  it('takes the newest version across layouts, and never a version folder with no claude.exe in it', () => {
    const old = `${USER}\\AppData\\Roaming\\Claude\\claude-code\\2.1.99`
    const newest = `${USER}\\AppData\\Local\\Claude-Data\\claude_abc\\claude-code\\2.1.181\\b1`
    const half = `${USER}\\AppData\\Roaming\\Claude\\claude-code\\2.1.400\\claude.exe.partial`
    expect(findClaudeCodeBinDirWin({ env, ...disk([`${old}\\claude.exe`, `${newest}\\claude.exe`, half]) }).dir?.toLowerCase()).toBe(newest.toLowerCase())
  })

  it('reports null with the number of places scanned when there is none', () => {
    const found = findClaudeCodeBinDirWin({ env: { ...env, Path: 'C:\\Windows' }, ...disk([]) })
    expect(found.dir).toBeNull()
    expect(found.scanned).toBeGreaterThan(3)
  })
})
