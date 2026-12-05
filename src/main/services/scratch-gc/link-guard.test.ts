import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { assertRealUnder, linkState } from './link-guard'

/**
 * 231-r2, adversarial: Verifier D linked `/private/tmp/hw-vd231-link` → a folder in the user's home; its 10-day-old
 * `test-results/` was listed THROUGH the link and trashed. A string under the root is not a directory under it.
 */

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'hw-janitor-link-')))
const scratch = join(ROOT, 'scratch'), home = join(ROOT, 'home')
mkdirSync(join(scratch, 'hw-real', 'test-results'), { recursive: true })
mkdirSync(join(home, 'outside-repo', 'test-results'), { recursive: true }); writeFileSync(join(home, 'outside-repo', 'test-results', 'trace-keep.txt'), 'user\n')
symlinkSync(join(home, 'outside-repo'), join(scratch, 'hw-link'))
symlinkSync(join(scratch, 'hw-real'), join(ROOT, 'alias-of-real'))
afterAll(() => rmSync(ROOT, { recursive: true, force: true }))

describe('linkState', () => {
  it('flags the link itself AND anything reached through it; a real dir is not a link', async () => {
    expect(await linkState(join(scratch, 'hw-link'))).toMatchObject({ link: true, real: join(home, 'outside-repo') })
    expect(await linkState(join(scratch, 'hw-link', 'test-results'))).toMatchObject({ link: true, real: join(home, 'outside-repo', 'test-results') })
    expect(await linkState(join(scratch, 'hw-real', 'test-results'))).toEqual({ link: false, real: join(scratch, 'hw-real', 'test-results') })
    symlinkSync(join(ROOT, 'gone'), join(scratch, 'hw-dangling'))
    expect(await linkState(join(scratch, 'hw-dangling'))).toMatchObject({ link: true, real: null })
  })
})

describe('assertRealUnder — the check at the moment of removal', () => {
  it('refuses the verifier\'s path: test-results under a symlinked hw entry, whose real place is the user\'s home', async () => {
    await expect(assertRealUnder(join(scratch, 'hw-link', 'test-results'), [scratch])).rejects.toThrow(/reached through a link/)
    await expect(assertRealUnder(join(scratch, 'hw-link'), [scratch])).rejects.toThrow(/symbolic link/)
  })
  it('refuses a real dir outside every root, a root itself, and a path reached through a link to a real root dir', async () => {
    await expect(assertRealUnder(join(home, 'outside-repo'), [scratch])).rejects.toThrow(/not inside a scratch root/)
    await expect(assertRealUnder(scratch, [scratch])).rejects.toThrow(/not inside a scratch root/)
    await expect(assertRealUnder(join(ROOT, 'alias-of-real', 'test-results'), [scratch])).rejects.toThrow(/through a link/)
  })
  it('allows a real dir inside a real root', async () => {
    await expect(assertRealUnder(join(scratch, 'hw-real', 'test-results'), [scratch])).resolves.toBeUndefined()
  })
})
