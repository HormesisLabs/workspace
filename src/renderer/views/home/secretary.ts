import { isSecretaryRole, SECRETARY_ROLE, type LeadIdentityLike } from '../../../shared/lead-membership'

/** 667b (founder on card 2ac89e38, 20 Nov: "It should be very noticeable somehow"): what Home needs to know about a
 *  project's Secretary. It stays a side role beside the lead (667, `lead-placement.ts`); this only says who it is, so its
 *  card can wear its mark. 683 (founder: "there's no point to have it"): the header's "Ask the Secretary" is gone; the
 *  card is always on the map instead (`fold-rule.ts`). */
export const SECRETARY_LABEL = SECRETARY_ROLE
/** The mark's box in the card's name row, px at the card's own scale (a 12 px glyph in an 18 px tile, `secretary.css`). */
export const SECRETARY_MARK_W = 18

type AgentLike = { paneId?: string; projectId?: string | null; projectName?: string | null; group?: string | null; asleep?: boolean; agentIdentity?: LeadIdentityLike | null }

export const isSecretary = (a?: AgentLike | null): boolean => !!a && isSecretaryRole(a.agentIdentity)

/** The card's "Secretary" tag: only when its name does not already say it (§32: a duplicate is not a fact). */
export const secretaryTag = (name: string): string | null => (/\bsecretary\b/i.test(name) ? null : SECRETARY_LABEL)
