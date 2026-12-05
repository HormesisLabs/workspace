import { afterEach, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { encodeCwd } from './conversation-tail'
import { switchAccount, type SwitchPane } from './accounts/switch'
import { resolveSessionResumableFromCwd } from './claude-discovery'

// 686b r4 (the agent's review of r3, #3, her probe as she wrote it): the person archives the pane while a move has it
// released, and the copy then fails. Before r4 the rollback started a PTY on the source account and woke the archived
// pane; now the pane as it is NOW decides, and it stays asleep.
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
  triggerDeferredAutoCommand: () => true, markSuspended: () => {},
  setAgentBudgetReclaimer: () => {}, setArchivedWaker: () => {},
  refreshAgentResidents: async () => {},
} }))

let root: string | undefined
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); fixture.spawns.length = 0 })
it('Reviewer R3: a successful manual archive during the release survives a failed move', async () => {
  root = mkdtempSync(join(tmpdir(), 'hw-686b-successor-'))
  fixture.data = join(root, 'userData')
  const cwd = join(root, 'repo'), id = basename(root)
  mkdirSync(cwd)
  fixture.roots = [join(root, 'a', 'projects'), join(root, 'b', 'projects')]
  const folder = encodeCwd(cwd), source = join(fixture.roots[0], folder, `${id}.jsonl`)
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
      accountProfileId: leaf.accountProfileId ?? 'acct_default_claude', dormant: !!leaf.archived, archived: !!leaf.archived }
  }
  const profile = (accountId: string) => ({ id: accountId, provider: 'claude' as const, label: accountId, configDir: join(fixture.roots[accountId === 'acct_bbbbbbbb' ? 1 : 0], '..'), createdAt: 0 })
  const carried: string[] = []
  const moved = await switchAccount({ paneId, account: 'acct_bbbbbbbb' }, {
    findPane: pane, resolveAccount: () => profile('acct_bbbbbbbb'), getAccount: profile,
    claudeDirFor: p => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }), subagentsRunning: async () => false,
    resolveTranscript: async (sid, dir) => resolveSessionResumableFromCwd(dir, sid, fixture.roots[0]),
    releaseAndWait: async sid => {
      released.push(sid)
      expect(tabStore.archiveLeaf(tab.id,paneId,'manual')).toMatchObject({ok:true})
      expect(pane().dormant).toBe(true)
      chmodSync(source,0o000)
    },
    relaunch: (p, accountId) => {chmodSync(source,0o600); return tabStore.relaunchOnAccount(p.tabId,p.paneId,accountId,{dormant:p.dormant})},
    holdInbox: () => ({ count: 1, restore: (to: string) => { carried.push(to) } }),
    remapGraph: () => {}, journal: () => {}, log: () => {},
  })
  expect(moved).toMatchObject({ ok: false, code: 'released' })
  expect({spawned:fixture.spawns.map(p=>p.accountProfileId),archived:pane().dormant}).toEqual({spawned:[],archived:true})
})
