/** 417 · the words module on its own (work-row-words.ts): the cases the rows in work-row-says.417.test.tsx do not reach. */
import { describe, expect, it } from 'vitest'
import { handoffWhat, identityName, nodeWhat, outcomeOf } from './work-row-words'

describe('417 · work-row-words', () => {
  it('r5: the raw source sentence must pass the allow test before anything is trimmed; a path, hash or credential means no title', () => {
    const brief = 'From Lena T.: 401 r2 shipped, thank you. 399 r3 is ready: tmp/next191/399-work-only/r3/399-r3.patch, sha256 13c23af77d2b78bbfee0ba614ccfb065a8d19896d3b30e003b99c0116cb7c731, the same 6 files; r3/DELIVERY.md.'
    expect(handoffWhat(brief)).toBeUndefined()
    expect(handoffWhat('From Lena T.: 401 r2 shipped, thank you. 399 r3 is ready for review today.\nThe patch: tmp/next191/399-work-only/r3/399-r3.patch')).toBe('399 r3 · Ready for review today')
    expect(handoffWhat('Read and follow /Users/somebody/Work/HormesisWorkspace/tmp/next191/417-work-row-says-what/LAUNCH.txt')).toBeUndefined()
    expect(handoffWhat('Please read docs/briefs/plan/NOTES.txt')).toBeUndefined()
    expect(handoffWhat('Use PASS/FAIL and/or a note in the verdict file today')).toBe('Use PASS/FAIL and/or a note in the verdict file today')
    expect(handoffWhat('Review the release, password sunshine')).toBeUndefined()
    expect(handoffWhat('Please read REVIEW.md and rerun the failing gate')).toBe('Please read REVIEW.md and rerun the failing gate')
    expect(handoffWhat('Note: rerun the gate under a slot today')).toBe('Note: rerun the gate under a slot today')
    expect(handoffWhat('ok')).toBeUndefined()
    expect(handoffWhat(undefined)).toBeUndefined()
  })
  it('a graph step in plain words', () => {
    expect(nodeWhat('prod-queue-watch', 'check')).toBe('Prod queue watch · check')
    expect(nodeWhat('debug-capture-queue', 'file_library')).toBe('Debug capture queue · file library')
    expect(nodeWhat(undefined, 'check')).toBe('Check')
  })
  it('the identity line names the pane; a CLI title that only starts the same way does not', () => {
    expect(identityName('You are Amira M. — Agent.\n\nVerify …')).toBe('Amira M. — Agent')
    expect(identityName('You are Priya R., the final reviewer for lane 389. Read and follow')).toBeUndefined()
    expect(identityName(undefined)).toBeUndefined()
  })
  it('r5: the outcome is one fixed word from the last DELIVERED / NOT DELIVERED / VERDICT / DONE line, else none', () => {
    expect(outcomeOf('Long report.\n\nDELIVERED: Queue watch complete; required report verified.')).toBe('Delivered')
    expect(outcomeOf('VERDICT: PASS')).toBe('Passed')
    expect(outcomeOf('VERDICT: PASS hunter2')).toBe('Passed')
    expect(outcomeOf('**VERDICT**: FAIL — the dated file is missing')).toBe('Failed')
    expect(outcomeOf('VERDICT: needs another look')).toBeUndefined()
    expect(outcomeOf('NOT DELIVERED: tests red')).toBe('Not delivered')
    expect(outcomeOf('turn: DONE: slogan written.')).toBe('Done')
    expect(outcomeOf('I looked at the queue and nothing was runnable. More words follow here.')).toBeUndefined()
    expect(outcomeOf('')).toBeUndefined()
  })
})
