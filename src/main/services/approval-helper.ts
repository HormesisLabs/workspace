export interface HelperPane { paneId: string; sessionId: string; name: string; projectId: string | null; kind?: string; model?: string; lead?: boolean; helperFor?: string; available?: boolean }
export const isFable = (model?: string): boolean => /^(?:claude-)?fable(?:-|$)/i.test(model ?? '')
export const isOpus = (model?: string): boolean => /^(?:claude-)?opus(?:-|$)/i.test(model ?? '')
export const isSonnet = (model?: string): boolean => /^(?:claude-)?sonnet(?:-|$)/i.test(model ?? '')
/** T-65DHC7: a helper runs on Sonnet (the default) or Opus (Settings → Approvals helper); a pane on any other model
 *  (Fable, Haiku, none recorded) is not a usable helper. */
export const isHelperModel = (model?: string): boolean => isSonnet(model) || isOpus(model)
/** 505 widened (founder, 26 Oct 19:55): a Fable or Codex pane never settles routine asks itself. Opus, Sonnet and a
 *  Claude pane with no recorded model keep today's route. */
export const isExpensive = (p: { kind?: string; model?: string }): boolean => p.kind === 'codex' || (p.kind !== 'shell' && isFable(p.model))
/** Identity role of the helper pane. `shared/lead-membership` SIDE_ROLE matches it: never a lead, drawn after its lead. */
export const HELPER_ROLE = 'Approvals helper'
/** `LeafNode.approvalHelperFor` of the project's own helper (Workspace spawned it, group Ops); otherwise the lead's pane id. */
export const PROJECT_HELPER = '*'
export const HELPER_GROUP = 'Ops'
/** Why an expensive owner keeps a routine item: no helper in its project, its own helpers are ambiguous (several, or one
 *  not on Sonnet or Opus), or every helper is not up right now (restoring, queued for the budget). Only `none` spawns one. */
export type HelperMiss = 'none' | 'ambiguous' | 'unavailable'
const byId = (a: HelperPane, b: HelperPane) => (a.paneId < b.paneId ? -1 : a.paneId > b.paneId ? 1 : 0)
/**
 * The coordinator of a routine item addressed to `owner`: its own attached helper, else the project's helper, else any
 * other helper in the project (all on Sonnet or Opus, all with the same authority). Routing changes the coordinator, never the
 * permission policy. A helper is never re-routed (no loop), and ambiguity in the owner's own helpers stays loud.
 */
export function routineCoordinator(owner: HelperPane, panes: HelperPane[], missing: (owner: HelperPane, why: HelperMiss) => void, opts: { leadsOnly?: boolean } = {}): HelperPane {
  if (owner.helperFor || !isExpensive(owner) || (opts.leadsOnly && !owner.lead)) return owner
  const helpers = panes.filter(p => p.helperFor && p.paneId !== owner.paneId && p.projectId === owner.projectId)
  const own = helpers.filter(p => p.helperFor === owner.paneId)
  if (own.length > 1 || (own.length === 1 && !isHelperModel(own[0].model))) { missing(owner, 'ambiguous'); return owner }
  const usable = (p: HelperPane) => isHelperModel(p.model) && p.available !== false && !!p.sessionId
  const pick = [own, helpers.filter(p => p.helperFor === PROJECT_HELPER), helpers.filter(p => p.helperFor !== PROJECT_HELPER && p.helperFor !== owner.paneId)]
    .map(group => group.filter(usable).sort(byId)[0]).find(Boolean)
  if (pick) return pick
  missing(owner, helpers.some(p => isHelperModel(p.model)) ? 'unavailable' : 'none')
  return owner
}
/** Serialize attachment per key (a lead pane, or `project:<id>`); the persisted lookup also handles restart/re-promotion. */
export class HelperAttachments {
  private pending = new Map<string, Promise<void>>()
  constructor(private ensure: (key: string) => Promise<void>) {}
  attach(key: string): Promise<void> {
    const hit = this.pending.get(key)
    if (hit) return hit
    const work = Promise.resolve().then(() => this.ensure(key)).finally(() => this.pending.delete(key))
    this.pending.set(key, work)
    return work
  }
}
