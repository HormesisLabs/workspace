import { it, expect, vi, afterEach } from 'vitest'

/**
 * 537 r2 (Kip G.'s R1): a descendant subtree is assembled into the walk's entry list without passing it as function
 * arguments. `out.push(...subtree)` threw RangeError for a child with 130,000 files, so a readable clone's digest and
 * size came back null and its record could not be sealed. Deterministic filesystem answers (no disk), as in the
 * reviewer's X4 probe (tmp/reviews/537-r1/sweep.xreview537.test.ts).
 */
const state = vi.hoisted(() => ({ files: 0 }))
vi.mock('fs/promises', async (original) => {
  const real = await original<typeof import('fs/promises')>()
  const virtual = (p: unknown) => String(p).startsWith('/virtual-537')
  const dir = (p: unknown) => p === '/virtual-537' || p === '/virtual-537/pkg'
  const api = {
    ...real,
    readdir: async (...a: unknown[]) => virtual(a[0]) ? (a[0] === '/virtual-537' ? ['pkg', 'z-after'] : a[0] === '/virtual-537/pkg' ? Array.from({ length: state.files }, (_, i) => `f${i}`) : []) : (real.readdir as (...x: unknown[]) => Promise<unknown>)(...a),
    lstat: async (...a: unknown[]) => virtual(a[0]) ? { isDirectory: () => dir(a[0]), isSymbolicLink: () => false, isFile: () => !dir(a[0]), size: 3, mtimeMs: 1, ino: 1 } : (real.lstat as (...x: unknown[]) => Promise<unknown>)(...a),
  }
  return { ...api, default: api }
})
import { manifestDigest, sizeOf } from './sweep'
afterEach(() => { state.files = 0 })

it('X4: a child folder with 130,000 files still digests, and its bytes still add up', async () => {
  state.files = 130_000
  const digest = await manifestDigest('/virtual-537')
  expect(digest, 'digest of a readable tree').not.toBeNull()
  expect(digest).toMatch(/^[0-9a-f]{64}$/)
  // Order is pinned by the small case: the same tree with 3 files must hash as the sorted depth-first walk does.
  state.files = 3
  const small = await manifestDigest('/virtual-537')
  const { createHash } = await import('crypto')
  const h = createHash('sha256')
  for (const r of ['pkg', 'pkg/f0', 'pkg/f1', 'pkg/f2', 'z-after']) h.update(`${r}\0${r === 'pkg' ? 'd' : 'f'}\0${3}\0${1}\0${1}\n`)
  expect(small).toBe(h.digest('hex'))
  state.files = 130_000
  expect(await sizeOf('/virtual-537')).toBe(3 * (130_000 + 2))
}, 60_000)
