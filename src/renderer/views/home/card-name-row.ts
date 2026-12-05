import { ROLE_SEPARATOR, splitCardTitle } from './CardName'
import { nameWidthPx, NAME_ROW_CHROME, RUN_GLYPH_SLOT } from './card-width'
import { CARD_TYPE_PX } from './card-layout'
import { fitRow, nameMinPx, textPx, type RowItem } from './card-row-fit'

/** A role is metadata, never the task after its colon or the default allocator label. */
export function cardRole(title: string, lead: boolean): string | null {
  if (lead) return null
  const role = splitCardTitle(title).role?.slice(ROLE_SEPARATOR.length).split(':')[0].trim().replace(/^(Codex|Claude)\s+/i, '')
  return !role || /^(agent|lead)$/i.test(role) ? null : role
}

/** 471 A: a label never widens the card and drops whole before the name loses its minimum. */
export function nameRowFit(title: string, room: number, k: number, role: string | null, paired: boolean, providerWidth: number, markWidth = 0) {
  const name = splitCardTitle(title).name, px = CARD_TYPE_PX.name * k
  const items: RowItem[] = [{ id: 'name', w: textPx(name, px, true), min: nameMinPx(name, px), keep: true }]
  // 667b: a role mark before the name (the Secretary's bell) is part of the row and never drops.
  if (markWidth) items.unshift({ id: 'mark', w: markWidth, keep: true })
  if (role) items.push({ id: 'role', w: textPx(role.toUpperCase(), CARD_TYPE_PX.label * k, 650) + role.length * CARD_TYPE_PX.label * k * .08 + 12, rank: 0 })
  items.push({ id: 'relation', w: 12, keep: true })
  if (paired) items.push({ id: 'paired', w: 12, keep: true })
  items.push({ id: 'run', w: 12, keep: true })
  if (providerWidth) items.push({ id: 'provider', w: providerWidth, keep: true })
  return fitRow(room, items, 4)
}

/** 473 D: R-NAME wins over the decorative crown. Use the same deterministic name advance and
 * fixed chrome reserve as cardWidth; activity/provider/state cannot change this decision. */
export function leadCrownFits(title: string, width: number, k: number): boolean {
  return nameWidthPx(splitCardTitle(title).name, CARD_TYPE_PX.name * k) + NAME_ROW_CHROME + RUN_GLYPH_SLOT + 15 <= width
}
