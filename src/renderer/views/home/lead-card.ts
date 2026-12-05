/** 335 r5/r6: the ONE rule for "is this card lead-sized". The renderer (`contentBox`, the map's variants) and 331's slot cells
 *  (`group-slots cardHeightOf`) both read it, so a pair drawn in Leads is placed at the agent height it is painted at (R5-F2: a
 *  slotted pair sat 8 px low when the slot used the lead height). A leaf module: it imports types and one pure shared rule.
 *  667b (founder's pick on card 84b83e9e, "Same height as the lead"; he asked "why different size ?" of a short idle card
 *  beside the lead): the project's Secretary takes the lead's box, idle, working or asleep. It is the SIZE only: it is still
 *  no lead (`shared/lead-membership.ts`), and every other pair beside a lead keeps the agent's box. */
import { isSecretaryRole } from '../../../shared/lead-membership'
import type { HomeMapNode } from '../home-map-model'

export const isLeadCard = (n: HomeMapNode): boolean => !!((n.leadership && !n.pairedWith) || n.lead?.roles.some(r => r.kind === 'lead-group' || r.kind === 'coordinator') || (n.kind === 'agent' && isSecretaryRole(n.agent?.agentIdentity)))
