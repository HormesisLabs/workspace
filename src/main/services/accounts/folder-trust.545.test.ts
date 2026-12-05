import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
const gate = vi.hoisted(() => ({ allow: true }))
vi.mock('../instance', () => ({ assertPrimaryForGlobalWrite: () => { if (!gate.allow) throw new Error('no consent') }, runAsGlobalCleanup: <T>(fn: () => T): T => fn() }))

import { forgetWorkspaceFolder, installFolderTrustSources, markClaudeFolderTrusted, prepareFolderTrust, removeWrittenFolderTrust, type FolderTrustSources } from './folder-trust'

describe('writing the trust (545)', () => {
  let root: string, claude: string, tree: string, project: string, ledger: string
  const read = (f = claude) => JSON.parse(readFileSync(f, 'utf8'))
  const install = (over: Partial<FolderTrustSources> = {}) => installFolderTrustSources({
    projectRoots: () => [project], projectRootOf: () => project, humanProjectsFile: () => join(root, 'human.jsonl'), claudeConfigFiles: () => [claude],
    codexConfigFile: () => join(root, 'config.toml'), ledgerFile: () => ledger,
    madeFolder: (cwd) => (cwd === tree || cwd.startsWith(`${tree}/`) ? { folder: tree, source: project } : null), consented: () => true, ...over,
  })
  const prepare = (cwd: string) => prepareFolderTrust({ kind: 'claude', cwd, claudeConfigFile: claude })

  beforeEach(() => {
    gate.allow = true
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-545-')))
    claude = join(root, '.claude.json'); ledger = join(root, 'ledger.jsonl'); project = join(root, 'project')
    tree = join(root, 'trees', 'p', 'lane')
    mkdirSync(tree, { recursive: true }); mkdirSync(project)
    writeFileSync(claude, JSON.stringify({ oauthAccount: { emailAddress: 'x' }, numStartups: 3, projects: { [project]: { allowedTools: ['Bash'], hasTrustDialogAccepted: true } } }), { mode: 0o600 })
    install()
  })
  afterEach(() => { installFolderTrustSources(null); rmSync(root, { recursive: true, force: true }) })

  it('a tree made from a trusted project gets the key before spawn, and nothing else in the file moves', () => {
    const before = read()
    prepare(tree)
    const after = read()
    expect(after.projects[tree]).toEqual({ hasTrustDialogAccepted: true })
    delete after.projects[tree]
    expect(after).toEqual(before)
    expect(statSync(claude).mode & 0o777).toBe(0o600)
  })

  it('without consent nothing is written and nothing throws', () => {
    gate.allow = false
    expect(() => prepare(tree)).not.toThrow()
    expect(read().projects[tree]).toBeUndefined()
  })

  it('never waits on the main thread: a held lock answers at once, and the lock is left to its owner', () => {
    mkdirSync(`${claude}.lock`)
    const started = performance.now()
    expect(markClaudeFolderTrusted(claude, tree)).toBe('busy')
    expect(performance.now() - started).toBeLessThan(50)
    expect(read().projects[tree]).toBeUndefined()
    expect(existsSync(`${claude}.lock`)).toBe(true)
    rmSync(`${claude}.lock`, { recursive: true })
    expect(markClaudeFolderTrusted(claude, tree)).toBe('added')
    expect(existsSync(`${claude}.lock`)).toBe(false)
  })

  it('a brief hold is retried on a timer; a lasting one writes nothing', async () => {
    mkdirSync(`${claude}.lock`)
    prepare(tree)
    expect(read().projects[tree]).toBeUndefined()
    rmSync(`${claude}.lock`, { recursive: true })
    await vi.waitFor(() => expect(read().projects[tree]).toEqual({ hasTrustDialogAccepted: true }))

    const second = join(tree, 'sub'); mkdirSync(second)
    mkdirSync(`${claude}.lock`)
    vi.useFakeTimers()
    try {
      prepare(second)
      vi.advanceTimersByTime(60_000)
      expect(read().projects[second]).toBeUndefined()
    } finally { vi.useRealTimers() }
    rmSync(`${claude}.lock`, { recursive: true })
  })

  it('a lock on either side of a link stops the write, and the undo too', async () => {
    const link = join(root, 'link.json'); symlinkSync(claude, link)
    mkdirSync(`${claude}.lock`)
    expect(markClaudeFolderTrusted(link, tree)).toBe('busy')
    rmSync(`${claude}.lock`, { recursive: true })
    mkdirSync(`${link}.lock`)
    expect(markClaudeFolderTrusted(link, tree)).toBe('busy')
    rmSync(`${link}.lock`, { recursive: true })
    expect(markClaudeFolderTrusted(link, tree)).toBe('added')
    expect(read().projects[tree]).toEqual({ hasTrustDialogAccepted: true })

    writeFileSync(ledger, `${JSON.stringify({ file: link, folder: tree })}\n`)
    mkdirSync(`${claude}.lock`)
    expect((await removeWrittenFolderTrust(() => {}))[0]).toMatch(/busy/)
    expect(read().projects[tree]).toEqual({ hasTrustDialogAccepted: true })
    rmSync(`${claude}.lock`, { recursive: true })
    expect(await removeWrittenFolderTrust(() => {})).toEqual([])
    expect(read().projects[tree]).toBeUndefined()
  })

  it('re-reads under the lock, so a save Claude finished meanwhile survives', () => {
    expect(markClaudeFolderTrusted(claude, tree)).toBe('added')
    const c = read(); c.numStartups = 99; writeFileSync(claude, JSON.stringify(c))
    expect(markClaudeFolderTrusted(claude, `${tree}/sub`)).toBe('added')
    expect(read().numStartups).toBe(99)
  })

  it('an unreadable file is left alone', () => {
    writeFileSync(claude, '{ truncated')
    expect(markClaudeFolderTrusted(claude, tree)).toBe('unreadable')
    expect(readFileSync(claude, 'utf8')).toBe('{ truncated')
  })

  it('the undo takes back exactly what was written', async () => {
    prepare(tree)
    const c = read(); c.projects[tree].allowedTools = ['Read']; c.projects['/mine'] = { hasTrustDialogAccepted: true }; writeFileSync(claude, JSON.stringify(c))
    const backed: string[] = []
    expect(await removeWrittenFolderTrust((p) => backed.push(p))).toEqual([])
    expect(read().projects[tree]).toEqual({ allowedTools: ['Read'] })
    expect(read().projects['/mine']).toEqual({ hasTrustDialogAccepted: true })
    expect(backed).toEqual([claude])
    expect(existsSync(ledger)).toBe(false)
  })

  it('a row added while the undo waits on the lock stays revocable', async () => {
    prepare(tree)
    mkdirSync(`${claude}.lock`)
    const undo = removeWrittenFolderTrust(() => {})
    appendFileSync(ledger, `${JSON.stringify({ file: claude, folder: '/later' })}\n`)
    rmSync(`${claude}.lock`, { recursive: true })
    expect(await undo).toEqual([])
    expect(readFileSync(ledger, 'utf8')).toContain('/later')
    expect(readFileSync(ledger, 'utf8')).not.toContain(`"${tree}"`)
  })

  it('removing a tree removes its trust and leaves other trees\' alone', async () => {
    const other = join(root, 'trees', 'p', 'kept'); mkdirSync(other)
    install({ madeFolder: (cwd) => (cwd === tree || cwd === other ? { folder: cwd, source: project } : null) })
    prepare(tree); prepare(other)
    forgetWorkspaceFolder(tree)
    await vi.waitFor(() => expect(read().projects[tree]).toBeUndefined())
    expect(read().projects[other]).toEqual({ hasTrustDialogAccepted: true })
    expect(readFileSync(ledger, 'utf8')).not.toContain(`"${tree}"`)
    expect(readFileSync(ledger, 'utf8')).toContain(other)
  })

  it('a row a spawn adds while a removal waits on the lock stays in the ledger', async () => {
    const other = join(root, 'trees', 'p', 'kept'); mkdirSync(other)
    install({ madeFolder: (cwd) => (cwd === tree || cwd === other ? { folder: cwd, source: project } : null) })
    prepare(tree)
    mkdirSync(`${claude}.lock`)
    forgetWorkspaceFolder(tree)
    appendFileSync(ledger, `${JSON.stringify({ file: claude, folder: other })}\n`)
    rmSync(`${claude}.lock`, { recursive: true })
    await vi.waitFor(() => expect(read().projects[tree]).toBeUndefined())
    await vi.waitFor(() => expect(readFileSync(ledger, 'utf8')).not.toContain(`"${tree}"`))
    expect(readFileSync(ledger, 'utf8')).toContain(other)
  })
})
