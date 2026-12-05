import { resolve } from 'path'
import { describe, expect, it } from 'vitest'
import { createFirstBriefLedger, handbookDir, loadHandbook } from '../agent-handbook'

/** 435 S1: the first brief carries the pane's isolation line between the lead's prompt and the role guide, once. */
const files = loadHandbook(handbookDir(resolve(__dirname, '../../../..')))
const LINE = 'You work in your own git worktree /ud/worker-trees/p1/ava-v-u1 on branch hw/ava-v-u1 (from main at bbbbbbbbb). Commit there. Never edit the main checkout /proj.'

describe('435 S1: the first brief says where the pane works', () => {
  it('the line sits after the prompt and before the guide, and only in the first message', () => {
    const ledger = createFirstBriefLedger(() => files)
    ledger.arm('pty-1', 'worker', LINE)
    const first = ledger.take('pty-1', 'Implement X. Brief: /lane/BRIEF.md\n')!
    const at = first.prompt.indexOf(LINE)
    expect(first.prompt.startsWith('Implement X. Brief: /lane/BRIEF.md\n\n' + LINE + '\n\n')).toBe(true)
    expect(first.prompt.indexOf(LINE, at + 1)).toBe(-1)
    expect(ledger.take('pty-1', 'second')).toBeNull()
  })

  it('an undelivered first brief carries the line again on the next try', () => {
    const ledger = createFirstBriefLedger(() => files)
    ledger.arm('pty-2', 'worker', LINE)
    const first = ledger.take('pty-2', 'go')!
    ledger.untake('pty-2', first.prompt)
    expect(ledger.take('pty-2', 'go again')!.prompt).toContain(LINE)
  })

  // r2: Quill Z.'s probes (s1/reviewer-evidence/quill-brief.test.ts), unchanged.
  it('first brief includes the isolation warning', () => {
    const ledger = createFirstBriefLedger(() => files); ledger.arm('pending', 'worker', 'shared: disk low'); expect(ledger.take('pending', 'work')!.prompt).toContain('shared: disk low')
  })
  it('delivered briefs must not evict the warning of an armed pending brief', () => {
    const ledger = createFirstBriefLedger(() => files); ledger.arm('pending', 'worker', 'shared: disk low')
    for (let n = 0; n < 256; n++) { ledger.arm('delivered' + n, 'worker', 'isolated ' + n); ledger.take('delivered' + n, 'work') }
    expect(ledger.armedRole('pending')).toBe('worker'); expect(ledger.take('pending', 'work')!.prompt, 'still-armed pending pane must retain its isolation warning').toContain('shared: disk low')
  })
  it('r2: an entry and its line leave together: an evicted pane has neither, a re-armed one has only its new line', () => {
    const ledger = createFirstBriefLedger(() => files)
    ledger.arm('old', 'worker', 'line of old')
    for (let n = 0; n < 256; n++) ledger.arm('p' + n, 'worker', 'line ' + n)
    expect(ledger.armedRole('old')).toBeUndefined()
    expect(ledger.take('old', 'work')).toBeNull()
    ledger.arm('p0', 'worker', 'new line')
    const p = ledger.take('p0', 'work')!.prompt
    expect(p).toContain('new line'); expect(p).not.toContain('line 0')
  })

  it('no line: the first brief is exactly as before 435; a re-arm without a line drops an old one', () => {
    const plain = createFirstBriefLedger(() => files)
    plain.arm('pty-3', 'worker')
    const before = plain.take('pty-3', 'go')!.prompt
    const ledger = createFirstBriefLedger(() => files)
    ledger.arm('pty-3', 'worker', LINE)
    ledger.arm('pty-3', 'worker', null)
    expect(ledger.take('pty-3', 'go')!.prompt).toBe(before)
  })
})
