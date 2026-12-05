/** RELEASE HOLD: independent acceptance and a provider adapter with native
 * human-priority/resume guarantees are required before enabling delivery.
 * This is intentionally not a user setting or an environment override.
 * Recording/status/evidence can coexist with existing PTY workflows. */
export const SUPERVISOR_TOOL_DELIVERY_ENABLED = false
export function supervisorDeliveryBlocked(action: unknown): boolean {
  return !SUPERVISOR_TOOL_DELIVERY_ENABLED && ['wait', 'acknowledgeAndWait', 'resume'].includes(String(action))
}
