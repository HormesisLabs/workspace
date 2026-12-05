import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import TOML from '@iarna/toml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hermeticEnv } from '../../../shared/hermetic-env'

vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
const gate = vi.hoisted(() => ({ allow: true }))
vi.mock('../instance', () => ({ assertPrimaryForGlobalWrite: () => { if (!gate.allow) throw new Error('no consent') }, runAsGlobalCleanup: <T>(fn: () => T): T => fn() }))

import { addCodexTrust, markCodexFolderTrusted, removeCodexTrust } from './codex-folder-trust'
import {
  backfillFolderTrust, ClaudeFolderNeededError, claudeStartFolder, codexRestrictedFolders, codexTrustReason, codexTrustTarget, forgetWorkspaceFolder, installFolderTrustSources,
  markClaudeFolderTrusted, noteHumanProject, prepareFolderTrust, removeWrittenFolderTrust, seedHumanProjects, type FolderTrustSources, type WorkspaceFolder,
} from './folder-trust'

const HOME = '/Users/me'
const FACTS = { cwd: '', target: '', home: HOME, made: null as WorkspaceFolder | null, humanProjects: ['/Users/me/Work/P'] }
const MADE = { folder: '/ud/worker-trees/p/lane', source: '/Users/me/Work/P' }
/** A disk that ignores letter case: macOS's and Windows's defaults. */
const foldsCase = existsSync(tmpdir().toUpperCase())

describe('codexTrustReason: the origin rule stays for Codex (577)', () => {
  it('a project the human added, and a folder in it', () => {
    expect(codexTrustReason({ ...FACTS, cwd: '/Users/me/Work/P', target: '/Users/me/Work/P' })).toBe('project')
    expect(codexTrustReason({ ...FACTS, cwd: '/Users/me/Work/P/src', target: '/Users/me/Work/P' })).toBe('project')
  })
  it('a copy Workspace made of one, whose key lands on the copy or on the project', () => {
    expect(codexTrustReason({ ...FACTS, cwd: MADE.folder, target: MADE.folder, made: MADE })).toBe('workspace-made')
    expect(codexTrustReason({ ...FACTS, cwd: MADE.folder, target: MADE.source, made: MADE })).toBe('workspace-made')
  })
  it('a repository enclosing a copy is not vouched for by the copy', () => {
    expect(codexTrustReason({ ...FACTS, cwd: MADE.folder, target: '/ud', made: MADE })).toBeNull()
  })
  it.each(['/private/tmp/agent-made', '/Users/me/Work/Pother', '/Users/me/Work'])('%s is no project of the human\'s', (cwd) => {
    expect(codexTrustReason({ ...FACTS, cwd, target: cwd })).toBeNull()
  })
  it('a copy of anything else is not trusted', () => {
    expect(codexTrustReason({ ...FACTS, cwd: MADE.folder, target: MADE.folder, made: { ...MADE, source: '/private/tmp/hw-9' } })).toBeNull()
  })
  it.each(['/Users/me', '/Users', '/'])('%s: never home or above', (cwd) => {
    expect(codexTrustReason({ ...FACTS, cwd, target: cwd, humanProjects: [cwd] })).toBeNull()
  })
  it('a project at or above home vouches for nothing, and a home that is a repository is never the key', () => {
    expect(codexTrustReason({ ...FACTS, cwd: '/Users/me/x', target: '/Users/me/x', humanProjects: ['/Users/me'] })).toBeNull()
    expect(codexTrustReason({ ...FACTS, cwd: '/Users/me/Work/P', target: '/Users/me' })).toBeNull()
    expect(codexTrustReason({ ...FACTS, cwd: '/Users/me/x', target: '/Users/me/x', made: { folder: '/Users/me', source: '/Users/me/Work/P' } })).toBeNull()
  })
})

describe('addCodexTrust / removeCodexTrust: the one key, the rest of the file byte for byte (577)', () => {
  const HAND = '# my settings\nmodel = "gpt"   # keep\n\n[tui]\ntheme = "dark"\n'

  it('appends in the form Codex writes, and everything before it stays', () => {
    const { out, outcome } = addCodexTrust(HAND, '/w/p')
    expect(outcome).toBe('added')
    expect(out).toBe(`${HAND}\n[projects."/w/p"]\ntrust_level = "trusted"\n`)
  })
  it('an empty file', () => {
    expect(addCodexTrust('', '/w/p').out).toBe('[projects."/w/p"]\ntrust_level = "trusted"\n')
  })
  it('joins a table the folder already has', () => {
    const raw = '[projects."/w/p"]\nnote = "mine"\n\n[tui]\na = 1\n'
    expect(addCodexTrust(raw, '/w/p').out).toBe('[projects."/w/p"]\ntrust_level = "trusted"\nnote = "mine"\n\n[tui]\na = 1\n')
  })
  it('a level already set is left: trusted is present, untrusted is the human\'s', () => {
    expect(addCodexTrust('[projects."/w/p"]\ntrust_level = "trusted"\n', '/w/p')).toEqual({ out: null, outcome: 'present' })
    expect(addCodexTrust('[projects."/w/p"]\ntrust_level = "untrusted"\n', '/w/p')).toEqual({ out: null, outcome: 'declined' })
    expect(addCodexTrust('[projects]\n"/w/p" = { trust_level = "untrusted" }\n', '/w/p')).toEqual({ out: null, outcome: 'declined' })
  })
  it('what it cannot splice safely it does not touch', () => {
    expect(addCodexTrust('this is = = not toml', '/w/p')).toEqual({ out: null, outcome: 'unreadable' })
    expect(addCodexTrust('[projects]\n"/w/p" = { note = "x" }\n', '/w/p')).toEqual({ out: null, outcome: 'unreadable' })
    expect(addCodexTrust('projects = { "/other" = { trust_level = "trusted" } }\n', '/w/p')).toEqual({ out: null, outcome: 'unreadable' })
  })
  it.each(['/w/with "quote"', 'C:\\Users\\me\\p', '/w/ünï cödé/p'])('%s round-trips through TOML', (folder) => {
    const out = addCodexTrust(HAND, folder).out!
    expect((TOML.parse(out).projects as Record<string, { trust_level: string }>)[folder].trust_level).toBe('trusted')
    expect(removeCodexTrust(out, folder)).toBe(HAND)
  })
  it('the undo restores the bytes, and keeps what the human added to the table meanwhile', () => {
    expect(removeCodexTrust(addCodexTrust(HAND, '/w/p').out!, '/w/p')).toBe(HAND)
    expect(removeCodexTrust(addCodexTrust('', '/w/p').out!, '/w/p')).toBe('')
    const middle = 'a = 1\n\n[projects."/w/p"]\ntrust_level = "trusted"\n\n[tui]\nb = 2\n'
    expect(removeCodexTrust(middle, '/w/p')).toBe('a = 1\n\n[tui]\nb = 2\n')
    expect(removeCodexTrust('[projects."/w/p"]\ntrust_level = "trusted"\nnote = "mine"\n', '/w/p')).toBe('[projects."/w/p"]\nnote = "mine"\n')
  })
  it('the undo leaves a level it did not write', () => {
    expect(removeCodexTrust('[projects."/w/p"]\ntrust_level = "untrusted"\n', '/w/p')).toBeNull()
    expect(removeCodexTrust('a = 1\n', '/w/p')).toBeNull()
  })
})

describe('writing the trust (577)', () => {
  let root: string, claude: string, codex: string, ledger: string, human: string, project: string, tree: string
  const read = (f = claude) => JSON.parse(readFileSync(f, 'utf8'))
  const key = (f: string, folder: string) => read(f).projects?.[folder]?.hasTrustDialogAccepted
  const level = (folder: string) => (TOML.parse(readFileSync(codex, 'utf8')).projects as Record<string, { trust_level?: string }> | undefined)?.[folder]?.trust_level
  const install = (over: Partial<FolderTrustSources> = {}) => installFolderTrustSources({
    projectRoots: () => [project], projectRootOf: () => project, humanProjectsFile: () => human, claudeConfigFiles: () => [claude],
    codexConfigFile: () => codex, ledgerFile: () => ledger, tempRoots: () => [],
    madeFolder: (cwd) => (cwd === tree || cwd.startsWith(`${tree}/`) ? { folder: tree, source: project } : null), consented: () => true, ...over,
  })
  const claudeAt = (cwd: string, file = claude) => prepareFolderTrust({ kind: 'claude', cwd, claudeConfigFile: file })
  const codexAt = (cwd: string) => prepareFolderTrust({ kind: 'codex', cwd })
  const humanAdded = (...paths: string[]) => writeFileSync(human, paths.map((path) => `${JSON.stringify({ path })}\n`).join(''))
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd, env: hermeticEnv(process.env) })
  const dir = (...parts: string[]) => { const d = join(root, ...parts); mkdirSync(d, { recursive: true }); return d }

  beforeEach(() => {
    gate.allow = true
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-577-')))
    claude = join(root, '.claude.json'); codex = join(root, 'config.toml'); ledger = join(root, 'ledger.jsonl'); human = join(root, 'human.jsonl')
    project = dir('project'); tree = dir('trees', 'p', 'lane')
    writeFileSync(claude, JSON.stringify({ oauthAccount: { emailAddress: 'x' }, numStartups: 3, projects: {} }), { mode: 0o600 })
    writeFileSync(codex, '# mine\nmodel = "gpt"\n', { mode: 0o640 })
    install()
  })
  afterEach(() => { installFolderTrustSources(null); rmSync(root, { recursive: true, force: true }) })

  describe('Claude: every folder a pane starts in', () => {
    it('a folder with no project, no record and no origin at all', () => {
      const anywhere = dir('Work', 'unregistered')
      install({ projectRoots: () => [], madeFolder: () => null })
      const before = read()
      claudeAt(anywhere)
      const after = read()
      expect(after.projects[anywhere]).toEqual({ hasTrustDialogAccepted: true })
      delete after.projects[anywhere]
      expect(after).toEqual(before)
    })
    it('a project subfolder, a fresh tree, and a repository nested anywhere', () => {
      const sub = dir('project', 'a', 'b'), clone = dir('project', 'vendor', 'foreign'); mkdirSync(join(clone, '.git'))
      for (const cwd of [sub, tree, clone]) claudeAt(cwd)
      for (const cwd of [sub, tree, clone]) expect(key(claude, cwd)).toBe(true)
    })
    it('the key is written on the real path, the form Claude looks up, and never on the link', () => {
      const real = dir('elsewhere'), link = join(tree, 'out'); symlinkSync(real, link)
      claudeAt(link)
      expect(key(claude, real)).toBe(true)
      expect(key(claude, link)).toBeUndefined()
    })
    it('a false is Claude\'s own default, not a No: it is replaced, and the entry keeps its other keys', () => {
      const cwd = dir('ran-here')
      writeFileSync(claude, JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: false, allowedTools: ['Read'], lastSessionId: 's' } } }))
      claudeAt(cwd)
      expect(read().projects[cwd]).toEqual({ hasTrustDialogAccepted: true, allowedTools: ['Read'], lastSessionId: 's' })
    })
    it('only the pane\'s own account is written', () => {
      const other = join(root, 'other.json'); writeFileSync(other, '{"projects":{}}')
      install({ claudeConfigFiles: () => [claude, other] })
      claudeAt(project)
      expect(key(claude, project)).toBe(true)
      expect(key(other, project)).toBeUndefined()
    })
    it('home and everything above it are never written', () => {
      for (const cwd of [homedir(), '/']) claudeAt(cwd)
      expect(read().projects).toEqual({})
      expect(existsSync(ledger)).toBe(false)
    })
    it('a brand-new account has no file yet: one holding only the key, private, Claude\'s to fill in', () => {
      const fresh = join(dir('acct_new'), '.claude.json')
      claudeAt(project, fresh)
      expect(read(fresh)).toEqual({ projects: { [project]: { hasTrustDialogAccepted: true } } })
      expect(statSync(fresh).mode & 0o777).toBe(0o600)
      expect(readFileSync(ledger, 'utf8')).toContain(fresh)
    })
    it('an account folder that is gone is not made', () => {
      const gone = join(root, 'no-such-account', '.claude.json')
      claudeAt(project, gone)
      expect(existsSync(gone)).toBe(false)
    })
    it.runIf(foldsCase)('Claude\'s key stays as the folder was named: only Codex is respelt (577 r3)', () => {
      claudeAt(join(root, 'PROJECT'))
      expect(key(claude, join(root, 'PROJECT'))).toBe(true)
      expect(key(claude, project)).toBeUndefined()
    })
    it('a key Claude dropped comes back at the next spawn: nothing is remembered in memory', () => {
      claudeAt(project)
      writeFileSync(claude, JSON.stringify({ projects: {} }))
      claudeAt(project)
      expect(key(claude, project)).toBe(true)
    })
    it('a second spawn in the folder writes nothing and adds no ledger row', () => {
      claudeAt(project)
      const bytes = readFileSync(claude, 'utf8'), rows = readFileSync(ledger, 'utf8')
      claudeAt(project)
      expect(readFileSync(claude, 'utf8')).toBe(bytes)
      expect(readFileSync(ledger, 'utf8')).toBe(rows)
    })
    it('a save Claude finishes while the lock is held survives, and the key still lands', async () => {
      mkdirSync(`${claude}.lock`)
      claudeAt(project)
      const c = read(); c.numStartups = 99; writeFileSync(claude, JSON.stringify(c))
      rmSync(`${claude}.lock`, { recursive: true })
      await vi.waitFor(() => expect(key(claude, project)).toBe(true))
      expect(read().numStartups).toBe(99)
    })
    it('without consent nothing is written, and the spawn is not stopped', () => {
      gate.allow = false
      expect(() => claudeAt(project)).not.toThrow()
      expect(key(claude, project)).toBeUndefined()
    })
    it('the undo takes back a false it replaced, leaving the entry', async () => {
      const cwd = dir('ran-here')
      writeFileSync(claude, JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: false, allowedTools: ['Read'] } } }))
      claudeAt(cwd)
      expect(await removeWrittenFolderTrust(() => {})).toEqual([])
      expect(read().projects[cwd]).toEqual({ allowedTools: ['Read'] })
    })
  })

  describe('Claude is not started in home or above', () => {
    const start = (over: { cwd: string; domainId?: string; fresh?: boolean }) => claudeStartFolder({ fresh: true, ...over })

    it.each([['home', homedir()], ['the root', '/']])('a fresh start in %s goes to the pane\'s project root', (_n, cwd) => {
      expect(start({ cwd, domainId: 'p' })).toBe(project)
    })
    it('a folder that is gone goes to the project root too, not to home', () => {
      expect(start({ cwd: join(root, 'moved-away'), domainId: 'p' })).toBe(project)
    })
    it.each([['home', homedir()], ['the root', '/']])('with no project to use, %s asks for a folder', (_n, cwd) => {
      expect(() => start({ cwd })).toThrow(ClaudeFolderNeededError)
    })
    it('a project that is itself the home folder is no way out', () => {
      install({ projectRootOf: () => homedir() })
      expect(() => start({ cwd: homedir(), domainId: 'p' })).toThrow(ClaudeFolderNeededError)
    })
    it('any other folder is left exactly as given, a link included', () => {
      const link = join(root, 'link'); symlinkSync(project, link)
      expect(start({ cwd: project })).toBe(project)
      expect(start({ cwd: link })).toBe(link)
    })
    it('a resume stays where its conversation is kept', () => {
      expect(start({ cwd: homedir(), domainId: 'p', fresh: false })).toBe(homedir())
    })
    it('with no sources (tests, before start-up) nothing moves', () => {
      installFolderTrustSources(null)
      expect(start({ cwd: homedir() })).toBe(homedir())
    })
  })

  describe('codexRestrictedFolders: what a Codex start must not load (577 r2)', () => {
    const keyed = (...folders: string[]) => writeFileSync(codex, folders.map((f) => `[projects.${JSON.stringify(f)}]\ntrust_level = "trusted"\n`).join('\n'))
    const plant = (...parts: string[]) => dir(...parts, '.codex')

    it('a .codex/ below the trusted repository: every folder from the cwd up, the repository left out', () => {
      git(project, 'init', '-q')
      keyed(project)
      const deep = dir('project', 'a', 'b')
      plant('project', 'a')
      expect(codexRestrictedFolders(deep)).toEqual([deep, join(project, 'a')])
    })
    it('a subfolder with nothing there yet is off all the same: one written after this look and before Codex reads stays off (577 r3)', () => {
      git(project, 'init', '-q')
      keyed(project)
      const cwd = dir('project', 'later')
      const atLaunch = codexRestrictedFolders(cwd)
      plant('project', 'later') // after the look, before Codex reads
      expect(atLaunch).toContain(cwd)
    })
    it('every folder of a deep start is off with nothing there yet: a key on one does not cover the next (577 r3)', () => {
      git(project, 'init', '-q')
      keyed(project)
      const deep = dir('project', 'a', 'b')
      expect(codexRestrictedFolders(deep)).toEqual([deep, join(project, 'a')])
    })
    it('a .codex/ below the cwd is not read by this Codex, so it isn\'t named', () => {
      git(project, 'init', '-q')
      keyed(project)
      const cwd = dir('project', 'a')
      plant('project', 'a', 'b')
      expect(codexRestrictedFolders(cwd)).toEqual([cwd])
    })
    it('below a plain project\'s key only a .codex/ really there counts: the key doesn\'t reach down, and Codex asks (577 r3)', () => {
      keyed(project)
      const sub = dir('project', 'a')
      expect(codexRestrictedFolders(sub)).toEqual([])
      plant('project', 'a')
      expect(codexRestrictedFolders(sub)).toEqual([sub])
    })
    it('a key on a plain folder inside a keyed repository decides nothing: the repository\'s reaches past it (measured, 577 r3)', () => {
      git(project, 'init', '-q')
      const inner = dir('project', 'x')
      keyed(project, inner)
      const cwd = dir('project', 'x', 'y')
      expect(codexRestrictedFolders(cwd)).toEqual([cwd, inner])
    })
    describe('a plain folder keyed inside a keyed repository: Codex carries the repository\'s key past it (measured, 577 r4)', () => {
      const rig = () => {
        git(project, 'init', '-q')
        const m = dir('project', 'm'), p = dir('project', 'm', 'p'), sub = dir('project', 'm', 'p', 'sub')
        keyed(project, p)
        return { m, p, sub }
      }
      it('every folder up to the repository\'s key is off: an agent at the top can write m/.codex', () => {
        const { m, p, sub } = rig()
        expect(codexRestrictedFolders(sub)).toEqual([sub, p, m])
      })
      it('a start in that folder itself too: its own key doesn\'t make it a target', () => {
        const { m, p } = rig()
        expect(codexRestrictedFolders(p)).toEqual([p, m])
      })
      it('an empty .git/ there changes nothing: Codex sees through it, and an agent can make one', () => {
        const { m, p, sub } = rig()
        mkdirSync(join(p, '.git'))
        expect(codexRestrictedFolders(sub)).toEqual([sub, p, m])
      })
      it('a .git/ holding HEAD there changes nothing: an agent at the top can write one, and Codex then ran that folder\'s .codex (measured, 577 r5)', () => {
        const { m, p, sub } = rig()
        mkdirSync(join(p, '.git'))
        writeFileSync(join(p, '.git', 'HEAD'), 'ref: refs/heads/main\n')
        expect(codexRestrictedFolders(sub)).toEqual([sub, p, m])
        expect(codexRestrictedFolders(p)).toEqual([p, m])
      })
      it('a .git file there changes nothing either', () => {
        const { m, p, sub } = rig()
        writeFileSync(join(p, '.git'), 'gitdir: /nowhere\n')
        expect(codexRestrictedFolders(sub)).toEqual([sub, p, m])
      })
      it('a real repository there opens restricted too: the walk can\'t tell it from one an agent made', () => {
        const { m, p, sub } = rig()
        git(p, 'init', '-q')
        expect(codexRestrictedFolders(sub)).toEqual([sub, p, m])
        expect(codexRestrictedFolders(p)).toEqual([p, m])
      })
    })
    it('a repository keyed under a plain folder\'s key stays its own target: that key reaches nothing (577 r5)', () => {
      const repo = dir('project', 'repo')
      git(repo, 'init', '-q')
      keyed(project, repo)
      expect(codexRestrictedFolders(repo)).toEqual([])
    })
    it('the same inside a worktree: its main checkout\'s key reaches past a plain folder\'s (577 r3)', () => {
      git(project, 'init', '-q'); git(project, 'commit', '-q', '--allow-empty', '-m', 'a')
      const linked = join(root, 'trees', 'p', 'linked')
      git(project, 'worktree', 'add', '-q', linked)
      const inner = join(linked, 'x')
      const cwd = join(inner, 'y')
      mkdirSync(cwd, { recursive: true })
      keyed(project, inner)
      expect(codexRestrictedFolders(cwd)).toEqual([cwd, inner, linked])
      mkdirSync(join(inner, '.git'))
      writeFileSync(join(inner, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      expect(codexRestrictedFolders(cwd)).toEqual([cwd, inner, linked]) // 577 r5: an agent's `.git/HEAD` changes nothing here either
    })
    it('the trusted folder\'s own .codex/ stays as the founder chose', () => {
      git(project, 'init', '-q')
      keyed(project)
      plant('project')
      expect(codexRestrictedFolders(project)).toEqual([])
      expect(codexRestrictedFolders(dir('project', 'a'))).toEqual([join(project, 'a')])
    })
    it('a cwd trusted by its own key is its own target', () => {
      const sub = dir('project', 'a')
      plant('project', 'a')
      keyed(project, sub)
      expect(codexRestrictedFolders(sub)).toEqual([])
    })
    it('no trusted key above: Codex asks by itself, and its prompt stays', () => {
      git(project, 'init', '-q')
      plant('project', 'a')
      expect(codexRestrictedFolders(join(project, 'a'))).toEqual([])
      writeFileSync(codex, `[projects.${JSON.stringify(project)}]\ntrust_level = "untrusted"\n`)
      expect(codexRestrictedFolders(join(project, 'a'))).toEqual([])
    })
    it('a human\'s key counts as much as Workspace\'s: the check does not ask who wrote it', () => {
      git(project, 'init', '-q')
      keyed(project)
      humanAdded()
      plant('project', 'a')
      expect(codexRestrictedFolders(join(project, 'a'))).toEqual([join(project, 'a')])
    })
    it('a worktree under its main checkout\'s key: up to the worktree\'s own top', () => {
      git(project, 'init', '-q'); git(project, 'commit', '-q', '--allow-empty', '-m', 'a')
      const linked = join(root, 'trees', 'p', 'linked')
      git(project, 'worktree', 'add', '-q', linked)
      keyed(project)
      const sub = join(linked, 'sub')
      mkdirSync(sub)
      expect(codexRestrictedFolders(sub)).toEqual([sub, linked]) // a subfolder of it: off with nothing there yet
      expect(codexRestrictedFolders(linked)).toEqual([]) // its top: a lane starts here, and no screen stands in front of it
      mkdirSync(join(linked, '.codex'))
      expect(codexRestrictedFolders(linked)).toEqual([linked])
    })
    it('a .git that is no repository does not hide the key above it: Codex sees through it (measured)', () => {
      git(project, 'init', '-q')
      keyed(project)
      const forged = dir('project', 'f')
      mkdirSync(join(forged, '.git'))
      plant('project', 'f')
      expect(codexRestrictedFolders(forged)).toEqual([forged])
    })
    it('nor does one hide a worktree\'s key: an empty sub/.git/ ran the planted command on real Codex (577 r3)', () => {
      git(project, 'init', '-q'); git(project, 'commit', '-q', '--allow-empty', '-m', 'a')
      const linked = join(root, 'trees', 'p', 'linked')
      git(project, 'worktree', 'add', '-q', linked)
      keyed(project)
      const sub = join(linked, 'sub')
      mkdirSync(join(sub, '.git'), { recursive: true })
      mkdirSync(join(sub, '.codex'))
      expect(codexRestrictedFolders(sub)).toEqual([sub, linked])
    })
    it('a link is followed: the real folder is what Codex reads', () => {
      git(project, 'init', '-q')
      keyed(project)
      const real = dir('project', 'a')
      plant('project', 'a')
      const link = join(root, 'link')
      symlinkSync(real, link)
      expect(codexRestrictedFolders(link)).toEqual([real])
    })
    it.runIf(foldsCase)('a cwd in another letter case is the same folder to Codex: looked at, and named as the disk spells it (577 r3)', () => {
      git(project, 'init', '-q')
      keyed(project)
      const sub = dir('project', 'a')
      plant('project', 'a')
      expect(codexRestrictedFolders(join(root, 'PROJECT', 'A'))).toEqual([sub])
    })
    it.runIf(process.platform === 'darwin')('so is a cwd in another Unicode form (577 r3)', () => {
      const repo = dir('caf\u00e9')
      git(repo, 'init', '-q')
      keyed(repo)
      const sub = dir('caf\u00e9', 'a')
      plant('caf\u00e9', 'a')
      expect(codexRestrictedFolders(join(root, 'cafe\u0301', 'a'))).toEqual([sub])
    })
    it.runIf(foldsCase)('a worktree whose .git names the main checkout in another case still reaches its key (577 r3)', () => {
      git(project, 'init', '-q'); git(project, 'commit', '-q', '--allow-empty', '-m', 'a')
      const linked = join(root, 'trees', 'p', 'linked')
      git(project, 'worktree', 'add', '-q', linked)
      keyed(project)
      mkdirSync(join(linked, '.codex'))
      const pointer = join(linked, '.git')
      writeFileSync(pointer, readFileSync(pointer, 'utf8').replace('/project/', '/PROJECT/'))
      expect(codexRestrictedFolders(linked)).toEqual([linked])
    })
    it.runIf(foldsCase)('a key in another spelling is no key to Codex (measured): it prompts, so nothing is asked for (577 r3)', () => {
      git(project, 'init', '-q')
      keyed(join(root, 'PROJECT'))
      plant('project', 'a')
      expect(codexRestrictedFolders(join(project, 'a'))).toEqual([])
    })
    it('a look that can\'t finish gives null, never a free start: a folder that is gone, a config it can\'t read, a .git it can\'t read (577 r3)', () => {
      expect(codexRestrictedFolders(join(root, 'gone'))).toBeNull()
      const sub = dir('project', 'a')
      writeFileSync(join(sub, '.git'), 'no pointer here')
      expect(codexRestrictedFolders(sub)).toBeNull()
      rmSync(join(sub, '.git'))
      rmSync(codex, { force: true })
      mkdirSync(codex)
      expect(codexRestrictedFolders(sub)).toBeNull()
      rmSync(codex, { recursive: true })
    })
    it('it writes nothing, and a config that is missing or broken gives nothing and never throws', () => {
      git(project, 'init', '-q')
      plant('project', 'a')
      keyed(project)
      const before = readFileSync(codex, 'utf8')
      codexRestrictedFolders(join(project, 'a'))
      expect(readFileSync(codex, 'utf8')).toBe(before)
      writeFileSync(codex, 'broken = = =')
      expect(codexRestrictedFolders(join(project, 'a'))).toEqual([])
      rmSync(codex)
      expect(codexRestrictedFolders(join(project, 'a'))).toEqual([])
    })
  })

  describe('Codex: the folders the human added, and copies of them', () => {
    beforeEach(() => humanAdded(project))

    it('697: a project or copy in system temp gets no persistent grant', () => {
      install({ tempRoots: () => [root] })
      codexAt(project)
      codexAt(tree)
      expect(level(project)).toBeUndefined()
      expect(level(tree)).toBeUndefined()
    })

    it('697: records the PTY and time of each newly written Codex grant', () => {
      const launch = { kind: 'codex' as const, cwd: project, sessionId: 'pty-697' }
      const before = Date.now()
      prepareFolderTrust(launch)
      prepareFolderTrust(launch)
      const entry = JSON.parse(readFileSync(ledger, 'utf8').trim())
      expect(entry).toMatchObject({ folder: project, sessionId: 'pty-697', provider: 'codex' })
      expect(entry.at).toBeGreaterThanOrEqual(before)
      expect(entry.at).toBeLessThanOrEqual(Date.now())
    })

    it('marks the project in Codex\'s own form, and no other byte moves', () => {
      codexAt(project)
      expect(readFileSync(codex, 'utf8')).toBe(`# mine\nmodel = "gpt"\n\n[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`)
      expect(statSync(codex).mode & 0o777).toBe(0o640)
      expect(readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([])
    })
    it.runIf(foldsCase)('a cwd in another letter case writes the key as the disk spells it: another spelling is no key to Codex (577 r3)', () => {
      git(project, 'init', '-q')
      codexAt(join(root, 'PROJECT'))
      expect(level(project)).toBe('trusted')
      expect(level(join(root, 'PROJECT'))).toBeUndefined()
    })
    it.runIf(foldsCase)('a project noted in another letter case is still the human\'s (577 r3)', () => {
      git(project, 'init', '-q')
      humanAdded(join(root, 'PROJECT'))
      codexAt(project)
      expect(level(project)).toBe('trusted')
    })
    it.runIf(foldsCase)('home spelt another way is still home, and never keyed (577 r3)', () => {
      git(project, 'init', '-q')
      vi.stubEnv('HOME', join(root, 'PROJECT'))
      codexAt(project)
      vi.unstubAllEnvs()
      expect(level(project)).toBeUndefined()
    })
    it('starting in a subfolder cannot grant its enclosing repository', () => {
      git(project, 'init', '-q')
      const sub = dir('project', 'a', 'b')
      codexAt(sub)
      expect(level(project)).toBeUndefined()
      expect(level(sub)).toBeUndefined()
    })
    it('a subfolder of a plain project gets no key: there a key only turns on a .codex/, so its prompt stays', () => {
      const sub = dir('project', 'a')
      codexAt(sub)
      expect(level(sub)).toBeUndefined()
      mkdirSync(join(sub, '.codex'))
      codexAt(sub)
      expect(level(sub)).toBeUndefined()
      expect(readFileSync(codex, 'utf8')).toBe('# mine\nmodel = "gpt"\n')
    })
    it('a plain project\'s own root is still keyed, and so is a plain copy\'s, but not a folder in that copy', () => {
      codexAt(project)
      expect(level(project)).toBe('trusted')
      codexAt(tree)
      expect(level(tree)).toBe('trusted')
      const inTree = dir('trees', 'p', 'lane', 'in-copy')
      codexAt(inTree)
      expect(level(inTree)).toBeUndefined()
    })
    it('starting in a linked worktree cannot grant its main checkout', () => {
      git(project, 'init', '-q'); git(project, 'commit', '-q', '--allow-empty', '-m', 'a')
      const linked = join(root, 'trees', 'p', 'linked')
      git(project, 'worktree', 'add', '-q', '-b', 'l', linked)
      const real = realpathSync(linked)
      install({ madeFolder: () => ({ folder: real, source: project }) })
      expect(codexTrustTarget(real)).toBe(project)
      codexAt(real)
      expect(level(project)).toBeUndefined()
      expect(level(real)).toBeUndefined()
    })
    it('a lane copy of a project keys the copy', () => {
      codexAt(tree)
      expect(level(tree)).toBe('trusted')
    })
    it('697b: a folder an agent registered gets its exact key, like a human-added one', () => {
      const registered = dir('agent-registered')
      install({ projectRoots: () => [project, registered] })
      codexAt(registered)
      expect(level(registered)).toBe('trusted')
    })
    it('697b: an agent-registered subfolder keys only itself, never the project above it', () => {
      const sub = dir('agent-registered', 'sub')
      const parent = join(sub, '..')
      install({ projectRoots: () => [sub] })
      codexAt(sub)
      expect(level(sub)).toBe('trusted')
      expect(level(realpathSync(parent))).toBeUndefined()
    })
    it('697b: an agent registering home, a temp folder or a parent of the start gets nothing', () => {
      const temp = mkdtempSync(join(realpathSync(tmpdir()), 'hw-697b-'))
      try {
        install({ projectRoots: () => [homedir(), temp, '/'], tempRoots: () => [realpathSync(temp)] })
        codexAt(homedir()); codexAt(temp)
        expect(level(realpathSync(temp))).toBeUndefined()
        expect(level(realpathSync(homedir()))).toBeUndefined()
      } finally { rmSync(temp, { recursive: true, force: true }) }
    })
    it('697b: a registered parent is never keyed by a start below it', () => {
      const parent = dir('agent-parent'), inner = dir('agent-parent', 'inner')
      install({ projectRoots: () => [parent], tempRoots: () => [] })
      codexAt(inner)
      expect(level(realpathSync(parent))).toBeUndefined()
      expect(level(realpathSync(inner))).toBeUndefined()
    })
    it('697b: a registered home or / with a .git is no nesting parent for a project below it', () => {
      const home = realpathSync(homedir())
      const repo = dir('agent-repo697b'); mkdirSync(join(repo, '.git'))
      install({ projectRoots: () => [home, '/', repo] })
      codexAt(repo)
      expect(level(realpathSync(repo))).toBe('trusted')
    })
    it('697b: a nested repository stays excluded when it and its project are both registered', () => {
      const clone = dir('project', 'vendor', 'foreign2'); mkdirSync(join(clone, '.git'))
      install({ projectRoots: () => [project, clone] })
      codexAt(clone)
      expect(level(realpathSync(clone))).toBeUndefined()
    })
    it('a folder outside any project, and a copy of one, get nothing', () => {
      const plain = dir('elsewhere')
      codexAt(plain)
      install({ madeFolder: () => ({ folder: tree, source: plain }) })
      codexAt(tree)
      expect(readFileSync(codex, 'utf8')).toBe('# mine\nmodel = "gpt"\n')
    })
    it('a repository nested in a project or a tree is someone else\'s code, and a copy of one too', () => {
      const clone = dir('project', 'vendor', 'foreign'); mkdirSync(join(clone, '.git'))
      const inTree = dir('trees', 'p', 'lane', 'foreign'); mkdirSync(join(inTree, '.git'))
      codexAt(clone); codexAt(join(clone)); codexAt(inTree)
      install({ madeFolder: () => ({ folder: tree, source: clone }) })
      codexAt(tree)
      expect(readFileSync(codex, 'utf8')).toBe('# mine\nmodel = "gpt"\n')
    })
    it('an untrusted the human set stays', () => {
      const raw = `[projects.${JSON.stringify(project)}]\ntrust_level = "untrusted"\n`
      writeFileSync(codex, raw)
      codexAt(project)
      expect(readFileSync(codex, 'utf8')).toBe(raw)
      expect(existsSync(ledger)).toBe(false)
    })
    it('an unreadable .git file fails closed', () => {
      writeFileSync(join(tree, '.git'), 'garbage')
      codexAt(tree)
      expect(level(tree)).toBeUndefined()
    })
    it('a config.toml that does not parse is left alone', () => {
      writeFileSync(codex, 'broken = = =')
      codexAt(project)
      expect(readFileSync(codex, 'utf8')).toBe('broken = = =')
    })
    it('no config.toml yet: one holding only the key, private; no Codex folder: nothing', () => {
      rmSync(codex)
      codexAt(project)
      expect(level(project)).toBe('trusted')
      expect(statSync(codex).mode & 0o777).toBe(0o600)
      const gone = join(root, 'no-codex', 'config.toml')
      install({ codexConfigFile: () => gone })
      codexAt(project)
      expect(existsSync(gone)).toBe(false)
    })
    it('without consent nothing is written, and the spawn is not stopped', () => {
      gate.allow = false
      expect(() => codexAt(project)).not.toThrow()
      expect(level(project)).toBeUndefined()
    })
    it('a write Codex lands between our read and our rename survives, and our key goes on top of it', () => {
      let once = true
      const outcome = markCodexFolderTrusted(codex, project, () => {
        if (once) writeFileSync(codex, '# mine\nmodel = "other"\n')
        once = false
      })
      expect(outcome).toBe('added')
      expect(readFileSync(codex, 'utf8')).toContain('model = "other"')
      expect(level(project)).toBe('trusted')
    })
    it('a file that will not hold still is given up on, unchanged, with no temp left behind', () => {
      let n = 0
      const outcome = markCodexFolderTrusted(codex, project, () => writeFileSync(codex, `# change ${n++}\n`))
      expect(outcome).toBe('busy')
      expect(level(project)).toBeUndefined()
      expect(readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([])
    })
    it('writes through a link to the real file, which stays a link', () => {
      const real = join(root, 'real.toml'), link = join(root, 'link.toml')
      writeFileSync(real, 'a = 1\n'); symlinkSync(real, link)
      expect(markCodexFolderTrusted(link, project)).toBe('added')
      expect(readFileSync(real, 'utf8')).toContain('trust_level')
      expect(realpathSync(link)).toBe(real)
    })
    it('the undo takes back exactly the Codex keys written, and a key the human accepted stays', async () => {
      writeFileSync(codex, '[projects."/mine"]\ntrust_level = "trusted"\n')
      codexAt(project)
      claudeAt(project)
      expect(await removeWrittenFolderTrust(() => {})).toEqual([])
      expect(readFileSync(codex, 'utf8')).toBe('[projects."/mine"]\ntrust_level = "trusted"\n')
      expect(key(claude, project)).toBeUndefined()
      expect(existsSync(ledger)).toBe(false)
    })
    it('removing a lane copy takes its Codex key with it', async () => {
      codexAt(tree)
      forgetWorkspaceFolder(tree)
      await vi.waitFor(() => expect(level(tree)).toBeUndefined())
      expect(existsSync(ledger) ? readFileSync(ledger, 'utf8') : '').not.toContain(`"${tree}"`)
    })
  })

  describe('who counts as having added a project', () => {
    const humanRows = () => (existsSync(human) ? readFileSync(human, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).path) : [])

    it('the seed takes a project a human trusted on any account', () => {
      const other = join(root, 'other.json'); writeFileSync(other, JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }))
      install({ claudeConfigFiles: () => [claude, other] })
      seedHumanProjects()
      expect(humanRows()).toEqual([project])
    })
    it('the seed never takes a key Workspace wrote, or a registration nobody trusted', () => {
      const written = dir('agent-written'), bare = dir('agent-bare')
      writeFileSync(claude, JSON.stringify({ projects: { [written]: { hasTrustDialogAccepted: true }, [bare]: { hasTrustDialogAccepted: false } } }))
      writeFileSync(ledger, `${JSON.stringify({ file: claude, folder: written })}\n`)
      install({ projectRoots: () => [written, bare] })
      seedHumanProjects()
      expect(humanRows()).toEqual([])
    })
    it('it runs once: a key that appears later vouches for nothing, even with no ledger row (a copy carried from the default account)', () => {
      seedHumanProjects()
      expect(humanRows()).toEqual([])
      writeFileSync(claude, JSON.stringify({ projects: { [project]: { hasTrustDialogAccepted: true } } }))
      expect(existsSync(ledger)).toBe(false)
      seedHumanProjects()
      expect(humanRows()).toEqual([])
    })
    it('a project added in the app counts at once, and is trusted on every account', () => {
      const other = join(root, 'other.json'); writeFileSync(other, '{"projects":{}}')
      install({ claudeConfigFiles: () => [claude, other] })
      noteHumanProject(project)
      expect(humanRows()).toEqual([project])
      expect(key(claude, project)).toBe(true)
      expect(key(other, project)).toBe(true)
      codexAt(project)
      expect(level(project)).toBe('trusted')
    })
    it('a link is kept as its real path, and a path that is gone is not kept', () => {
      const link = join(root, 'link'); symlinkSync(project, link)
      noteHumanProject(link)
      noteHumanProject(join(root, 'gone'))
      expect(humanRows()).toEqual([project])
    })
  })

  describe('the backfill: every project the human added, on every Claude account', () => {
    let second: string, newAccount: string
    beforeEach(() => {
      second = dir('project2')
      newAccount = join(dir('acct_new'), '.claude.json')
      humanAdded(project, second)
    })

    it('a new account at its sign-in gets them all, one write, one ledger row each', () => {
      writeFileSync(newAccount, JSON.stringify({ oauthAccount: { emailAddress: 'y' } }))
      install({ claudeConfigFiles: () => [claude, newAccount] })
      backfillFolderTrust()
      expect(read(newAccount)).toEqual({ oauthAccount: { emailAddress: 'y' }, projects: { [project]: { hasTrustDialogAccepted: true }, [second]: { hasTrustDialogAccepted: true } } })
      expect(readFileSync(ledger, 'utf8').trim().split('\n').filter((l) => l.includes(newAccount))).toHaveLength(2)
    })
    it('an account with no file yet is passed over: provisioning seeds a file only when there is none', () => {
      install({ claudeConfigFiles: () => [claude, newAccount] })
      backfillFolderTrust()
      expect(existsSync(newAccount)).toBe(false)
      expect(key(claude, project)).toBe(true)
    })
    it('a signed-in account keeps everything of its own, and its false entries become true', () => {
      writeFileSync(newAccount, JSON.stringify({ oauthAccount: { emailAddress: 'y' }, projects: { [project]: { hasTrustDialogAccepted: false, lastCost: 1 } } }))
      install({ claudeConfigFiles: () => [newAccount] })
      backfillFolderTrust()
      expect(read(newAccount)).toEqual({ oauthAccount: { emailAddress: 'y' }, projects: { [project]: { hasTrustDialogAccepted: true, lastCost: 1 }, [second]: { hasTrustDialogAccepted: true } } })
    })
    it('runs again without a change', () => {
      backfillFolderTrust()
      const bytes = readFileSync(claude, 'utf8'), rows = readFileSync(ledger, 'utf8')
      backfillFolderTrust()
      expect(readFileSync(claude, 'utf8')).toBe(bytes)
      expect(readFileSync(ledger, 'utf8')).toBe(rows)
    })
    it('home, above it and a project an agent registered are not backfilled', () => {
      const registered = dir('agent-registered')
      humanAdded(homedir(), '/')
      install({ projectRoots: () => [registered] })
      backfillFolderTrust()
      expect(read().projects).toEqual({})
    })
    it('Codex is not touched: its key waits for a Codex agent to start there', () => {
      backfillFolderTrust()
      expect(readFileSync(codex, 'utf8')).toBe('# mine\nmodel = "gpt"\n')
    })
    it('a held lock is waited out on one account without stopping the others', async () => {
      const other = join(root, 'other.json'); writeFileSync(other, '{"projects":{}}')
      install({ claudeConfigFiles: () => [claude, other] })
      mkdirSync(`${claude}.lock`)
      backfillFolderTrust()
      expect(key(other, project)).toBe(true)
      expect(key(claude, project)).toBeUndefined()
      rmSync(`${claude}.lock`, { recursive: true })
      await vi.waitFor(() => expect(key(claude, project)).toBe(true))
    })
    it('without consent nothing is written and nothing throws', () => {
      gate.allow = false
      expect(() => backfillFolderTrust()).not.toThrow()
      expect(read().projects).toEqual({})
    })
    it('markClaudeFolderTrusted reports present once every folder holds the key', () => {
      expect(markClaudeFolderTrusted(claude, [project, second])).toBe('added')
      expect(markClaudeFolderTrusted(claude, [project, second])).toBe('present')
    })
  })
})
