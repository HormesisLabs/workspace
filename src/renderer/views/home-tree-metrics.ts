/** The tree arrangement's metrics that the canvas shares (home-containers hugs to them, settle compacts to them,
 *  the void metric measures with them): a leaf module, so neither the engine nor the settle imports the other. */
/**
 * §11.3c, and the ONE thing patch 1 does not change — deliberately, with the measurement.
 *
 * This is the room the tree reserves for a lead, and it is the WORKER card's Mid world slot (160×65 px ÷ the 0.45 pack
 * zoom = 356×145), not the lead's. The lead class needs `worldSlot(cardClass('lead','idle'), STOP_MID)` = 463×187. So
 * the model's rule 3 — "containers adapt to their cards" — says this constant should be 463×187.
 *
 * I changed it, measured it on the founder's captured fleet, and changed it back. Reserving Mid room inside the SAVED
 * (Near) layout buys the Mid card with Near emptiness, because at Near the lead card is still drawn 258 world wide and
 * the other 205 is void:
 *   - the arranged fleet grows from 1408 to 2598 world tall (`home-arrange-tree`),
 *   - BirdBite's project void goes from 22 % to 31 %, over the founder's 25 % "tight by default" limit
 *     (`compaction-real-layout`),
 *   - three agents on the captured drag fixture end up overlapping siblings (`home-captured-138`).
 * "Tight by default" and "a lead card is big at Mid" are both the founder's rules, and at Near they are in direct
 * conflict: the room one needs is the void the other forbids. That trade is his call, not mine, so the constant stays
 * and the question is in INBOX with these numbers. Meanwhile Q2 covers the case — a group with no room for its lead
 * cards compresses them on the NAMED ladder (card → chip → micro), never to a scaled-down card, which is the half of
 * the founder's complaint this patch does close.
 */
export const LEAD_SLOT = { width: 356, height: 140 } as const
export const TREE_GAPS = { rootGap: 24, padding: 12, groupGap: 12, cardGap: 8, bandGap: 12, cardPad: 8 } as const
