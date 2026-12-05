import { describe, expect, it } from 'vitest'
import { parseMonitorManifest } from '../../../shared/monitors'
import { emptyScheduleState, scanScheduleLines, scheduleEvidence } from '../pane-archive-signals'

const raw = { script: 'check.sh', schedule: { every: '5m' }, onFailure: { ownerPaneId: 'owner', runbook: 'Inspect service logs; report to owner.' } }
describe('599 approved responder contract', () => {
  it('retains the approved action and defaults to Sonnet', () => {
    const r = parseMonitorManifest(raw, 'check', () => null)
    expect(r).toMatchObject({ ok: true, manifest: { onFailure: { ...raw.onFailure, model: 'claude-sonnet-5-5' } } })
  })
  it('retains an explicit model override', () => {
    expect(parseMonitorManifest({ ...raw, onFailure: { ...raw.onFailure, model: 'haiku' } }, 'check', () => null)).toMatchObject({ ok: true, manifest: { onFailure: { model: 'haiku' } } })
  })
  it('rejects a shell fragment as model and missing owner/runbook', () => {
    for (const onFailure of [{ ...raw.onFailure, model: 'sonnet; touch /tmp/no' }, { runbook: 'fix' }, { ownerPaneId: 'owner' }]) {
      expect(parseMonitorManifest({ ...raw, onFailure }, 'check', () => null).ok).toBe(false)
    }
  })
  it('exposes structured short wakeup evidence without parsing display text', () => {
    const state = emptyScheduleState()
    scanScheduleLines(state, [JSON.stringify({ type: 'assistant', timestamp: new Date(100000).toISOString(), message: { content: [{ type: 'tool_use', id: 'w', name: 'ScheduleWakeup', input: { delaySeconds: 60 } }] } })])
    expect(scheduleEvidence(state, 101000, { polling: true })).toMatchObject({ polling: { intervalSeconds: 60, observedAt: 100000 } })
  })
})
