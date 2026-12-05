import { describe, it, expect, vi } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// pty-manager imports electron + node-pty + several Mac services; stub
// them so the module can be imported under vitest's Node environment
// just to reach the pure `isLoginCapableShell` helper.
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
const { DEFAULT_CLAUDE_JSON, DEFAULT_CLAUDE_DIR } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('os') as typeof import('os')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require('path') as typeof import('path')
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs')
  const DEFAULT_CLAUDE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-pty-default-'))
  return { DEFAULT_CLAUDE_DIR, DEFAULT_CLAUDE_JSON: path.join(DEFAULT_CLAUDE_DIR, '.claude.json') }
})
// Never the developer's real ~/.claude.json.
vi.mock('./claude-paths', () => ({ claudeConfigDir: () => null, claudeMcpJsonPath: () => DEFAULT_CLAUDE_JSON }))
vi.mock('node-pty', () => {
  // Rich enough for create(): each spawn yields an inspectable fake so tests
  // can assert what was typed into the PTY and when.
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: (_cmd: string, _args: string[], opts: { env: Record<string, string> }) => {
      const inst = {
        env: opts.env,
        pid: 4242,
        write: vi.fn(),
        onData: vi.fn(),
        onExit: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
      }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
const ptyInstances = (nodePty as unknown as { __ptyInstances: Array<{ env: Record<string, string>; write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }> })
  .__ptyInstances
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./accounts/identity-host', () => ({ signInProblem: () => null }))
vi.mock('./database', () => ({
  getDb: () => { throw new Error('254-r2 move fixture must not open the database') },
  terminalTabs: {}, domains: {}, tasks: {},
}))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({
  getColorScheme: () => 'dark',
  colorfgbgFor: () => '15;0',
}))
// The readiness gate's ground-truth signal: does the agent own the tty's
// FOREGROUND process group (the kernel's input-routing answer)? Tests flip
// the mock to simulate the shell vs the agent holding the terminal.
// These lifecycle tests supply synthetic conversation identities. Mock the account
// resume boundary; real discovery/copy/wake is covered by account-move-wake.569.test.ts.
vi.mock('./accounts/resume', () => ({
  ensureAccountSessionResumable: () => true,
}))
vi.mock('./claude-discovery', () => {
  const agentOwnsForeground = vi.fn(async (_pid: number, _agent: 'claude' | 'codex') => false)
  return {
    findClaudeDescendantPid: vi.fn(async () => null),
    ensureSessionResumableFromCwd: () => true,
    findAgentDescendantPid: vi.fn(async () => null),
    agentOwnsForeground,
    // The gate reads ownership WITH its observation time; tests drive the
    // ownership answer through agentOwnsForeground and observe it "now".
    agentForegroundObservation: vi.fn(async (pid: number, agent: 'claude' | 'codex') => ({
      owned: await agentOwnsForeground(pid, agent),
      takenAt: Date.now(),
    })),
  }
})
vi.mock('../../shared/claude', async (importOriginal) => ({
  // Real module (create() uses its pure helpers, e.g. isFreshClaudeStart /
  // injectClaudeSessionId), with only the env-dependent bits stubbed.
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, utimesSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll } from 'vitest'
import { ptyManager } from './pty-manager'
import { AccountStore, setAccountStoreForTests } from './accounts/profiles'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../shared/accounts'
import { makeLeaf, type LeafNode } from '../../shared/splitTree'
import { tabStore, type TabRow } from './tab-store'

/**
 * S4: a pane runs on its account's Claude config dir. The env carries it (so a
 * `claude` typed by hand in the pane uses it) and every command Workspace types
 * is prefixed with it (so a shell rc cannot override it). The default account
 * sets nothing (T4.2), and a vanished profile refuses to spawn rather than
 * silently running the conversation on another subscription.
 */

const dir = mkdtempSync(join(tmpdir(), 'hw-pty-accounts-'))
const store = new AccountStore({ file: () => join(dir, 'profiles.json'), accountsRoot: () => join(dir, 'accts'), defaultClaudeDir: () => join(dir, 'dot-claude') })
setAccountStoreForTests(store)
const b = store.create('Client Max')
afterAll(() => {
  setAccountStoreForTests(null)
  rmSync(DEFAULT_CLAUDE_DIR, { recursive: true, force: true })
  rmSync(dir, { recursive: true, force: true })
})

function typedBy(i: number): string {
  return ptyInstances[i].write.mock.calls.map((c) => String(c[0])).join('')
}

describe('pty-manager — account profiles', () => {
  it('T4.2: the default account leaves CLAUDE_CONFIG_DIR unset and the command unprefixed', () => {
    vi.useFakeTimers()
    const prev = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = '/leaked/from/parent'
    try {
      const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID })
      const i = ptyInstances.length - 1
      vi.advanceTimersByTime(300)
      if (process.platform !== 'win32') expect(ptyInstances[i].env.CLAUDE_CONFIG_DIR).toBeUndefined()
      expect(typedBy(i)).not.toContain('CLAUDE_CONFIG_DIR')
      expect(ptyManager.getAccountProfileId(id)).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
      expect(ptyManager.getAccountConfigDir(id)).toBeNull() // 685: the default folder
      ptyManager.kill(id)
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prev
      vi.useRealTimers()
    }
  })

  it('511: how the account was chosen rides on the session for tab-store to pin; none without an account', () => {
    vi.useFakeTimers()
    try {
      const placement = { via: 'spread' as const, at: 7, why: 'spread: room', id: 'pl_1' }
      const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: b.id, accountPlacement: placement })
      expect(ptyManager.getAccountPlacement(id)).toEqual(placement)
      const bare = ptyManager.create({ cwd: process.cwd(), kind: 'shell', accountPlacement: placement })
      expect(ptyManager.getAccountPlacement(bare)).toBeNull()
      ptyManager.kill(id)
      ptyManager.kill(bare)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a profile pane gets the env and a prefixed command, immediate and deferred', () => {
    vi.useFakeTimers()
    try {
      const now = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: b.id })
      const i = ptyInstances.length - 1
      vi.advanceTimersByTime(300)
      expect(ptyInstances[i].env.CLAUDE_CONFIG_DIR).toBe(b.configDir)
      // A fresh start types the clean-start prefix first (first run polish); the account prefix still leads the command.
      expect(typedBy(i)).toMatch(new RegExp(`^\\x15 ?(?:true hormesis-launch; )?(?:printf '[^']*'; )?CLAUDE_CONFIG_DIR='${b.configDir}' HORMESIS_PANE_TOKEN_FILE=\\S+ claude `)) // 439: the token file after the account prefix
      expect(ptyManager.getAccountProfileId(now)).toBe(b.id)
      // 685: the folder it was launched in is kept: a re-sign that adopts a new folder leaves this process in this one.
      expect(ptyManager.getAccountConfigDir(now)).toBe(b.configDir)

      const later = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude --resume abc', deferAutoCommand: true, accountProfileId: b.id })
      const j = ptyInstances.length - 1
      expect(ptyManager.triggerDeferredAutoCommand(later)).toBe(true)
      vi.advanceTimersByTime(300)
      expect(typedBy(j).replace(/HORMESIS_PANE_TOKEN_FILE=[A-Za-z0-9_./-]+ /, '')).toContain(`CLAUDE_CONFIG_DIR='${b.configDir}' claude --resume abc`) // 439
      ptyManager.kill(now)
      ptyManager.kill(later)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses to spawn on a profile that no longer exists', () => {
    const before = ptyInstances.length
    expect(() => ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: 'acct_gonegone' })).toThrow(/account profile missing/)
    expect(ptyInstances.length).toBe(before)
  })

  it('refuses to spawn on a profile whose folder was deleted', async () => {
    const c = store.create('Deleted Later')
    const { rmSync: rm } = await import('fs')
    rm(c.configDir!, { recursive: true, force: true })
    const before = ptyInstances.length
    expect(() => ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: c.id })).toThrow(/folder for account "Deleted Later" is missing/)
    expect(ptyInstances.length).toBe(before)
  })

  it('ignores accounts for codex and ssh panes', () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'codex', autoCommand: 'codex', accountProfileId: b.id })
    expect(ptyInstances[ptyInstances.length - 1].env.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(ptyManager.getAccountProfileId(id)).toBeNull()
    ptyManager.kill(id)
  })
})

describe('pty-manager — account move primitives', () => {
  // Real TabStore move + real PTY lifecycle/mount gate. Only the OS PTY,
  // persistence and unrelated account sign-in/transcript lookup are stubbed.
  function suspendedMove() {
    const old = ptyManager.create({ cwd: dir, kind: 'claude', autoCommand: 'claude --resume conv-254', deferAutoCommand: true, accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID })
    ptyManager.markSuspended(old)
    const leaf: LeafNode = makeLeaf('sleeper-254', old, { paneKind: 'claude', cwd: dir, claudeSessionId: 'conv-254', accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID })
    const row: TabRow = { id: 'tab-254', domainId: null, cwd: dir, title: 'Sleeper', tree: leaf, activePaneId: leaf.id, position: 0 }
    // Separate in-memory TabStore, retaining its production methods.
    const isolated = Object.create(tabStore) as typeof tabStore
    Object.defineProperty(isolated, 'cache', { value: new Map([[row.id, row]]) })
    Object.defineProperty(isolated, 'persist', { value: vi.fn() })
    const result = isolated.relaunchOnAccount(row.id, leaf.id, b.id, { dormant: true, suspended: true })
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, sessionId: expect.any(String) })
    const next = result.ok ? result.sessionId! : ''
    return { old, next, i: ptyInstances.length - 1 }
  }

  it('254-r2 B4: mounting a moved suspended pane cannot fire its deferred command; a later human wake can', () => {
    vi.useFakeTimers()
    let moved: ReturnType<typeof suspendedMove> | undefined
    try {
      moved = suspendedMove()
      // This is the renderer mount call (wake=false), not the move's own call.
      expect(ptyManager.triggerDeferredAutoCommand(moved.next)).toBe(false)
      vi.advanceTimersByTime(300)
      expect(typedBy(moved.i)).not.toContain('claude --resume')
      expect(ptyManager.triggerDeferredAutoCommand(moved.next, true, 'human')).toBe(true)
      vi.advanceTimersByTime(300)
      expect(typedBy(moved.i)).toContain('claude --resume conv-254')
      expect(ptyInstances[moved.i].env.CLAUDE_CONFIG_DIR).toBe(b.configDir)
    } finally {
      if (moved) { ptyManager.kill(moved.old); ptyManager.kill(moved.next) }
      vi.useRealTimers()
    }
  })

  it('254-r2 B8: rebinding a sleeper releases the old shell instead of leaking a second PTY', () => {
    const before = ptyManager.getPtyCounts().live
    const moved = suspendedMove()
    try {
      expect(ptyManager.getPid(moved.old)).toBeNull()
      expect(ptyManager.getPid(moved.next)).toBe(4242)
      expect(ptyManager.getPtyCounts().live).toBe(before + 1)
    } finally { ptyManager.kill(moved.old); ptyManager.kill(moved.next) }
  })
  it('254: deferred and suspended panes are explicitly asleep in move snapshots', () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', accountProfileId: b.id, autoCommand: 'claude', deferAutoCommand: true })
    expect(ptyManager.getMoveSnapshot(id)).toMatchObject({ suspended: true })
    ptyManager.markSuspended(id)
    expect(ptyManager.getMoveSnapshot(id)).toMatchObject({ suspended: true })
    ptyManager.kill(id)
  })

  it('getMoveSnapshot covers agent panes only', () => {
    const agent = ptyManager.create({ cwd: process.cwd(), kind: 'claude', accountProfileId: b.id })
    const shell = ptyManager.create({ cwd: process.cwd(), kind: 'shell' })
    expect(ptyManager.getMoveSnapshot(agent)).toMatchObject({ state: expect.any(String), draft: false })
    expect(ptyManager.getMoveSnapshot(shell)).toBeNull()
    expect(ptyManager.getMoveSnapshot('nope')).toBeNull()
    ptyManager.kill(agent)
    ptyManager.kill(shell)
  })

  describe('S2-R1 / WS-027 r7: a touched composer is a draft — the same rule queueInput uses', () => {
    function agentPane() {
      const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', accountProfileId: b.id })
      const inst = ptyInstances[ptyInstances.length - 1] as unknown as { onData: ReturnType<typeof vi.fn> }
      const emit = (data: string) => (inst.onData.mock.calls[0][0] as (d: string) => void)(data)
      return { id, emit }
    }

    it('focus reports, mouse reports and terminal replies never make a draft', () => {
      const { id, emit } = agentPane()
      emit('agent reply')
      for (const report of ['\x1b[I', '\x1b[O', '\x1b[<35;10;4M', '\x1b]11;rgb:1e1e/1e1e/2e2e\x07']) {
        ptyManager.write(id, report)
        expect(ptyManager.getMoveSnapshot(id)?.draft, JSON.stringify(report)).toBe(false)
      }
      ptyManager.kill(id)
    })

    it('ANY key press — text, Enter, arrows, Esc, Ctrl-C — is a draft, and agent output afterwards does not clear it', () => {
      for (const key of ['abc', '\r', '\x1b[A', '\x1b', '\x03']) {
        const { id, emit } = agentPane()
        ptyManager.write(id, key)
        expect(ptyManager.getMoveSnapshot(id)?.draft, JSON.stringify(key)).toBe(true)
        emit('agent answers') // nobody outside the agent can see its composer
        expect(ptyManager.getMoveSnapshot(id)?.draft, JSON.stringify(key)).toBe(true)
        ptyManager.kill(id)
      }
    })
  })

  it('releaseAndWait kills the PTY and resolves (bounded) even if exit never arrives', async () => {
    const id = ptyManager.create({ cwd: process.cwd(), kind: 'claude', accountProfileId: b.id })
    const inst = ptyInstances[ptyInstances.length - 1] as unknown as { kill: ReturnType<typeof vi.fn> }
    const t0 = Date.now()
    await ptyManager.releaseAndWait(id, 30)
    expect(inst.kill).toHaveBeenCalled()
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(ptyManager.getMoveSnapshot(id)).toBeNull()
    await expect(ptyManager.releaseAndWait(id, 30)).resolves.toBeUndefined()
  })
})

describe('D46: first-run acknowledgements before an agent starts on an account', () => {
  it("a claude agent on a signed-in account gets the default's acknowledgements; a sign-in shell does not", () => {
    writeFileSync(DEFAULT_CLAUDE_JSON, JSON.stringify({
      hasCompletedOnboarding: true, lastOnboardingVersion: '2.1.272', hasCompletedClaudeInChromeOnboarding: true,
      oauthAccount: { accountUuid: 'default-account' }, userID: 'u', cachedGrowthBookFeatures: { x: 1 },
    }))
    const c = store.create('Fresh MAX')
    const cj = join(c.configDir!, '.claude.json')
    // Not signed in yet: the sign-in shell must see Claude's real first-run flow.
    writeFileSync(cj, JSON.stringify({ claudeInChromeDefaultEnabled: false }))
    const shell = ptyManager.create({ cwd: process.cwd(), kind: 'shell', autoCommand: 'claude', accountProfileId: c.id })
    expect(JSON.parse(readFileSync(cj, 'utf8'))).toEqual({ claudeInChromeDefaultEnabled: false })
    ptyManager.kill(shell)
    // Signed in (Claude wrote oauthAccount): the next agent spawn carries the acknowledgements.
    writeFileSync(cj, JSON.stringify({ claudeInChromeDefaultEnabled: false, oauthAccount: { accountUuid: 'max2' } }))
    const agent = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: c.id })
    const after = JSON.parse(readFileSync(cj, 'utf8'))
    expect(after).toMatchObject({ hasCompletedOnboarding: true, lastOnboardingVersion: '2.1.272', hasCompletedClaudeInChromeOnboarding: true })
    expect(after.claudeInChromeDefaultEnabled).toBe(false) // the account's own choice is kept
    expect(after.oauthAccount).toEqual({ accountUuid: 'max2' }) // never the default's account
    expect(after.userID).toBeUndefined()
    expect(after.cachedGrowthBookFeatures).toBeUndefined()
    ptyManager.kill(agent)
  })
})

describe('accounts-auto: an imported folder is the human\'s own', () => {
  it('spawning an agent on an imported account merges nothing into its .claude.json', async () => {
    const { mkdirSync } = await import('fs')
    const own = join(dir, 'my-claude-home')
    mkdirSync(own, { recursive: true })
    const body = JSON.stringify({ oauthAccount: { accountUuid: 'mine' } })
    writeFileSync(join(own, '.claude.json'), body)
    const imp = store.importExisting('Mine', own)
    const agent = ptyManager.create({ cwd: process.cwd(), kind: 'claude', autoCommand: 'claude', accountProfileId: imp.id })
    expect(readFileSync(join(own, '.claude.json'), 'utf8')).toBe(body)
    ptyManager.kill(agent)
  })
})

describe('pty-manager — pane route (F4)', () => {
  it("every pane carries its instance's API port: 7020 in the primary, its own port in a secondary", () => {
    vi.useFakeTimers()
    const secondary = { HORMESIS_SECONDARY_INSTANCE: '1', HORMESIS_USERDATA_OVERRIDE: '/tmp/demo', HORMESIS_API_PORT: '7120' }
    try {
      const a = ptyManager.create({ cwd: process.cwd(), kind: 'shell' })
      expect(ptyInstances[ptyInstances.length - 1].env.HORMESIS_API_PORT).toBe('7020')
      ptyManager.kill(a)
      Object.assign(process.env, secondary)
      const b = ptyManager.create({ cwd: process.cwd(), kind: 'shell' })
      expect(ptyInstances[ptyInstances.length - 1].env.HORMESIS_API_PORT).toBe('7120')
      ptyManager.kill(b)
    } finally {
      for (const k of Object.keys(secondary)) delete process.env[k]
      vi.useRealTimers()
    }
  })
})


it('466 direct UI/API resume restores identical archived bytes before a PTY can start', async () => {
  vi.useRealTimers()
  const { archiveFile, planArchive } = await import('./transcript-archive/core')
  const root = join(b.configDir!, 'projects'), folder = join(root, 'repo'), path = join(folder, 'session-466.jsonl')
  mkdirSync(folder, { recursive: true }); writeFileSync(path, 'exact conversation\n'); utimesSync(path, 1, 1)
  const [candidate] = await planArchive([root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())
  await archiveFile(candidate, () => true); expect(existsSync(path)).toBe(false)
  const id = ptyManager.create({ cwd: dir, kind: 'claude', autoCommand: 'claude --resume session-466', deferAutoCommand: true, accountProfileId: b.id })
  try { expect(readFileSync(path, 'utf8')).toBe('exact conversation\n') } finally { ptyManager.kill(id) }
})
it('466 corrupt archive refuses a direct resume before allocating a PTY', async () => {
  vi.useRealTimers()
  const { archiveFile, planArchive } = await import('./transcript-archive/core')
  const root = join(b.configDir!, 'projects'), path = join(root, 'repo', 'corrupt-466.jsonl')
  writeFileSync(path, 'conversation\n'); utimesSync(path, 1, 1)
  const candidate = (await planArchive([root], { enabled: true, afterHours: 24, maximumAfterDays: 7 }, new Set())).find(c => c.path === path)!
  await archiveFile(candidate, () => true); writeFileSync(path + '.gz', 'damaged')
  const count = ptyInstances.length
  expect(() => ptyManager.create({ cwd: dir, kind: 'claude', autoCommand: 'claude --resume corrupt-466', deferAutoCommand: true, accountProfileId: b.id })).toThrow(/Could not restore transcript/)
  expect(ptyInstances).toHaveLength(count)
  expect(existsSync(path + '.gz')).toBe(true); expect(existsSync(path)).toBe(false)
})

import { switchAccount } from './accounts/switch'
import { moveCooldownUntil } from './accounts/move-cooldown'
// 686b r3 (the agent's probe for her r2 #2, kept as she wrote it): a teardown that throws after the real manager hung up
// the PTY is a release: the move brings the agent back on A and starts the pane's wait.
it('686b r3: classifies a release if screen disposal throws after the real manager hangs up the PTY', async () => {
  const id = ptyManager.create({cwd:dir, kind:'claude',accountProfileId: b.id})
  const source = join(dir,'src','projects','app','conv.jsonl')
  mkdirSync(join(source,'..'), {recursive:true})
  writeFileSync(source, '{}')
  const pane = {paneId:'reviewer', tabId:'tab', sessionId:id, accountProfileId:'A', cwd:dir, claudeSessionId:'conv', dormant:false}
  const profile = (key:string) => ({id:key, provider:'claude' as const, label:key, configDir:join(dir,key), createdAt:0})
  const instance = (ptyManager as unknown as {sessions: Map<string, {screen: {dispose():void} | null}>}).sessions.get(id)!
  const prior = instance.screen
  const restores: string[] = []
  instance.screen = {dispose: () => { throw new Error('injected screen disposal exception') }}
  try {
    const r = await switchAccount({paneId:pane.paneId,account:'B',reason:'when-idle'}, {
      findPane:()=>({...pane}), resolveAccount:profile, getAccount:profile, claudeDirFor:p=>p.configDir!,
      targetProblem:()=>null, prepareTarget:()=>{}, ensureHooks:async()=>null, live:()=>({state:'idle',draft:false}),
      subagentsRunning:async()=>false, resolveTranscript:async()=>source, releaseAndWait:sid=>ptyManager.releaseAndWait(sid),
      relaunch:(_p, key)=>{restores.push(key);return {ok:true,sessionId:'new-id'}}, remapGraph:()=>{}, journal:()=>{}, log:()=>{},
    })
    expect((ptyInstances.at(-1) as any).kill).toHaveBeenCalledTimes(1)
    expect({r, restores, resting:moveCooldownUntil(pane.paneId,Date.now()) !== null}).toMatchObject({
      r:{ok:false,code:'released'}, restores:['A'], resting:true
    })
  } finally { instance.screen = prior; ptyManager.kill(id) }
})

it.each([false, true])('Reviewer R3: rollback can reacquire a real conversation writer after a partial teardown (%s)', async fault => {
  const conv = crypto.randomUUID()
  const command = 'claude --resume ' + conv
  const spawn = () => ptyManager.create({cwd:dir, kind:'claude', accountProfileId:b.id, autoCommand:command, deferAutoCommand:true})
  const oldId = spawn()
  const transport = ptyInstances.at(-1)! as unknown as { kill: ReturnType<typeof vi.fn>, onExit: ReturnType<typeof vi.fn> }
  const timeline: string[] = []
  let completeExit!: () => void
  const exited = new Promise<void>(resolve => { completeExit = resolve })
  transport.kill.mockImplementation(() => {
    timeline.push('hangup')
    setImmediate(() => { timeline.push('exit'); transport.onExit.mock.calls[0][0]({exitCode:0}); completeExit() })
  })
  const session = (ptyManager as unknown as {sessions:Map<string, {screen:{dispose():void}|null}>}).sessions.get(oldId)!
  if (fault) session.screen = {dispose:()=>{throw new Error('screen disposal failed')}}
  const actor = {paneId:'test-pm-'+oldId,tabId:'tab',sessionId:oldId,accountProfileId:'A',cwd:dir,claudeSessionId:conv,dormant:false}
  const profile = (id:string) => ({id, provider:'claude' as const, label:id, configDir:join(dir,id), createdAt:0})
  const source = join(dir,'src','projects','app',conv+'.jsonl')
  mkdirSync(join(source,'..'), {recursive:true})
  writeFileSync(source,'{}')
  const restored: string[] = []
  const r = await switchAccount({paneId:actor.paneId,account:'B',reason:'when-idle'},{
    findPane:()=>({...actor}),resolveAccount:profile,getAccount:profile,claudeDirFor:p=>p.configDir!,
    targetProblem:()=>null,prepareTarget:()=>{},ensureHooks:async()=>null,live:()=>({state:'idle',draft:false}),
    subagentsRunning:async()=>false,resolveTranscript:async()=>source,
    releaseAndWait:async sid=>{ await ptyManager.releaseAndWait(sid); if (!fault) chmodSync(source,0o000) },
    relaunch:(_p,key)=>{timeline.push('relaunch '+key); chmodSync(source,0o600); const id=spawn(); restored.push(id); return {ok:true,sessionId:id}},
    remapGraph:()=>{},journal:()=>{},log:()=>{},
  })
  expect(timeline).toContain('hangup')
  await exited
  for (const id of restored) { ptyManager.kill(id); (ptyInstances.at(-1)! as any).onExit.mock.calls[0][0]({exitCode:0}) }
  expect({timeline,count:restored.length,why: r.ok ? '' : r.error.includes('writer reservation')}).toEqual({
    timeline:['hangup','exit','relaunch A'],count:1,why:false
  })
})

it('Reviewer R4 real manager and host restore an unarchived pane after a failed move', async () => {
  const {liveSwitchDeps} = await import('./accounts/switch-host')
  const conv = crypto.randomUUID()
  const paneId = 'pm-' + conv
  const old = ptyManager.create({cwd: dir, kind: 'claude', accountProfileId: b.id})
  const transport = ptyInstances.at(-1)! as unknown as {kill: ReturnType<typeof vi.fn>, onExit: ReturnType<typeof vi.fn>}
  const leaf = makeLeaf(paneId, old, { paneKind:'claude',cwd:dir,claudeSessionId:conv,accountProfileId:b.id })
  const row: TabRow = { id: 'tab-' + conv, domainId:null, cwd:dir, title:'PM', tree:leaf, activePaneId:paneId, position:0 }
  const cache = (tabStore as unknown as {cache:Map<string,TabRow>}).cache
  cache.set(row.id,row)
  const persist = vi.spyOn(tabStore as any, 'persist').mockImplementation(() => {})
  const dest = store.create('B ' + conv.slice(0,8))
  const source = join(dir,'src','projects','app',conv + '.jsonl')
  mkdirSync(join(source,'..'),{recursive:true})
  writeFileSync(source,'{}')
  transport.kill.mockImplementation(() => {
    chmodSync(source,0o000)
    setImmediate(() => transport.onExit.mock.calls[0][0]({exitCode:0}))
  })
  try {
    const deps = liveSwitchDeps()
    expect(deps.findPane({paneId})).toMatchObject({sessionId:old,dormant:false})
    const result = await switchAccount({paneId,account:dest.id,reason:'when-idle'}, {
      ...deps, resolveTranscript:async()=>source, live:()=>({state:'idle',draft:false}),
      ensureHooks:async()=>null, subagentsRunning:async()=>false, sameAccount:()=>false,
      targetProblem:()=>null, headroom:()=>null, holdInbox:undefined, journal:()=>{}, remapGraph:()=>{},
    })
    expect(result).toMatchObject({ok:false,code:'released',error:expect.stringMatching(/copying the conversation failed/)})
    expect(transport.kill).toHaveBeenCalledTimes(1)
    expect(ptyManager.getMoveSnapshot(old)).toBeNull()
    const current = tabStore.findPaneById(paneId)!.leaf
    expect({archived:!!current.archived, sameSession:current.sessionId===old, live:!!ptyManager.getMoveSnapshot(current.sessionId)}).toEqual({
      archived:false,sameSession:false,live:true
    })
  } finally {
    chmodSync(source,0o600)
    const current = tabStore.findPaneById(paneId)!.leaf
    if (current.sessionId !== old) ptyManager.kill(current.sessionId)
    cache.delete(row.id)
    persist.mockRestore()
  }
})
