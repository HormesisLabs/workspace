import { expect, it, vi } from 'vitest'
import { WorkspaceHealthService, type HealthActionHost } from './service'
import type { HealthSnapshot } from './invariants'
const data = vi.hoisted(() => ({ findings: [] as any[] }))
vi.mock('./invariants', () => ({ evaluateInvariants: () => data.findings, enrichmentPlan: () => ({}), hostBar: () => undefined }))
it('460: a persistent red is one incident, not a five-minute interrupt loop', async () => {
  let now = 100000000
  const toast = vi.fn()
  data.findings = [{ id: 'host-load:disk', invariant: 'host-load', severity: 'red', since: now, title: 'Disk low', subject: {}, actions: [] }]
  const svc = new WorkspaceHealthService({ base: async () => ({ snapshot: { panes: [], now } as unknown as HealthSnapshot, errors: [] }), enrich: async () => [] }, {} as HealthActionHost, { publish() {}, toast }, () => now)
  await svc.evaluate()
  now += 3600000
  await svc.evaluate()
  expect(toast).toHaveBeenCalledTimes(1)
  data.findings = []
  await svc.evaluate()
  now += 3600000
  await svc.evaluate()
  data.findings = [{ id: 'host-load:disk', invariant: 'host-load', severity: 'red', since: now, title: 'Disk low', subject: {}, actions: [] }]
  await svc.evaluate()
  expect(toast).toHaveBeenCalledTimes(2)
})
