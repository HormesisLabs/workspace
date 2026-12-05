import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, readdirSync, lstatSync, readlinkSync, symlinkSync } from 'fs'
import { createHash } from 'crypto'
import { join } from 'path'
import { tmpdir } from 'os'
import { trackTempDir } from '../../test-support/temp-dirs'
import { manifestDigest } from './sweep'

/**
 * 537: the manifest digest of a cloned node_modules (27.7 k entries in HW's own tree) ran as one synchronous walk on
 * the main thread: 2.3 s cold / 0.43 s warm measured on 29 Oct, one `[perf] main loop stalled` per isolated worker
 * spawned (22 that day). Every keystroke crosses main, so the walk must yield to the event loop while it runs, and it
 * must still hash exactly what the synchronous walk hashed (the record's seal depends on it).
 */
function fixture(files: number): string {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-537-digest-')))
  for (let i = 0; i < files; i++) {
    const sub = join(dir, `pkg-${i % 40}`, i % 3 ? 'lib' : 'dist')
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(sub, `f${i}.js`), `// ${i}\n`.repeat(1 + (i % 7)))
  }
  symlinkSync('../pkg-1', join(dir, 'pkg-0', 'link-to-1'))
  return dir
}

/** The same 1 ms timer for `ms` with nothing else running: the loop gaps this host gives a test right now. Under a
 *  loaded gate the OS can stop a worker for longer than any fixed bound, digest or not (360 run 3c: one such stall
 *  failed the 60 ms bound at load 30-50; alone x3 it passed), so the digest's longest gap is judged against these. */
async function controlGaps(ms: number): Promise<number[]> {
  const ticks: number[] = []
  let last = performance.now()
  const timer = setInterval(() => { const now = performance.now(); ticks.push(now - last); last = now }, 1)
  await new Promise((r) => setTimeout(r, ms))
  clearInterval(timer)
  return ticks
}

/** The reference: the synchronous walk the digest used before 537, verbatim. */
function syncDigest(dir: string): string {
  const h = createHash('sha256')
  const walk = (rel = ''): void => {
    for (const name of readdirSync(rel ? join(dir, rel) : dir).sort()) {
      const r = rel ? `${rel}/${name}` : name
      const st = lstatSync(join(dir, r))
      const kind = st.isDirectory() ? 'd' : st.isSymbolicLink() ? `l:${readlinkSync(join(dir, r))}` : st.isFile() ? 'f' : 'o'
      h.update(`${r}\0${kind}\0${st.size}\0${st.mtimeMs}\0${st.ino}\n`)
      if (st.isDirectory()) walk(r)
    }
  }
  walk()
  return h.digest('hex')
}

describe('537: the manifest digest yields to the event loop', () => {
  it('a 1 ms timer keeps firing while 4,000 entries are digested, and the digest is the synchronous one', async () => {
    const dir = fixture(4000)
    const control = await controlGaps(250)
    const ticks: number[] = []
    let last = performance.now()
    const timer = setInterval(() => { const now = performance.now(); ticks.push(now - last); last = now }, 1)
    const started = performance.now()
    const digest = await manifestDigest(dir)
    const tookMs = performance.now() - started
    clearInterval(timer)
    expect(digest).toBe(syncDigest(dir))
    // RED on the base: the walk is synchronous, so no timer fires before it returns (ticks = 0).
    expect(ticks.length, `timer ticks during a ${tookMs.toFixed(0)} ms digest`).toBeGreaterThan(5)
    // And no single stretch of the walk holds the loop for long: the loop stays responsive to a keystroke. 60 ms on a
    // quiet host; on a loaded one, no worse than 3x the longest gap the same timer had just before without the digest.
    const controlMax = control.length ? Math.max(...control) : 0
    const bound = Math.max(60, 3 * controlMax)
    expect(Math.max(...ticks), `longest loop gap during the digest; control: ${controlMax.toFixed(0)} ms longest of ${control.length} ticks, bound ${bound.toFixed(0)} ms`).toBeLessThanOrEqual(bound)
  }, 30_000)

  it('an unreadable folder is still null', async () => {
    expect(await manifestDigest(join(tmpdir(), 'hw-537-missing-' + process.pid))).toBeNull()
  })
})
