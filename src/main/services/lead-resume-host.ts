/**
 * 211c: resume a Lead's conversation in its shell pane, on the human's click.
 *
 * A Lead tab whose pane is a bare shell (the founder typed `claude` there once, and a restart brought the shell back
 * with no record of which conversation it was) shows on Home as "Lead · no agent running". Its "Resume…" asks here
 * for the conversations of THIS project that ever carried the title the tab last showed, and lists them all: title,
 * last activity, first line. Nothing is picked for the human; a click on one resumes it in that pane only.
 *
 * The renderer's choice is never trusted as-is: `resume` re-derives the candidates and refuses an id that is not
 * one of them, a pane that is no longer a live shell, a shell that is running something, and a conversation another
 * pane already holds.
 */
import { isShellPromptTitle } from '../../shared/title-key'
import { leaves, type LeafNode } from '../../shared/splitTree'
import { accountStore } from './accounts/profiles'
import { findClaudeConversationsByTitle, shellAgentObservations, type TitledConversation } from './claude-discovery'
import { ptyManager } from './pty-manager'
import { tabStore } from './tab-store'

export interface ResumeCandidateView {
  sessionId: string
  title: string
  lastActivityAt: number
  firstLine: string | null
}

export type ResumeCandidatesResult =
  | { ok: true; shownTitle: string; candidates: ResumeCandidateView[] }
  | { ok: false; error: string }

export interface LeadResumeDeps {
  findPane: (paneId: string) => { tabId: string; leaf: LeafNode } | undefined
  tab: (tabId: string) => { id: string; cwd: string; title: string } | undefined
  find: typeof findClaudeConversationsByTitle
  /** Conversations some pane already holds (live or archived); never offered, since resuming one would run it twice. */
  heldConversations: (exceptPaneId: string) => Set<string>
  /** Does the pane's shell hold its terminal (nothing running in it)? null = could not tell. */
  shellIdle: (ptySessionId: string) => Promise<boolean | null>
  profileFor: (sessionId: string) => { id: string } | null
  resume: typeof tabStore.resumeConversationInShellPane
}

/** The title the tab showed while its agent ran: the pane's own title unless it is the shell's prompt, else the tab's. */
export function lastAgentTitle(leaf: Pick<LeafNode, 'title' | 'userTitle'>, tabTitle: string | undefined): string | null {
  for (const t of [leaf.title, tabTitle]) {
    const clean = t?.trim()
    if (clean && !isShellPromptTitle(clean)) return clean
  }
  return null
}

async function candidatesFor(deps: LeadResumeDeps, paneId: string): Promise<{ ok: true; tabId: string; leaf: LeafNode; shownTitle: string; found: TitledConversation[] } | { ok: false; error: string }> {
  const found = deps.findPane(paneId)
  const tab = found ? deps.tab(found.tabId) : undefined
  if (!found || !tab) return { ok: false, error: 'pane not found' }
  const { leaf } = found
  if ((leaf.paneKind ?? 'shell') !== 'shell' || leaf.archived || leaf.signInFor) return { ok: false, error: 'the pane is not a shell' }
  const shownTitle = lastAgentTitle(leaf, tab.title)
  if (!shownTitle) return { ok: false, error: 'this pane never showed an agent title to search by' }
  const conversations = await deps.find({ cwd: leaf.cwd ?? tab.cwd, shownTitle, exclude: deps.heldConversations(paneId) })
  return { ok: true, tabId: found.tabId, leaf, shownTitle, found: conversations }
}

export async function resumeCandidates(paneId: string, deps: LeadResumeDeps = liveDeps): Promise<ResumeCandidatesResult> {
  const r = await candidatesFor(deps, paneId)
  if (!r.ok) return r
  return { ok: true, shownTitle: r.shownTitle, candidates: r.found.map(({ sessionId, title, lastActivityAt, firstLine }) => ({ sessionId, title, lastActivityAt, firstLine })) }
}

export async function resumeInPane(paneId: string, sessionId: string, deps: LeadResumeDeps = liveDeps): Promise<{ ok: true; sessionId: string } | { ok: false; error: string }> {
  const r = await candidatesFor(deps, paneId)
  if (!r.ok) return r
  const pick = r.found.find((c) => c.sessionId === sessionId)
  if (!pick) return { ok: false, error: 'that conversation is not one of this pane\'s candidates' }
  const idle = await deps.shellIdle(r.leaf.sessionId)
  if (idle !== true) return { ok: false, error: idle === false ? 'something is running in that terminal; finish it first' : 'could not tell whether the terminal is free' }
  const profile = deps.profileFor(pick.sessionId)
  if (!profile) return { ok: false, error: 'no account holds that conversation' }
  return deps.resume(r.tabId, paneId, { sessionId: pick.sessionId, title: pick.title, accountProfileId: profile.id })
}

const liveDeps: LeadResumeDeps = {
  findPane: (paneId) => tabStore.findPaneById(paneId) ?? undefined,
  tab: (tabId) => tabStore.get(tabId),
  find: findClaudeConversationsByTitle,
  heldConversations: (exceptPaneId) => {
    const held = new Set<string>()
    for (const tab of tabStore.list()) for (const l of leaves(tab.tree)) if (l.id !== exceptPaneId && l.claudeSessionId) held.add(l.claudeSessionId)
    return held
  },
  shellIdle: async (ptySessionId) => {
    const pid = ptyManager.getPid(ptySessionId)
    if (!pid) return null
    const seen = await shellAgentObservations([pid])
    const o = seen?.get(pid)
    return o ? o.shellForeground === true && !o.foreground : null
  },
  profileFor: (sessionId) => accountStore().profileForClaudeSession(sessionId),
  resume: (tabId, paneId, conversation) => tabStore.resumeConversationInShellPane(tabId, paneId, conversation),
}
