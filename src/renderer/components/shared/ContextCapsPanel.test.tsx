import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ContextCapsPanel } from './ContextCapsPanel'
import { ContextChip } from '../../views/HomeActivityMap'
import { DEFAULT_CONTEXT_CAPS, type ContextCapsSnapshot } from '../../../shared/context-caps'

/** Context caps (165, 191): the Settings panel lists the top contexts against a share of their REPORTED window, with what happens at the threshold and where it waits; the card chip says the same in one line. */
const agent = (over: Partial<ContextCapsSnapshot['agents'][number]> = {}): ContextCapsSnapshot['agents'][number] => ({
  paneId: 'p1', sessionId: 's1', name: 'Norah Z. — Accounts', role: 'worker', projectId: 'hw', contextPerTurn: 700_000, contextWindow: 1_000_000, contextWindowSource: 'claude-statusline', tokensPerHour: 12_000_000, freshPerHour: 400_000, outputPerHour: 90_000, turnsPerHour: 30, cacheHitShare: 0.96, lastTurnAt: 1_000,
  verdict: { level: 'soft', reasons: ['context 700k/turn is 70 % of its 1.0M window (compacts at 60 % = 600k)'], perTurnCap: 600_000, share: 0.6, hourlyCap: 40_000_000 }, ...over,
})

describe('ContextCapsPanel', () => {
  it('rows sorted by context per turn with window, threshold and share, per-hour, cache hit and the action column; a session without a reported window says so', () => {
    const snap: ContextCapsSnapshot = {
      at: 1_000, caps: DEFAULT_CONTEXT_CAPS, rotationsToday: 1,
      agents: [agent({ paneId: 'p2', name: 'Priya Z. — Reviewer', role: 'reviewer', contextPerTurn: 90_000, contextWindow: null, contextWindowSource: null, tokensPerHour: null, cacheHitShare: null, verdict: { level: 'ok', reasons: [], perTurnCap: null, share: 0.6, hourlyCap: 40_000_000 } }), agent()],
      proposals: [{ paneId: 'p1', action: 'rotate', name: 'Norah Z. — Accounts', role: 'worker', level: 'soft', when: 'at-boundary', why: 'lane 165/x is delivered', notice: '', deferred: true, emergency: null, protectedPane: false, compactions: 0 }],
      top: [{ paneId: 'p1', name: 'Norah Z. — Accounts', role: 'worker', contextPerTurn: 700_000, contextWindow: 1_000_000, tokensPerHour: 12_000_000, level: 'soft' }],
    }
    render(<ContextCapsPanel snapshot={snap} prefs={{ caps: DEFAULT_CONTEXT_CAPS, rotate: false }} />)
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('Norah Z. — Accounts · worker'); expect(rows[0]).toHaveTextContent('700k'); expect(rows[0]).toHaveTextContent('1.0M'); expect(rows[0]).toHaveTextContent('600k (60 %)'); expect(rows[0]).toHaveTextContent('12.0M'); expect(rows[0]).toHaveTextContent('96 %')
    expect(rows[0]).toHaveTextContent('hand-off after its current lane · deferred once')
    expect(rows[0].getAttribute('data-level')).toBe('soft')
    expect(rows[1]).toHaveTextContent('Priya Z. — Reviewer'); expect(rows[1]).toHaveTextContent('not reported')
    expect(screen.getByTestId('context-caps-line')).toHaveTextContent('2 agents measured · 1 without a reported window · 1 over threshold · 1 rotated today · rotation needs your OK')
    expect((screen.getByLabelText(/threshold share of the window, normal/) as HTMLInputElement).value).toBe('60')
    expect((screen.getByLabelText(/watch and above/) as HTMLInputElement).value).toBe('35')
    expect((screen.getByLabelText('what happens at the threshold') as HTMLSelectElement).value).toBe('ab')
    expect((screen.getByLabelText(/Rotate live/) as HTMLInputElement).checked).toBe(false)
  })

  it('236: one row picks the action at the threshold — the A/B (default), hand-off then compact, compact, hand-off — and saves it', async () => {
    const sets: unknown[] = []
    const w = window as unknown as { workspace?: unknown }
    const prev = w.workspace
    w.workspace = { contextCaps: { set: async (patch: unknown) => { sets.push(patch); return { caps: { ...DEFAULT_CONTEXT_CAPS, atCap: 'handoff-compact' }, rotate: false } } } }
    try {
      const snap: ContextCapsSnapshot = { at: 1_000, caps: DEFAULT_CONTEXT_CAPS, rotationsToday: 0, agents: [], proposals: [], top: [] }
      render(<ContextCapsPanel snapshot={snap} prefs={{ caps: DEFAULT_CONTEXT_CAPS, rotate: false }} />)
      const select = screen.getByLabelText('what happens at the threshold') as HTMLSelectElement
      expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
        ['ab', 'A/B: compact vs hand-off then compact (trial)'], ['handoff-compact', 'hand-off note, then compact'], ['compact', 'compact in place'], ['handoff', 'hand-off to a fresh session'],
      ])
      fireEvent.change(select, { target: { value: 'handoff-compact' } })
      await waitFor(() => expect(sets).toEqual([{ atCap: 'handoff-compact' }]))
      await waitFor(() => expect(select.value).toBe('handoff-compact'))
    } finally { w.workspace = prev }
  })
})

describe('ContextChip', () => {
  it('one line: per turn, share of the reported window, threshold, per hour, cache hit — and the action, never mid-work', () => {
    render(<ContextChip c={{ perTurn: 700_000, perHour: 12_000_000, cacheHit: 0.96, turnsPerHour: 30, cap: 600_000, window: 1_000_000, level: 'soft', role: 'worker', at: null, rotation: { when: 'blocked-mid-work', why: 'open work: Waiting on Priya Z.', deferred: false, emergency: false, action: 'compact' } }} />)
    const chip = screen.getByText('context 700k/turn · 70 % of 1.0M · threshold 600k · 12.0M/h · cache 96 %').parentElement!
    expect(chip.getAttribute('data-level')).toBe('soft')
    expect(chip).toHaveTextContent('compaction later')
    expect(chip.getAttribute('title')).toMatch(/never mid-turn/)
  })
  it('no reported window: no threshold is shown, and nothing is estimated', () => {
    render(<ContextChip c={{ perTurn: 300_000, perHour: null, cacheHit: null, turnsPerHour: null, cap: null, window: null, level: 'ok', role: 'worker', at: null }} />)
    expect(screen.getByText('context 300k/turn · window not reported')).toBeTruthy()
  })
})
