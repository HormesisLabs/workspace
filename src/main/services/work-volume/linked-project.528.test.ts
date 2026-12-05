import { afterAll, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { externalPathIssue } from './availability'
import { assertWorkDriveConnected } from './disk'

/** 528 (FINDINGS P1, pty-manager.ts / tab-store.ts): a project folder moved to the SSD and linked back
 *  (~/Work/proj → /Volumes/<drive>/proj) kept its ~/Work path. Unplugged, that path is no /Volumes path and the link
 *  dangles, so the spawn fell back to the home folder and a resume ran there. Through the link, it is the drive's. */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-528-link-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
// A volume name nobody has: never mounted on any machine that runs this test.
const gone = `/Volumes/HW-528-not-mounted-${process.pid}`

describe('528: a project linked onto an unplugged drive is that drive\'s, never the home folder', () => {
  it('the link itself, a folder under it, and a link to a link name the drive', () => {
    const work = join(root, 'Work'); mkdirSync(work, { recursive: true })
    symlinkSync(join(gone, 'BirdBite'), join(work, 'BirdBite'))
    symlinkSync(join(work, 'BirdBite'), join(root, 'again'))
    for (const p of [join(work, 'BirdBite'), join(work, 'BirdBite', 'backend'), join(root, 'again', 'src')]) {
      expect(externalPathIssue(p), p).toBe(`Drive not connected: ${gone}. Reconnect it and retry; your project and panes are kept.`)
      expect(() => assertWorkDriveConnected(p), p).toThrow(/^Drive not connected/)
    }
  })

  it('an internal folder, a link to one, and a plain missing folder stay as they were (no drive named)', () => {
    const real = join(root, 'real'); mkdirSync(real, { recursive: true })
    symlinkSync(real, join(root, 'to-real'))
    symlinkSync(join(root, 'nowhere'), join(root, 'dangling-internal'))
    expect(externalPathIssue(real)).toBeNull()
    expect(externalPathIssue(join(root, 'to-real'))).toBeNull()
    expect(externalPathIssue(join(root, 'dangling-internal'))).toBeNull()
    expect(externalPathIssue(join(root, 'missing', 'project'))).toBeNull()
  })

  // 528 r1 (Reviewer R3): a walk that ends nowhere known is not proof of an internal folder: nothing runs there, and the
  // pane is told why. Only a real missing component (above) proves "off every drive".
  it('a link loop is not followed forever, and is not taken for an internal folder', () => {
    symlinkSync(join(root, 'loop-b'), join(root, 'loop-a'))
    symlinkSync(join(root, 'loop-a'), join(root, 'loop-b'))
    const p = join(root, 'loop-a', 'x')
    expect(externalPathIssue(p)).toMatch(/^Project folder unreachable: .* goes through links that could not be followed \(more than 32 links/)
    expect(() => assertWorkDriveConnected(p)).toThrow(/^Project folder unreachable/)
  })

  it('a chain the system can open is followed to its drive; one past the limit is unresolved, never internal', () => {
    const chain = (name: string, n: number) => {
      let target = join(gone, name)
      for (let i = 0; i < n; i++) { const next = join(root, `${name}-${i}`); symlinkSync(target, next); target = next }
      return target
    }
    expect(externalPathIssue(chain('c17', 17))).toBe(`Drive not connected: ${gone}. Reconnect it and retry; your project and panes are kept.`)
    expect(externalPathIssue(chain('c40', 40))).toMatch(/^Project folder unreachable: .*\(more than 32 links/)
    expect(() => assertWorkDriveConnected(chain('c41', 41))).toThrow(/^Project folder unreachable/)
  })

  it('a folder whose contents cannot be read is unresolved, not internal', () => {
    if (process.getuid?.() === 0) return // root reads through any mode bit
    const locked = join(root, 'locked'); mkdirSync(locked)
    symlinkSync(join(gone, 'p'), join(locked, 'p'))
    chmodSync(locked, 0o000)
    try {
      expect(externalPathIssue(join(locked, 'p', 'src'))).toMatch(/^Project folder unreachable: .*could not be read \(EACCES\)/)
    } finally { chmodSync(locked, 0o755) }
  })
})

it('X3 a finite 17-link external project must not fall back home',()=>{
 let target=join(gone,'project');
 for(let i=0;i<17;i++){const next=join(root,'chain'+i);symlinkSync(target,next);target=next;}
 expect(()=>assertWorkDriveConnected(target)).toThrow();
});
