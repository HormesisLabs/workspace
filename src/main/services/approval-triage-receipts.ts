import type { TriageDecision } from './approval-triage'

export type TriageReceipt = Omit<TriageDecision, 'outcome'> & { outcome: TriageDecision['outcome'] | 'not-blocked'; id: string; paneId: string; at: number }
const receipts: TriageReceipt[] = []
/** Bounded diagnostic cache; durable decisions also go through the existing logger. */
export function recordTriageReceipt(receipt: TriageReceipt): void {
  receipts.push(receipt)
  if (receipts.length > 256) receipts.splice(0, receipts.length - 256)
}
export function approvalTriageReceipts(paneId: string | null): TriageReceipt[] {
  return receipts.filter(r => !paneId || r.paneId === paneId).map(r => ({ ...r }))
}
