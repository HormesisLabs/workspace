import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { cpClone, prepareTree, type CloneFn } from './deps'

/** 435 S2 r4 (Quill Z., S2 r3 P1): the disk is read first, every check runs after it, the copy goes into a fresh
 *  folder of our own, and it becomes node_modules only if nothing changed while it was copied. Here each change is
 *  made WHILE the real `cp -c` runs (inside the clone seam), the window r4 cannot close with ordering alone. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-435-s2r4-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const git = async () => ({ ok: true, out: '', err: '' })
let n = 0
function fixture() {
  const b = join(root, String(n++)), main = join(b, 'main'), tree = join(b, 'tree'), outside = join(b, 'outside')
  for (const p of [main, tree, outside]) mkdirSync(p, { recursive: true })
  mkdirSync(join(main, 'node_modules')); writeFileSync(join(main, 'node_modules', 'payload'), 'DEP')
  for (const p of [main, tree]) writeFileSync(join(p, 'package-lock.json'), 'same')
  return { main, tree, outside, git }
}
/** A clone that does `during` at the given moment, around the real cp. */
const withChange = (during: () => void, when: 'before' | 'after' = 'after'): CloneFn => async (from, to) => {
  if (when === 'before') during()
  const r = await cpClone(from, to)
  if (when === 'after') during()
  return r
}
const temps = (tree: string) => readdirSync(tree).filter((e) => e.startsWith('.hw-deps-'))

describe('435 S2 r4: the clone holds through copying', () => {
  it('the disk is read before any check: the read happens first even when nothing will be cloned', async () => {
    const f = fixture(); const events: string[] = []
    rmSync(join(f.main, 'node_modules'), { recursive: true })
    await prepareTree({ ...f, pressure: async () => { events.push('disk'); return 'ok' as const }, clone: async (a, b) => { events.push('clone'); return cpClone(a, b) } })
    expect(events).toEqual(['disk'])
  })

  it('an equal lockfile: node_modules is our own real folder, and no temp folder is left', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: () => 'ok' })
    expect(out.cloned).toEqual(['node_modules'])
    expect(out.notes).toEqual([])
    expect(lstatSync(join(f.tree, 'node_modules')).isDirectory()).toBe(true)
    expect(readFileSync(join(f.tree, 'node_modules', 'payload'), 'utf8')).toBe('DEP')
    expect(temps(f.tree)).toEqual([])
  })

  it('the source becomes a link before cp reads it: the copied link is never node_modules', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: () => 'ok', clone: withChange(() => { renameSync(join(f.main, 'node_modules'), join(f.main, 'parked')); symlinkSync(join(f.main, 'parked'), join(f.main, 'node_modules')) }, 'before') })
    expect(out.cloned).toEqual([])
    expect(out.notes).toEqual(['shared deps: the clone is not a real folder (the source changed while it was copied); node_modules was not cloned, install it yourself.'])
    expect(existsSync(join(f.tree, 'node_modules'))).toBe(false)
    expect(temps(f.tree)).toEqual([])
  })

  it('the source is swapped for another folder during the copy: refused, nothing left', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: () => 'ok', clone: withChange(() => { renameSync(join(f.main, 'node_modules'), join(f.main, 'old')); mkdirSync(join(f.main, 'node_modules')) }) })
    expect(out.notes).toEqual(["shared deps: the main checkout's node_modules changed while it was copied; node_modules was not cloned, install it yourself."])
    expect(existsSync(join(f.tree, 'node_modules'))).toBe(false)
    expect(temps(f.tree)).toEqual([])
  })

  it('a destination link made during the copy: never followed, never replaced, nothing written outside', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: () => 'ok', clone: withChange(() => symlinkSync(f.outside, join(f.tree, 'node_modules'))) })
    expect(out.notes).toEqual(['shared deps: node_modules appeared in the tree while it was copied; node_modules was not cloned, install it yourself.'])
    expect(lstatSync(join(f.tree, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(readdirSync(f.outside)).toEqual([])
    expect(temps(f.tree)).toEqual([])
  })

  it('a real node_modules made in the tree during the copy is not ours: left exactly as it is', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: () => 'ok', clone: withChange(() => { mkdirSync(join(f.tree, 'node_modules')); writeFileSync(join(f.tree, 'node_modules', 'mine'), 'worker') }) })
    expect(out.cloned).toEqual([])
    expect(readdirSync(join(f.tree, 'node_modules'))).toEqual(['mine'])
    expect(temps(f.tree)).toEqual([])
  })

  it('a lockfile changed during the copy (tree or main): the clone is taken back out', async () => {
    for (const side of ['tree', 'main'] as const) {
      const f = fixture()
      const out = await prepareTree({ ...f, pressure: () => 'ok', clone: withChange(() => writeFileSync(join(f[side], 'package-lock.json'), 'changed')) })
      expect(out.notes).toEqual(['shared deps: the lockfiles changed while it was copied; node_modules was not cloned, install it yourself.'])
      expect(existsSync(join(f.tree, 'node_modules'))).toBe(false)
      expect(temps(f.tree)).toEqual([])
    }
  })

  it('a disk read that throws: no clone, said, never a throw', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: async () => { throw new Error('statfs failed') } })
    expect(out.cloned).toEqual([])
    expect(out.notes).toEqual(['node_modules was not cloned: the disk level could not be read; install it yourself.'])
  })

  it('r5: the temp folder replaced during the copy: the replacement and its files are left exactly as they are', async () => {
    const f = fixture(); let temp = ''
    const out = await prepareTree({ ...f, pressure: () => 'ok', clone: async (from, to) => {
      const r = await cpClone(from, to)
      temp = join(to, '..'); renameSync(temp, temp + '-parked'); mkdirSync(temp); writeFileSync(join(temp, 'USER_FILE'), 'user')
      return r
    } })
    expect(out.cloned).toEqual([])
    expect(readFileSync(join(temp, 'USER_FILE'), 'utf8')).toBe('user')
    expect(out.notes).toEqual([`shared deps: ${temp.split('/').pop()} in the tree is no longer the folder Workspace made, so it was left as it is; node_modules was not cloned, install it yourself.`])
    expect(existsSync(join(f.tree, 'node_modules'))).toBe(false)
  })

  it('r5: a replacement temp folder holding its own node_modules: that is never moved into the tree', async () => {
    const f = fixture(); let temp = ''
    await prepareTree({ ...f, pressure: () => 'ok', clone: async (from, to) => {
      const r = await cpClone(from, to)
      temp = join(to, '..'); renameSync(temp, temp + '-parked'); mkdirSync(join(temp, 'node_modules'), { recursive: true }); writeFileSync(join(temp, 'node_modules', 'foreign'), 'x')
      return r
    } })
    expect(existsSync(join(f.tree, 'node_modules'))).toBe(false)
    expect(readFileSync(join(temp, 'node_modules', 'foreign'), 'utf8')).toBe('x')
  })

  it('a failed copy leaves no temp folder', async () => {
    const f = fixture()
    const out = await prepareTree({ ...f, pressure: () => 'ok', clone: async (_a, to) => { mkdirSync(to); writeFileSync(join(to, 'half'), 'x'); return { ok: false, err: 'No space left on device' } } })
    expect(out.notes).toEqual(['node_modules was not cloned (No space left on device); install it yourself.'])
    expect(existsSync(join(f.tree, 'node_modules'))).toBe(false)
    expect(temps(f.tree)).toEqual([])
  })
})
