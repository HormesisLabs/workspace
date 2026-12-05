import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

// G2b round 4 (357 pre-release; Kip Z.'s round-3 review, item 1): every atomic writer of a config file writes a link
// through, and never replaces it with a regular file. A link whose end is missing is written through only while the
// folder it leads into is there; one into a disk that is not connected (a folder that is gone) is left, and the error
// names it. Real files in a throwaway folder.

vi.mock('./instance', () => ({ assertPrimaryForGlobalWrite: () => {} }))

import { DELETE_FILE, rewriteFileAtomic, writeSettingsAtomic, writeTarget } from './settings-atomic-write'
import { rewriteCodexConfig } from './codex-config-file'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hw-g2b4-links-')))
const disk = () => join(dir, 'Volumes', 'disk')
const isLink = (path: string) => lstatSync(path).isSymbolicLink()
const leftovers = () => readdirSync(dir).filter((n) => n.includes('.hw-') && n.endsWith('.tmp'))
const put = (text: string) => () => ({ out: text, outcome: 'done' as const })

beforeEach(() => {
  for (const n of readdirSync(dir)) rmSync(join(dir, n), { recursive: true, force: true })
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('Reviewer r3 1: a link is never replaced by a regular file', () => {
  it('a link into a disk that is not connected: every writer refuses, names it, and leaves the link', () => {
    const link = join(dir, 'config.toml')
    symlinkSync(join(disk(), 'codex', 'config.toml'), link) // the disk is not connected
    expect(() => rewriteFileAtomic(link, put('x = 1\n'))).toThrow(new RegExp(`${link} is a link to .*can't be reached`))
    expect(() => writeSettingsAtomic(link, '{}')).toThrow(/can't be reached/)
    expect(() => rewriteCodexConfig(link, () => ({ out: 'x = 1\n', outcome: 'written' as const }))).toThrow(/can't be reached/)
    expect(isLink(link)).toBe(true)
    expect(leftovers()).toEqual([])
  })

  it('a link to a file that is gone, in a folder that is there: written through, the link stays', () => {
    mkdirSync(join(dir, 'dotfiles'))
    const link = join(dir, 'config.toml')
    symlinkSync(join('dotfiles', 'codex.toml'), link) // relative, as `ln -s` writes it
    expect(rewriteFileAtomic(link, put('x = 1\n'))).toBe('done')
    expect(isLink(link)).toBe(true)
    expect(readFileSync(join(dir, 'dotfiles', 'codex.toml'), 'utf8')).toBe('x = 1\n')
  })

  it('a chain of links ending on a disk that is not connected: refused at the end of the chain', () => {
    const first = join(dir, 'first.json')
    symlinkSync(join(dir, 'second.json'), first)
    symlinkSync(join(disk(), 'settings.json'), join(dir, 'second.json'))
    expect(() => writeTarget(first)).toThrow(new RegExp(`${first} is a link to ${join(disk(), 'settings.json')}`))
    expect(isLink(first) && isLink(join(dir, 'second.json'))).toBe(true)
  })

  it('a link that leads to itself: an error, never a file in its place', () => {
    const link = join(dir, 'loop.json')
    symlinkSync(link, link)
    expect(() => rewriteFileAtomic(link, put('{}'))).toThrow()
    expect(isLink(link)).toBe(true)
  })

  it('controls: no file and no link is made in place; a file there through a link is written through; an edit that writes nothing never asks', () => {
    const plain = join(dir, 'plain.json')
    expect(rewriteFileAtomic(plain, put('{}'))).toBe('done')
    expect(isLink(plain)).toBe(false)
    mkdirSync(join(dir, 'real'))
    writeFileSync(join(dir, 'real', 'settings.json'), '{"a":1}')
    const link = join(dir, 'settings.json')
    symlinkSync(join(dir, 'real', 'settings.json'), link)
    expect(rewriteFileAtomic(link, put('{"a":2}'))).toBe('done')
    expect(isLink(link)).toBe(true)
    expect(readFileSync(join(dir, 'real', 'settings.json'), 'utf8')).toBe('{"a":2}')
    const offline = join(dir, 'offline.json')
    symlinkSync(join(disk(), 'x.json'), offline)
    expect(rewriteFileAtomic(offline, () => ({ out: null, outcome: 'left' as const }))).toBe('left')
    expect(rewriteFileAtomic(offline, () => ({ out: DELETE_FILE, outcome: 'nothing to delete' as const }))).toBe('nothing to delete')
    expect(isLink(offline)).toBe(true)
  })
})
