import { describe, expect, it, vi } from 'vitest'
import { EMPTY_HEALTH_REPORT, publicHealthReport, statusOf, type HealthFinding, type HealthReport } from '../../../shared/workspace-health'
import { NODE_MISSING_NOTICE, NODE_MISSING_TITLE } from '../../../shared/global-config-consent'
import { evaluateInvariants, type HealthSnapshot } from './invariants'
import { createHealthActions, type HealthActionDeps } from './actions'
import { WorkspaceHealthService, type HealthActionHost } from './service'

/**
 * 411: Health says that Node.js is missing, in the public build too, with a Check again that looks for it (and
 * repairs) instead of repainting a pane.
 */
const NOW = Date.UTC(2026, 9, 11, 3, 0, 0)
const quiet: HealthSnapshot = { now: NOW, bootAt: NOW - 60_000, panes: [], runs: [], interactions: [], terminals: null, notifications: null }

const asFindings = (snap: HealthSnapshot): HealthFinding[] =>
  evaluateInvariants(snap).map(({ aggregate: _a, ...d }) => ({ ...d, firstSeenAt: NOW, lastSeenAt: NOW }))
const report = (snap: HealthSnapshot): HealthReport => {
  const findings = asFindings(snap)
  return { ...EMPTY_HEALTH_REPORT, evaluatedAt: NOW, findings, status: statusOf(findings), counts: { red: findings.filter((f) => f.severity === 'red').length, amber: 0 } }
}

describe('411: the missing-Node finding', () => {
  it('no finding while the setup is not held back', () => {
    expect(asFindings(quiet)).toEqual([])
    expect(asFindings({ ...quiet, nodeMissingSince: null })).toEqual([])
  })

  it('one red finding with the agreed wording, since the install was held back', () => {
    const [f, ...rest] = asFindings({ ...quiet, nodeMissingSince: NOW - 5 * 60_000 })
    expect(rest).toEqual([])
    expect(f.id).toBe('handoff:node-missing:app')
    expect(f.severity).toBe('red')
    expect(f.title).toBe(NODE_MISSING_TITLE)
    expect(f.detail.startsWith(NODE_MISSING_NOTICE)).toBe(true)
    expect(f.detail).toMatch(/agents still run in their panes/)
    expect(f.since).toBe(NOW - 5 * 60_000)
    expect(f.actions).toEqual([{ id: 'reevaluate:node-runtime', kind: 'reevaluate', label: 'Check again', mutates: false, params: { what: 'node-runtime' } }])
  })

  it('a public build shows it too: same words, Check again kept, the pill red', () => {
    const pub = publicHealthReport(report({ ...quiet, nodeMissingSince: NOW }))
    expect(pub.status).toBe('red')
    expect(pub.counts).toEqual({ red: 1, amber: 0 })
    expect(pub.findings).toHaveLength(1)
    expect(pub.findings[0].title).toBe(NODE_MISSING_TITLE)
    expect(pub.findings[0].detail.startsWith(NODE_MISSING_NOTICE)).toBe(true)
    expect(pub.findings[0].actions.map((a) => [a.kind, a.label])).toEqual([['reevaluate', 'Check again']])
    expect(JSON.stringify(pub.findings)).not.toMatch(/\/Users\/|\/usr\/|\.claude|hook|MCP/)
  })
})

describe('411: Check again on that finding', () => {
  const deps = (recheckNode?: HealthActionDeps['recheckNode']) => ({ nudgeRepaint: vi.fn(), ...(recheckNode ? { recheckNode } : {}) }) as unknown as HealthActionDeps

  it('looks for Node (never repaints a pane) and says what it found', async () => {
    const d = deps(vi.fn(async () => ({ found: false, repaired: false })))
    const r = await createHealthActions(d).reevaluate('', 'node-runtime')
    expect(d.recheckNode).toHaveBeenCalledTimes(1)
    expect(d.nudgeRepaint).not.toHaveBeenCalled()
    expect(r).toMatchObject({ ok: true, applied: true, summary: 'Node.js was not found. Install it from nodejs.org, then Check again.' })
    const found = await createHealthActions(deps(async () => ({ found: true, repaired: true }))).reevaluate('', 'node-runtime')
    expect(found.summary).toMatch(/^Node\.js found; Workspace is connected to your agents again/)
    const half = await createHealthActions(deps(async () => ({ found: true, repaired: false }))).reevaluate('', 'node-runtime')
    expect(half.summary).toMatch(/not everything could be connected; see Settings/)
    // r2 (review fix 2): one CLI failed, so it is never "connected again", and the failure is named.
    const codexFailed = await createHealthActions(deps(async () => ({ found: true, repaired: false, problems: ['Codex: ~/.codex/config.toml is not valid TOML: x'] }))).reevaluate('', 'node-runtime')
    expect(codexFailed.summary).not.toMatch(/connected to your agents again/)
    expect(codexFailed.summary).toContain('Codex: ~/.codex/config.toml is not valid TOML')
  })

  it('a pane\'s Check again still repaints that pane', async () => {
    const d = deps(vi.fn(async () => ({ found: true, repaired: true })))
    await createHealthActions(d).reevaluate('s1')
    expect(d.nudgeRepaint).toHaveBeenCalledWith('s1')
    expect(d.recheckNode).not.toHaveBeenCalled()
  })

  it('the service routes the finding\'s action to the Node check, waits for it, then evaluates again', async () => {
    let since: number | null = NOW
    const snapshot = (): HealthSnapshot => ({ ...quiet, nodeMissingSince: since })
    const reevaluate = vi.fn(async (_sessionId: string, what?: string) => {
      if (what === 'node-runtime') since = null // the check found Node and repaired
      return { ok: true, applied: true, summary: 'checked' }
    })
    const service = new WorkspaceHealthService(
      { base: async () => ({ snapshot: snapshot(), errors: [] }), enrich: async () => [] },
      { reevaluate } as unknown as HealthActionHost,
      { publish: () => {}, toast: () => {} },
      () => NOW,
    )
    const before = await service.evaluate()
    expect(before.findings.map((f) => f.code)).toEqual(['node-missing'])
    const r = await service.act('handoff:node-missing:app', 'reevaluate', { via: 'ui' })
    expect(r.ok).toBe(true)
    expect(reevaluate).toHaveBeenCalledWith('', 'node-runtime')
    const after = await service.evaluate()
    expect(after.findings).toEqual([])
    service.stop()
  })
})
