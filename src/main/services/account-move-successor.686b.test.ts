import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { encodeCwd } from './conversation-tail'
import { switchAccount, type SwitchPane } from './accounts/switch'
import { resolveSessionResumableFromCwd } from './claude-discovery'

// 686b r3 (the agent's review of r2, #3): a target relaunch that throws AFTER the real TabStore installed its PTY on the leaf.
// Before r3 the move's rollback spawned a second PTY on the source account, and the leaf pointed at it while the target
// PTY ran untracked. Now the installed successor is the pane's one session: no second spawn, the move reports a failure.
// Real TabStore, account resume, discovery and copying (as account-move-wake.569); only persistence, account
// configuration and the terminal transport are fixtures; no provider is launched.
const fixture = vi.hoisted(() => ({ data: '', roots: [] as string[], spawns: [] as Record<string, unknown>[] }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { getPath: () => fixture.data } }))
vi.mock('./database', () => {
  const db: Record<string, unknown> = {}
  for (const name of ['select', 'from', 'orderBy', 'where', 'insert', 'onConflictDoUpdate', 'update', 'delete', 'set', 'values']) db[name] = () => db
  db.all = () => []; db.run = () => ({ changes: 1 })
  db.transaction = (fn: (tx: typeof db) => void) => fn(db)
  return { getDb: () => db, terminalTabs: {}, tasks: {}, domains: {} }
})
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./accounts/profiles', async (orig) => {
  const actual = await orig<typeof import('./accounts/profiles')>()
  const get = (id: string) => ({ id, provider: 'claude', label: id, configDir: join(fixture.roots[id === 'acct_bbbbbbbb' ? 1 : 0], '..'), createdAt: 0 })
  return { ...actual, accountStore: () => ({
    get, claudeProjectsRoots: () => fixture.roots,
    projectsDirFor: (id: string) => fixture.roots[id === 'acct_bbbbbbbb' ? 1 : 0],
    claudeSpawnTarget: (id: string) => ({ ok: true, profile: get(id), projectsDir: fixture.roots[id === 'acct_bbbbbbbb' ? 1 : 0] }),
    profileForClaudeSession: () => null,
  }) }
})
vi.mock('./pty-manager', () => ({ ptyManager: {
  create: (opts: Record<string, unknown>) => { fixture.spawns.push(opts); return 'new-pty-' + fixture.spawns.length },
  kill: () => {}, release: () => {}, getPid: () => null, getSpawnedAt: () => null,
  getAssignedClaudeSessionId: () => null, getAccountProfileId: () => null,
  listSessions: () => [], attachJournal: () => {}, hasAgentPainted: () => true,
  triggerDeferredAutoCommand: () => {
    if (fixture.spawns.length === 1) throw new Error('injected command-trigger exception after installing the PTY')
    return true
  }, markSuspended: () => {},
  setAgentBudgetReclaimer: () => {}, setArchivedWaker: () => {},
  refreshAgentResidents: async () => {},
} }))

let root: string | undefined
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); fixture.spawns.length = 0 })
it('686b r3: a target relaunch that throws after installing its PTY leaves exactly one successor, which keeps the pane', async () => {
  root = mkdtempSync(join(tmpdir(), 'hw-686b-successor-'))
  fixture.data = join(root, 'userData')
  const cwd = join(root, 'repo'), id = basename(root)
  mkdirSync(cwd)
  fixture.roots = [join(root, 'a', 'projects'), join(root, 'b', 'projects')]
  const folder = encodeCwd(cwd), source = join(fixture.roots[0], folder, `${id}.jsonl`), target = join(fixture.roots[1], folder, `${id}.jsonl`)
  mkdirSync(join(fixture.roots[0], folder), { recursive: true })
  const line = JSON.stringify({ type: 'user', cwd, timestamp: '2026-11-23T12:00:00Z', message: { content: 'PM' } }) + '\n'
  writeFileSync(source, line)
  const { tabStore } = await import('./tab-store')
  tabStore.init()
  const tab = tabStore.addTab({ sessionId: 'running-pty', domainId: null, cwd, title: 'PM', paneKind: 'claude', claudeSessionId: id })
  const paneId = tab.activePaneId
  const released: string[] = []
  const pane = (): SwitchPane => {
    const leaf = tabStore.findPaneById(paneId)!.leaf
    return { paneId, tabId: tab.id, sessionId: leaf.sessionId, cwd, claudeSessionId: leaf.claudeSessionId,
      accountProfileId: leaf.accountProfileId ?? 'acct_default_claude', dormant: !!leaf.archived }
  }
  const profile = (accountId: string) => ({ id: accountId, provider: 'claude' as const, label: accountId, configDir: join(fixture.roots[accountId === 'acct_bbbbbbbb' ? 1 : 0], '..'), createdAt: 0 })
  const carried: string[] = []
  const moved = await switchAccount({ paneId, account: 'acct_bbbbbbbb' }, {
    findPane: pane, resolveAccount: () => profile('acct_bbbbbbbb'), getAccount: profile,
    claudeDirFor: p => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false,
    resolveTranscript: async (sid, dir) => resolveSessionResumableFromCwd(dir, sid, fixture.roots[0]),
    releaseAndWait: async sid => { released.push(sid) },
    relaunch: (p, accountId) => tabStore.relaunchOnAccount(p.tabId, p.paneId, accountId, { dormant: p.dormant }),
    holdInbox: () => ({ count: 1, restore: (to: string) => { carried.push(to) } }),
    remapGraph: () => {}, journal: () => {}, log: () => {},
  })
  expect(moved).toMatchObject({ ok: false, code: 'released' })
  expect(readFileSync(target, 'utf8')).toBe(line)
  expect({ spawned: fixture.spawns.map(p => p.accountProfileId), released, leaf: pane().sessionId }).toEqual({ spawned: ['acct_bbbbbbbb'], released: ['running-pty'], leaf: 'new-pty-1' })
  expect(carried, 'the held message goes to the one surviving session').toEqual(['new-pty-1'])
  tabStore.removeTab(tab.id)
})
