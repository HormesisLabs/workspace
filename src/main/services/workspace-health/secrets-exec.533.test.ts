import { expect, it } from 'vitest'
import { secretExecHealth, type HealthSnapshot } from './invariants'
import { EMPTY_HEALTH_REPORT, publicHealthReport, type HealthFinding } from '../../../shared/workspace-health'

it('533 both public and founder Health retain running and uncertain secret-command evidence', () => {
  const snap: HealthSnapshot = { now: 100, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null,
    secretExecRuns: [
      { runId: 'running-533', projectId: 'p', paneId: 'pane', state: 'running', pid: 123, supervisorPid: 122, startedAt: 10 },
      { runId: 'unknown-533', projectId: 'p', paneId: 'pane', state: 'unknown-after-restart', pid: 125, supervisorPid: 124, startedAt: 20, action: 'Watchdog cleanup requested; exit unconfirmed' },
    ],
  }
  const findings: HealthFinding[] = secretExecHealth(snap).map((f, i) => ({ ...f, id: String(i), firstSeenAt: 100, lastSeenAt: 100 }))
  expect(findings[0].evidence).toContain('pid 123')
  expect(findings[1].detail).toContain('exit unconfirmed')
  const publicView = publicHealthReport({ ...EMPTY_HEALTH_REPORT, findings })
  expect(publicView.findings).toHaveLength(2)
  expect(publicView.counts).toEqual({ amber: 1, red: 1 })
  expect(publicView.findings[1].detail).toContain('before running it again')
})
