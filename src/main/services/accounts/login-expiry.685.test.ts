import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'

/**
 * 685, the founder's shape (23 Nov): ONE Claude account signed in on three profile folders: Default Claude (~/.claude),
 * "Default Claude (previous account)" and "Claude MAX2 (previous account)". Claude keeps a sign-in per folder; the one
 * in ~/.claude ran out ("Login reached its time limit"), the other two worked. Real AccountStore, real identity reads
 * of real `.claude.json` files, real grouping, the real live move deps and the real router. No credential anywhere.
 */
const { HOME, USER_DATA } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('fs') as typeof import('fs'); const os = require('os') as typeof import('os'); const path = require('path') as typeof import('path')
  const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-685-home-'))
  process.env.HOME = HOME
  return { HOME, USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'hw-685-data-')) }
})
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => HOME }))
vi.mock('electron', () => ({ app: { getPath: () => USER_DATA, isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../claude-paths', () => ({ claudeMcpJsonPath: () => join(HOME, '.claude.json') }))
vi.mock('../toast', () => ({ pushToast: () => {}, resolveMoveDroppedNotice: () => {}, resolveMoveDroppedBatchNotice: () => {} }))
vi.mock('../settings', () => ({ getClaudePlanUsageSync: () => false, getProjectAccountPlacementSync: () => null }))
vi.mock('../subagent-tree', () => ({ readSubagentTree: vi.fn(async () => ({ subagents: [] })) }))
vi.mock('../scrollback-journal', () => ({ appendScrollback: () => {} }))
vi.mock('../conversation-tail', () => ({ readConversationTail: async () => ({ lines: [] }), resolveConversationPath: async () => null }))
const ui = vi.hoisted(() => ({ dialogOn: null as string | null }))
vi.mock('../tab-store', () => ({ tabStore: { listActiveAgentPanes: () => (ui.dialogOn ? [{ kind: 'claude', accountProfileId: ui.dialogOn, sessionId: 's-dialog', paneId: 'p-dialog' }] : []) } }))
vi.mock('../pty-manager', () => ({ ptyManager: { agentDialog: (s: string) => (ui.dialogOn && s === 's-dialog' ? { kind: 'login' } : null) } }))
vi.mock('./account-facts', () => ({ allAccountFacts: () => new Map(), headroomFor: () => ({ weekLeftPercent: 77, fiveHourLeftPercent: null, stale: false }) }))
vi.mock('./capacity-host', () => ({ capacityForProfile: () => null, capacitySnapshot: () => null }))

import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { accountStore } from './profiles'
import { liveSwitchDeps } from './switch-host'
import { canonicalAccountOf, workingSiblingLive } from './account-groups-host'
import { placeOffExhaustedLive, routeByHeadroomLive, spawnAdmissionLive } from './routing-host'
import { setSpawnAdmission } from './spawn-admission'
import { resolveSpawnAccount, setWorkingSiblingFinder } from './resolve'
import { switchAccount, type SwitchPane } from './switch'

const PREV = 'acct_prevaaaa'
const MAXP = 'acct_maxpbbbb'
const T = Date.parse('2026-11-23T06:50:57Z')
const UUID = '1f2e3d4c-0000-4000-8000-00000000fc88'

function folder(dir: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: UUID, organizationUuid: 'org-00005761' } }))
}

function seed(login: Record<string, unknown> | undefined): void {
  rmSync(join(USER_DATA, 'account-profiles.json'), { force: true })
  writeFileSync(join(HOME, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: UUID, organizationUuid: 'org-00005761' } }))
  folder(join(HOME, '.claude-accounts', PREV))
  folder(join(HOME, '.claude-accounts', MAXP))
  writeFileSync(join(USER_DATA, 'account-profiles.json'), JSON.stringify({
    version: 1, defaultId: DEFAULT_CLAUDE_ACCOUNT_ID,
    autoSwitch: { enabled: false, policyAcceptedAt: null, profileIds: [], thresholdPercent: 95, routeNewAgentsByHeadroom: false, placement: 'default' },
    profiles: [
      { id: DEFAULT_CLAUDE_ACCOUNT_ID, label: 'Default Claude', provider: 'claude', configDir: null, createdAt: 0, ...(login ? { login } : {}) },
      { id: PREV, label: 'Default Claude (previous account)', provider: 'claude', configDir: join(HOME, '.claude-accounts', PREV), createdAt: 1 },
      { id: MAXP, label: 'Claude MAX2 (previous account)', provider: 'claude', configDir: join(HOME, '.claude-accounts', MAXP), createdAt: 2 },
    ],
  }))
  // A fresh store reads the file again.
  ;(accountStore() as unknown as { data: unknown }).data = null
}

describe('685: one account, three folders, the sign-in in one ran out', () => {
  beforeEach(() => seed({ dir: null, stopAt: T, reason: 'time-limit' }))
  afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(USER_DATA, { recursive: true, force: true }) })

  it('moving a stopped pane off the expired folder to its working sibling is NOT "nothing would change"', () => {
    const d = liveSwitchDeps()
    expect(d.sameAccount?.(DEFAULT_CLAUDE_ACCOUNT_ID, PREV)).toBe(false)
    // From a working folder it still is (one account, one quota): the 158 refusal stands.
    expect(d.sameAccount?.(PREV, DEFAULT_CLAUDE_ACCOUNT_ID)).toBe(true)
    expect(d.sameAccount?.(PREV, MAXP)).toBe(true)
  })

  it('a move never targets the expired folder', () => {
    const d = liveSwitchDeps()
    const problem = d.targetProblem?.(accountStore().get(DEFAULT_CLAUDE_ACCOUNT_ID)!)
    expect(problem).toMatch(/Default Claude.*sign-in reached its time limit/)
    expect(d.targetProblem?.(accountStore().get(PREV)!)).toBeNull()
  })

  it('the account is represented by a working folder, and the expired one points at it', () => {
    expect(canonicalAccountOf(DEFAULT_CLAUDE_ACCOUNT_ID)).toBe(PREV)
    expect(canonicalAccountOf(MAXP)).toBe(PREV)
    expect(workingSiblingLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toBe(PREV)
    expect(workingSiblingLive(PREV)).toBeNull()
  })

  it('new agents never start in the expired folder, even with routing by headroom off', () => {
    expect(routeByHeadroomLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toBe(PREV)
    expect(routeByHeadroomLive(MAXP)).toBe(MAXP)
  })

  it('a sign-in that worked since (a later proof) ends the expiry everywhere', () => {
    seed({ dir: null, stopAt: T, okAt: T + 60_000, reason: 'time-limit' })
    expect(liveSwitchDeps().sameAccount?.(DEFAULT_CLAUDE_ACCOUNT_ID, PREV)).toBe(true)
    expect(canonicalAccountOf(MAXP)).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    expect(routeByHeadroomLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
  })

  it('a record for another folder (a re-sign adopted a new one) is no expiry', () => {
    seed({ dir: join(HOME, 'old-folder'), stopAt: T, reason: 'time-limit' })
    expect(workingSiblingLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toBeNull()
    expect(liveSwitchDeps().sameAccount?.(DEFAULT_CLAUDE_ACCOUNT_ID, PREV)).toBe(true)
  })

  it('noteLogin saves the folder state and a torn record never reads as an expiry', () => {
    seed(undefined)
    accountStore().noteLogin(PREV, { dir: join(HOME, '.claude-accounts', PREV), stopAt: T, reason: 'expired' })
    ;(accountStore() as unknown as { data: unknown }).data = null
    expect(workingSiblingLive(PREV)).toBe(DEFAULT_CLAUDE_ACCOUNT_ID)
    seed({ dir: null, stopAt: 'yesterday' })
    expect(accountStore().get(DEFAULT_CLAUDE_ACCOUNT_ID)?.login).toBeUndefined()
    expect(workingSiblingLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toBeNull()
  })

  describe('review r1 (Yara\'s routing and move replay, ported)', () => {
    const SID = 'd3c7733c-2e60-48a5-a9c6-e579cbe6aeff'
    const deps = { resolve: (r: string | null | undefined) => accountStore().resolve(r), profileForClaudeSession: () => null, defaultId: () => routeByHeadroomLive(DEFAULT_CLAUDE_ACCOUNT_ID), unusable: () => null }
    beforeEach(() => { ui.dialogOn = null; setSpawnAdmission(spawnAdmissionLive); setWorkingSiblingFinder((id) => workingSiblingLive(id)) })
    afterAll(() => { setSpawnAdmission(null); setWorkingSiblingFinder(null) })

    it('item 1: final admission refuses the expired folder itself; a scheduled pin goes to the working folder', () => {
      expect(spawnAdmissionLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toMatchObject({ id: PREV, blocker: { kind: 'login-expired' } })
      expect(spawnAdmissionLive(PREV)).toBeNull()
      expect(placeOffExhaustedLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toMatchObject({ id: PREV })
      expect(resolveSpawnAccount({}, deps)).toMatchObject({ ok: true, id: PREV })
      // An explicit fresh spawn on the expired folder is refused, with the reason and the working folder named.
      const explicit = resolveSpawnAccount({ account: DEFAULT_CLAUDE_ACCOUNT_ID }, deps)
      expect(explicit).toMatchObject({ ok: false })
      expect((explicit as { error: string }).error).toMatch(/Default Claude" can't take new work: its sign-in reached its time limit; the same account's folder "Default Claude \(previous account\)" works/)
      // A resume keeps its conversation's folder (it can sign in again in place).
      expect(resolveSpawnAccount({ account: DEFAULT_CLAUDE_ACCOUNT_ID, autoCommand: `claude --resume ${SID}` }, deps)).toMatchObject({ ok: true, id: DEFAULT_CLAUDE_ACCOUNT_ID })
      // No working folder: refused outright.
      seed({ dir: null, stopAt: T, reason: 'time-limit' })
      accountStore().noteLogin(PREV, { dir: join(HOME, '.claude-accounts', PREV), stopAt: T })
      accountStore().noteLogin(MAXP, { dir: join(HOME, '.claude-accounts', MAXP), stopAt: T })
      expect(spawnAdmissionLive(DEFAULT_CLAUDE_ACCOUNT_ID)).toMatchObject({ id: null })
    })

    it('item 2: a sign-in screen in the expired folder does not block its working sibling', () => {
      ui.dialogOn = DEFAULT_CLAUDE_ACCOUNT_ID
      expect(resolveSpawnAccount({ callerAccountId: DEFAULT_CLAUDE_ACCOUNT_ID }, deps)).toMatchObject({ ok: true, id: PREV })
      expect(spawnAdmissionLive(PREV)).toBeNull()
      // In the folder new work goes to, it still blocks (518).
      ui.dialogOn = PREV
      expect(spawnAdmissionLive(PREV)).not.toBeNull()
    })

    async function move(name: string, srcExpired: boolean, dstExpired: boolean, flip: (() => void) | null, model: string | null) {
      const set = (id: string, expired: boolean) => accountStore().noteLogin(id, expired ? { dir: accountStore().get(id)!.configDir, stopAt: T } : { dir: accountStore().get(id)!.configDir, okAt: T })
      seed(undefined)
      set(DEFAULT_CLAUDE_ACCOUNT_ID, srcExpired); set(PREV, dstExpired)
      const fixture = join(HOME, '.claude', 'projects', 'example', `${SID}.jsonl`)
      mkdirSync(join(HOME, '.claude', 'projects', 'example'), { recursive: true })
      writeFileSync(fixture, '{"type":"user","message":{"content":"routing replay"}}\n')
      const pane: SwitchPane = { paneId: 'worker', sessionId: 's', tabId: 't', cwd: HOME, claudeSessionId: SID, accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID, dormant: false }
      let releases = 0, relaunches = 0
      const result = await switchAccount({ paneId: 'worker', account: PREV, ...(model ? { model } : {}) }, {
        ...liveSwitchDeps(), findPane: () => pane, live: () => ({ state: 'idle', draft: false }) as never, headroom: () => null as never, subagentsRunning: async () => false,
        resolveTranscript: async () => fixture, ensureHooks: async () => { flip?.(); return null },
        releaseAndWait: async () => { releases++ }, relaunch: () => { relaunches++; return { ok: true, sessionId: 'next' } }, prepareTarget() {}, holdInbox: undefined, remapGraph() {}, journal() {}, log() {},
      })
      return { name, ok: result.ok, code: result.ok ? undefined : result.code, releases, relaunches }
    }

    it('item 3: sibling moves follow the folder sign-ins, with or without a model change, rechecked right before release', async () => {
      const unset = (id: string) => () => accountStore().noteLogin(id, { dir: accountStore().get(id)!.configDir, stopAt: T, okAt: T + 1 })
      const expire = (id: string) => () => accountStore().noteLogin(id, { dir: accountStore().get(id)!.configDir, stopAt: T + 2 })
      expect(await move('healthy same-login source', false, false, null, null)).toMatchObject({ ok: false, code:'refused', releases:0, relaunches: 0 })
      expect(await move('expired source to working sibling', true, false, null, null)).toMatchObject({ ok: true, releases: 1, relaunches: 1 })
      expect(await move('target already expired', true, true, null, null)).toMatchObject({ ok: false, code:'refused', releases:0, relaunches: 0 })
      expect(await move('source recovers during preparation', true, false, unset(DEFAULT_CLAUDE_ACCOUNT_ID), null)).toMatchObject({ ok: false, code:'refused', releases: 0, relaunches: 0 })
      expect(await move('target expires during preparation', true, false, expire(PREV), null)).toMatchObject({ ok: false, code:'refused', releases: 0, relaunches: 0 })
      expect(await move('healthy source with a model change', false, false, null, 'sonnet')).toMatchObject({ ok: false, code:'refused', releases: 0, relaunches: 0 })
    })
  })

  describe('review r2 (Yara\'s routing-races replay, ported)', () => {
    const SID = 'd3c7733c-2e60-48a5-a9c6-e579cbe6aeff'
    const deps = { resolve: (r: string | null | undefined) => accountStore().resolve(r), profileForClaudeSession: () => null, defaultId: () => routeByHeadroomLive(DEFAULT_CLAUDE_ACCOUNT_ID), unusable: () => null }
    beforeEach(() => { ui.dialogOn = null; setSpawnAdmission(spawnAdmissionLive); setWorkingSiblingFinder((id) => workingSiblingLive(id)) })
    afterAll(() => { ui.dialogOn = null; setSpawnAdmission(null); setWorkingSiblingFinder(null) })

    it('item 2: fresh admission applies a live sign-in screen to the folder asked for, before Health records any expiry', () => {
      seed(undefined) // every folder works; Default Claude is the account's canonical folder
      const DEF = DEFAULT_CLAUDE_ACCOUNT_ID
      for (const [dialog, account, admitted] of [[DEF, DEF, false], [DEF, PREV, true], [PREV, DEF, true], [PREV, PREV, false]] as const) {
        ui.dialogOn = dialog
        const r = resolveSpawnAccount({ account }, deps)
        expect({ dialog, account, admitted: r.ok && r.id === account }).toEqual({ dialog, account, admitted })
      }
      // Lineage from a folder showing the screen continues in a sibling without one.
      ui.dialogOn = DEF
      expect(resolveSpawnAccount({ callerAccountId: DEF }, deps)).toMatchObject({ ok: true, id: PREV })
      expect(placeOffExhaustedLive(DEF)).toMatchObject({ id: PREV, blocker: { kind: 'login' } })
    })

    async function race(name: string, more: { flip?: () => void; atRelease?: () => void; stillWanted?: () => string | null }) {
      const fixture = join(HOME, '.claude', 'projects', 'example', `${SID}.jsonl`)
      mkdirSync(join(HOME, '.claude', 'projects', 'example'), { recursive: true })
      writeFileSync(fixture, '{"type":"user","message":{"content":"routing replay"}}\n')
      const set = (id: string, expired: boolean) => accountStore().noteLogin(id, expired ? { dir: accountStore().get(id)!.configDir, stopAt: T } : { dir: accountStore().get(id)!.configDir, okAt: T })
      seed(undefined)
      set(DEFAULT_CLAUDE_ACCOUNT_ID, true); set(PREV, false)
      const target = join(HOME, '.claude-accounts', PREV, 'projects', 'example', `${SID}.jsonl`)
      rmSync(target, { force: true })
      const pane: SwitchPane = { paneId: 'worker', sessionId: 's', tabId: 't', cwd: HOME, claudeSessionId: SID, accountProfileId: DEFAULT_CLAUDE_ACCOUNT_ID, dormant: false }
      let releases = 0
      const to: string[] = []
      const result = await switchAccount({ paneId: 'worker', account: PREV, callerHoldsInbox: true, ...(more.stillWanted ? { stillWanted: more.stillWanted } : {}) }, {
        ...liveSwitchDeps(), findPane: () => pane, live: () => ({ state: 'idle', draft: false }) as never, headroom: () => null as never, subagentsRunning: async () => false,
        resolveTranscript: async () => fixture, ensureHooks: async () => { more.flip?.(); return null },
        releaseAndWait: async () => { releases++; more.atRelease?.() }, relaunch: (_p, id) => { to.push(id); return { ok: true, sessionId: 'next' } }, prepareTarget() {}, holdInbox: undefined, remapGraph() {}, journal() {}, log() {},
      })
      return { name, ok: result.ok, code: result.ok ? undefined : result.code, releases, to, copied: existsSync(target), error: result.ok ? null : result.error }
    }

    it('item 1: a recovery move rechecks after the PTY release; one no longer wanted copies nothing and starts the agent where it was', async () => {
      const expire = (id: string) => () => accountStore().noteLogin(id, { dir: accountStore().get(id)!.configDir, stopAt: T + 2 })
      const recover = (id: string) => () => accountStore().noteLogin(id, { dir: accountStore().get(id)!.configDir, stopAt: T, okAt: T + 1 })
      expect(await race('control: still wanted', {})).toMatchObject({ ok: true, releases: 1, to: [PREV], copied: true })
      expect(await race('destination expires while the old PTY exits', { atRelease: expire(PREV) })).toMatchObject({ ok: false, code:'released', releases: 1, to: [DEFAULT_CLAUDE_ACCOUNT_ID], copied: false })
      expect(await race('source recovers while the old PTY exits', { atRelease: recover(DEFAULT_CLAUDE_ACCOUNT_ID) })).toMatchObject({ ok: false, code:'released', releases: 1, to: [DEFAULT_CLAUDE_ACCOUNT_ID], copied: false })
      // The caller's own condition (the notice's: same account), asked before the release and after it.
      let account = 'one'
      const sameAccount = () => (account === 'one' ? null : 'Default Claude (previous account) is no longer signed in to the same account')
      expect(await race('destination changes account during hook preparation', { flip: () => { account = 'two' }, stillWanted: sameAccount })).toMatchObject({ ok: false, code:'refused', releases: 0, to: [], copied: false })
      account = 'one'
      const late = await race('destination changes account while the old PTY exits', { atRelease: () => { account = 'two' }, stillWanted: sameAccount })
      expect(late).toMatchObject({ ok: false, code:'released', releases: 1, to: [DEFAULT_CLAUDE_ACCOUNT_ID], copied: false })
      expect(late.error).toMatch(/no longer signed in to the same account; nothing was copied and the agent started again on "Default Claude"/)
    })
  })
})
