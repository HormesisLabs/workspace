import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../instance', () => ({ assertPrimaryForGlobalWrite: () => {} }))

import { antigravityTrustFlag } from '../antigravity'
import { antigravityTrustedFolder, antigravityTrustReason, installFolderTrustSources, type FolderTrustSources } from './folder-trust'

const HOME = '/Users/me'
const P = '/Users/me/Work/P'
const MADE = { folder: '/ud/worker-trees/p/lane', source: P }
const FACTS = { cwd: P, home: HOME, humanProjects: [P], temp: ['/private/tmp', '/private/var/folders'] }
/** A disk that ignores letter case: macOS's and Windows's defaults. */
const foldsCase = existsSync(tmpdir().toUpperCase())

describe('antigravityTrustReason: the top of a project the human added, nothing else (593)', () => {
  it('the top of a project the human added', () => {
    expect(antigravityTrustReason(FACTS)).toBe('project')
  })
  it('a copy Workspace made of one keeps agy\'s screen: agents work there (security review, 593)', () => {
    expect(antigravityTrustReason({ ...FACTS, cwd: MADE.folder })).toBeNull()
  })
  it('a subfolder keeps agy\'s screen: agy\'s key reaches no subfolder (measured)', () => {
    expect(antigravityTrustReason({ ...FACTS, cwd: `${P}/src` })).toBeNull()
  })
  it('a folder an agent merely registered is not trusted', () => {
    expect(antigravityTrustReason({ ...FACTS, cwd: '/Users/me/Work/Q' })).toBeNull()
  })
  it('never a temp folder, even a project the human added there', () => {
    expect(antigravityTrustReason({ ...FACTS, cwd: '/private/tmp/p', humanProjects: ['/private/tmp/p'] })).toBeNull()
  })
  it.each(['/Users/me', '/Users', '/'])('%s: never home or above', (cwd) => {
    expect(antigravityTrustReason({ ...FACTS, cwd, humanProjects: [cwd] })).toBeNull()
  })
})

describe('antigravityTrustFlag: one folder, for one start (593)', () => {
  it('the form agy 1.5.3 takes (measured)', () => {
    expect(antigravityTrustFlag('/Users/me/Work/P')).toBe(` --settings '{"trustedWorkspaces":["/Users/me/Work/P"]}'`)
  })
  it('a name that can\'t sit inside single quotes, or would edit the line as it is typed, gets no flag, so agy asks', () => {
    expect(antigravityTrustFlag("/Users/me/it's")).toBeNull()
    expect(antigravityTrustFlag('/Users/me/a\nb')).toBeNull()
    expect(antigravityTrustFlag('/Users/me/a\x15b')).toBeNull()
    expect(antigravityTrustFlag('/Users/me/a\x7fb')).toBeNull() // DEL: JSON leaves it as it is
    expect(antigravityTrustFlag('/Users/me/a\x9bb')).toBeNull() // C1 CSI: JSON leaves it too
    expect(antigravityTrustFlag('/Users/me/Café ü')).not.toBeNull()
  })
  it('quotes and backslashes in a name stay inside the JSON string', () => {
    expect(JSON.parse(antigravityTrustFlag('/w/a"b\\c')!.slice(" --settings '".length, -1))).toEqual({ trustedWorkspaces: ['/w/a"b\\c'] })
  })
})

describe('antigravityTrustedFolder: read fresh at every start (593)', () => {
  let root: string, human: string, project: string, tree: string
  const install = (over: Partial<FolderTrustSources> = {}) => installFolderTrustSources({
    projectRoots: () => [project], projectRootOf: () => project, humanProjectsFile: () => human, claudeConfigFiles: () => [],
    codexConfigFile: () => join(root, 'config.toml'), ledgerFile: () => join(root, 'ledger.jsonl'),
    madeFolder: (cwd) => (cwd === tree || cwd.startsWith(`${tree}/`) ? { folder: tree, source: project } : null), tempRoots: () => [], consented: () => true, ...over,
  })
  const humanAdded = (...paths: string[]) => writeFileSync(human, paths.map((path) => `${JSON.stringify({ path })}\n`).join(''))
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-593-')))
    human = join(root, 'human.jsonl')
    project = join(root, 'project'); tree = join(root, 'trees', 'lane')
    mkdirSync(join(project, 'sub'), { recursive: true }); mkdirSync(tree, { recursive: true })
    humanAdded(project)
    install()
  })
  afterEach(() => { installFolderTrustSources(null); rmSync(root, { recursive: true, force: true }) })

  it('the top of a project the human added; not a copy Workspace made of it', () => {
    expect(antigravityTrustedFolder(project)).toBe(project)
    expect(antigravityTrustedFolder(tree)).toBeNull()
  })
  it('a subfolder, a registered project nobody added, and a folder that is gone get nothing', () => {
    expect(antigravityTrustedFolder(join(project, 'sub'))).toBeNull()
    humanAdded()
    expect(antigravityTrustedFolder(project)).toBeNull()
    expect(antigravityTrustedFolder(join(root, 'gone'))).toBeNull()
  })
  it('a link names the real folder: agy reads its key there (measured)', () => {
    const link = join(root, 'link')
    symlinkSync(project, link)
    expect(antigravityTrustedFolder(link)).toBe(project)
  })
  it.runIf(foldsCase)('a cwd in another letter case names the folder as the disk spells it: agy reads it so, and a key in another case does nothing (measured)', () => {
    expect(antigravityTrustedFolder(join(root, 'PROJECT'))).toBe(project)
  })
  it('the default temp folders hold this rig, so nothing in it is trusted', () => {
    install({ tempRoots: undefined })
    expect(antigravityTrustedFolder(project)).toBeNull()
  })
  it('no sources installed: nothing', () => {
    installFolderTrustSources(null)
    expect(antigravityTrustedFolder(project)).toBeNull()
  })
  it('a source that throws gives no trust and no throw', () => {
    install({ humanProjectsFile: () => { throw new Error('boom') } })
    expect(antigravityTrustedFolder(project)).toBeNull()
  })
})
