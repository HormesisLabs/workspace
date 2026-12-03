import { posix, win32 } from 'path'
import { describe, expect, it } from 'vitest'
import { planPathAllowed } from './plan-files'

describe('planPathAllowed on Windows', () => {
  const ok = (p: string, home = 'C:\\Users\\me') => planPathAllowed(p, home, win32)

  it('allows a PLAN.md inside the home folder, in either separator and any case', () => {
    expect(ok('C:\\Users\\me\\Work\\My Project\\PLAN.md')).toBe(true)
    // What the API builds: `${project.projectPath}/PLAN.md`.
    expect(ok('C:\\Users\\me\\Work\\My Project/PLAN.md')).toBe(true)
    expect(ok('c:\\users\\ME\\work\\plan.md')).toBe(true)
    expect(ok('C:\\Users\\me\\PLAN.md')).toBe(true)
  })

  it('refuses everything the rule exists to refuse', () => {
    expect(ok('C:\\Users\\me\\CLAUDE.md')).toBe(false)
    expect(ok('C:\\Users\\me')).toBe(false)
    expect(ok('C:\\Users\\me2\\PLAN.md')).toBe(false)
    expect(ok('C:\\Users\\me\\..\\other\\PLAN.md')).toBe(false)
    expect(ok('C:\\Users\\PLAN.md')).toBe(false)
    expect(ok('D:\\Work\\PLAN.md')).toBe(false)
    expect(ok('\\\\server\\share\\PLAN.md')).toBe(false)
  })
})

describe('planPathAllowed on macOS and Linux (unchanged)', () => {
  const ok = (p: string) => planPathAllowed(p, '/Users/me', posix)

  it('allows inside home, refuses outside it and any other file', () => {
    expect(ok('/Users/me/Work/proj/PLAN.md')).toBe(true)
    expect(ok('/Users/me/..hidden/PLAN.md')).toBe(false)
    expect(ok('/Users/me/proj/.zshrc')).toBe(false)
    expect(ok('/Users/meow/PLAN.md')).toBe(false)
    expect(ok('/Users/me/../other/PLAN.md')).toBe(false)
    expect(ok('/etc/PLAN.md')).toBe(false)
  })
})
