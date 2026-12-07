import { describe, expect, it } from 'vitest'
import { cloneArgs, copyArgs } from './copy'

const SAME = () => 1
const CROSS = (p: string) => (p.startsWith('/src') ? 1 : 2)

describe('copyArgs: the clone flag is chosen per platform (platform injected)', () => {
  it('linux: GNU cp gets --reflink=auto, never -c, with or without a shared device', () => {
    expect(copyArgs('/src/nm', '/dst/nm', SAME, 'linux')).toEqual(['--reflink=auto', '-R', '/src/nm', '/dst/nm'])
    // --reflink=auto falls back to a plain copy by itself, so no device check is needed.
    expect(copyArgs('/src/nm', '/dst/nm', CROSS, 'linux')).toEqual(['--reflink=auto', '-R', '/src/nm', '/dst/nm'])
  })
  it('linux: never stats the paths (the device check is skipped)', () => {
    const device = () => { throw new Error('device() must not be called on linux') }
    expect(copyArgs('/missing/a', '/missing/b', device, 'linux')).toEqual(['--reflink=auto', '-R', '/missing/a', '/missing/b'])
  })
  it('darwin: unchanged, -c only on one device', () => {
    expect(copyArgs('/src/nm', '/dst/nm', SAME, 'darwin')).toEqual(['-c', '-R', '/src/nm', '/dst/nm'])
    expect(copyArgs('/src/nm', '/dst/nm', CROSS, 'darwin')).toEqual(['-R', '/src/nm', '/dst/nm'])
  })
})

describe('cloneArgs: an unconditional clone copy of a tree', () => {
  it('linux uses --reflink=auto; darwin keeps -c -R byte for byte', () => {
    expect(cloneArgs('/base', '/clone', 'linux')).toEqual(['--reflink=auto', '-R', '/base', '/clone'])
    expect(cloneArgs('/base', '/clone', 'darwin')).toEqual(['-c', '-R', '/base', '/clone'])
  })
})
