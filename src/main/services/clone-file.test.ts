import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cloneFileSync } from './clone-file'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw-clone-file-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// The platform is injected; these never branch on the real process.platform. The non-darwin path is plain
// node (copyFileSync with a best-effort reflink), so it runs the same on every CI machine.
describe('cloneFileSync on linux (platform injected)', () => {
  it('copies the bytes to an independent file without invoking a cp flag', () => {
    const src = join(dir, 'source.txt'), dst = join(dir, 'clone.txt')
    writeFileSync(src, 'sample bytes')
    cloneFileSync(src, dst, 'linux')
    expect(readFileSync(dst, 'utf8')).toBe('sample bytes')
    expect(statSync(dst).ino).not.toBe(statSync(src).ino)
    writeFileSync(dst, 'changed')
    expect(readFileSync(src, 'utf8')).toBe('sample bytes')
  })
  it('never overwrites an existing destination', () => {
    const src = join(dir, 'source.txt'), dst = join(dir, 'keep.txt')
    writeFileSync(src, 'NEW'); writeFileSync(dst, 'KEEP')
    expect(() => cloneFileSync(src, dst, 'linux')).toThrow(/EEXIST/)
    expect(readFileSync(dst, 'utf8')).toBe('KEEP')
  })
})
