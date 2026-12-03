import { homedir } from 'os'
import { DEFAULT_CLAUDE_ACCOUNT_ID } from '../../../shared/accounts'
import { FEATURES } from '../../../shared/feature-flags'
import { getLogger } from '../logger'
import { isKeystrokeSubmit, isLoginCommand, loginHoldFor, loginNotice, LOGIN_ADD_ACTION, LOGIN_NOTICE_WINDOW_MS, type InterceptPane, type SubmitEvidence } from './login-intercept'

/**
 * Live side of login isolation s2, reshaped by the 170 hotfix: the pty-manager
 * guard runs synchronously in the human keystroke funnel; a held `/login` is a
 * NOTICE in the pane (toast + one terminal line), never a judge card, and only
 * when the line was typed (keystroke evidence). A second `/login` within 60 s
 * goes through. The notice is a digest item unless the account's wall is near.
 */

const logger = getLogger('accounts')

export interface LoginInterceptDeps {
  panes(): InterceptPane[]
  profileLabel(profileId: string): string
  /** The account's wall (capacity model) is under 2 h: the notice interrupts instead of joining the digest. */
  wallSoon(profileId: string): boolean
  /** Toast: `urgent` = now (red health item); otherwise digest (amber health item). `actions`: the "Add account" button (Part 3). */
  notify(title: string, detail: string, urgent: boolean, actions?: Array<{ label: string; action: string; accent?: boolean }>): void
  /** One line printed in the pane's terminal (not typed into the PTY). */
  printInPane(sessionId: string, line: string): void
  now(): number
}

export class LoginIntercept {
  /** paneId → when it was noticed; a second /login inside the window passes. */
  private noticed = new Map<string, number>()
  constructor(private readonly d: LoginInterceptDeps) {}

  /** The pty-manager guard: synchronous; true = the Enter is swallowed and the line cleared. */
  guard(sessionId: string, line: string, evidence: SubmitEvidence = { keystrokes: KEYSTROKE_FALLBACK, bareEnter: true }): boolean {
    if (!isLoginCommand(line)) return false
    const h = loginHoldFor(sessionId, this.d.panes())
    if (!h) return false
    if (!isKeystrokeSubmit(evidence)) {
      // Not typed by a human here (a replay, a paste, a restored composer): nothing to hold and nobody to notify.
      logger.info(`login guard: /login in ${h.pane.paneId} without keystroke evidence (${evidence.keystrokes} chunks, bare enter ${evidence.bareEnter}); passed through, no notice`)
      return false
    }
    const now = this.d.now()
    const at = this.noticed.get(h.pane.paneId)
    if (at !== undefined && now - at <= LOGIN_NOTICE_WINDOW_MS) { this.noticed.delete(h.pane.paneId); logger.info(`login guard: second /login in ${h.pane.paneId} within the window; passed through`); return false }
    this.noticed.set(h.pane.paneId, now)
    const n = loginNotice({ ...h, profileLabel: this.d.profileLabel(h.pane.accountProfileId) })
    this.d.printInPane(h.pane.sessionId, n.line)
    this.d.notify(n.title, n.detail, this.d.wallSoon(h.pane.accountProfileId), n.actions)
    return true
  }
}

/** Callers without evidence (tests, older call sites) are treated as typed. */
const KEYSTROKE_FALLBACK = 99

let installed: LoginIntercept | null = null

export async function installLoginIntercept(): Promise<void> {
  if (installed) return
  // Founder builds only (302 AUDIT F5): Accounts itself is public since 302 (FEATURES.accounts), but this guard that
  // swallows a typed /login stays behind FEATURES.founderTools. In the public build /login is the CLI's own, and
  // the login-events card (ungated) still asks which account the agents should use.
  if (!FEATURES.founderTools) return
  const [{ ptyManager }, { tabStore }, { accountStore }, { capacityForProfile }, { pushToast }] = await Promise.all([
    import('../pty-manager'), import('../tab-store'), import('./profiles'), import('./capacity-host'), import('../toast'),
  ])
  installed = new LoginIntercept({
    panes: () => tabStore.listActiveAgentPanes().filter((p): p is typeof p & { kind: 'claude' | 'codex' } => p.kind !== 'antigravity').map((p) => ({ paneId: p.paneId, sessionId: p.sessionId, title: p.title || p.displayName || p.tabTitle, kind: p.kind, accountProfileId: p.accountProfileId ?? DEFAULT_CLAUDE_ACCOUNT_ID, cwd: p.cwd, domainId: p.domainId })),
    profileLabel: (id) => accountStore().get(id)?.label ?? id,
    wallSoon: (id) => { const w = capacityForProfile(id)?.wallAt ?? null; return w !== null && w - Date.now() < 2 * 3600_000 },
    notify: (title, detail, urgent, actions) => pushToast({ severity: urgent ? 'error' : 'info', title, detail, ttlMs: 0, attentionClass: 'health', actions }),
    printInPane: (sessionId, line) => ptyManager.printNotice(sessionId, line),
    now: () => Date.now(),
  })
  ptyManager.setHumanSubmitGuard((sid, line, evidence) => installed!.guard(sid, line, evidence))
  // Part 3: the toast's "Add account" — a fresh folder, sign-in pane in the pane's project; nothing existing is touched.
  const { registerToastActionPrefix } = await import('../toast-actions')
  const { accountsHost } = await import('./accounts-ipc')
  registerToastActionPrefix(LOGIN_ADD_ACTION, async (action) => {
    const paneId = action.slice(LOGIN_ADD_ACTION.length)
    const pane = tabStore.listActiveAgentPanes().find((p) => p.paneId === paneId)
    const r = await accountsHost.addAccount({ cwd: pane?.cwd ?? homedir(), domainId: pane?.domainId ?? null })
    if (!r.ok) { const { pushToast: toast } = await import('../toast'); toast({ severity: 'warn', title: 'Could not add an account', detail: r.error, ttlMs: 12_000 }) }
  })
  logger.info('login intercept installed (in-pane notice; keystroke evidence required)')
}
