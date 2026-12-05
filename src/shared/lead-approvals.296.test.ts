import { describe, expect, it } from 'vitest'
import { leadApprovalChip, leadPendingApprovals, LEAD_APPROVAL_COMMAND_MAX } from './lead-approvals'

// 296: the lead card's pending-approval chip — a count, and who / the command / the deadline in its label.
describe('lead approval chip', () => {
  const at = new Date(2026, 9, 3, 7, 53).getTime()
  it('lists soonest first and names worker, command and the clock it goes to the founder', () => {
    const rows = leadPendingApprovals([
      { id: 'b', pane: { name: 'Uma I.' }, action: 'npm test', stageDeadlineAt: at + 60_000 },
      { id: 'a', pane: { name: 'Maya A.' }, action: 'cd web && npm run typecheck', stageDeadlineAt: at },
    ])
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
    const chip = leadApprovalChip(rows)!
    expect(chip.text).toBe('2')
    expect(chip.label).toContain('2 approvals wait for this lead.')
    expect(chip.label).toContain('Maya A. waits for your approval to run: cd web && npm run typecheck — goes to the founder at 07:53')
    expect(chip.label).toContain('Uma I. waits for your approval to run: npm test — goes to the founder at 07:54')
  })
  it('no chip with nothing pending; a long command is cut and says so', () => {
    expect(leadApprovalChip([])).toBeNull()
    const [row] = leadPendingApprovals([{ id: 'x', pane: { name: 'M' }, action: 'x'.repeat(500), stageDeadlineAt: at }])
    expect(row.command).toHaveLength(LEAD_APPROVAL_COMMAND_MAX + 1)
    expect(row.command.endsWith('…')).toBe(true)
  })
})
