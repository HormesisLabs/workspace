import { describe, expect, it } from 'vitest'
import { fleetCounts } from './statusbar-v2-model'
import { claudeFoldAccount } from './AccountChips'
import { idleRollUp } from '../sidebar/idle-roll-up'
import type { AgentPaneRow } from '../../stores/agentPaneStates'
import type { TerminalTab } from '../../stores/terminalStore'
import { DEFAULT_CLAUDE_ACCOUNT_ID, type AccountChip } from '../../../shared/accounts'

function row(overrides: Partial<AgentPaneRow>): AgentPaneRow {
  return {
    paneId: 'pane-1',
    sessionId: 'sess-1',
    tabId: 'tab-1',
    domainId: 'dom-1',
    title: 'Agent',
    cwd: '/tmp/proj',
    state: 'working',
    ...overrides,
  } as AgentPaneRow
}

function agyTab(id: string, sessionId: string): TerminalTab {
  return {
    id,
    domainId: 'dom-1',
    title: `Agy ${id}`,
    cwd: '/tmp/proj',
    activePaneId: `pane-${id}`,
    tree: {
      kind: 'leaf',
      id: `pane-${id}`,
      sessionId,
      paneKind: 'antigravity',
      cwd: '/tmp/proj',
    },
  } as TerminalTab
}

describe('Antigravity provider accounting in renderer', () => {
  it('does not count antigravity panes as claude in fleetCounts', () => {
    const counts = fleetCounts([
      row({ paneId: 'p1', sessionId: 's1', provider: 'claude', state: 'working' }),
      row({ paneId: 'p2', sessionId: 's2', provider: 'codex', state: 'working' }),
      row({ paneId: 'p3', sessionId: 's3', provider: 'antigravity', state: 'working' }),
    ])
    expect(counts.claude).toBe(1)
    expect(counts.codex).toBe(1)
    expect(counts.working).toBe(3)
  })

  it('does not attribute antigravity panes to a Claude account chip', () => {
    const chip = {
      id: DEFAULT_CLAUDE_ACCOUNT_ID,
      label: 'Default',
      isDefault: true,
      workers: { live: 1, working: 1 },
    } as AccountChip
    const fold = claudeFoldAccount(chip, [chip], [
      row({ paneId: 'p1', sessionId: 's1', title: 'Claude A', provider: 'claude' }),
      row({ paneId: 'p2', sessionId: 's2', title: 'Agy B', provider: 'antigravity' }),
    ])
    expect(fold.agents).toEqual(['Claude A'])
  })

  it('includes idle antigravity tabs in sidebar idleRollUp', () => {
    const tabs = [agyTab('t1', 's1'), agyTab('t2', 's2')]
    const rolled = idleRollUp(tabs, { s1: 'idle', s2: 'idle' }, {})
    expect(rolled.shown.map((t) => t.id)).toEqual(['t1'])
    expect(rolled.hidden).toBe(1)
    expect(rolled.foldedOn).toBe('t1')
  })
})
