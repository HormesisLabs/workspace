import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { encodeCwd } from './conversation-tail'
import { switchAccount, type SwitchPane } from './accounts/switch'
import { resolveSessionResumableFromCwd } from './claude-discovery'

// Real TabStore, account resume, discovery and copying. Only persistence, account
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
  create: (opts: Record<string, unknown>) => { fixture.spawns.push(opts); return 'woken-pty' },
  kill: () => {}, release: () => {}, getPid: () => null, getSpawnedAt: () => null,
  getAssignedClaudeSessionId: () => null, getAccountProfileId: () => null,
  listSessions: () => [], attachJournal: () => {}, hasAgentPainted: () => true,
  triggerDeferredAutoCommand: () => true, markSuspended: () => {},
  setAgentBudgetReclaimer: () => {}, setArchivedWaker: () => {},
  refreshAgentResidents: async () => {},
} }))

let root: string | undefined
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); fixture.spawns.length = 0 })
it('moves an asleep pane then wakes the same identity with the newest history and a stale-copy backup', async () => {
  root = mkdtempSync(join(tmpdir(), 'hw-569-real-wake-'))
  fixture.data = join(root, 'userData')
  const cwd = join(root, 'repo'), id = basename(root)
  mkdirSync(cwd)
  fixture.roots = [join(root, 'a', 'projects'), join(root, 'b', 'projects')]
  const folder = encodeCwd(cwd), source = join(fixture.roots[0], folder, `${id}.jsonl`), target = join(fixture.roots[1], folder, `${id}.jsonl`)
  mkdirSync(join(fixture.roots[0], folder, id, 'subagents'), { recursive: true })
  const old = JSON.stringify({ type: 'user', cwd, timestamp: '2026-10-31T12:00:00Z', message: { content: '31 Oct' } }) + '\n'
  const newer = old + JSON.stringify({ type: 'assistant', timestamp: '2026-11-02T12:00:00Z', message: { content: '2 Nov' } }) + '\n'
  writeFileSync(source, old)
  writeFileSync(join(fixture.roots[0], folder, id, 'subagents', 'agent.jsonl'), old)
  const { tabStore } = await import('./tab-store')
  tabStore.init()
  const tab = tabStore.addTab({ sessionId: 'sleeping-pty', domainId: null, cwd, title: 'Fake worker', paneKind: 'claude', claudeSessionId: id })
  const paneId = tab.activePaneId
  expect(tabStore.archiveLeaf(tab.id, paneId, 'manual')).toMatchObject({ ok: true })
  const pane = (): SwitchPane => {
    const leaf = tabStore.findPaneById(paneId)!.leaf
    return { paneId, tabId: tab.id, sessionId: leaf.sessionId, cwd, claudeSessionId: leaf.claudeSessionId,
      accountProfileId: leaf.accountProfileId ?? 'acct_default_claude', dormant: !!leaf.archived }
  }
  const profile = (accountId: string) => ({ id: accountId, provider: 'claude' as const, label: accountId, configDir: join(fixture.roots[accountId === 'acct_bbbbbbbb' ? 1 : 0], '..'), createdAt: 0 })
  const moved = await switchAccount({ paneId, account: 'acct_bbbbbbbb' }, {
    findPane: pane, resolveAccount: () => profile('acct_bbbbbbbb'), getAccount: profile,
    claudeDirFor: p => p.configDir!, targetProblem: () => null, prepareTarget: () => {}, ensureHooks: async () => null,
    live: () => null, subagentsRunning: async () => false,
    resolveTranscript: async (sid, dir) => resolveSessionResumableFromCwd(dir, sid, fixture.roots[0]),
    releaseAndWait: async () => {},
    relaunch: (p, accountId) => tabStore.relaunchOnAccount(p.tabId, p.paneId, accountId, { dormant: p.dormant }),
    remapGraph: () => {}, journal: () => {}, log: () => {},
  })
  expect(moved).toMatchObject({ ok: true })
  expect(fixture.spawns).toEqual([])
  expect(readFileSync(target, 'utf8')).toBe(old)
  // Reproduce the recovered source being newer while the pinned file was touched later.
  writeFileSync(source, newer)
  const recent = new Date('2026-11-04T12:00:00Z'); utimesSync(target, recent, recent)
  expect(tabStore.unarchiveLeaf(tab.id, paneId)).toMatchObject({ ok: true })
  expect(fixture.spawns).toHaveLength(1)
  expect(fixture.spawns[0]).toMatchObject({ accountProfileId: 'acct_bbbbbbbb', autoCommand: `claude --resume ${id}` })
  expect(tabStore.findPaneById(paneId)!.leaf).toMatchObject({ claudeSessionId: id, accountProfileId: 'acct_bbbbbbbb' })
  expect(readFileSync(target, 'utf8')).toBe(newer)
  expect(readFileSync(join(fixture.roots[1], folder, id, 'subagents', 'agent.jsonl'), 'utf8')).toBe(old)
  const backups = readdirSync(join(fixture.roots[1], folder)).filter(name => name.startsWith(`${id}.jsonl.bak-`))
  expect(backups).toHaveLength(1)
  expect(readFileSync(join(fixture.roots[1], folder, backups[0]), 'utf8')).toBe(old)
  tabStore.removeTab(tab.id)
})
