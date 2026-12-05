/**
 * N3 (359, founder 5 Dec: "why am I not seeing the marketing agent, or which is it?"): a lead's title stays on its role,
 * not on its last task.
 *
 * A tab's `title` has three owners (`TabRow.userRenamed`, `tab-store.ts`): the human (`renameTabByUser`, permanent) beats
 * an agent (`renameTabByAgent` via workspace.layout.renameTab, soft: it yields once the terminal title moves on) beats the
 * terminal (the OSC title Claude Code paints: "✳ <what the conversation is about>", a spinner in front while it works).
 * The role an agent was given (`openClaudePane({ lead: 'Marketing Lead' })`, promoteLead, the human's "Make lead") lives
 * in `LeafNode.agentIdentity` and owns no title: it only stands in until the agent's first terminal title
 * (`retitlePromotedTab`). So the agent — Marketing Lead read "✳ Hormesis Marketing format study" in Recent and in the tab
 * strip, while the project tree (`sidebar-label.ts`) and the Home dock (`paneDisplayName`) already read her identity.
 *
 * The rule here: a tab whose only agent pane is a lead with a recorded role is NAMED by that identity ("the agent — Marketing
 * Lead"), and whatever the tab's title says (terminal or agent words) is its last task, shown as secondary text. A name a
 * human set (a pane's `userTitle`, or the tab renamed by the human) always wins, and then nothing here applies.
 * `workspace.agents.role` claims (the lanes roster) name a job, not a pane's identity, and no title reads them.
 */
import { leaves, type LeafNode, type SplitNode } from './splitTree'
import { isLeadIdentity, isRestoreLeadRole, isSideRole } from './lead-membership'
import { isShellPromptTitle, stableTitleKey } from './title-key'

export interface LeadTitleTab {
  title?: string | null
  userRenamed?: boolean
  tree: SplitNode
}

/** What a lead's tab shows: its name (person — role) and, when the tab's title says something else, its last task. */
export interface LeadTitle {
  label: string
  task?: string
}

const isAgentPane = (l: LeafNode) => l.paneKind === 'claude' || l.paneKind === 'codex' || l.paneKind === 'antigravity'

/** A role the human (or a lead on their behalf) recorded for this pane, and one that leads: `lead:` / promoteLead. */
export const hasLeadRole = (identity: LeafNode['agentIdentity']): boolean =>
  !!identity && identity.source === 'user' && !isSideRole(identity) && (isLeadIdentity(identity) || isRestoreLeadRole(identity))

/** The role title of a lead's tab, or null when the tab is not a role lead's or a human named it.
 *  The same pane decides as for the tab's own title (`syncTabTitleFromPanes`, `tab-store.ts`): the tab's ONE agent pane,
 *  wherever it sits in the split. A tab with several agents wears their composite title, which names more than one, so
 *  no single lead's role may take it over (N3 r1, VERDICT-N3-R1). */
export function leadRoleTitle(tab: LeadTitleTab): LeadTitle | null {
  if (tab.userRenamed) return null
  const all = leaves(tab.tree)
  if (all.some(l => l.userTitle?.trim())) return null
  const agents = all.filter(isAgentPane)
  if (agents.length !== 1) return null
  const [lead] = agents
  if (!hasLeadRole(lead.agentIdentity)) return null
  const label = lead.agentIdentity!.name.trim()
  if (!label) return null
  const task = lastTask(tab.title)
  return task && stableTitleKey(task) !== stableTitleKey(label) ? { label, task } : { label }
}

/** The words a title holds, without the spinner or ✳ in front; nothing for an empty title or a shell prompt. */
function lastTask(title: string | null | undefined): string | undefined {
  const words = title?.replace(/^[^\p{L}\p{N}]+/u, '').trim()
  return words && !isShellPromptTitle(words) ? words : undefined
}

/** The name a tab is shown by wherever its raw title used to be: the lead's role title, else the title itself. */
export const shownTabTitle = (tab: LeadTitleTab): string => leadRoleTitle(tab)?.label ?? tab.title ?? ''

/** The hover line for a lead's last task. */
export const lastTaskHover = (task: string): string => `Last task: ${task}`
