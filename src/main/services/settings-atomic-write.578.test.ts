import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { writeSettingsAtomic } from './settings-atomic-write'

describe('578: writeSettingsAtomic', () => {
  let dir = ''
  let file = ''
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-578-atomic-')); file = join(dir, 'settings.json') })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('replaces the file and leaves no temp behind', () => {
    writeFileSync(file, 'old')
    writeSettingsAtomic(file, 'new')
    expect(readFileSync(file, 'utf8')).toBe('new')
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })

  it('an existing file keeps its mode; a new one is 0600', () => {
    writeFileSync(file, 'old')
    chmodSync(file, 0o644)
    writeSettingsAtomic(file, 'new')
    expect(statSync(file).mode & 0o777).toBe(0o644)
    const created = join(dir, 'created.json')
    writeSettingsAtomic(created, 'new')
    expect(statSync(created).mode & 0o777).toBe(0o600)
  })

  it('a symlink is written through and survives', () => {
    const real = join(dir, 'dotfiles', 'settings.json')
    mkdirSync(join(dir, 'dotfiles'))
    writeFileSync(real, 'old')
    symlinkSync(real, file)
    writeSettingsAtomic(file, 'new')
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('new')
    expect(readdirSync(join(dir, 'dotfiles'))).toEqual(['settings.json'])
  })

  it('a write that fails leaves what was there, and no temp', () => {
    mkdirSync(file) // a rename cannot replace a folder with a file
    writeFileSync(join(file, 'keep'), 'x')
    expect(() => writeSettingsAtomic(file, 'new')).toThrow()
    expect(readFileSync(join(file, 'keep'), 'utf8')).toBe('x')
    expect(readdirSync(dir)).toEqual(['settings.json'])
  })
})
