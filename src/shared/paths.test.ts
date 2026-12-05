import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join, relative } from 'path'
import fg from 'fast-glob'
import { basename, prettyPath } from './paths'

describe('basename', () => {
  it('handles POSIX paths', () => {
    expect(basename('/Users/jordan/Work/proj')).toBe('proj')
    expect(basename('/a/b/')).toBe('b')
  })
  it('handles Windows paths (backslash)', () => {
    expect(basename('D:\\Proiect PW')).toBe('Proiect PW')
    expect(basename('C:\\Users\\jordan\\electron_1')).toBe('electron_1')
  })
  it('handles mixed separators', () => {
    expect(basename('C:\\Users\\jordan/Work/proj')).toBe('proj')
  })
  it('falls back to the input when there is no segment', () => {
    expect(basename('/')).toBe('/')
    expect(basename('proj')).toBe('proj')
  })
})

describe('prettyPath', () => {
  it('abbreviates the macOS home dir', () => {
    expect(prettyPath('/Users/jordan/Work/proj')).toBe('~/Work/proj')
  })
  it('abbreviates the Linux home dir', () => {
    expect(prettyPath('/home/jordan/proj')).toBe('~/proj')
  })
  it('abbreviates the Windows home dir', () => {
    expect(prettyPath('C:\\Users\\jordan\\Proiect')).toBe('~\\Proiect')
  })
  it('abbreviates a lowercase Windows home dir (case-insensitive fs)', () => {
    expect(prettyPath('c:\\users\\sam\\proj')).toBe('~\\proj')
  })
  it('leaves non-home paths untouched', () => {
    expect(prettyPath('D:\\Proiect PW')).toBe('D:\\Proiect PW')
    expect(prettyPath('/opt/tools')).toBe('/opt/tools')
  })
  it('abbreviates ANY user/home, not just the current user (documented, not fixed)', () => {
    // prettyPath is a pure display transform — it never consults os.homedir(),
    // so it collapses any Users/home segment, including a Windows `C:\home\…`.
    // Pinned per issue #43's "consistent, not correct" scope; if this ever
    // needs to abbreviate only the *current* home, thread the real home dir in.
    expect(prettyPath('C:\\home\\whatever')).toBe('~')
    expect(prettyPath('/Users/someone-else/x')).toBe('~/x')
  })
})

describe('home-abbreviation regression guard', () => {
  // Built by concatenation so THIS test file's own source never matches the
  // scan below — the needle is the bare, macOS-only `/^\/Users\/` regex literal.
  const FORBIDDEN = ['/^', '\\/Users\\/'].join('')

  it('no shipped source re-introduces the macOS-only /^\\/Users\\/ regex — use prettyPath()', () => {
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..') // .../src
    const files = fg.sync('**/*.{ts,tsx}', {
      cwd: srcDir,
      absolute: true,
      ignore: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx'],
    })
    const offenders = files
      .filter((f) => readFileSync(f, 'utf8').includes(FORBIDDEN))
      .map((f) => relative(srcDir, f).replace(/\\/g, '/'))
    expect(offenders).toEqual([])
  })
})
