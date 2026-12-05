import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { missingOutputs, readDelivery } from './delivery'

const provider = "Both dev differential runs are in progress (pre-decomposition with mutants, then pinned-local-main); I'll resume when they finish."

describe('readDelivery', () => {
  it('holds the real Provider compatibility turn, with or without the protocol', () => {
    expect(readDelivery(provider, false)).toMatchObject({ delivered: false, reason: expect.stringMatching(/deferring unfinished work/) })
    expect(readDelivery(provider, true).delivered).toBe(false)
  })
  it('reads explicit lines, tolerating markdown around them', () => {
    expect(readDelivery('Wrote evidence.json\n\n**DELIVERED: harness and evidence at abc123**', true)).toEqual({ delivered: true, summary: 'harness and evidence at abc123' })
    expect(readDelivery('Runs still going.\nNOT DELIVERED: waiting on the mutant run', true)).toMatchObject({ delivered: false, reason: 'the agent reported NOT DELIVERED: waiting on the mutant run' })
    // An explicit DELIVERED wins over earlier chatter about processes.
    expect(readDelivery('The earlier run was in progress, now finished.\nDELIVERED: done', true).delivered).toBe(true)
  })
  it('accepts an unmarked finished turn but flags the missing line', () => {
    expect(readDelivery('Implemented grouping; commit 1ae86002; focused tests green.', true)).toMatchObject({ delivered: true, unmarked: true })
    expect(readDelivery('Implemented grouping; commit 1ae86002.', false)).toEqual({ delivered: true, summary: '' })
  })
  it('holds other ways of saying the work is not finished', () => {
    for (const m of ['The suite is still running; I will report back.', 'Waiting for the benchmark to finish before writing results.', 'Kicked off the build, will resume once it completes.'])
      expect(readDelivery(m, false).delivered).toBe(false)
  })
})

describe('missingOutputs', () => {
  it('reports absent and empty files relative to the node cwd', async () => {
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-out-')))
    writeFileSync(join(dir, 'implementation.md'), '# done')
    writeFileSync(join(dir, 'evidence.json'), '')
    expect(await missingOutputs(dir, ['implementation.md', 'evidence.json', 'raw/run.log'])).toEqual(['evidence.json (empty)', 'raw/run.log'])
    expect(await missingOutputs(dir, undefined)).toEqual([])
  })
})

describe('independent review probes (orchestrator-graph-fixes-review.md)', () => {
  it('recognises NOT DELIVERED in bold, with a prefix or emoji, or followed by a trailing sentence', () => {
    for (const m of [
      'Harness half done.\n**NOT DELIVERED**: blocked on the staging API key',
      '❌ NOT DELIVERED: mutant run still going',
      'NOT DELIVERED: waiting on the benchmark\nLet me know if you want me to stop it.',
      'Status: NOT DELIVERED — the fixture is not committed yet',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('recognises DELIVERED followed by a trailing note, and lets NOT DELIVERED win', () => {
    expect(readDelivery('DELIVERED: harness at abc123\nNote: CI takes 5 minutes.', true)).toMatchObject({ delivered: true, summary: 'harness at abc123' })
    expect(readDelivery('DELIVERED: part one\nNOT DELIVERED: part two remains', true).delivered).toBe(false)
  })
  it('does not hold finished work that merely mentions running or in-progress things', () => {
    for (const m of [
      'The dev server is running on http://localhost:5173 and the page renders.',
      'Fixed the bug where the upload status stayed "in progress" after completion.',
      'Nothing is in progress; all tasks are complete.',
      'Deployed to staging; the new service is running and healthy.',
      'Refactored the poller so it will resume when the network returns.',
    ]) expect(readDelivery(m, false).delivered, m).toBe(true)
  })
})

describe('independent re-review probes (orchestrator-graph-fixes-rereview.md)', () => {
  it('holds explicit first-person deferral on its own', () => {
    for (const m of [
      "Both dev differential runs are going now; I'll resume when they finish.",
      'The mutation run takes about 40 minutes. I\'ll continue once it completes.',
      'I will report back when the suite finishes.',
      "Kicking off the benchmark now, I'll pick this back up once it's done.",
      "Evidence depends on the provider run; I'll write evidence.json after it completes.",
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('does not read "delivered" inside prose as a protocol line', () => {
    for (const m of [
      "Backfill: 12 of 40 batches delivered - the rest are still running.\nI'll resume when they finish.",
      "Status: partially delivered — mutants still running; I'll resume when they finish.",
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('lets the last protocol line win, so mentions and recaps of NOT DELIVERED do not hold a delivery', () => {
    for (const m of [
      'Delivered: grouping, tests\nNot delivered: nothing, all scope complete\nDELIVERED: grouping and tests',
      'Per the protocol I end with DELIVERED rather than NOT DELIVERED: everything is done.\nDELIVERED: harness complete',
      'Earlier status was NOT DELIVERED: waiting on the mutant run.\nThe mutant run finished and evidence.json is written.\nDELIVERED: harness and evidence complete',
    ]) expect(readDelivery(m, true), m).toMatchObject({ delivered: true })
    expect(readDelivery('Not delivered: waiting on mutants', true).delivered).toBe(false)
  })
  it('does not hold impersonal descriptions of code', () => {
    for (const m of [
      'Refactored the poller so it will resume once the network is back; tests are running green in CI.',
      'Implemented retries: the job will resume when the lock is released, and it is running in staging now.',
      'Wrote implementation.md and evidence.json. I will follow up only if CI flags something.',
    ]) expect(readDelivery(m, true).delivered, m).toBe(true)
  })
})

describe('round 3 re-review probes', () => {
  it('finds the last protocol line anywhere, so NOT DELIVERED followed by a remaining-work list holds', () => {
    for (const m of [
      'NOT DELIVERED: mutant run still going\nRemaining:\n1. wait for the mutants\n2. write evidence.json\n3. rerun the review',
      '**NOT DELIVERED**: blocked on the staging API key\n\nWhat is left:\n- integration tests\n- evidence.json\n- implementation.md',
      'NOT DELIVERED: waiting on provider run\n```\npid 4312 mutants 37%\npid 4313 pinned-local-main queued\n```\nNext: evidence.json',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
    expect(readDelivery('DELIVERED: grouping at 1ae86002\n\nFiles:\n- a.ts\n- b.ts\n- c.ts\n- d.ts', true)).toMatchObject({ delivered: true, summary: 'grouping at 1ae86002' })
  })
  it('matches positive DELIVERED only in upper case, so a labelled lower-case "delivered —" is prose', () => {
    for (const m of [
      "Status: delivered — 12 of 40 batches; the rest are still running and I'll resume when they finish.",
      'Progress: delivered - part 1 of 3.\nParts 2 and 3 are still running; I will continue once they complete.',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('does not hold empty "Not delivered" summaries, labelled recaps, or offers conditioned on the human', () => {
    for (const m of [
      'DELIVERED: harness + evidence\nNot delivered: n/a',
      'DELIVERED: harness complete\nPrevious status: NOT DELIVERED: waiting on mutants (now resolved)',
      "All tests pass and the PR is up. I'll continue with the next task when you're ready.",
      "Implemented and verified. I'll update the changelog after you merge.",
      'Done — grouping shipped, 14 tests green. I will verify in production once you deploy.',
      "Refactor complete. If CI flags anything I'll get back to it as soon as it reports.",
      "Evidence written to evidence.json. I'll run the full suite again after the rebase if you want.",
    ]) expect(readDelivery(m, true).delivered, m).toBe(true)
  })
  it('holds the remaining deferral variants', () => {
    for (const m of [
      "Runs are going. I'm going to resume when they finish.",
      'Both runs continue in the background; will resume when they finish.',
      'I’ll write implementation.md after the mutant run completes.',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
})

describe('round 4 re-review probes', () => {
  it('holds any current line-start NOT DELIVERED; empty remainders and recaps are skipped only beside a DELIVERED line', () => {
    for (const m of [
      'NOT DELIVERED: nothing yet — the mutant run is at 37%',
      'Started both runs.\nNOT DELIVERED: none of the evidence exists yet; waiting for the runs',
      'NOT DELIVERED: n/a until the provider run completes',
      'NOT DELIVERED: nothing can be written until the staging API key is provided',
      'Implemented the harness.\nLast step: NOT DELIVERED: evidence.json needs the mutant run',
      'Previous blocker resolved, a new one appeared.\nPrevious status: NOT DELIVERED: the staging key still fails',
      'Status by item:\n- NOT DELIVERED: evidence.json (mutants still running)\n- DELIVERED: harness and implementation.md',
      'NOT DELIVERED: evidence.json\nDELIVERED: harness',
      // No positive DELIVERED line, so an "empty" summary still holds (safe side).
      'Delivered: grouping, tests, docs\nNot delivered: nothing, all scope complete',
      'Summary\nDone: grouping, tests\nNot delivered — none',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
    expect(readDelivery('DELIVERED: grouping\nNot delivered: nothing', true).delivered).toBe(true)
  })
  it('an "if" only cancels a deferral when it is a hypothetical about the human or a failure', () => {
    for (const m of [
      "Both runs are going. I'll resume when they finish, if they do not time out.",
      "I'll write evidence.json after the mutants finish, if they pass.",
      "If the mutant run passes I'll write evidence.json once it completes.",
      "Runs going; I'll resume when we have the results.",
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
    for (const m of [
      "Done. If CI flags anything I'll get back to it once it reports.",
      "All green. I'll continue after your review.",
      "Shipped. I'll update the docs once the PR is merged by you.",
    ]) expect(readDelivery(m, true).delivered, m).toBe(true)
  })
})

describe('round 5 re-review probes', () => {
  it("reads the agent's own status line formatted as code, and never hides lines after an unterminated fence", () => {
    for (const m of [
      'Both runs are going.\n`NOT DELIVERED: waiting on the mutant run`',
      'Stopped before evidence.\n```\nNOT DELIVERED: evidence.json needs the provider run\n```',
      'Log so far:\n```\npid 4312 mutants 37%\nNOT DELIVERED: waiting on mutants',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
    expect(readDelivery('Done.\n**`DELIVERED: harness at abc123`**', true)).toMatchObject({ delivered: true, summary: 'harness at abc123' })
  })
})


describe('round 6: NOT DELIVERED is detected fail-safe; positive DELIVERED stays strict', () => {
  it('holds explicit non-delivery however it is formatted, labelled or quoted', () => {
    for (const m of [
      '`NOT DELIVERED`: waiting on the mutant run',
      '**`NOT DELIVERED:`** waiting on the mutant run',
      '- `NOT DELIVERED:` evidence.json needs the provider run',
      '`NOT DELIVERED: waiting on the mutant run`.',
      'Status: Not delivered — waiting on the mutant run',
      'Result: not delivered: evidence.json is missing',
      'Stopped.\n```\nNOT DELIVERED: waiting on the mutant run\nmutants 37%\n```',
      // Accepted fail-safe holds: quoted or labelled mentions in finished work hold visibly.
      'DELIVERED: WS-022 parser fixed\n\nNew test cases:\n- `NOT DELIVERED: waiting on mutants` holds\n- `DELIVERED: done` completes',
      'DELIVERED: log review done\n\nExample from the run log:\n```\n12:00 start\nNOT DELIVERED: waiting on the benchmark\n```',
      'DELIVERED: email digest\nKnown limitation: not delivered — test-account emails are suppressed by design',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('keeps the recap and empty-remainder exceptions beside a DELIVERED line, and prose recaps complete', () => {
    for (const m of [
      'DELIVERED: harness complete\nBefore: NOT DELIVERED: waiting on the mutant run',
      'DELIVERED: grouping\nNot delivered: nothing',
      'Earlier status was NOT DELIVERED: waiting on the mutant run.\nThe mutant run finished and evidence.json is written.\nDELIVERED: harness and evidence complete',
    ]) expect(readDelivery(m, true).delivered, m).toBe(true)
  })
  it('never completes a node from a quoted DELIVERED', () => {
    expect(readDelivery('Runs going.\n- `DELIVERED: done` is what I will write later', true)).toMatchObject({ delivered: true, unmarked: true })
    expect(readDelivery('Example:\n```\nlog line\nDELIVERED: other agent\n```\nMutants are at 37%. I will resume when they finish.', true).delivered).toBe(false)
  })
})

describe('round 7: NOT DELIVERED after any prefix or label, or upper case anywhere', () => {
  it('holds numbered lists, any label, mid-line status, separator variants and tables', () => {
    for (const m of [
      'Status by item:\n1. NOT DELIVERED: evidence.json (mutants still running)\n2. DELIVERED: harness',
      'Both runs are going.\n1) NOT DELIVERED: waiting on the mutant run',
      'Harness written.\nevidence.json: NOT DELIVERED — mutants still running',
      'Harness written.\nWS-022 evidence: NOT DELIVERED: waiting on mutants',
      'Harness written.\nStep 2: NOT DELIVERED: evidence.json needs the provider run',
      'Harness written.\nProvider compatibility evidence: NOT DELIVERED: waiting on mutants',
      'Harness DELIVERED, evidence NOT DELIVERED: waiting on the mutant run',
      'Summary — harness done; evidence.json NOT DELIVERED (mutants still running)',
      'Both runs are going.\nNOT DELIVERED (waiting on the mutant run)',
      'Both runs are going.\nNOT DELIVERED — waiting on the mutant run',
      'Both runs are going.\nNOT DELIVERED.',
      'Both runs are going.\nNOT YET DELIVERED: waiting on the mutant run',
      '| item | status |\n| --- | --- |\n| harness | DELIVERED |\n| evidence.json | NOT DELIVERED: mutants running |',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('does not hold finished work that says "not delivered" in lower-case prose', () => {
    for (const m of [
      'Fixed the bug where iOS push notifications were not delivered when the app was backgrounded. 14 tests green.',
      'Root cause: webhook events not delivered because the signing secret rotated. Rotated it back; replay succeeded.',
      'DELIVERED: digest emails\nNote: messages to suppressed test accounts are intentionally not delivered.',
      'Emails not delivered to bounced addresses are now logged. All tests pass.',
    ]) expect(readDelivery(m, true).delivered, m).toBe(true)
  })
})

describe('round 8: only genuine recaps are skipped beside a DELIVERED line', () => {
  it('holds present-state NOT DELIVERED after "was/were" or a label that only starts with a recap word', () => {
    for (const m of [
      'DELIVERED: harness\nevidence.json was NOT DELIVERED: mutants still running',
      'DELIVERED: harness and implementation.md\nThe evidence was NOT DELIVERED (blocked on the staging API key).',
      'DELIVERED: grouping UI\nThe tests were NOT DELIVERED — CI runner is down.',
      'DELIVERED: harness\n- Before merge: NOT DELIVERED: evidence.json (mutants running)',
      'DELIVERED: harness\nThen: NOT DELIVERED: evidence.json, waiting on mutants',
    ]) expect(readDelivery(m, true).delivered, m).toBe(false)
  })
  it('completes genuine recaps', () => {
    for (const m of [
      'Earlier status was NOT DELIVERED: waiting on the mutant run.\nThe mutant run finished.\nDELIVERED: harness complete',
      'Previous status: NOT DELIVERED: waiting on mutants\nDELIVERED: harness and evidence complete',
      'I end with DELIVERED rather than NOT DELIVERED: everything is done.\nDELIVERED: harness complete',
      'Before: NOT DELIVERED: waiting on the mutant run\nNow: mutants finished, evidence written.\nDELIVERED: harness and evidence complete',
      'Last turn I was NOT DELIVERED: waiting on mutants. They finished.\nDELIVERED: harness and evidence',
    ]) expect(readDelivery(m, true).delivered, m).toBe(true)
  })
})

describe('518 · a turn that reports a row still running is not a delivery', () => {
  // BirdBite 28 Oct 02:46Z: the capture node's mid-run turn "Uid 903 (August) is capturing now." was accepted as delivered
  // (delivery-unmarked); its verifier started on a run still in progress and FAILed it.
  it.each([
    'Uid 903 (August) is capturing now.',
    'Rows 1–12 filed. Uid 929 is still running.',
    'The July capture for uid 890 is uploading now',
  ])('holds "%s" without a DELIVERED line', (turn) => {
    expect(readDelivery(turn, true)).toMatchObject({ delivered: false, reason: expect.stringMatching(/still in progress/) })
  })
  it.each([
    'Uid 903 (August) is capturing now.\nDELIVERED: queue row filed; capture continues in the next run', // the marker decides
    'The report is missing two sections that the brief marked optional; all required ones are written.', // "is missing" is not ongoing work
    'Implemented grouping; commit 1ae86002; focused tests green.',
  ])('does not hold "%s"', (turn) => {
    expect(readDelivery(turn, true)).toMatchObject({ delivered: true })
  })
})
