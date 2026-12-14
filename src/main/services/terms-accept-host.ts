import { execFile } from 'child_process'
import { mkdirSync, readlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { app, BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { TERMS_ACCEPT_ACTION, TERMS_ACCEPT_ALL_ACTION, TERMS_AUTO_IPC, isTermsTraining, parseTermsAction, type TermsTraining } from '../../shared/terms-accept'
import { accountStore } from './accounts/profiles'
import { foregroundClaudePid } from './claude-discovery'
import { getLogger } from './logger'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'
import { pushToast } from './toast'
import { registerSenderCheckedToastActionPrefix } from './toast-actions'
import { CONSENT_CHANGED, acceptTerms, claudeVersionOfPath, type TermsAcceptOutcome, type TermsAcceptPorts } from './terms-accept'

/**
 * 519: the live wiring of terms-accept.ts. The human chooses the training every time (the founder, card v3: "one
 * should be able to choose training on or off"), and what was clicked is what is done. Three ways in, all the human's:
 *  - "Accept, training on" / "Accept, training off" on a terms row (TERMS_ACCEPT_ACTION + choice), and "All N" with
 *    the same pair (TERMS_ACCEPT_ALL_ACTION + choice): toast actions checked to come from the app window's own top
 *    frame, answering with the real outcome; an action without a choice is refused;
 *  - the founder-only setting (TERMS_AUTO_IPC, app window only), with its own required choice: when on, a terms
 *    screen that appears is answered by itself, with a quiet notice.
 * Agents reach none of it: api-server.ts and the MCP server have no route or tool for it (terms-accept-host.519.test).
 * Every run writes what it read and sent to <userData>/logs/terms-accept/ (the agent, 28 Oct: a mismatch is diagnosable).
 */

const logger = getLogger('terms')
const run = promisify(execFile)
/** A screen that just appeared may still be painting: the setting's run waits this long first. */
export const AUTO_SETTLE_MS = 2_500
/** How long an outcome no row is left to show stays up (then it is in the notice history). Timed and info: the attention
 *  policy shows at once only a confirmation of his own action (attention-policy-host.ts classifyToast `local`); a sticky
 *  warning is "routine" there, kept on the board, and the renderer drops a sticky one of the tab on screen. */
export const OUTCOME_TTL_MS = 30_000
const busy = new Set<string>()
/** Raised by every change of the setting: an automatic run started under one value stops at its next check after it. */
let consentEpoch = 0
const word = (t: TermsTraining): string => t.toLowerCase()

/** `noticed`: this run already put its outcome in a notice of its own (so All does not say it twice). */
export type TermsResult = { ok: true; reason: string } | { ok: false; reason: string; noticed?: true }

/** The IPC sender is one of the app's windows, its own top frame (as limit-stop-host and secrets check it). */
export function fromAppWindow(sender: unknown): boolean {
  const e = sender as IpcMainInvokeEvent | undefined
  const win = e?.sender ? BrowserWindow.fromWebContents(e.sender) : null
  return !!win && win.webContents === e!.sender && e!.senderFrame === e!.sender.mainFrame
}

/** The executable a process runs, as the kernel has it (macOS `proc_pidpath`, called through JXA: no native module):
 *  the file actually mapped, not argv[0] and not whatever a path points at now (an update moves the `claude` link to a
 *  new version while the old one still runs). null when it cannot be told. */
const PIDPATH_JXA = 'function run(argv) { ObjC.import("Foundation"); ObjC.bindFunction("proc_pidpath", ["int", ["int", "void *", "unsigned int"]]); ' +
  'const d = $.NSMutableData.dataWithLength(4096); const n = $.proc_pidpath(Number(argv[0]), d.mutableBytes, 4096); ' +
  'return n > 0 ? $.NSString.alloc.initWithDataEncoding(d.subdataWithRange($.NSMakeRange(0, n)), $.NSUTF8StringEncoding).js : "" }'
/** Injected for tests (the platform and the /proc link reader); the defaults are the real process and fs. */
export type ExecutableDeps = { platform?: NodeJS.Platform; readlink?: (path: string) => string }
const ABSOLUTE_PATH = /^\/[^\n]+$/
/** Linux: the kernel's link /proc/<pid>/exe. The kernel appends " (deleted)" when the file was replaced while the process
 *  runs (an update moved the link); the file still mapped is the path without that suffix, and that is what is returned. */
function exeOfProc(pid: number, readlink: (path: string) => string): string | null {
  if (!Number.isInteger(pid) || pid < 1) return null
  try {
    const path = readlink(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, '')
    return ABSOLUTE_PATH.test(path) ? path : null
  } catch {
    return null
  }
}
export async function executableOf(pid: number, deps: ExecutableDeps = {}): Promise<string | null> {
  const platform = deps.platform ?? process.platform
  if (platform === 'linux') return exeOfProc(pid, deps.readlink ?? ((p) => readlinkSync(p)))
  if (platform !== 'darwin') return null
  try {
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PIDPATH_JXA, String(pid)], { timeout: 5_000 })
    const path = String(stdout).replace(/\n$/, '')
    return ABSOLUTE_PATH.test(path) ? path : null
  } catch {
    return null
  }
}

/** The claude a key typed in this pane reaches now (the one claude in its tty's foreground) and the executable it
 *  runs. null when it cannot be told, or is ambiguous. */
async function runningClaude(sessionId: string): Promise<{ pid: number; exe: string } | null> {
  try {
    const shell = ptyManager.getPid(sessionId)
    const pid = shell ? await foregroundClaudePid(shell) : null
    const exe = pid ? await executableOf(pid) : null
    return pid && exe ? { pid, exe } : null
  } catch {
    return null
  }
}

/**
 * The live pane. Pinned on first sight (Kip G.'s review, 28 Oct): the terms dialog and the Claude process answered stay
 * the same ones through the run; another dialog, or another process (pid or executable), reads as gone.
 * Trust boundary, said plainly: the version is read from the executable's own path in the native installer's layout
 * (`…/claude/versions/<version>`, claudeVersionOfPath). The file's contents are not verified (no code-signature check),
 * so a file the user's own account put at such a path is taken for that version: whatever can write there can also
 * type into the pane itself. The exact-layout read of the screen stays mandatory either way.
 */
function livePorts(sessionId: string): TermsAcceptPorts {
  let dialogSince: number | undefined
  let pinned: string | undefined
  return {
    screen: () => ptyManager.readScreen(sessionId),
    // 672b r8: a fenced write: terms-accept checks the revision itself right before (terms-accept.ts), and the fence
    // refuses if anything else was written in between.
    send: (keys, expectRevision) => { ptyManager.fencedKeys(sessionId, keys, expectRevision) },
    inputRevision: () => ptyManager.inputRevision(sessionId),
    sessionStartAt: () => ptyManager.sessionStartAt(sessionId),
    termsUp: () => {
      const d = ptyManager.agentDialog(sessionId)
      if (d?.kind !== 'terms') return false
      dialogSince ??= d.since
      return d.since === dialogSince
    },
    claudeVersion: async () => {
      const claude = await runningClaude(sessionId)
      if (!claude) return null
      const id = `${claude.pid} ${claude.exe}`
      pinned ??= id
      return id === pinned ? claudeVersionOfPath(claude.exe) : null
    },
    cols: () => ptyManager.paneCols(sessionId),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }
}

function paneOf(sessionId: string): { name: string; paneId?: string; tabId?: string } {
  const found = tabStore.findPaneBySessionId(sessionId)
  if (!found) return { name: `Session ${sessionId.slice(0, 8)}` }
  const { leaf, tabId } = found
  return { name: leaf.userTitle ?? leaf.agentIdentity?.name ?? tabStore.getTabDisplayName(tabId) ?? `Session ${sessionId.slice(0, 8)}`, paneId: leaf.id, tabId }
}

function writeTrace(sessionId: string, how: string, name: string, out: TermsAcceptOutcome): string | null {
  try {
    const dir = join(app.getPath('userData'), 'logs', 'terms-accept')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${sessionId.slice(0, 8)}.json`)
    writeFileSync(file, JSON.stringify({ how, pane: name, sessionId, outcome: out }, null, 2), { mode: 0o600 })
    return file
  } catch (err) {
    logger.warn(`[519] trace not written: ${err}`)
    return null
  }
}

/** Accept one pane's terms with the human's choice of training. Never two runs on one pane at once. */
export async function acceptTermsForPane(sessionId: string, how: 'button' | 'all' | 'auto', want: TermsTraining, ports: TermsAcceptPorts = livePorts(sessionId)): Promise<TermsResult> {
  const pane = paneOf(sessionId)
  const training = word(want)
  if (busy.has(sessionId)) return { ok: false, reason: `Already answering ${pane.name}'s terms screen` }
  busy.add(sessionId)
  // An automatic run goes on only while the setting stands as it did when the run began, with this choice: turned off
  // or changed mid-run, it stops before its next key (Kip G.'s review). A button is the human's own click, its own
  // authorization.
  const epoch = consentEpoch
  const consent = how === 'auto' ? () => { const s = accountStore().termsAuto(); return epoch === consentEpoch && s.enabled && s.training === want } : undefined
  try {
    const out = await acceptTerms(ports, want, consent)
    const trace = writeTrace(sessionId, how, pane.name, out)
    logger.info(`[519] ${pane.name} (${sessionId}) ${how}: ${out.ok ? `accepted, training ${training}, session started` : `${out.stage}: ${out.reason}${out.detail ? ` (${out.detail})` : ''}`}; sent ${JSON.stringify(out.sent)}; Claude ${out.version ?? '?'}; trace ${trace ?? 'not written'}`)
    const source = pane.tabId && pane.paneId ? { tabId: pane.tabId, paneId: pane.paneId } : undefined
    if (out.ok) {
      // The Needs-you item went with the screen; this says what happened (quietly when the setting did it).
      pushToast({ severity: 'info', title: `${pane.name}: Claude's new terms accepted, training ${training}`, detail: `${out.reason}. Messages held for ${pane.name} are being delivered.`, ttlMs: how === 'auto' ? 6_000 : 10_000, ...(source ? { source } : {}) })
      return { ok: true, reason: out.reason }
    }
    // Accepted but not finished (no session, or the screen still up): the row went with the screen, so the outcome is
    // its own notice, shown at once (OUTCOME_TTL_MS).
    if (out.accepted) {
      pushToast({ severity: 'info', title: `${pane.name}: terms accepted, training ${training} — not finished`, detail: out.reason, ttlMs: OUTCOME_TTL_MS, ...(source ? { source } : {}) })
      return { ok: false, reason: out.reason, noticed: true }
    }
    // The setting was turned off or changed while its run went: that was the human's own act, and the row is still up.
    if (out.stage === 'consent') return { ok: false, reason: CONSENT_CHANGED }
    // The setting's run refused, nothing sent: the pane's terms row is still up, and Accept on it gives this answer on
    // the row; this is the record of why it did not run by itself.
    if (how === 'auto') {
      pushToast({ severity: 'warn', title: `${pane.name}: terms not accepted automatically (training ${training})`, detail: out.reason, ttlMs: 0, ...(source ? { source } : {}) })
      return { ok: false, reason: out.reason, noticed: true }
    }
    return { ok: false, reason: out.reason }
  } finally {
    busy.delete(sessionId)
  }
}

/** Every pane on the terms screen, longest-waiting first, one at a time, with one choice; stops at the first that is
 *  not as expected. */
export async function acceptAllTerms(want: TermsTraining, accept: (sessionId: string, want: TermsTraining) => Promise<TermsResult> = (id, t) => acceptTermsForPane(id, 'all', t)): Promise<TermsResult> {
  const ids = ptyManager.sessionsOnDialog('terms')
  if (!ids.length) return { ok: false, reason: 'No pane is on the terms screen now' }
  const training = word(want)
  let done = 0
  for (const id of ids) {
    const r = await accept(id, want)
    if (!r.ok) {
      const pane = paneOf(id)
      const reason = `Accepted ${done} of ${ids.length}, training ${training}. Stopped at ${pane.name}: ${r.reason}`
      // 519 rig (28 Oct): once a pane is accepted, the row that was clicked has usually left with its screen, and the
      // answer below reaches no one; so where All stopped is said on that pane, whose row is the one still up. Stopped
      // at the first pane, every row is still there and the clicked one shows this answer itself.
      if (done > 0 && !r.noticed) pushToast({ severity: 'info', title: `${pane.name}: terms not accepted`, detail: reason, ttlMs: OUTCOME_TTL_MS, ...(pane.tabId && pane.paneId ? { source: { tabId: pane.tabId, paneId: pane.paneId } } : {}) })
      return { ok: false, reason }
    }
    done++
  }
  return { ok: true, reason: `Accepted ${done} of ${ids.length}, training ${training}; every session started` }
}

/** The setting's run, when a terms screen appears (agent-liveness-wiring's dialog listener), with the setting's own
 *  choice as it stands when the run starts. */
export function termsScreenOpened(sessionId: string): void {
  if (!accountStore().termsAuto().enabled) return
  setTimeout(() => {
    const { enabled, training } = accountStore().termsAuto()
    if (!enabled || !training || ptyManager.agentDialog(sessionId)?.kind !== 'terms') return
    void acceptTermsForPane(sessionId, 'auto', training).catch((err) => logger.warn(`[519] automatic accept failed for ${sessionId}: ${err}`))
  }, AUTO_SETTLE_MS)
}

let registered = false
export function registerTermsAccept(ipc: Pick<IpcMain, 'handle'>): void {
  if (registered) return
  registered = true
  const refused = { ok: false as const, reason: 'Only the app window can accept terms' }
  const noChoice = { ok: false as const, reason: 'Choose training on or off: nothing was sent.' }
  registerSenderCheckedToastActionPrefix(TERMS_ACCEPT_ACTION, async (action, _toastId, e) => {
    if (!fromAppWindow(e)) return refused
    const a = parseTermsAction(action)
    return a && !a.all && a.sessionId ? acceptTermsForPane(a.sessionId, 'button', a.training) : noChoice
  }, { completion: true })
  registerSenderCheckedToastActionPrefix(TERMS_ACCEPT_ALL_ACTION, async (action, _toastId, e) => {
    if (!fromAppWindow(e)) return refused
    const a = parseTermsAction(action)
    return a?.all ? acceptAllTerms(a.training) : noChoice
  }, { completion: true })
  ipc.handle(TERMS_AUTO_IPC.get, () => accountStore().termsAuto())
  ipc.handle(TERMS_AUTO_IPC.set, (e, input: { enabled?: unknown; training?: unknown } | null) => {
    const now = accountStore().termsAuto()
    if (!fromAppWindow(e)) return { ok: false, error: 'Only the app window changes this setting', settings: now }
    const { enabled, training } = input ?? {}
    if ((enabled === undefined && training === undefined) || (enabled !== undefined && typeof enabled !== 'boolean') || (training !== undefined && !isTermsTraining(training))) {
      return { ok: false, error: 'enabled: true or false; training: ON or OFF', settings: now }
    }
    const next = { enabled: typeof enabled === 'boolean' ? enabled : now.enabled, training: isTermsTraining(training) ? training : now.training }
    // No hidden default (card v3): the setting is never on without the founder's own choice.
    if (next.enabled && !next.training) return { ok: false, error: 'Choose training on or off first', settings: now }
    const settings = accountStore().setTermsAuto(next)
    if (settings.enabled !== now.enabled || settings.training !== now.training) consentEpoch++
    logger.info(`[519] accept new Claude terms automatically: ${settings.enabled ? 'ON' : 'off'}, training ${settings.training ?? 'not chosen'}`)
    // Turned on with panes already waiting: they are answered too (one at a time, the same safe sequence). A change of
    // choice while on applies from the next screen.
    if (settings.enabled && !now.enabled) for (const id of ptyManager.sessionsOnDialog('terms')) termsScreenOpened(id)
    return { ok: true, settings }
  })
}
