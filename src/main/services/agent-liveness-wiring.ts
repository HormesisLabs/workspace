import { antigravityTranscriptPath } from './antigravity'
import { stat } from 'node:fs/promises'
import { readAgentLastMessage } from './agent-last-message'
import { RuntimeCapabilityProbe, readRuntimeProcesses } from './agent-runtime-capability'
import { AgentLivenessHost } from './agent-liveness-host'
import { resolveCodexRolloutPath } from './codex-discovery'
import { resolveConversationPath } from './conversation-tail'
import { interactions } from './agent-interactions'
import { readScrollback } from './scrollback-journal'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { pushToast } from './toast'
import { raiseAgentStopped } from './agent-stopped'
import { raiseCodexStartFailed, wireCodexStartFailedActions, updateCodexStartWaiting } from './codex-start-failed'
import { raiseAgentDialog, resolveAgentDialog, retireAgentDialogs, SIGNED_IN_ACTION } from './agent-dialog-notice'
import { termsScreenOpened } from './terms-accept-host'
import { registerToastActionPrefix } from './toast-actions'
import type { AgentDialog } from './agent-dialogs'
import { setupNeedOf, spawnerNote } from './agent-setup-need'
import { startResumeHookCheck, stopResumeHookCheck } from './resume-hook-check-host'
import { startWakeHookNotice, stopWakeHookNotice } from './wake-hook-notice'
import { setHumanSignInProbe } from './sign-in-banner-hold'
import { neverBriefedPass } from './never-briefed-wiring'

/**
 * The one wired AgentLivenessHost. Separate from the host so every port has a
 * real implementation in exactly one place and the host itself stays testable
 * without Electron, tab-store or the database.
 */

/** Inbox source tag for "your assignment shows no sign of life" notices. */
const ACK_NOTICE_SOURCE = 'ack-watch'

let host: AgentLivenessHost | undefined

/** 415: the queueInput `source` of the note a spawner gets about its pane's setup screen. */
export const SETUP_NOTICE_SOURCE = 'setup-screen-watch'
/** `<paneId>:<need>` of every setup screen whose end the spawner is still owed a note for: it was told the screen
 *  appeared, or (r2) the screen was already up when this process started watching. */
const spawnerTold = new Set<string>()
/** r2: true only while pty-manager replays, at registration, the dialogs that were already up. */
let replayingOpenDialogs = false

/**
 * 415: a pane an agent started landed on a screen only the human can clear (Claude's folder trust, a sign-in), that
 * screen was replaced by another one, or it is gone. Its spawner is told once each way, as an agent message (draft-safe,
 * hook-delivered); the human's item is raised separately and at once. A pane a human opened, a spawner that is gone or
 * asleep: nobody is told (a note is not worth a wake; agents.list and the parked reply still say it). Nothing is typed
 * into the screen.
 *
 * r2 (review P2 1, PM ruling): the set above is in memory, so after an app restart a screen still up would be
 * announced again. A screen that is ALREADY up when the watch starts (pty-manager replays it at registration) sends
 * no "appeared" note: its state is readable on agents.list/find and the human's item is restored by its own path. Its
 * end is still told, once.
 * r3 (review of r2): ONLY that replayed incident is silent. Every screen detected after start-up notifies once, on an
 * old terminal too (a later CLI run reuses the PTY), so the terminal's age is not consulted.
 * r2 (review P2 2): one event that closes a screen and opens another is a CHANGE, one note, and the brief is still
 * held; "its held messages are being delivered" is said only when no blocking screen is left in the pane.
 */
export function tellSpawnerOfSetupScreen(sessionId: string, e: { opened?: Pick<AgentDialog, 'kind'>; closed?: Pick<AgentDialog, 'kind'> }): void {
  const leaf = tabStore.findPaneBySessionId?.(sessionId)?.leaf as { id: string; cwd?: string; paneKind?: string; spawnedByPaneId?: string; userTitle?: string; agentIdentity?: { name?: string } | null } | undefined
  if (!leaf?.spawnedByPaneId) return
  const needOf = (d: Pick<AgentDialog, 'kind'> | undefined) => (d ? setupNeedOf(d, { cwd: leaf.cwd, kind: leaf.paneKind }) : null)
  const key = (n: { needs: string }) => `${leaf.id}:${n.needs}`
  // The screen that ended, if the spawner is owed its end.
  let ended = needOf(e.closed)
  if (ended && !spawnerTold.delete(key(ended))) ended = null
  // The screen that appeared, unless the spawner already knows of it.
  let appeared = needOf(e.opened)
  if (appeared && spawnerTold.has(key(appeared))) appeared = null
  if (!ended && !appeared) return
  const spawner = tabStore.listActiveAgentPanes().find(p => p.paneId === leaf.spawnedByPaneId)
  const live = !!spawner && !!ptyManager.getSession?.(spawner.sessionId)
  const alreadyUp = !ended && replayingOpenDialogs
  // Owed its end when the spawner hears of it now, or when it was up before the watch began.
  if (appeared && (live || alreadyUp)) spawnerTold.add(key(appeared))
  if (!live || (appeared && alreadyUp)) return
  const pane = { name: leaf.userTitle ?? leaf.agentIdentity?.name ?? 'The pane', paneId: leaf.id }
  // Anything still in front of the composer keeps the brief held: the screen that just appeared, or one this does not name.
  const stillHeld = !!e.opened || !!ptyManager.agentDialog?.(sessionId)
  const text = appeared && ended ? spawnerNote('changed', appeared, pane, { from: ended })
    : appeared ? spawnerNote('opened', appeared, pane)
    : spawnerNote('cleared', ended!, pane, { stillHeld })
  const handle = ptyManager.queueInput(spawner!.sessionId, `[workspace] ${text}`, { source: SETUP_NOTICE_SOURCE })
  void handle.delivery.catch(() => {}) // parked or typed, the inbox owns it now
  void handle.decided.catch(() => {})
}

/** 237: the pane's agent is gone — forget its dialog state and retire every dialog item it raised. Returns the dialog that was up. */
function retireDialogsOf(sessionId: string, why: string): AgentDialog | null {
  const dialog = ptyManager.forgetAgentDialog?.(sessionId) ?? null
  // 415: the agent is gone, so no "cleared" note follows; its spawner learns of the exit the usual way.
  try { const paneId = tabStore.findPaneBySessionId?.(sessionId)?.leaf.id; if (paneId) for (const key of [...spawnerTold]) if (key.startsWith(`${paneId}:`)) spawnerTold.delete(key) } catch { /* bookkeeping only */ }
  try { retireAgentDialogs(sessionId, why) } catch { /* a notice must never break liveness */ }
  return dialog
}

/** 237 (QA-26): liveness says this pane's agent EXITED. Its dialog can no longer be answered — retire its items first (one fact:
 *  the card, the Work list, the ✋ and the toolbar then agree with the status bar), then raise the stopped item in plain words. */
export function onAgentExited(sessionId: string): Promise<string | undefined> {
  const dialog = retireDialogsOf(sessionId, 'the agent exited')
  return raiseAgentStopped({ sessionId, why: exitWhy(dialog), lastHumanTypedAt: ptyManager.humanKeyAt?.(sessionId) })
}

/** 437: why a resumed agent stopped, in plain words: it exited twice within a minute of its resume. */
export function resumeExitWhy(exit: { kind: string; exitCode: number | null }): string {
  const name = exit.kind === 'codex' ? 'Codex' : 'Claude'
  return `${name} exited right after resuming, twice (exit code ${exit.exitCode ?? 'unknown'})`
}

/** 237: the stopped reason in plain words — never text scraped from the pane (QA-26: it was the shell prompt line). */
export function exitWhy(dialog: Pick<AgentDialog, 'kind' | 'label'> | null): string {
  if (!dialog) return 'Claude exited'
  return dialog.kind === 'trust' ? 'Claude exited at the trust prompt' : `Claude exited at its "${dialog.label}" screen`
}
const runtime = new RuntimeCapabilityProbe({
  processes: readRuntimeProcesses,
  mtime: async path => (await stat(path)).mtimeMs,
  message: async pane => {
    const leaf = tabStore.findPaneBySessionId(pane.sessionId)?.leaf
    if (!leaf) throw new Error('pane changed during observation')
    const message = await readAgentLastMessage(leaf, 2048, { resolvePath: async () => pane.path })
    if (!message.found) throw new Error('runtime evidence unavailable')
    return message
  },
})

export function agentLivenessHost(): AgentLivenessHost {
  return (host ??= new AgentLivenessHost({
    panes: () => tabStore.listActiveAgentPanes(),
    runtimeCapabilities: async now => {
      const rows = new Map(ptyManager.getHealthRows(now).map(r => [r.sessionId, r]))
      return runtime.observe(tabStore.listActiveAgentPanes().filter(p => p.kind === 'codex').map(p => ({
        sessionId: p.sessionId, kind: p.kind, pid: rows.get(p.sessionId)?.pid, state: rows.get(p.sessionId)?.state ?? 'unknown',
        path: p.codexSessionId ? resolveCodexRolloutPath(p.codexRolloutPath, p.codexSessionId) : null,
      })), now)
    },
    ptyFacts: (sessionId) => ptyManager.agentLivenessFacts(sessionId),
    conversationPath: async (pane) => {
      if (pane.kind === 'antigravity') return pane.antigravitySessionId ? antigravityTranscriptPath(pane.antigravitySessionId) : null
      if (pane.kind === 'codex') {
        return pane.codexSessionId ? resolveCodexRolloutPath(pane.codexRolloutPath, pane.codexSessionId) : null
      }
      const id = pane.claudeSessionId ?? ptyManager.getAssignedClaudeSessionId(pane.sessionId)
      return id ? await resolveConversationPath({ sessionId: id, cwd: pane.cwd, ownPane: true }) : null
    },
    scrollbackTail: (paneId, maxBytes) => readScrollback(paneId, maxBytes),
    interactions: async () =>
      (await interactions().list()).map((i) => ({
        id: i.id, at: i.at, updatedAt: i.updatedAt, status: i.status, kind: i.kind, confirmation: i.confirmation,
        acknowledgement: i.acknowledgement,
        source: { sessionId: i.source.sessionId, title: i.source.title, paneId: i.source.paneId },
        target: { sessionId: i.target.sessionId, title: i.target.title },
      })),
    markAcknowledgement: async (id, ack) => { await interactions().markAcknowledgement(id, ack) },
    tellAgent: async (sessionId, text) => {
      const handle = ptyManager.queueInput(sessionId, text, { source: ACK_NOTICE_SOURCE })
      void handle.delivery.catch(() => {}) // parked or typed, the inbox owns it now
      await handle.decided // rejects when the pane cannot take it (gone, inbox full)
    },
    // C1 (357): a pane an agent spawned that never got its brief stops holding a live slot; its spawner hears once.
    afterLiveness: (sweptAt) => neverBriefedPass((sessionId) => host?.livenessOf(sessionId), sweptAt),
    notify: (n) => {
      const toast = (): void => { pushToast({ severity: n.severity, title: n.title, detail: n.detail, ttlMs: 12_000 }) }
      // 222: an agent that exited is a sticky founder item; the passing toast is only for what he did himself.
      if (!n.stopped || !n.sessionId) return toast()
      void onAgentExited(n.sessionId)
        .then(id => { if (!id) toast() }, () => toast())
    },
  }))
}

/** 230/241 r2: pty-manager's exited probe. The verdict's time travels with it (`true` when unknown), so newer agent
 *  evidence — a restart inside the same PTY — can outrank a cached "exited" (agent-exit-evidence). */
export function exitedVerdictProbe(h: Pick<AgentLivenessHost, 'livenessOf'>): (id: string) => number | boolean {
  return (id) => {
    const v = h.livenessOf(id)
    return v?.liveness === 'exited' ? (v.observedAt ?? true) : false
  }
}

/** 557: the dialog watch is running (startAgentDialogWatch); 415's spawner notes are on (agent liveness started). */
let dialogWatchOn = false
let spawnerNotesOn = false
/** 557: panes whose setup screen came up after the watch started and before agent liveness did; liveness counts them as
 *  already up for their spawners, exactly as when the watch itself started with liveness. */
const upBeforeLiveness = new Set<string>()

/** 557: does a pane the HUMAN opened (no spawner) show a sign-in screen now? */
export function humanSignInScreenUp(): boolean {
  for (const id of ptyManager.sessionsOnDialog?.('login') ?? []) {
    const found = tabStore.findPaneBySessionId?.(id)
    if (found && !(found.leaf as { spawnedByPaneId?: string }).spawnedByPaneId) return true
  }
  return false
}

/**
 * 557: the part of agent liveness that raises the human's item for a CLI screen (sign-in, folder trust, terms) starts as
 * soon as a window can show it (index.ts), not 11th in the background queue: on a stranger's first launch the sign-in
 * card came 18 s after Claude's sign-in screen (526 REPORT rank 3). setDialogListener replays every screen already up.
 * Spawner notes (415) still start with agent liveness, so what a spawner hears after a restart does not change.
 * Idempotent; agent liveness calls it too.
 */
export function startAgentDialogWatch(): void {
  if (dialogWatchOn) return
  dialogWatchOn = true
  // 557: no OS banner mid-sign-in on a fresh install (sign-in-banner-hold.ts). Installed BEFORE the listener: its replay
  // below raises a sign-in screen that is already up synchronously, and that item's banner must be held too (review r1).
  setHumanSignInProbe(humanSignInScreenUp)
  // 230: a Claude dialog in front of the composer (folder trust…) is his to answer: raise it, and clear it once gone.
  // 415 r2: setDialogListener replays, synchronously, every dialog already up (QA-22). Those were up before this
  // process watched: the human's item is raised for them as before, their spawner is not told they "appeared".
  replayingOpenDialogs = true
  try {
    ptyManager.setDialogListener?.((e) => {
      try {
        if (e.closed) resolveAgentDialog(e.id, e.closed)
        if (e.opened) raiseAgentDialog(e.id, e.opened)
        // 519: the founder's standing setting (off by default) answers it, with the training he chose there, the same safe way as his button.
        if (e.opened?.kind === 'terms') termsScreenOpened(e.id)
      } catch { /* a notice must never break the output path */ }
      // 557: before agent liveness starts, a screen is only remembered; liveness counts the ones still up as already up.
      if (!spawnerNotesOn) {
        if (e.opened) upBeforeLiveness.add(e.id)
        else if (e.closed) upBeforeLiveness.delete(e.id)
        return
      }
      // 415: after the human's item, never instead of it.
      try { tellSpawnerOfSetupScreen(e.id, e) } catch { /* a note must never break the output path */ }
    })
  } finally { replayingOpenDialogs = false }
  // 557: a terminal that exits before agent liveness starts takes its screen's item with it (liveness replaces this
  // listener with its own, which also raises the stopped item).
  if (!spawnerNotesOn) ptyManager.setUnexpectedExitListener?.((exit) => { retireDialogsOf(exit.id, 'its terminal exited') })
  // 373 r5 (PM ruling C): "I've signed in" on the sign-in item ends the pending sign-in. Refused while the pane still
  // shows a sign-in screen: the click took the item off the stack, so it is raised again with the reason.
  offSignedIn?.()
  offSignedIn = registerToastActionPrefix(SIGNED_IN_ACTION, (action) => { void signedInClicked(action.slice(SIGNED_IN_ACTION.length)) })
}

export function startAgentLiveness(): void {
  const h = agentLivenessHost()
  h.start()
  // 222: a terminal that exits on its own is not silent either (the renderer drops the pane at once).
  ptyManager.setUnexpectedExitListener?.((exit) => {
    retireDialogsOf(exit.id, 'its terminal exited')
    void raiseAgentStopped({ sessionId: exit.id, why: `its terminal exited (code ${exit.exitCode})`, lastHumanTypedAt: exit.lastHumanTypedAt }).catch(() => {})
  })
  // 230 (QA-3): an agent that exited to its shell reads Stopped on the map, not Idle.
  ptyManager.setAgentExitedProbe?.(exitedVerdictProbe(h))
  // 437: a resume that exited again after its one relaunch is a Needs-you item with its exit code.
  ptyManager.setResumeExitListener?.((exit) => {
    retireDialogsOf(exit.sessionId, 'the agent exited')
    void raiseAgentStopped({ sessionId: exit.sessionId, why: resumeExitWhy(exit), lastHumanTypedAt: ptyManager.humanKeyAt?.(exit.sessionId) }).catch(() => {})
  })
  // 445: a Codex start that still died after its two relaunches: ONE row, "Codex could not start: <its error line>",
  // with Relaunch (437's resume row is not raised for Codex).
  ptyManager.setCodexStartFailedListener?.((f) => {
    retireDialogsOf(f.sessionId, 'the agent exited')
    try { raiseCodexStartFailed(f) } catch { /* a notice never breaks the launch watch */ }
  })
  ptyManager.setCodexStartWaitingListener?.(updateCodexStartWaiting)
  offCodexRelaunch?.()
  offCodexRelaunch = wireCodexStartFailedActions()
  // 415: spawner notes start now. A watch that is not running yet starts here and replays what is up (as before 557);
  // one that started earlier hands over the screens that came up meanwhile, counted as already up when the watch began.
  spawnerNotesOn = true
  if (!dialogWatchOn) startAgentDialogWatch()
  else {
    replayingOpenDialogs = true
    try {
      for (const id of upBeforeLiveness) {
        const open = ptyManager.agentDialog?.(id)
        if (open) { try { tellSpawnerOfSetupScreen(id, { opened: open }) } catch { /* a note must never break liveness */ } }
      }
    } finally { replayingOpenDialogs = false; upBeforeLiveness.clear() }
  }
  // 509: a resumed pane whose wake hook never started (and no screen of Claude's explains it): its account folder's
  // hooks are checked (reinstalled if missing) and its lead is told, once.
  startResumeHookCheck()
  // 689: mail at a pane no wake hook listens to, which the inbox could not nudge for 10 min: one Needs-you item.
  startWakeHookNotice()
  // One pass early, so a fleet that booted stuck is reported without waiting a
  // full interval for the first tick.
  void h.sweep().catch(() => {})
}

let offSignedIn: (() => void) | null = null
let offCodexRelaunch: (() => void) | null = null
/** The human clicked "I've signed in" on the sign-in item of this pane. */
export async function signedInClicked(sessionId: string): Promise<void> {
  // 373b r2: let the pane's screen mirror parse what the pane already printed, so the answer is about the screen as it is.
  try { await ptyManager.signInScreenRead?.(sessionId) } catch { /* the check below is conservative without it */ }
  const said = ptyManager.humanSaysSignedIn?.(sessionId)
  if (!said || said.ok || said.why !== 'screen-up') return
  const dialog = ptyManager.agentDialog?.(sessionId)
  pushToast({ severity: 'info', title: 'The pane still shows a sign-in screen', detail: 'Finish it in the pane first; then click "I\'ve signed in" again if the item stays.', ttlMs: 6_000 })
  if (dialog?.kind === 'login') { try { raiseAgentDialog(sessionId, dialog) } catch { /* a notice must never break a click */ } }
}

export function stopAgentLiveness(): void {
  offSignedIn?.(); offSignedIn = null
  offCodexRelaunch?.(); offCodexRelaunch = null
  host?.stop()
  ptyManager.setCodexStartFailedListener?.(null)
  ptyManager.setCodexStartWaitingListener?.(null)
  ptyManager.setUnexpectedExitListener?.(null)
  ptyManager.setDialogListener?.(null)
  setHumanSignInProbe(null)
  dialogWatchOn = false; spawnerNotesOn = false; upBeforeLiveness.clear()
  stopResumeHookCheck()
  stopWakeHookNotice()
  ptyManager.setAgentExitedProbe?.(null)
}
