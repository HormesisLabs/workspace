import { describe, it, expect } from 'vitest'
import type { Domain } from './types'
import { isGroupingFolder, firstProjectDescendant, childrenOf } from './domain-folders'

// Minimal Domain factory — only the fields these helpers read matter.
function dom(id: string, parentId: string | null, projectPath: string | null): Domain {
  return { id, parentId, projectPath, name: id } as Domain
}

const folder = dom('hormesis', null, null)
const ws = dom('workspace', 'hormesis', '/Work/HormesisWorkspace')
const core = dom('core', 'hormesis', '/Work/HomeroomCore')
const billy = dom('billy', null, '/Work/BirdBite')
const nestedFolder = dom('grp', 'hormesis', null) // a folder inside a folder
const deep = dom('deep', 'grp', '/Work/Deep')
const all = [folder, ws, core, billy, nestedFolder, deep]

describe('isGroupingFolder', () => {
  it('treats a path-less domain with children as a folder', () => {
    expect(isGroupingFolder(folder, all)).toBe(true)
  })
  it('a domain with a project path is NOT a folder (even with children)', () => {
    expect(isGroupingFolder(ws, all)).toBe(false)
  })
  it('a path-less domain with NO children is NOT a folder (degenerate)', () => {
    expect(isGroupingFolder(dom('lonely', null, null), all)).toBe(false)
  })
  it('a normal top-level project is not a folder', () => {
    expect(isGroupingFolder(billy, all)).toBe(false)
  })
})

describe('firstProjectDescendant', () => {
  it('returns the first real (path-bearing) child', () => {
    expect(firstProjectDescendant('hormesis', all)?.id).toBe('workspace')
  })
  it('descends past nested folders to find a real project', () => {
    const onlyNested = [folder, nestedFolder, deep]
    expect(firstProjectDescendant('hormesis', onlyNested)?.id).toBe('deep')
  })
  it('returns null when the folder has no real project descendant', () => {
    expect(firstProjectDescendant('hormesis', [folder, dom('grp', 'hormesis', null)])).toBeNull()
  })
})

describe('childrenOf', () => {
  it('returns direct children only', () => {
    expect(childrenOf(all, 'hormesis').map((d) => d.id).sort()).toEqual(['core', 'grp', 'workspace'])
  })
})
