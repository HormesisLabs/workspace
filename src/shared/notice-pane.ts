/**
 * K1 (357): the ONE answer to "which agent pane is this notice about", for every surface that shows it (Home's Needs-you
 * row and its Open, the notification card and its click, the provider mark, whether looking at a tab settles it).
 *
 * An agent's own notice names its pane in `agentNotice.paneId`. A notice Workspace raises ABOUT an agent carries no
 * `agentNotice` and names the pane only in `source` (where its click lands): "<agent> moved to <account> and is waiting"
 * and the account sign-in notice (`login-stop-host.ts`). Home used to read the first alone, so those rows had no agent
 * and offered only Dismiss (founder.356 hand check (k)).
 *
 * The agent notice comes first: a Look-at item's `source.paneId` is its component pane, not the agent asking (222).
 */
export function noticePaneId(n: { agentNotice?: { paneId?: string | null } | null; source?: { paneId?: string | null } | null }): string | undefined {
  return n.agentNotice?.paneId || n.source?.paneId || undefined
}

/** A notice Workspace raises about an agent (no agent notice; its pane only in `source`): its words name the agent. */
export function isNoticeAboutPane(n: { agentNotice?: unknown; source?: { paneId?: string | null } | null }): boolean {
  return !n.agentNotice && !!n.source?.paneId
}
