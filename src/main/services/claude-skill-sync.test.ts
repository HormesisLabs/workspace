import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { removeClaudeSkill, syncClaudeSkill } from './claude-skill-sync'
import { setGlobalConfigConsentProvider } from './instance'

describe('syncClaudeSkill', () => {
  let appPath: string
  let targetDir: string
  let ledgerDir: string
  let ledgerFile: string

  beforeEach(() => {
    // Fake "app root" with the bundled SKILL.md sitting at the same relative
    // path electron-builder bundles it under (resources/skill/SKILL.md).
    appPath = mkdtempSync(join(tmpdir(), 'hw-skill-app-'))
    targetDir = mkdtempSync(join(tmpdir(), 'hw-skill-target-'))
    ledgerDir = mkdtempSync(join(tmpdir(), 'hw-skill-ud-'))
    ledgerFile = join(ledgerDir, 'workspace-skill-writes.json')
    mkdirSync(join(appPath, 'resources', 'skill'), { recursive: true })
    writeFileSync(
      join(appPath, 'resources', 'skill', 'SKILL.md'),
      '---\nname: hormesis-workspace\n---\n# body\n',
    )
  })

  afterEach(() => {
    rmSync(appPath, { recursive: true, force: true })
    rmSync(targetDir, { recursive: true, force: true })
    rmSync(ledgerDir, { recursive: true, force: true })
  })

  it('writes the skill on first run', () => {
    const r = syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    expect(r.status).toBe('wrote')
    expect(readFileSync(r.targetPath, 'utf8')).toContain('name: hormesis-workspace')
  })

  it('skips when target already has identical bytes', () => {
    syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    const r = syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    expect(r.status).toBe('skipped')
  })

  it('rewrites when the bundled bytes have changed', () => {
    syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    writeFileSync(
      join(appPath, 'resources', 'skill', 'SKILL.md'),
      '---\nname: hormesis-workspace\n---\n# updated body\n',
    )
    const r = syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    expect(r.status).toBe('wrote')
    expect(readFileSync(r.targetPath, 'utf8')).toContain('# updated body')
  })

  it('reports missing-source when no SKILL.md is bundled', () => {
    rmSync(join(appPath, 'resources', 'skill', 'SKILL.md'))
    const r = syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    expect(r.status).toBe('missing-source')
  })

  // G2a A6 (357): this pinned the old rule ("overwrite a corrupted target"). Bytes Workspace never wrote are the user's
  // (an edited SKILL.md looks the same as garbage here), so they stay.
  it('keeps a target whose bytes Workspace never wrote (an edited copy)', () => {
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'SKILL.md'), 'garbage')
    const r = syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    expect(r.status).toBe('kept')
    expect(readFileSync(r.targetPath, 'utf8')).toBe('garbage')
  })

  it('refreshes a copy it wrote, but not one edited since (G2a A6)', () => {
    syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    writeFileSync(join(targetDir, 'SKILL.md'), '---\nname: hormesis-workspace\n---\n# body\nmy edit\n')
    writeFileSync(join(appPath, 'resources', 'skill', 'SKILL.md'), '---\nname: hormesis-workspace\n---\n# updated body\n')
    expect(syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile }).status).toBe('kept')
    expect(readFileSync(join(targetDir, 'SKILL.md'), 'utf8')).toContain('my edit')
  })

  it('Remove deletes only the file it wrote, and the folder only when that leaves it empty (G2a A6)', () => {
    setGlobalConfigConsentProvider(() => true)
    try {
      const dir = join(targetDir, 'made', 'hormesis-workspace')
      syncClaudeSkill({ appPath, targetDirOverride: dir, ledgerFile })
      writeFileSync(join(dir, 'notes.md'), 'mine')
      expect(removeClaudeSkill(dir, { ledgerFile, appPath })).toBe('removed')
      expect(readdirSync(dir)).toEqual(['notes.md'])
      const fresh = join(targetDir, 'fresh', 'hormesis-workspace')
      syncClaudeSkill({ appPath, targetDirOverride: fresh, ledgerFile })
      expect(removeClaudeSkill(fresh, { ledgerFile, appPath })).toBe('removed')
      expect(existsSync(join(targetDir, 'fresh'))).toBe(false) // both folders its first write made, deepest first
      expect(existsSync(targetDir)).toBe(true) // one that was there before stays
    } finally {
      setGlobalConfigConsentProvider(null)
    }
  })

  it('does not leave a .tmp file behind on success', () => {
    const r = syncClaudeSkill({ appPath, targetDirOverride: targetDir, ledgerFile })
    expect(() => readFileSync(`${r.targetPath}.tmp`)).toThrow()
  })
})
