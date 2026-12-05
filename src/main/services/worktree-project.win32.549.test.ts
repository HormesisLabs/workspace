import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ownerProjectForPath, pathInside } from './worktree-project'

/**
 * 549 (#69): an MCP agent whose cwd is a project's subfolder must resolve that project (tasks, openClaudePane,
 * getCurrentProject default to it). 383 made the match separator-tolerant; on Windows it must also ignore case: a
 * shell reports `d:\work\proj\src` for a project stored as `D:\Work\proj`, and NTFS calls them the same folder.
 */
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'win32' }) })
afterEach(() => { Object.defineProperty(process, 'platform', realPlatform) })

const project = (id: string, projectPath: string) => ({ id, name: id, projectPath, isActive: true })
const noWorktree = () => null

describe('549 #69: a Windows cwd in a project subfolder resolves its project', () => {
  it('backslashes, a subfolder, and the drive letter or folder in another case', () => {
    const projects = [project('proj', 'D:\\Work\\proj'), project('other', 'D:\\Work\\proj-other')]
    expect(ownerProjectForPath('D:\\Work\\proj\\src', projects, noWorktree)?.project.id).toBe('proj')
    expect(ownerProjectForPath('d:\\work\\PROJ\\src\\deep', projects, noWorktree)?.project.id).toBe('proj')
    expect(ownerProjectForPath('D:\\Work\\proj-other\\x', projects, noWorktree)?.project.id).toBe('other')
    expect(ownerProjectForPath('D:\\Work\\projx', projects, noWorktree)).toBeNull()
  })

  it('pathInside folds case on Windows only', () => {
    expect(pathInside('c:\\users\\ada\\proj\\a', 'C:\\Users\\Ada\\proj')).toBe(true)
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(pathInside('/users/ada/proj/a', '/Users/ada/proj')).toBe(false)
  })
})

describe('549 r2: a filesystem root contains only itself', () => {
  it('/, C:\\ and C: never match every path (Sonnet probe P1)', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    expect(pathInside('/Users/u/x', '/')).toBe(false)
    expect(pathInside('/', '/')).toBe(true)
    Object.defineProperty(process, 'platform', { value: 'win32' })
    expect(pathInside('C:\\Work\\proj', 'C:\\')).toBe(false)
    expect(pathInside('c:\\work', 'C:')).toBe(false)
    expect(pathInside('C:\\', 'c:\\')).toBe(true)
    expect(ownerProjectForPath('C:\\Work\\proj', [project('root', 'C:\\')], noWorktree)).toBeNull()
  })
})
