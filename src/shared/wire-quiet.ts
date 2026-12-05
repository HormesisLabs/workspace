/** 580 (founder, 5 Nov): a connection on the Home map with no traffic for this long leaves the map, unless its state keeps it
 *  (`renderer/views/home/wire-decay.ts`). Shared because main reads the ledger to this depth for Home (`InteractionStore.recent`). */
export const WIRE_QUIET_MS = 60 * 60_000
