import { app, type IpcMain } from 'electron'
import { join } from 'path'
import { ACCOUNT_SWITCH_IPC, DEFAULT_CLAUDE_ACCOUNT_ID, loginExpiryOf, type AccountProfile, type PaneAccounts } from '../../../shared/accounts'
import { getLogger } from '../logger'
import { ptyManager } from '../pty-manager'
import { ACCOUNT_MOVE_WORDS } from '../draft-inbox'
import { tabStore } from '../tab-store'
import { resolveConversationPath } from '../conversation-tail'
import { readSubagentTree } from '../subagent-tree'
import { appendScrollback } from '../scrollback-journal'
import { moveAnnouncer } from './move-announcer-host'
import { accountStore } from './profiles'
import { accountHistory } from './history-host'
import { signInProblem } from './identity-host'
import { loginExpiredProblem } from './login-health'
import { carryClaudeDefaults } from './provision'
import { claudeMcpJsonPath } from '../claude-paths'
import { moveTargetProblem, switchAccount, type SwitchDeps, type SwitchPane, type SwitchResult } from './switch'
import { findClaudeDescendantPid, resolveSessionIdForPid } from '../claude-discovery'
import { headroomFor } from './account-facts'
import { sameAccountIdsOf, sameAccountLive, liveAccountGroups } from './account-groups-host'
import { oneProfilePerAccount } from './account-groups'
import { placementAfterMove } from './rebalance'
import { targetHooksEnsurer } from './target-hooks'
import { refreshLimitStop } from './limit-stop-refresh'
import { fileMoveCooldownStore, installMoveCooldownStore, moveCooldownStoreInstalled } from './move-cooldown'

/** Wires `switchAccount` to the live app: the renderer's "Move to account"
 *  menu and the agents' `workspace.agents.switchAccount`. */

const logger = getLogger('accounts')

/** A subagent whose trajectory has not moved for this long is treated as dead,
 *  not running: a crashed one would otherwise block moves forever. */
const SUBAGENT_STALE_MS = 10 * 60_000

function findPane(ref: { paneId?: string; sessionId?: string }): SwitchPane | null {
  const found = ref.paneId ? tabStore.findPaneById(ref.paneId) : ref.sessionId ? tabStore.findPaneByAnyId(ref.sessionId) : null
  if (!found || found.leaf.paneKind !== 'claude') return null
  const { leaf } = found
  const tab = tabStore.get(found.tabId)
  const live = ptyManager.getMoveSnapshot(leaf.sessionId)
  return {
    tabId: found.tabId,
    paneId: leaf.id,
    sessionId: leaf.sessionId,
    cwd: leaf.cwd ?? tab?.cwd ?? '',
    claudeSessionId: leaf.claudeSessionId,
    accountProfileId: leaf.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID,
    // 331: a pane queued for a slot is not asleep: it starts by itself, so its live snapshot decides (it refuses).
    dormant: !!leaf.archived || !!leaf.spawnFailed || !live || (live.suspended === true && live.state !== 'queued'),
    suspended: live?.suspended === true,
    archived: !!leaf.archived,
  }
}

/** 578: one ensurer for the app, so a batch of moves into one folder shares its repair. */
let targetHooks: ReturnType<typeof targetHooksEnsurer> | undefined
async function ensureTargetHooks(profile: AccountProfile): Promise<string | null> {
  const { installIntoClaude, settingsHooksCurrent } = await import('../claude-config')
  targetHooks ??= targetHooksEnsurer({
    paths: (dir) => ({ mcpJson: join(dir, '.claude.json'), settings: join(dir, 'settings.json') }),
    current: settingsHooksCurrent,
    install: (paths) => installIntoClaude({ withHooks: true, onlyInstallIfMissing: true, paths }),
    log: (line) => logger.info(line),
  })
  return targetHooks(profile)
}

export function liveSwitchDeps(): SwitchDeps {
  const store = accountStore()
  return {
    findPane,
    resolveAccount: (r) => store.resolve(r),
    getAccount: (id) => store.get(id),
    claudeDirFor: (p: AccountProfile) => store.claudeDirFor(p),
    // Never onto a missing folder, nor an account that isn't signed in (signin-fix R2).
    // 685: nor a folder whose sign-in ran out.
    targetProblem: (p) => moveTargetProblem(p, (id) => store.claudeSpawnTarget(id), (q) => signInProblem(q) ?? loginExpiredProblem(q)),
    prepareTarget: (p) => {
      // An imported folder is the human's own: nothing is merged into it.
      if (p.configDir && p.origin !== 'imported') carryClaudeDefaults(p.configDir, claudeMcpJsonPath())
    },
    ensureHooks: ensureTargetHooks,
    live: (sessionId) => ptyManager.getMoveSnapshot(sessionId),
    refreshStop: (pane) => refreshLimitStop(pane.paneId, pane.sessionId),
    subagentsRunning: async (claudeSessionId, cwd) => {
      const tree = await readSubagentTree({ sessionId: claudeSessionId, cwd }).catch(() => null)
      const now = Date.now()
      return !!tree?.subagents.some((s) => s.status === 'running' && now - s.lastActivityMs < SUBAGENT_STALE_MS)
    },
    resolveTranscript: (claudeSessionId, cwd) => resolveConversationPath({ sessionId: claudeSessionId, cwd, restore: true, ownPane: true }),
    headroom: (id) => headroomFor(id),
    // 685: one account in two folders is "nothing would change" only while the pane's folder sign-in still works.
    sameAccount: (a, b) => sameAccountLive(a, b) && !loginExpiryOf(store.get(a)),
    // The conversation the live claude process actually has open (lsof), for a pane whose recorded id went
    // stale when a resume started a fresh conversation (158: six moves failed "transcript not found").
    liveClaudeSessionId: async (pane) => {
      const shellPid = ptyManager.getPid(pane.sessionId)
      if (!shellPid) return null
      const claudePid = await findClaudeDescendantPid(shellPid)
      return claudePid ? resolveSessionIdForPid(claudePid, pane.cwd || null) : null
    },
    conversationOnDisk: (id) => accountStore().profileForClaudeSession(id) !== null,
    agentTurnSeen: (sessionId) => ptyManager.agentTurnSeenAt(sessionId) !== undefined,
    recordClaudeSessionId: (pane, id) => tabStore.setLeafClaudeSessionId(pane.tabId, pane.paneId, id),
    // 644 r2: what waits for the agent survives the release and goes to the relaunched session.
    // Null from the inbox = a delivery is in flight (the move is refused, busy); a pty-manager without the inbox surface
    // (`?.`, as limit-stop-host reads inboxPending) has nothing to hold.
    holdInbox: (sessionId) => {
      const count = ptyManager.inboxPending?.(sessionId) ?? 0
      const restore = ptyManager.holdInboxForReplacement?.(sessionId, false, ACCOUNT_MOVE_WORDS)
      if (restore === undefined) return { count: 0, restore: () => {} }
      return restore ? { count, restore: (target) => restore(target) } : null
    },
    releaseAndWait: (sessionId) => ptyManager.releaseAndWait(sessionId),
    relaunch: (pane, profileId, model) => tabStore.relaunchOnAccount(pane.tabId, pane.paneId, profileId, { dormant: pane.dormant, suspended: pane.suspended, model }),
    remapGraph: (paneId, sessionId) => {
      void import('../agent-graph/runner').then((m) => m.remapPaneSession(paneId, sessionId)).catch((err) => logger.warn(`graph remap after account move failed: ${err}`))
    },
    journal: (paneId, text) => appendScrollback(paneId, text),
    log: (message) => logger.info(`account move: ${message}`),
  }
}

/** 686: the moves Workspace starts on its own (auto-switch, spread rebalance). Pure. */
const AUTOMATIC_MOVES: ReadonlySet<string> = new Set(['auto-limit', 'auto-threshold', 'rebalance'])
/** 686b r3: `<userData>/move-cooldowns.json`, installed once (the app's first move, or its start). */
export function ensureMoveCooldownStore(): void {
  if (moveCooldownStoreInstalled()) return
  try { installMoveCooldownStore(fileMoveCooldownStore(join(app.getPath('userData'), 'move-cooldowns.json'))) } catch { /* no userData (tests): in memory only */ }
}

export function automaticMoveRefusal(reason: string | undefined, keepAlive: { reason: string; until?: number } | undefined, now: number): string | null {
  if (!reason || !AUTOMATIC_MOVES.has(reason) || !keepAlive || (keepAlive.until !== undefined && keepAlive.until <= now)) return null
  return `not moved: kept alive (${keepAlive.reason}); an automatic move would restart it`
}

export async function moveAgentToAccount(input: {
  paneId?: string
  sessionId?: string
  account?: unknown
  model?: unknown
  discardDraft?: boolean
  /** move-when-idle: `monitoring` counts as idle (the agent is told to re-arm). */
  allowMonitoring?: boolean
  /** The human saw "N % left" and said move anyway: the number they saw (account-headroom gate). */
  confirmLowQuota?: number
  /** Automatic moves record their reason and announce one toast per batch;
   *  a queued move (when-idle) announces its own. */
  reason?: 'manual' | 'auto-limit' | 'auto-threshold' | 'undo' | 'when-idle' | 'rebalance'
  /** 511 S2: a rebalance's one line, pinned as the pane's new spread placement. 652: a lead's card-free move of its own
   *  agent, the line naming that lead (`own-move.ts ownMoveWhy`). */
  placementWhy?: string
  /** 644 r2: the caller already holds the pane's waiting messages and carries them itself (the limit notice's recovery).
   *  Internal only: the API and IPC routes pass named fields, never this. */
  callerHoldsInbox?: boolean
  /** 685 r3: the caller's own reason this move is still wanted, asked right before the release and again after it
   *  (`switch.ts`); a reason stops the move. Internal only, like `callerHoldsInbox`. */
  stillWanted?: () => string | null
  /** 724b r3: a real human ask: the pane menu (IPC), a notice or Undo he clicked, a queued move he made, or an agent's
   *  request he approved on its card. Only then does the relaunch wait for its slot at his tier. Absent: an agent's or
   *  Workspace's own move (the API with no card, auto-switch, rebalance), which waits behind spawns. */
  human?: boolean
}): Promise<SwitchResult> {
  // 686: an automatic move restarts the agent; a pane kept alive is never restarted by one (a human's or an agent's
  // explicit move still runs: it was asked for that pane).
  // 686b r3 (the agent's #1): the per-pane wait after a failed release outlives a restart; loaded before any move asks it.
  ensureMoveCooldownStore()
  const found = input.paneId ? tabStore.findPaneById(input.paneId) : input.sessionId ? tabStore.findPaneBySessionId(input.sessionId) : null
  const kept = automaticMoveRefusal(input.reason, found?.leaf.keepAlive, Date.now())
  if (kept) return { ok: false, code: 'refused', error: kept }
  const paneIdOf = found?.leaf.id
  // 724b r3 (Codex review, required fix 3): the origin is said by the caller, never inferred from a missing reason: an
  // agent's own move has none, and used to take a human's place in the slot queue.
  const human = input.human === true && !AUTOMATIC_MOVES.has(input.reason ?? '')
  let loginStopped = false
  if (human && input.account && found?.leaf.paneKind === 'claude') {
    const { observeBeforeAccountMove } = await import('../login-stop-host')
    loginStopped = await observeBeforeAccountMove(found.leaf.id)
  }
  const result = await switchAccount(input, {
    ...liveSwitchDeps(),
    ...(human ? { relaunch: (pane, profileId, model) => tabStore.relaunchOnAccount(pane.tabId, pane.paneId, profileId, { dormant: pane.dormant, suspended: pane.suspended, model, human }) } satisfies Pick<ReturnType<typeof liveSwitchDeps>, 'relaunch'> : {}),
    // 686 r2 (the agent's r1 #4): asked again right before the release, so a keep-alive set while the move prepared holds too.
    releaseRefusal: () => automaticMoveRefusal(input.reason, (paneIdOf ? tabStore.findPaneById(paneIdOf) : null)?.leaf.keepAlive, Date.now()),
  })
  // 720: a refusal or failure is in the log too (the founder's failed moves of 28 Nov left no line).
  if (!result.ok) logger.warn(`account move of pane ${paneIdOf ?? input.paneId ?? input.sessionId} (${result.code}): ${result.error}`)
  // account-truth: the API answers with the new account at once, and the
  // relaunched session's evidence confirms it on the next reconcile.
  if (result.ok && result.toId) void import('./account-truth-host').then((m) => m.noteAccountMove(result.paneId, result.sessionId ?? '', result.toId!)).catch(() => undefined)
  if (result.ok && result.fromId && result.toId && result.fromId !== result.toId) {
    const leaf = tabStore.findPaneById(result.paneId)?.leaf
    accountHistory().recordMove({ at: Date.now(), paneId: result.paneId, title: leaf?.userTitle ?? leaf?.agentIdentity?.name ?? leaf?.title ?? 'Agent', fromId: result.fromId, toId: result.toId, reason: input.reason ?? 'manual' })
    // 511 S2: only a rebalance keeps a pane spread; any other move placed it, and the rebalance leaves it there.
    tabStore.setLeafAccountPlacement?.(result.paneId, placementAfterMove(input.reason, input.placementWhy, Date.now()))
  }
  // 263: grouped with any other move in the same moment (an agent moving ten through the API is one toast).
  if (result.ok && result.fromId !== result.toId && (!input.reason || input.reason === 'manual' || input.reason === 'rebalance')) {
    const leaf = tabStore.findPaneById(result.paneId)?.leaf
    moveAnnouncer().add({ kind: 'moved', via: 'now', paneId: result.paneId, title: leaf?.userTitle ?? leaf?.agentIdentity?.name ?? leaf?.title ?? 'Agent', toId: result.toId ?? result.to, toLabel: result.to, armed: false, notice: result.notice })
  }
  return result.ok && loginStopped ? { ...result, loginStopped: true } : result
}

export function registerAccountSwitchHandlers(ipc: Pick<IpcMain, 'handle'>): void {
  // The renderer is the human: only this path may discard a draft, and only
  // after the human confirmed it in the dialog.
  ipc.handle(ACCOUNT_SWITCH_IPC.switch, async (_e, input: { paneId?: unknown; account?: unknown; model?: unknown; discardDraft?: unknown; confirmLowQuota?: unknown } | null) => {
    const result = await moveAgentToAccount({ paneId: typeof input?.paneId === 'string' ? input.paneId : undefined, account: input?.account, model: input?.model, discardDraft: input?.discardDraft === true, confirmLowQuota: typeof input?.confirmLowQuota === 'number' ? input.confirmLowQuota : undefined, human: true })
    // A human placed this agent: automatic moves leave it there until that account recovers.
    if (result.ok && result.toId) void import('./autoswitch-host').then((m) => m.autoSwitch().noteHumanMove(result.paneId, result.toId!)).catch(() => undefined)
    return result
  })
  ipc.handle(ACCOUNT_SWITCH_IPC.forPane, (_e, input: { paneId?: unknown } | null): PaneAccounts => {
    const pane = typeof input?.paneId === 'string' ? findPane({ paneId: input.paneId }) : null
    const quota: NonNullable<PaneAccounts['quota']> = {}
    const snapshot = accountStore().snapshot()
    for (const p of snapshot.profiles) { const h = headroomFor(p.id); quota[p.id] = { weekLeftPercent: h.weekLeftPercent, stale: h.stale } }
    // Targets are ACCOUNTS: one entry per sign-in, and never the account the pane is already on.
    const groups = liveAccountGroups()
    const current = pane?.accountProfileId ?? null
    const sameAccountIds = current ? sameAccountIdsOf(current) : []
    // 685: a pane whose folder sign-in ran out may move to its account's working folder (the canonical one).
    const expired = (id: string) => !!loginExpiryOf(snapshot.profiles.find((p) => p.id === id))
    const currentExpired = !!current && expired(current)
    const targets = oneProfilePerAccount(groups, snapshot.profiles).map((p) => p.id).filter((id) => !sameAccountIds.includes(id) || (currentExpired && id !== current && !expired(id)))
    return { snapshot, current, movable: !!pane?.claudeSessionId, quota, sameAccountIds, targets }
  })
}
