/**
 * Who counts as a lead (#107). Leadership on Home keys on recorded evidence
 * only; the static pieces live here so the MCP list, the spawn path, the
 * Archived tier and the Home model agree:
 *   - the pane carries a user-sourced lead identity: `openClaudePane({lead:true})`
 *     ('Lead'), `lead:'PROD Lead'`, or promoteLead; it survives a later regroup; or
 *   - the human filed it under the sidebar's Lead group (case-insensitive): a pane
 *     no agent created (no `spawnedByPaneId`) in that group.
 * Run coordinators and delegation senders are dynamic evidence and stay in
 * home-overview-model.
 *
 * 335 (founder, 5 Oct): a pane whose role is a Codex pair, a Codex …reviewer or an inspector is never a lead, whatever its
 * group and even if it was promoted once (its role before the promotion is kept in `promotedFrom`). It sits beside its lead.
 *
 * 674 (founder 20 Nov, "why does BirdBite show ~50 leads"; PM ruling): the Lead group ALONE no longer makes a lead. Of
 * BirdBite's 31 Lead-group panes, 20 were consultants, planners, second opinions, a card poster and pairs an agent
 * spawned there without `lead:true`; every surface counted and drew them as leads, and the tier never hid them. Such a
 * pane is a HELPER (`isLeadGroupHelper`): drawn beside its lead as a worker, and tiered like any agent. The creator is a
 * required key so every caller states it: a caller that cannot know passes `undefined`, which reads as the human's filing.
 */
export const LEAD_GROUP = 'Lead'
export const LEAD_ROLE = 'Lead'

export interface LeadIdentityLike {
  role: string
  source?: string
  name?: string
  /** 335: what promoteLead replaced (the identity role and the sidebar group), so a demote restores it. */
  promotedFrom?: { role?: string; group?: string | null }
}

/** What the rule reads. `spawnedBy`: the pane that created this one (`LeafNode.spawnedByPaneId`); null or undefined when the
 *  human did (or the caller cannot know: then the Lead group still counts, as before 674). */
export interface LeadCandidate {
  group?: string | null
  agentIdentity?: LeadIdentityLike | null
  spawnedBy: string | null | undefined
}

export const isLeadGroup = (group?: string | null): boolean => (group ?? '').trim().toLowerCase() === 'lead'

/** 335: a pair or an inspector beside a lead: "Codex pair", "Codex reviewer", "Codex cross-model reviewer", "Inspector".
 *  505: a Fable lead's Opus "Approvals helper" (`main/services/approval-helper.ts` HELPER_ROLE) sits beside it too.
 *  667 / 674 r2: a project's Secretary is filed under Lead and drawn beside its lead, never as one. */
export const SIDE_ROLE = /\bcodex[\s-]+pair\b|\bcodex\b.*\breviewer\b|\binspector\b|\bapprovals[\s-]+helper\b|\bsecretary\b/i

/** 674: a lead's role label: 'Lead', or the label `lead:'PROD Lead'` / promoteLead was given. */
export const LEAD_ROLE_WORD = /\blead\b/i

/** 211: restore's role half of "is a lead" (`TabStore.isRestoreLead`): the human's own role word, whatever the pane was
 *  before (724: a PROD Lead promoted from an Inspector is one). */
export const isRestoreLeadRole = (identity?: LeadIdentityLike | null): boolean =>
  identity?.source === 'user' && /\b(lead|pm|project manager|product manager)\b/i.test(identity.role)

/** 667: the identity role of a project's Secretary (`perma-agents/host.ts` roleLabel). A side role: it answers the
 *  founder and takes the lead's routine notices, so it is filed under Lead and drawn beside the lead, never as one. */
export const SECRETARY_ROLE = 'Secretary'
export const isSecretaryRole = (identity?: LeadIdentityLike | null): boolean =>
  !!identity && [identity.role, roleOfName(identity.name)].some((r) => /\bsecretary\b/i.test(r))

/** The role half of an identity name ("the agent — Codex pair" → "Codex pair"). */
const roleOfName = (name?: string): string => { const i = (name ?? '').indexOf(' — '); return i < 0 ? '' : name!.slice(i + 3) }

export const isSideRole = (identity?: LeadIdentityLike | null): boolean =>
  !!identity && [identity.role, identity.promotedFrom?.role ?? '', roleOfName(identity.name)].some((r) => SIDE_ROLE.test(r))

/** A user-sourced lead role (lead:true → 'Lead', lead:'PROD Lead', promoteLead). 674: any role with the word "lead", not
 *  only 'Lead' exactly: `lead:'PROD Lead'` used to lead only through its group. The automatic label never decides. */
export const isLeadIdentity = (identity?: LeadIdentityLike | null): boolean =>
  !!identity && identity.source === 'user' && LEAD_ROLE_WORD.test(identity.role) && !isSideRole(identity)

/** 674: filed under Lead by the human: in the Lead group and created by no agent. */
const humanFiled = (a: LeadCandidate): boolean => isLeadGroup(a.group) && !a.spawnedBy

/** Static lead membership of a pane, or null when neither key applies (or the pane is a side role, 335). */
export function leadMembership(a: LeadCandidate): 'lead-group' | 'lead-identity' | null {
  if (isSideRole(a.agentIdentity)) return null
  const identity = isLeadIdentity(a.agentIdentity)
  if (isLeadGroup(a.group) && (identity || humanFiled(a))) return 'lead-group'
  if (identity) return 'lead-identity'
  return null
}

/** 674: a pane in the Lead group that is no lead: a side role, or an agent's helper filed there without `lead:true`. Home
 *  draws it beside its lead as a worker; the one-time regroup (scripts/lead-regroup.ts) moves it out of the group. */
export const isLeadGroupHelper = (a: LeadCandidate): boolean => isLeadGroup(a.group) && leadMembership(a) === null

/** The rule for a tab-store pane row (`listActiveAgentPanes`, `listArchivedAgentPanes`, agents.list): its creator is the
 *  row's `spawnedByPaneId`, which those rows always carry when an agent made the pane. */
export const rowLeadMembership = (r: { group?: string | null; agentIdentity?: LeadIdentityLike | null; spawnedByPaneId?: string | null }): 'lead-group' | 'lead-identity' | null =>
  leadMembership({ group: r.group, agentIdentity: r.agentIdentity, spawnedBy: r.spawnedByPaneId })

/** 674: who ANSWERS for agents: question and notice routing, the spawn-chain owner, Needs-you fallbacks, the approvals
 *  proxy, restore priority. Unchanged by 674 on purpose: any pane filed under Lead still owns the workers it spawned (the
 *  founder's "the agent (2) — Fix track coordinator" spawned Nora and gets her stop note, `limit-stop-host.lead.640`).
 *  674 changed only who COUNTS and is DRAWN as a lead (Home, the sidebar, agents.list, Pulse) and who the tier protects.
 *  r2 (review): the approved regroup moves such a coordinator out of Lead; `leftLeadAt` (set by tab-store `setTabGroup` on
 *  that move) keeps it the owner of its workers, so the agent's stop note still reaches the agent (2). */
export function routingLeadMembership(a: { group?: string | null; agentIdentity?: LeadIdentityLike | null; leftLeadAt?: number | null }): 'lead-group' | 'lead-identity' | null {
  if (isSideRole(a.agentIdentity)) return null
  // 674 r2: a helper the regroup moved out of Lead (`LeafNode.leftLeadAt`) still coordinates the workers it spawned.
  if (isLeadGroup(a.group) || a.leftLeadAt) return 'lead-group'
  if (isLeadIdentity(a.agentIdentity)) return 'lead-identity'
  return null
}
