import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { stuckStates, type HealthPane } from './invariants'
import { EMPTY_HEALTH_REPORT, publicHealthReport, statusOf, type HealthFinding } from '../../../shared/workspace-health'

// 701 (public status standard): the `hung` read becomes public with programStatus. Its Health finding has plain wording that offers
// Restart and Dismiss, but the public projection cut Restart (restart-hung was not on the allowlist), so the panel promised a
// button it did not have. And the Dismiss hover said "budget sweep", a founder word.
const MIN = 60_000
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0)
const BOOT = NOW - 180 * MIN

const hungPane = (): HealthPane => ({
  paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: 'Backend', title: 'Ada', kind: 'claude', state: 'hung',
  suspended: false, conversationId: 'conv-1', spawnedAt: BOOT + 60 * MIN, agentStartedAt: BOOT + 60 * MIN,
  lastAgentOutputAt: NOW - 25 * MIN, lastHumanInputAt: 0, blockedSince: null, stateSince: null,
})

function hungFinding(): HealthFinding {
  const d = stuckStates({ now: NOW, bootAt: BOOT, panes: [hungPane()], runs: [], interactions: [], terminals: null, notifications: null })
    .find((x) => x.code === 'agent-hung')
  if (!d) throw new Error('no agent-hung draft')
  return { ...d, id: 'stuck-state:agent-hung:s1', firstSeenAt: NOW, lastSeenAt: NOW, actions: d.actions ?? [] } as HealthFinding
}

describe('701: a hung pane in the public Health panel', () => {
  const pub = () => publicHealthReport({ ...EMPTY_HEALTH_REPORT, evaluatedAt: NOW, findings: [hungFinding()], status: 'red', counts: { red: 1, amber: 0 } })

  it('keeps its Restart, which names what it costs, beside Jump to pane', () => {
    const f = pub().findings.find((x) => x.code === 'agent-hung')
    expect(f).toBeDefined()
    expect(f!.actions.map((a) => a.kind)).toEqual(['restart-hung', 'open-pane'])
    expect(f!.actions[0]!.label).toContain('ends its current turn')
  })

  it('says nothing the public build cannot show: no protocol, Pulse or sweep words', () => {
    const f = pub().findings[0]!
    const words = [f.title, f.detail, ...f.evidence].join(' ')
    expect(words).not.toMatch(/OSC|7501|Pulse|sweep|budget|programStatus/i)
    expect(statusOf([f])).toBe('red')
  })

  it('the Dismiss hover is public wording too', () => {
    const src = readFileSync(join(process.cwd(), 'src/renderer/components/shared/HealthPill.tsx'), 'utf8')
    const hover = /code === 'agent-hung'\) return '([^']*)'/.exec(src)
    expect(hover, 'agent-hung hover not found').not.toBeNull()
    expect(hover![1]).not.toMatch(/sweep|budget/i)
  })
})
