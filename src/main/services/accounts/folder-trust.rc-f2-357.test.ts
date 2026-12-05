import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// RC 1.0.6 fix F2 (357; Kip Z.'s RC interaction review r2, REVIEW-RC-106-R2-CODEX.md, item 5): the folder-trust ledger
// keeps a row until the trust it recorded is taken back. A file on a disk that is not connected can't be reached, never
// absent: reported, and its row stays for the next Remove. A copy before the change that fails stops it. Real files in a
// throwaway folder; a disk is a folder under a throwaway Volumes root, and unplugging it is a rename.

vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../instance', () => ({ assertPrimaryForGlobalWrite: () => {}, runAsGlobalCleanup: <T>(fn: () => T): T => fn() }))

import { installFolderTrustSources, removeWrittenFolderTrust } from './folder-trust'
import { _setVolumesRootForTests } from '../claude-destinations'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-f2-trust-')))
const volumes = join(root, 'Volumes')
const disk = join(volumes, 'ext')
const unplugged = join(root, 'ext-unplugged')
const ledger = join(root, 'ud', 'folder-trust-writes.jsonl')
const PROJECT = '/w/p'
const TRUST = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
const USER = 'model = "x"\n'

const rows = (): unknown[] => (existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const codexRow = (file: string) => ({ file, folder: PROJECT, provider: 'codex' })
/** A Codex config.toml holding the trust Workspace wrote, with its row on the ledger. */
function trusted(file: string): void {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, `${USER}\n${TRUST}`)
  writeFileSync(ledger, `${[...rows(), codexRow(file)].map((r) => JSON.stringify(r)).join('\n')}\n`)
}

beforeEach(() => {
  for (const p of [volumes, unplugged, join(root, 'ud'), join(root, 'home')]) rmSync(p, { recursive: true, force: true })
  mkdirSync(join(root, 'ud'), { recursive: true })
  mkdirSync(disk, { recursive: true })
  _setVolumesRootForTests(volumes)
  installFolderTrustSources({
    projectRoots: () => [], projectRootOf: () => null, humanProjectsFile: () => join(root, 'ud', 'human-projects.jsonl'),
    claudeConfigFiles: () => [], codexConfigFile: () => join(disk, 'codex', 'config.toml'), ledgerFile: () => ledger,
    madeFolder: () => null, consented: () => true,
  })
})
afterAll(() => {
  installFolderTrustSources(null)
  _setVolumesRootForTests(null)
  rmSync(root, { recursive: true, force: true })
})

describe('Kip RC r2 5: a trust row on a disk that is not connected', () => {
  it('Kip\'s probe: Remove reports it and keeps the row; after reconnect the retry removes trust_level = "trusted"', async () => {
    const config = join(disk, 'codex', 'config.toml')
    trusted(config)
    renameSync(disk, unplugged)
    const first = await removeWrittenFolderTrust(() => {})
    expect(first).toEqual([expect.stringContaining(config)])
    expect(first[0]).toMatch(/can't be reached/)
    expect(rows()).toEqual([codexRow(config)])
    renameSync(unplugged, disk)
    expect(await removeWrittenFolderTrust(() => {})).toEqual([])
    expect(readFileSync(config, 'utf8')).not.toContain('trust_level = "trusted"')
    expect(readFileSync(config, 'utf8')).toContain(USER)
    expect(rows()).toEqual([])
  })

  it('a Codex home in HOME that is a link into the disk: the same', async () => {
    const real = join(disk, 'codex')
    const home = join(root, 'home', '.codex')
    mkdirSync(join(root, 'home'), { recursive: true })
    mkdirSync(real, { recursive: true })
    symlinkSync(real, home)
    const config = join(home, 'config.toml')
    trusted(config)
    renameSync(disk, unplugged)
    expect(await removeWrittenFolderTrust(() => {})).toEqual([expect.stringMatching(/can't be reached/)])
    expect(rows()).toEqual([codexRow(config)])
    renameSync(unplugged, disk)
    expect(await removeWrittenFolderTrust(() => {})).toEqual([])
    expect(readFileSync(config, 'utf8')).not.toContain('trust_level')
    expect(rows()).toEqual([])
  })

  it('two files, one reached and one not: the reached one is done and leaves the ledger, the other stays', async () => {
    const away = join(disk, 'codex', 'config.toml')
    const here = join(root, 'home', 'codex', 'config.toml')
    trusted(away)
    trusted(here)
    renameSync(disk, unplugged)
    expect(await removeWrittenFolderTrust(() => {})).toEqual([expect.stringContaining(away)])
    expect(readFileSync(here, 'utf8')).not.toContain('trust_level')
    expect(rows()).toEqual([codexRow(away)])
  })

  it('control: a file that is gone (deleted, on no disk) holds nothing of Workspace: no problem, and its row leaves', async () => {
    const config = join(root, 'home', 'codex', 'config.toml')
    trusted(config)
    rmSync(join(root, 'home'), { recursive: true })
    expect(await removeWrittenFolderTrust(() => {})).toEqual([])
    expect(rows()).toEqual([])
  })
})

describe('Kip RC r2 5: the copy before the change is waited for', () => {
  it('a copy that fails (a rejected promise): reported, nothing changed, the row stays', async () => {
    const config = join(root, 'home', 'codex', 'config.toml')
    trusted(config)
    const problems = await removeWrittenFolderTrust(async () => { throw new Error('ENOSPC: no space left on device, copyfile') })
    expect(problems).toEqual([expect.stringMatching(/ENOSPC/)])
    expect(readFileSync(config, 'utf8')).toBe(`${USER}\n${TRUST}`)
    expect(rows()).toEqual([codexRow(config)])
  })

  it('a copy that throws at once: the same', async () => {
    const config = join(root, 'home', 'codex', 'config.toml')
    trusted(config)
    expect(await removeWrittenFolderTrust(() => { throw new Error('EACCES: permission denied, copyfile') })).toEqual([expect.stringMatching(/EACCES/)])
    expect(readFileSync(config, 'utf8')).toContain('trust_level = "trusted"')
    expect(rows()).toEqual([codexRow(config)])
  })

  it('control: a copy that is made, then the trust is taken back', async () => {
    const config = join(root, 'home', 'codex', 'config.toml')
    trusted(config)
    const copied: string[] = []
    expect(await removeWrittenFolderTrust(async (p) => { copied.push(readFileSync(p, 'utf8')) })).toEqual([])
    expect(copied).toEqual([`${USER}\n${TRUST}`])
    expect(readFileSync(config, 'utf8')).not.toContain('trust_level')
  })
})
