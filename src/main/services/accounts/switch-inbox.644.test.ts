import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { switchAccount, type SwitchDeps, type SwitchPane } from './switch'
import { ACCOUNT_MOVE_WORDS, DraftInbox } from '../draft-inbox'
import type { AccountProfile } from '../../../shared/accounts'

/**
 * 644 r2 (soak N on release338, run 2: the automatic move dropped the message held for a limit-stopped pane; the founder's
 * 334 log, 17 Nov 06:24:49, the same drop before a move-when-idle). Every move goes through switchAccount: automatic moves,
 * move-when-idle, the API and spread rebalance. Here with the REAL inbox, wired as switch-host wires it: the hold is the
 * inbox's replacement hold with an account move's words, and the release drops what waits for the old PTY, as
 * pty-manager's release does (`draftInbox.dropPane`).
 */
const SID = '0f0e0d0c-1111-2222-3333-444455556666'
const DROP = "the pane's terminal closed or was replaced before delivery; resend it if still needed"
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hw-644-inbox-')) })
afterEach(() => { inbox?.dispose(); rmSync(root, { recursive: true, force: true }) })
let inbox: DraftInbox | undefined

function rig(over: Partial<SwitchDeps> = {}) {
  const A = join(root, 'a'), B = join(root, 'b')
  const folder = join(A, 'projects', '-Users-me-repo')
  mkdirSync(folder, { recursive: true })
  const src = join(folder, `${SID}.jsonl`)
  writeFileSync(src, '{"type":"user","message":{"content":"hello"}}\n')
  const profA: AccountProfile = { id: 'acct_aaaaaaaa', label: 'Stopped', provider: 'claude', configDir: A, createdAt: 0 }
  const profB: AccountProfile = { id: 'acct_bbbbbbbb', label: 'Room', provider: 'claude', configDir: B, createdAt: 0 }
  const live = new Set(['pty-1'])
  const delivered: Array<[string, string]> = []
  const state = { hold: true }
  inbox = new DraftInbox({
    exists: (id) => live.has(id),
    // The stopped agent's own hold (a prompt on screen), then free once the moved agent is up.
    quickHold: () => (state.hold ? { hold: true, reason: 'Claude is showing a prompt in this pane' } : { hold: false }),
    deliver: vi.fn(async (id: string, text: string) => { delivered.push([id, text]); return { typed: true, submitted: true, method: 'raw' as const } }),
  })
  const box = inbox
  const calls: string[] = []
  const pane: SwitchPane = { tabId: 't', paneId: 'pane-1', sessionId: 'pty-1', cwd: '/Users/me/repo', claudeSessionId: SID, accountProfileId: profA.id, dormant: false }
  const deps: SwitchDeps = {
    findPane: () => pane,
    resolveAccount: (r) => [profA, profB].find((x) => x.id === r) ?? null,
    getAccount: (id) => [profA, profB].find((x) => x.id === id) ?? null,
    claudeDirFor: (x) => x.configDir!,
    targetProblem: () => null,
    prepareTarget: () => {},
    ensureHooks: async () => null,
    live: () => ({ state: 'idle', draft: false }),
    subagentsRunning: async () => false,
    resolveTranscript: async () => src,
    // switch-host.ts liveSwitchDeps, verbatim in shape.
    holdInbox: (sessionId) => {
      calls.push(`hold:${sessionId}`)
      const count = box.pending(sessionId)
      const restore = box.holdForReplacement(sessionId, ACCOUNT_MOVE_WORDS)
      return restore ? { count, restore: (target) => restore(target) } : null
    },
    // pty-manager's release: the PTY goes, and what waited for it is dropped (unless held).
    releaseAndWait: async (id) => { calls.push(`release:${id}`); live.delete(id); await box.dropPane(id, DROP) },
    // The moved agent comes up at its prompt: nothing holds delivery to it any more.
    relaunch: () => { calls.push('relaunch'); live.add('pty-2'); pane.sessionId = 'pty-2'; state.hold = false; return { ok: true, sessionId: 'pty-2' } },
    remapGraph: () => {},
    journal: () => {},
    log: () => {},
    ...over,
  }
  return { deps, calls, delivered, state, pane, live, profB, inbox: box }
}

describe('644 r2: an account move keeps the messages waiting for the agent', () => {
  it('carries a held message into the relaunched session, where it is delivered once', async () => {
    const r = rig()
    const lost = vi.fn()
    const msg = r.inbox.submit('pty-1', 'Message SOAK-N for you', { onUndeliverable: lost })
    await expect(msg.decided).resolves.toMatchObject({ parked: true })
    const moved = await switchAccount({ paneId: 'pane-1', account: r.profB.id }, r.deps)
    expect(moved).toMatchObject({ ok: true, sessionId: 'pty-2', heldMessages: 1 })
    expect(r.calls.slice(0, 2)).toEqual(['hold:pty-1', 'release:pty-1'])
    expect(lost).not.toHaveBeenCalled()
    await msg.delivery
    expect(r.delivered).toEqual([['pty-2', 'Message SOAK-N for you']])
  })

  it('a message that arrives while the agent moves waits with the move\'s words, and follows the first one in order', async () => {
    let late: ReturnType<DraftInbox['submit']> | undefined
    const r = rig({ releaseAndWait: async (id) => {
      late = r.inbox.submit(id, 'second', {})
      r.live.delete(id)
      await r.inbox.dropPane(id, DROP)
    } })
    const first = r.inbox.submit('pty-1', 'first', {})
    await first.decided
    expect((await switchAccount({ paneId: 'pane-1', account: r.profB.id }, r.deps)).ok).toBe(true)
    await expect(late!.decided).resolves.toMatchObject({ parked: true, reason: ACCOUNT_MOVE_WORDS.held })
    await Promise.all([first.delivery, late!.delivery])
    expect(r.delivered).toEqual([['pty-2', 'first'], ['pty-2', 'second']])
  })

  it('a relaunch that fails keeps them for the pane and says how many; nothing is dropped', async () => {
    const r = rig({ relaunch: () => ({ ok: false, error: 'spawn failed' }) })
    const lost = vi.fn()
    r.inbox.submit('pty-1', 'still owed', { onUndeliverable: lost })
    const moved = await switchAccount({ paneId: 'pane-1', account: r.profB.id }, r.deps)
    expect(moved).toMatchObject({ ok: false, heldMessages: 1 })
    expect(moved.ok ? '' : moved.error).toMatch(/could not restart on "Room": spawn failed; its 1 waiting message\(s\) are kept for it$/)
    expect(lost).not.toHaveBeenCalled()
    expect(r.inbox.pending('pty-1')).toBe(1)
    expect(r.inbox.waiting('pty-1').map((w) => w.reason)).toEqual([ACCOUNT_MOVE_WORDS.failed])
  })

  it('refuses (busy, nothing released) while a message is being handed to the agent', async () => {
    const r = rig()
    r.state.hold = false
    r.inbox.dispose()
    inbox = new DraftInbox({ exists: () => true, quickHold: () => ({ hold: false }), deliver: () => new Promise(() => {}) })
    const busyBox = inbox
    r.deps.holdInbox = (sessionId) => { const restore = busyBox.holdForReplacement(sessionId, ACCOUNT_MOVE_WORDS); return restore ? { count: 1, restore: (t) => restore(t) } : null }
    busyBox.submit('pty-1', 'in flight')
    await Promise.resolve()
    const moved = await switchAccount({ paneId: 'pane-1', account: r.profB.id }, r.deps)
    expect(moved).toMatchObject({ ok: false, busy: true, error: 'not moved: a message is being handed to it right now; try at its next idle boundary' })
    expect(r.calls.some((c) => c.startsWith('release:'))).toBe(false)
  })

  it('a caller that holds them already (the limit notice\'s recovery) carries them; the move takes no second hold', async () => {
    const r = rig()
    const msg = r.inbox.submit('pty-1', 'held by recovery', {})
    await msg.decided
    const restore = r.inbox.holdForReplacement('pty-1')!
    const moved = await switchAccount({ paneId: 'pane-1', account: r.profB.id, callerHoldsInbox: true }, r.deps)
    expect(moved).toMatchObject({ ok: true })
    expect(moved.ok && moved.heldMessages).toBeFalsy()
    expect(r.calls.some((c) => c.startsWith('hold:'))).toBe(false)
    restore('pty-2')
    await msg.delivery
    expect(r.delivered).toEqual([['pty-2', 'held by recovery']])
  })

  it('a dormant pane is never released, so nothing is held or dropped', async () => {
    const r = rig()
    r.pane.dormant = true
    r.inbox.submit('pty-1', 'for the sleeper', {})
    const moved = await switchAccount({ paneId: 'pane-1', account: r.profB.id }, r.deps)
    expect(moved.ok).toBe(true)
    expect(r.calls.filter((c) => c.startsWith('hold:') || c.startsWith('release:'))).toEqual([])
  })
})
