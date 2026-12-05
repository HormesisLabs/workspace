import { describe, expect, it } from 'vitest'
import { DOCS_STALE_MS, docsFreshness, INVARIANTS, type HealthSnapshot } from './invariants'

/** 482 item 7: a project whose STATUS.md is over 48 h old (or missing), or that has no docs/INDEX.md, is a Health
 *  finding that names its lead (the newest lead of its open lanes). */
const NOW = Date.UTC(2026, 9, 24, 12)
const H = 3_600_000
const snap = (projectDocs: HealthSnapshot['projectDocs']): HealthSnapshot => ({ now: NOW, bootAt: NOW - H, panes: [], runs: [], interactions: [], terminals: null, notifications: null, projectDocs })
const doc = (over: Partial<NonNullable<HealthSnapshot['projectDocs']>[number]> = {}) => ({ projectId: 'hw', leadPaneId: 'p-pm', leadName: 'Lena T.', statusPath: '/hw/STATUS.md', statusAgeMs: 3 * H, index: '/hw/docs/INDEX.md', ...over })

describe('482: docs freshness in Health', () => {
  it('STATUS.md over 48 h old, missing, or no docs/INDEX.md: one amber finding naming the lead, with Open the lead', () => {
    const [stale] = docsFreshness(snap([doc({ statusAgeMs: DOCS_STALE_MS + H })]))
    expect(stale).toMatchObject({ invariant: 'handoff', code: 'docs-stale', severity: 'amber', title: 'STATUS.md is 2d old: Lena T. keeps the project\'s docs' })
    expect(stale.actions[0]).toMatchObject({ kind: 'open-pane', params: { paneId: 'p-pm' } })
    expect(docsFreshness(snap([doc({ statusAgeMs: null })]))[0].title).toBe('STATUS.md is missing: Lena T. keeps the project\'s docs')
    expect(docsFreshness(snap([doc({ index: null })]))[0].title).toBe('docs/INDEX.md is missing: Lena T. keeps the project\'s docs')
  })

  it('fresh STATUS.md with an index: quiet; and it runs with the handoff invariant', () => {
    expect(docsFreshness(snap([doc()]))).toEqual([])
    expect(docsFreshness(snap(undefined))).toEqual([])
    expect(INVARIANTS.handoff(snap([doc({ index: null })])).some((f) => f.code === 'docs-stale')).toBe(true)
  })
})
