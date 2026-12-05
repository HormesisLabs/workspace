export interface BroadcastLead {
  paneId: string
  name: string
  project: string
}
export interface BroadcastReceipt extends BroadcastLead {
  status: 'parked' | 'delivered' | 'failed' | 'uncertain'
  reason: string
  updatedAt: number
}
export interface FounderBroadcast {
  id: string
  text: string
  createdAt: number
  receipts: BroadcastReceipt[]
}
export interface BroadcastSnapshot { leads: BroadcastLead[]; messages: FounderBroadcast[] }
export type BroadcastResult = { ok: true; snapshot: BroadcastSnapshot } | { ok: false; error: string; retrySame?: boolean }
export interface BroadcastSend { id: string; text: string; paneIds: string[] }
export const FOUNDER_BROADCAST_IPC = { list: 'founder-broadcast:list', send: 'founder-broadcast:send', retry: 'founder-broadcast:retry' } as const
