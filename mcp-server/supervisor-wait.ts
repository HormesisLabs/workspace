/** Transport renewal stays inside ONE provider tool invocation. No model/shell
 * polling and no terminal input. Cancellation ends the consumer, never retries
 * a prompt. App/network failure retries are bounded and return an honest gap. */
export async function supervisorWait(
  request: (signal: AbortSignal) => Promise<{ status: string; [key: string]: unknown }>,
  signal: AbortSignal,
  delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
) {
  let failures = 0
  for (let renewals = 0; renewals < 120; renewals++) {
    if (signal.aborted) return { status: 'cancelled', reason: 'Native tool call cancelled; backlog retained' }
    try {
      const result = await request(signal)
      failures = 0
      if (result.status !== 'waiting' || result.reason !== 'transport_renewal') return result
    } catch (error) {
      if (signal.aborted) return { status: 'cancelled', reason: 'Native tool call cancelled; backlog retained' }
      if (++failures >= 3 || /HTTP (?:4\d\d|501)/.test(String(error))) return { status: 'disconnected', reason: String(error), pendingRetained: true }
      await delay(250 * 2 ** (failures - 1))
    }
  }
  return { status: 'yielded', reason: 'Bounded transport wait ended; backlog retained. No idle CLI wake channel is available.' }
}
