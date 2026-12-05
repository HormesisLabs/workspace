import { expect, it } from 'vitest'
import { handoffs, type HealthSnapshot } from './workspace-health/invariants'

const base: HealthSnapshot = { now: 1800000000000, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null }
it('reports durable obligations outside the history tail and names the SQL path for old pending work', () => {
  const findings = handoffs({ ...base, interactionStore: { live: 130000, pending: 1, cap: 5000, unresolvedNotices: 1234, oldestPendingAt: base.now - 7200000, path: 'workspace.db/interactions' } })
  expect(findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'interactions-expired-at-restart', title: expect.stringContaining('1234') }),
    expect.objectContaining({ code: 'interaction-store-full', evidence: expect.arrayContaining(['workspace.db/interactions']) }),
  ]))
  expect(findings.map(f => f.detail).join(' ')).not.toContain('sender was told')
})

it('explains retained uncertain replies separately without storage jargon', () => {
  const findings = handoffs({ ...base, interactionStore: { live: 5, pending: 0, cap: 5000, unresolvedNotices: 3, uncertainNotices: 2, path: 'workspace.db/interactions' } })
  expect(findings).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'interaction-reply-uncertain', title: expect.stringContaining('2'), detail: expect.stringContaining('Check the conversation') }),
    expect.objectContaining({ code: 'interactions-expired-at-restart', title: expect.stringContaining('1') }),
  ]))
  expect(findings.map(f => f.detail).join(' ')).not.toMatch(/SQLite|interaction-notices|receipt|obligation/)
})
