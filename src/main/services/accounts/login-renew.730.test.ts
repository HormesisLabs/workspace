/**
 * 730 item 1: a Settings sign-in renews exactly the folder the expired profile uses, in place, and its success is the
 * folder's proof: loginExpired clears without a reply from any stopped pane, so 726's recovery carries them on.
 * Real AccountStore on a temp folder; the transcript records are Claude 2.1.333's own (`claude --session-id <id> /login`
 * in rig730: a meta caveat, then the /login command and its result, both `rowSource: 'local'`). No credential anywhere.
 * r2: the review r1 items, one test each (own session only, reuse keeps its project, unreadable identity and a failed
 * save keep the expiry and retry).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../tab-store', () => ({ tabStore: {} }))
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AccountsHost, __resetRenewWatches } from './accounts-ipc'
import { AccountStore } from './profiles'
import { findRenewalProof, renewalProofAt, signInPlansFrom, watchRenewal, type RenewalOutcome } from './login-renew'
import { planLoginResumes } from './login-resume'
import { DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf, type AccountProfile } from '../../../shared/accounts'

const STOP = Date.parse('2026-12-01T06:29:40Z')
const OPENED = Date.parse('2026-12-01T06:40:00Z')
const SID = '973f2b16-5580-4443-b567-af82d52b81ae'
const OTHER = '11111111-2222-4333-8444-555555555555'
const iso = (t: number) => new Date(t).toISOString()
const rec = (sessionId: string, content: string, at: number, extra: Record<string, unknown> = {}) => JSON.stringify({ parentUuid: 'p', isSidechain: false, type: 'user', message: { role: 'user', content }, rowSource: 'local', uuid: 'u', timestamp: iso(at), userType: 'external', entrypoint: 'cli', cwd: '/d', sessionId, version: '2.1.333', ...extra })
/** /login as 2.1.333 writes it: the caveat (meta), the command, its result; command and result stamped when it ends. */
const login = (sessionId: string, result: string, at: number) => [
  rec(sessionId, '<local-command-caveat>The command below was run directly in Claude Code…</local-command-caveat>', at, { rowSource: 'harness', isMeta: true }),
  rec(sessionId, '<command-name>/login</command-name>\n            <command-message>login</command-message>\n            <command-args></command-args>', at),
  rec(sessionId, `<local-command-stdout>${result}</local-command-stdout>`, at),
].join('\n')

describe('730 · the proof is /login\'s own result in the sign-in pane\'s own session', () => {
  it('a successful /login after the pane opened is the proof; a cancelled one, an older one, a bare or quoted line, or another session\'s are not', () => {
    expect(renewalProofAt(login(SID, 'Login successful', OPENED + 9000), OPENED, SID)).toBe(OPENED + 9000)
    expect(renewalProofAt(login(SID, 'Login successful. Remote Control disconnected.', OPENED + 5), OPENED, SID)).toBe(OPENED + 5)
    expect(renewalProofAt(login(SID, 'Login interrupted', OPENED + 9000), OPENED, SID)).toBeNull()
    expect(renewalProofAt(login(SID, 'Login successful', OPENED - 1), OPENED, SID)).toBeNull()
    expect(renewalProofAt(login(OTHER, 'Login successful', OPENED + 9000), OPENED, SID)).toBeNull()
    // The result line without its /login command (a prompt that pasted it, another command's output) is not /login's.
    expect(renewalProofAt(rec(SID, '<local-command-stdout>Login successful</local-command-stdout>', OPENED + 9000), OPENED, SID)).toBeNull()
    expect(renewalProofAt([rec(SID, '<command-name>/login</command-name>', OPENED + 1), rec(SID, 'Login successful', OPENED + 2), rec(SID, '<local-command-stdout>Login successful</local-command-stdout>', OPENED + 3)].join('\n'), OPENED, SID)).toBeNull()
    const quoted = JSON.stringify({ type: 'assistant', sessionId: SID, message: { content: [{ type: 'text', text: '<local-command-stdout>Login successful</local-command-stdout>' }] }, timestamp: iso(OPENED + 9000) })
    expect(renewalProofAt([rec(SID, '<command-name>/login</command-name>', OPENED + 1), quoted].join('\n'), OPENED, SID)).toBeNull()
    // Cancelled, then signed in: the success counts.
    expect(renewalProofAt([login(SID, 'Login interrupted', OPENED + 10), login(SID, 'Login successful', OPENED + 20)].join('\n'), OPENED, SID)).toBe(OPENED + 20)
  })

  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw730-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const cwd = '/Users/x/Work/Bird Bite.app'
  const project = () => join(root, 'projects', '-Users-x-Work-Bird-Bite-app')

  it('reads only <folder>/projects/<cwd>/<its session>.jsonl: another conversation of the project (a moved copy) never counts', () => {
    mkdirSync(project(), { recursive: true })
    writeFileSync(join(project(), `${SID}.jsonl`), login(SID, 'Login interrupted', Date.now()) + '\n')
    // The reviewer's case: a success in a different conversation of the same project directory.
    writeFileSync(join(project(), `${OTHER}.jsonl`), login(OTHER, 'Login successful', Date.now()) + '\n')
    expect(findRenewalProof(root, cwd, SID, OPENED)).toBeNull()
    writeFileSync(join(project(), `${SID}.jsonl`), [login(SID, 'Login interrupted', Date.now()), login(SID, 'Login successful', Date.now())].join('\n') + '\n')
    expect(findRenewalProof(root, cwd, SID, OPENED)).not.toBeNull()
    expect(findRenewalProof(root, '/Users/x/Work/elsewhere', SID, OPENED)).toBeNull() // another project
    expect(findRenewalProof(join(root, 'nope'), cwd, SID, OPENED)).toBeNull()
    expect(findRenewalProof(root, cwd, '../../etc/x', OPENED)).toBeNull()
  })

  it('never follows a link: a linked session file, or a project folder linked from elsewhere, is not this folder\'s', () => {
    const outside = mkdtempSync(join(tmpdir(), 'hw730-out-'))
    try {
      writeFileSync(join(outside, 'x.jsonl'), login(SID, 'Login successful', Date.now()) + '\n')
      mkdirSync(project(), { recursive: true })
      symlinkSync(join(outside, 'x.jsonl'), join(project(), `${SID}.jsonl`))
      expect(findRenewalProof(root, cwd, SID, OPENED)).toBeNull()
      rmSync(project(), { recursive: true })
      mkdirSync(join(outside, 'proj'))
      writeFileSync(join(outside, 'proj', `${SID}.jsonl`), login(SID, 'Login successful', Date.now()) + '\n')
      symlinkSync(join(outside, 'proj'), project())
      expect(findRenewalProof(root, cwd, SID, OPENED)).toBeNull()
    } finally { rmSync(outside, { recursive: true, force: true }) }
  })

  it('the watch keeps polling while the taker says retry (or throws), ends on done; a closed pane gets one last look', () => {
    vi.useFakeTimers()
    try {
      const answers: Array<RenewalOutcome | Error> = ['retry', new Error('EISDIR'), 'done']
      const onProof = vi.fn(() => { const a = answers.shift()!; if (a instanceof Error) throw a; return a })
      const onEnd = vi.fn()
      watchRenewal({ claudeDir: root, cwd: '/d', sessionId: SID, since: OPENED, onProof, onEnd, find: () => OPENED + 7, pollMs: 1000 })
      vi.advanceTimersByTime(2000)
      expect(onProof).toHaveBeenCalledTimes(2); expect(onEnd).not.toHaveBeenCalled()
      vi.advanceTimersByTime(5000)
      expect(onProof).toHaveBeenCalledTimes(3); expect(onEnd).toHaveBeenCalledTimes(1)
      const late = vi.fn((): RenewalOutcome => 'done'), end2 = vi.fn()
      let open = true
      watchRenewal({ claudeDir: root, cwd: '/d', sessionId: SID, since: OPENED, onProof: late, onEnd: end2, open: () => open, find: () => (open ? null : OPENED + 9), pollMs: 1000 })
      open = false
      vi.advanceTimersByTime(1000)
      expect(late).toHaveBeenCalledWith(OPENED + 9) // the /login finished just before the pane closed
      expect(end2).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
})

describe('730 · AccountsHost.renewLogin: Settings signs the expired folder in again, in place', () => {
  let dir: string
  let store: AccountStore
  beforeEach(() => {
    __resetRenewWatches()
    dir = mkdtempSync(join(tmpdir(), 'hw730-store-'))
    store = new AccountStore({ file: () => join(dir, 'account-profiles.json'), accountsRoot: () => join(dir, 'accounts'), defaultClaudeDir: () => join(dir, 'dot-claude'), now: () => OPENED })
    // Default Claude (~/.claude) expired at 06:29:40Z: what Health recorded from PROD Lead's pane.
    store.noteLogin(DEFAULT_CLAUDE_ACCOUNT_ID, { dir: null, stopAt: STOP, reason: 'time-limit' })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const fresh = () => new AccountStore({ file: () => join(dir, 'account-profiles.json'), accountsRoot: () => join(dir, 'accounts'), defaultClaudeDir: () => join(dir, 'dot-claude') })

  function host(over: { fingerprint?: () => string | null; signInPane?: () => { tabId: string; paneId: string; domainId: string | null } | null } = {}) {
    const opened: Array<{ profile: AccountProfile; cwd: string; command?: string }> = []
    const watches: Array<{ cwd: string; sessionId: string; since: number; onProof: (at: number) => RenewalOutcome }> = []
    const closed: string[] = []
    const changed = vi.fn()
    let n = 0
    const h = new AccountsHost({
      store: () => store,
      provision: vi.fn(async () => ({ linked: [], mcp: 'ok', hooks: 'ok', errors: [] }) as never),
      openLoginPane: (profile, where, cmd) => { opened.push({ profile, cwd: where.cwd, command: cmd }); return { tabId: 't1', paneId: `p${opened.length}` } },
      findLoginPane: () => over.signInPane?.() ?? null,
      watchRenewal: (_p, where, since, onProof) => { watches.push({ ...where, since, onProof }); return () => {} },
      newSessionId: () => [SID, OTHER][n++],
      fingerprintOf: () => (over.fingerprint ? over.fingerprint() : 'fp-login-1'),
      closeSignInPanes: (id) => { closed.push(id) },
      changed,
      now: () => OPENED,
    })
    return { h, opened, watches, closed, changed }
  }

  it('opens `claude --session-id <id> /login` on ~/.claude itself and clears the expiry when that session signs in', async () => {
    expect(loginExpiryOf(store.get(DEFAULT_CLAUDE_ACCOUNT_ID))).not.toBeNull()
    const { h, opened, watches, closed, changed } = host()
    const r = await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/d', domainId: 'dom' })
    expect(r).toMatchObject({ ok: true, tabId: 't1', existing: false })
    expect(opened).toEqual([{ profile: expect.objectContaining({ id: DEFAULT_CLAUDE_ACCOUNT_ID, configDir: null }), cwd: '/d', command: `claude --session-id ${SID} /login` }])
    expect(watches).toEqual([expect.objectContaining({ cwd: '/d', sessionId: SID, since: OPENED })])
    expect(watches[0].onProof(OPENED + 60_000)).toBe('done')
    const after = store.get(DEFAULT_CLAUDE_ACCOUNT_ID)!
    expect(loginExpiryOf(after)).toBeNull()
    expect(loginExpiryOf(fresh().get(DEFAULT_CLAUDE_ACCOUNT_ID))).toBeNull() // on disk too
    expect(after.login).toMatchObject({ dir: null, stopAt: STOP, okAt: OPENED + 60_000 })
    expect(closed).toEqual([DEFAULT_CLAUDE_ACCOUNT_ID])
    expect(changed).toHaveBeenCalled()
    // 726's rule now carries the stopped pane on: the folder's proof is newer than its stop, with no pane reply.
    const { steps } = planLoginResumes({ now: OPENED + 120_000, panes: [{ paneId: 'prod-lead', sessionId: 's', profileId: DEFAULT_CLAUDE_ACCOUNT_ID, stopAt: STOP, waiting: 0, working: false, asleep: false }],
      records: new Map(), pending: new Set(), expired: (id) => loginExpiryOf(store.get(id)) !== null, okAt: (id) => store.get(id)?.login?.okAt })
    expect(steps).toEqual([expect.objectContaining({ paneId: 'prod-lead', via: 'resume' })])
  })

  it('a profile with its own folder renews THAT folder, never a fresh one', async () => {
    const p = store.create('Claude MAX2 (previous account)')
    store.noteLogin(p.id, { dir: p.configDir, stopAt: STOP, reason: 'expired' })
    const { h, opened, watches } = host()
    await h.renewLogin({ id: p.id, cwd: '/d', domainId: 'dom' })
    expect(opened[0].profile.configDir).toBe(p.configDir)
    expect(store.snapshot().profiles).toHaveLength(2) // no temporary re-sign profile
    expect(watches[0].onProof(OPENED + 1)).toBe('done')
    expect(store.get(p.id)?.configDir).toBe(p.configDir)
    expect(loginExpiryOf(store.get(p.id))).toBeNull()
  })

  it('r2 item 1: Sign in again from another project keeps watching the open pane\'s own session and project; a pane it did not open is refused', async () => {
    let pane: { tabId: string; paneId: string; domainId: string | null } | null = null
    const { h, opened, watches } = host({ signInPane: () => pane })
    await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/projA', domainId: 'A' })
    pane = { tabId: 't1', paneId: 'p1', domainId: 'A' }
    const again = await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/projB', domainId: 'B' })
    expect(again).toMatchObject({ ok: true, existing: true, paneId: 'p1', domainId: 'A' })
    expect(opened).toHaveLength(1)
    expect(watches.every((w) => w.cwd === '/projA' && w.sessionId === SID)).toBe(true)
    pane = { tabId: 't9', paneId: 'someone-elses', domainId: 'B' }
    expect(await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/projB', domainId: 'B' })).toMatchObject({ ok: false, error: expect.stringMatching(/already open: finish it there or close it/) })
  })

  it('r2 item 2: a profile that knows its account keeps its expiry and its sign-in pane while the folder\'s account can\'t be read', async () => {
    store.observeFingerprint(DEFAULT_CLAUDE_ACCOUNT_ID, 'fp-login-1')
    let fp: string | null = null
    const { h, watches, closed } = host({ fingerprint: () => fp })
    await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/d', domainId: 'dom' })
    expect(watches[0].onProof(OPENED + 5)).toBe('retry')
    expect(loginExpiryOf(store.get(DEFAULT_CLAUDE_ACCOUNT_ID))).not.toBeNull()
    expect(closed).toEqual([])
    fp = 'fp-someone-else'
    expect(watches[0].onProof(OPENED + 5)).toBe('reject') // another account: the login card asks
    expect(loginExpiryOf(store.get(DEFAULT_CLAUDE_ACCOUNT_ID))).not.toBeNull()
    fp = 'fp-login-1'
    expect(watches[0].onProof(OPENED + 5)).toBe('done')
    expect(loginExpiryOf(store.get(DEFAULT_CLAUDE_ACCOUNT_ID))).toBeNull()
    expect(h.renewed(DEFAULT_CLAUDE_ACCOUNT_ID, '/not/its/folder', OPENED + 6)).toBe('reject')
  })

  it('r2 item 3: a save that fails keeps nothing (this store and the file agree: still expired), and the next poll records it', async () => {
    const { h, watches, closed } = host()
    await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/d', domainId: 'dom' })
    mkdirSync(join(dir, 'account-profiles.json.tmp')) // the reviewer's EISDIR
    expect(watches[0].onProof(OPENED + 5)).toBe('retry')
    expect(loginExpiryOf(store.get(DEFAULT_CLAUDE_ACCOUNT_ID))).not.toBeNull()
    expect(loginExpiryOf(fresh().get(DEFAULT_CLAUDE_ACCOUNT_ID))).not.toBeNull()
    expect(closed).toEqual([])
    rmSync(join(dir, 'account-profiles.json.tmp'), { recursive: true })
    expect(watches[0].onProof(OPENED + 5)).toBe('done')
    expect(loginExpiryOf(fresh().get(DEFAULT_CLAUDE_ACCOUNT_ID))).toBeNull()
  })

  it('r3 (review r2 item 1): cancel, close, Sign in again before the next poll: the NEW pane\'s session is watched, its sign-in is saved and the stopped pane carries on', async () => {
    vi.useFakeTimers()
    try {
      const claudeDir = store.claudeDirFor(store.get(DEFAULT_CLAUDE_ACCOUNT_ID)!)
      const project = join(claudeDir, 'projects', '-d')
      mkdirSync(project, { recursive: true })
      const live = new Map<string, string>() // paneId → its session
      const panes: string[] = []
      const ids = [SID, OTHER]
      const closed: string[] = []
      const h = new AccountsHost({
        store: () => store,
        provision: vi.fn(async () => ({}) as never),
        openLoginPane: () => { const paneId = `p${panes.length + 1}`; panes.push(paneId); live.set(paneId, ''); return { tabId: 't', paneId } },
        findLoginPane: () => { const paneId = [...live.keys()][0]; return paneId ? { tabId: 't', paneId, domainId: 'dom' } : null },
        // The real poller and reader on the store's own folder; only the pane's lifetime is the test's.
        watchRenewal: (p, where, since, onProof, onEnd) => watchRenewal({ claudeDir: store.claudeDirFor(p), cwd: where.cwd, sessionId: where.sessionId, since, onProof, onEnd, open: () => live.has(where.paneId), pollMs: 1000 }),
        newSessionId: () => ids.shift()!,
        fingerprintOf: () => 'fp-login-1',
        closeSignInPanes: (id) => { closed.push(id); live.clear() },
        now: () => OPENED,
      })
      await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/d', domainId: 'dom' })
      writeFileSync(join(project, `${SID}.jsonl`), login(SID, 'Login interrupted', OPENED + 1000) + '\n') // pane A: cancelled
      live.delete('p1') // …and closed, before A's watch polls again
      const again = await h.renewLogin({ id: DEFAULT_CLAUDE_ACCOUNT_ID, cwd: '/d', domainId: 'dom' })
      expect(again).toMatchObject({ ok: true, paneId: 'p2', existing: false })
      writeFileSync(join(project, `${OTHER}.jsonl`), login(OTHER, 'Login successful', OPENED + 9000) + '\n') // pane B signs in
      await vi.advanceTimersByTimeAsync(5000)
      expect(loginExpiryOf(store.get(DEFAULT_CLAUDE_ACCOUNT_ID))).toBeNull()
      expect(loginExpiryOf(fresh().get(DEFAULT_CLAUDE_ACCOUNT_ID))).toBeNull() // durable
      expect(fresh().get(DEFAULT_CLAUDE_ACCOUNT_ID)?.login?.okAt).toBe(OPENED + 9000)
      expect(closed).toEqual([DEFAULT_CLAUDE_ACCOUNT_ID])
      const { steps } = planLoginResumes({ now: OPENED + 60_000, panes: [{ paneId: 'prod-lead', sessionId: 's', profileId: DEFAULT_CLAUDE_ACCOUNT_ID, stopAt: STOP, waiting: 0, working: false, asleep: false }],
        records: new Map(), pending: new Set(), expired: (id) => loginExpiryOf(fresh().get(id)) !== null, okAt: (id) => fresh().get(id)?.login?.okAt })
      expect(steps).toEqual([expect.objectContaining({ paneId: 'prod-lead', via: 'resume' })])
    } finally { vi.useRealTimers() }
  })

  it('refuses a folder whose sign-in works', async () => {
    const p = store.create('works')
    expect(await host().h.renewLogin({ id: p.id, cwd: '/d', domainId: 'dom' })).toMatchObject({ ok: false, error: expect.stringMatching(/works; nothing to renew/) })
  })
})

it('730 · the Settings line counts stopped agents by the folder their process runs in', () => {
  const plans = signInPlansFrom([{ id: 'a', configDir: '/home/u/.claude-accounts/new' }, { id: DEFAULT_CLAUDE_ACCOUNT_ID, configDir: null }],
    [{ profileId: 'a', launchDir: '/home/u/.claude-accounts/old' }, { profileId: 'a', launchDir: '/home/u/.claude-accounts/old' }, { profileId: 'a', launchDir: undefined }, { profileId: DEFAULT_CLAUDE_ACCOUNT_ID, launchDir: null }, { profileId: 'gone', launchDir: null }], '/home/u')
  expect(plans).toEqual({
    a: { folder: '~/.claude-accounts/new', stopped: [{ folder: '~/.claude-accounts/old', count: 2 }, { folder: '~/.claude-accounts/new', count: 1 }] },
    [DEFAULT_CLAUDE_ACCOUNT_ID]: { folder: '~/.claude', stopped: [{ folder: '~/.claude', count: 1 }] },
  })
})
