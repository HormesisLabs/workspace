import { describe, it, expect } from 'vitest'
import type { Domain } from './types'
import { bestDomainForCwd, pathKey } from './cwd-domain'

const d = (id: string, projectPath: string | null): Domain =>
  ({ id, projectPath } as Domain)

const domains = [
  d('hormesis', 'D:\\HORMESIS'),
  d('core', 'C:\\Ext_Data/Work/HomeroomCore'),
  d('folder', null), // grouping folder, no path
]

describe('bestDomainForCwd', () => {
  it('matches a Windows worktree cwd to its owning project across separators', () => {
    const m = bestDomainForCwd('D:\\HORMESIS\\HormesisWorkspace\\.claude\\worktrees\\x', domains)
    expect(m?.id).toBe('hormesis')
  })

  it('matches when cwd equals the project path exactly', () => {
    expect(bestDomainForCwd('D:\\HORMESIS', domains)?.id).toBe('hormesis')
  })

  it('is case-insensitive (Windows paths)', () => {
    expect(bestDomainForCwd('d:\\hormesis\\sub', domains)?.id).toBe('hormesis')
  })

  it('matches a POSIX-style cwd against a mixed-separator project path', () => {
    expect(bestDomainForCwd('C:/Ext_Data/Work/HomeroomCore/src', domains)?.id).toBe('core')
  })

  it('returns null for a cwd outside every project (e.g. home dir)', () => {
    expect(bestDomainForCwd('C:\\Users\\Sam', domains)).toBeNull()
  })

  it('ignores grouping folders (no projectPath) and handles empty cwd', () => {
    expect(bestDomainForCwd(null, domains)).toBeNull()
    expect(bestDomainForCwd('', domains)).toBeNull()
  })
})

describe('pathKey', () => {
  it('folds separators and the trailing one everywhere, case for a Windows path only', () => {
    expect(pathKey('D:\\Work\\Proj\\')).toBe('d:/work/proj')
    expect(pathKey('\\\\SRV\\Share')).toBe('//srv/share')
    expect(pathKey('/w/Proj/')).toBe('/w/Proj')
  })
})
