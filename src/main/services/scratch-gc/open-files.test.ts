import { describe, it, expect } from 'vitest'
import { parseLsofNames, probeOpenFiles, type LsofResult, type OpenFilesDeps } from './open-files'

/**
 * 231: the in-use check. Measured on the founder's Mac, 26 Sep: `lsof -Fn +D /private/tmp/claude-501`
 * 71.09 s (the host allowed 30 s), system-wide `lsof -Fn` 2.31 s; `lsof +D <idle dir>` exits 1 with
 * empty stdout AND empty stderr — that means "nothing open", not a failure.
 */

const PAD = '/private/tmp/claude-501/proj'
const ok = (stdout: string, code = 0): LsofResult => ({ stdout, stderr: '', code, timedOut: false })
const nothingOpen: LsofResult = { stdout: '', stderr: '', code: 1, timedOut: false }
const killed = (partial = ''): LsofResult => ({ stdout: partial, stderr: '', code: null, timedOut: true })
const listing = (...paths: string[]) => paths.map((p) => `p123\nfcwd\nn${p}`).join('\n') + '\n'

function deps(all: LsofResult | Error, perDir: Record<string, LsofResult | Error> = {}): OpenFilesDeps & { asked: string[] } {
  const asked: string[] = []
  let t = 0
  return {
    asked,
    listAll: async () => { if (all instanceof Error) throw all; return all },
    listUnder: async (dir) => { asked.push(dir); t += 1_000; const r = perDir[dir] ?? nothingOpen; if (r instanceof Error) throw r; return r },
    now: () => t,
  }
}

describe('parseLsofNames', () => {
  it('keeps only n-lines that are absolute paths (not sockets, pipes or pids)', () => {
    expect(parseLsofNames('p1\nfcwd\nn/a/b\nf3\nn->0xabc\nnpipe\nn/c d/e\n')).toEqual(['/a/b', '/c d/e'])
  })
})

describe('probeOpenFiles', () => {
  it('one system-wide listing answers for every entry: no per-dir walk, nothing unchecked', async () => {
    // `${PAD}/s10/x` is NOT under `${PAD}/s1`: a string-prefix match would keep s1 forever.
    const d = deps(ok(listing(`${PAD}/s1/scratchpad/out.log`, '/Users/me/elsewhere', `${PAD}/s2`, `${PAD}/s10/x`)))
    const r = await probeOpenFiles([`${PAD}/s1`, `${PAD}/s2`, `${PAD}/s3`], d)
    expect(r).toMatchObject({ method: 'system', unchecked: new Set() })
    expect([...r.open].sort()).toEqual([`${PAD}/s1/scratchpad/out.log`, `${PAD}/s2`])
    expect(d.asked).toEqual([])
  })

  it('a system listing that timed out is NOT trusted, even with partial output: it falls back per entry', async () => {
    const d = deps(killed(listing(`${PAD}/s1/x`)), { [`${PAD}/s2`]: ok(listing(`${PAD}/s2/y`)) })
    const r = await probeOpenFiles([`${PAD}/s1`, `${PAD}/s2`], d)
    expect(r.method).toBe('per-dir')
    expect(d.asked).toEqual([`${PAD}/s1`, `${PAD}/s2`])
    expect([...r.open]).toEqual([`${PAD}/s2/y`])
    expect(r.unchecked.size).toBe(0)
  })

  it('per entry: "exit 1, no output" is nothing open; a timeout or an error marks THAT entry unchecked only', async () => {
    const d = deps(new Error('spawn lsof ENOENT'), {
      [`${PAD}/idle`]: nothingOpen,
      [`${PAD}/huge`]: killed(),
      [`${PAD}/denied`]: { stdout: '', stderr: 'lsof: WARNING: can\'t stat() …', code: 1, timedOut: false },
      [`${PAD}/busy`]: ok(listing(`${PAD}/busy/f`)),
    })
    const r = await probeOpenFiles([`${PAD}/idle`, `${PAD}/huge`, `${PAD}/denied`, `${PAD}/busy`], d)
    expect([...r.unchecked].sort()).toEqual([`${PAD}/denied`, `${PAD}/huge`])
    expect([...r.open]).toEqual([`${PAD}/busy/f`])
    expect(r.notes.join(' ')).toMatch(/2 of 4 entries unchecked/)
  })

  it('an empty system listing is a failure, not "nothing is open anywhere"', async () => {
    const d = deps(ok(''))
    const r = await probeOpenFiles([`${PAD}/s1`], d)
    expect(r.method).toBe('per-dir')
    expect(d.asked).toEqual([`${PAD}/s1`])
  })

  it('stops walking after the budget: the rest are unchecked (kept), never guessed free', async () => {
    const dirs = Array.from({ length: 5 }, (_, i) => `${PAD}/s${i}`)
    const d = deps(killed())
    const r = await probeOpenFiles(dirs, d, 2_500)
    expect(d.asked).toEqual(dirs.slice(0, 3)) // each probe costs 1 s on the fake clock; the 4th starts past 2.5 s
    expect([...r.unchecked]).toEqual([`${PAD}/s3`, `${PAD}/s4`])
  })
})

it('does not trust an error/permission warning with partial system output', async () => {
  for (const result of [
    { ...ok(listing(`${PAD}/busy/f`), 2) },
    { ...ok(listing(`${PAD}/busy/f`), 1), stderr: 'permission denied' },
    { ...ok(listing(`${PAD}/busy/f`)), stderr: 'WARNING: cannot stat another volume' },
  ]) {
    const d = deps(result, { [`${PAD}/idle`]: nothingOpen })
    expect((await probeOpenFiles([`${PAD}/idle`], d)).method).toBe('per-dir')
    expect(d.asked).toEqual([`${PAD}/idle`])
  }
})

it('keeps entries with partial/error per-directory output even if names were printed', async () => {
  const partial = { ...ok(listing('/elsewhere/open'), 1), stderr: 'cannot stat subtree' }
  const d = deps(killed(), { [`${PAD}/unknown`]: partial })
  const r = await probeOpenFiles([`${PAD}/unknown`], d)
  expect([...r.unchecked]).toEqual([`${PAD}/unknown`])
})

it('does not spawn lsof when there are no entries to check', async () => {
  let calls = 0
  const r = await probeOpenFiles([], { listAll: async () => { calls++; return killed() }, listUnder: async () => { calls++; return killed() }, now: () => 0 })
  expect(calls).toBe(0)
  expect(r.unchecked.size).toBe(0)
})

it('a missing lsof binary is "cannot tell": every entry is unchecked, no per-entry spawn is attempted, and the probe says why', async () => {
  const missing: LsofResult = { stdout: '', stderr: 'spawn lsof ENOENT', code: null, timedOut: false, missing: true }
  const d = deps(missing)
  const r = await probeOpenFiles([`${PAD}/s1`, `${PAD}/s2`], d)
  expect(d.asked).toEqual([])
  expect(r.open.size).toBe(0)
  expect([...r.unchecked].sort()).toEqual([`${PAD}/s1`, `${PAD}/s2`])
  expect(r.lsofMissing).toBe(true)
})
