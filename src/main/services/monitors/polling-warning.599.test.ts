import { expect, it } from 'vitest'
import { claimPollingWarning, pollingWarning } from './polling-warning'
const now = 4_000_000
const agent = { paneId: 'p', name: 'Poller', contextPerTurn: 400_000, tokensPerHour: 1_000_000 }
const evidence = { active: true, evidence: [], polling: { intervalSeconds: 60, observedAt: now - 1000, loop: false } }
it('warns above 300k on intervals under 20 minutes, with input-volume estimate', () => {
  expect(pollingWarning(agent, evidence, now)).toContain('24,000,000 tokens/h; move the check to a monitor')
  expect(pollingWarning({ ...agent, contextPerTurn: 300000 }, evidence, now)).toBeNull()
  expect(pollingWarning(agent, { ...evidence, polling: { ...evidence.polling, intervalSeconds: 1200 } }, now)).toBeNull()
  expect(pollingWarning(agent, { ...evidence, unreadable: true }, now)).toBeNull()
  expect(pollingWarning(agent, evidence, now + 3600000)).toBeNull()
})
it('reports loops with unknown cadence using measured rate and never invents one', () => {
  const loop = { ...evidence, polling: { ...evidence.polling, intervalSeconds: null, loop: true } }
  expect(pollingWarning(agent, loop, now)).toContain('1,000,000 tokens/h')
  expect(pollingWarning({ ...agent, tokensPerHour: null }, loop, now)).toBeNull()
})
it('throttles per pane for a rolling hour, across reload and clock rollback', () => {
  const saved = claimPollingWarning({}, 'p', now)!
  const reloaded = JSON.parse(JSON.stringify(saved))
  expect(claimPollingWarning(reloaded, 'p', now + 3599999)).toBeNull()
  expect(claimPollingWarning(reloaded, 'p', now - 100)).toBeNull()
  expect(claimPollingWarning(reloaded, 'other', now)).not.toBeNull()
  expect(claimPollingWarning(reloaded, 'p', now + 3600000)).toEqual({ p: now + 3600000 })
})
