/**
 * 511 (S2+S3 review r1): accounts Claude stopped at their usage limit — a StopFailure of the limit class
 * (`autoswitch.ts isAccountLimitError`) — recorded whatever automatic moves are set to. The spread placer and its
 * rebalance block such an account, across its identity group, until a quota reading taken AFTER the stop says
 * otherwise: an older reading lags and is no proof the account can take work (`placement-host.ts inputs`).
 * Only such a reading retires a record (review r2): time passing is not a reading, so there is no age cap.
 * In memory, like auto-switch's own record: after a restart the next readings judge the account.
 */

const stops = new Map<string, number>() // profile id → when the limit stopped a turn on it

export function noteLimitStop(profileId: string, at: number): void {
  if ((stops.get(profileId) ?? -Infinity) < at) stops.set(profileId, at)
}

/** The live records (profile id → at). */
export function limitStops(): ReadonlyMap<string, number> {
  return stops
}

/** A reading after the stop superseded it (only that record: a newer stop stays). */
export function clearLimitStop(profileId: string, at: number): void {
  if (stops.get(profileId) === at) stops.delete(profileId)
}

/** Test hook. */
export function __resetLimitStops(): void { stops.clear() }
