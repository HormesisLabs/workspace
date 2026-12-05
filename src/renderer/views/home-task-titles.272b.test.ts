import { describe, expect, it } from 'vitest'
import { workTaskTitle } from './home-work-model'

/**
 * 272b · A task is named like the mock names it ("193 · name scale at zoom-out"), never by the PM's address to a worker.
 *
 * Measured on the live fleet (1 Oct, fixture live-1001e): the PM's briefs open with a greeting or a vocative and name the
 * lane by its FOLDER, so tasks and agents' subject rows read "Alex, the agent here", "tmp/next191/273-zoom-ramp/BRIEF.md"
 * or "My messages couldn't reach you until now". The texts below are quoted from that recording.
 */
describe('workTaskTitle · lane briefs', () => {
  it.each([
    ["Kip, Lena T. here. My messages couldn't reach you until now (the delivery bug, fixed in release259). Please resume lane 273 from tmp/next191/273-zoom-ramp/BRIEF.md: status bars and group/project headers scale up nicely", '273 · zoom ramp'],
    ["Martin, Lena T. here. My messages couldn't reach you until now (the delivery bug, fixed in release259). Please resume lane 279 from tmp/next191/279-codex-quiet: Codex agents stop prompting", '279 · codex quiet'],
    ["Hana, Lena T. here. My messages couldn't reach you until now (the delivery bug, fixed in release259). Please resume lane 272 (mockup parity, especially light mode) from tmp/next191/272-mock-parity: round 2", '272 · mock parity'],
    ['Nils, 264 came back REJECTED on one issue: tmp/next191/264-codex-chip/VERDICT.md. At 825–875 px the % is clipped', '264 · codex chip'],
    ['You are Kip L. (Claude, Design), the author for lane 273, working for Lena T. Read tmp/next191/273-zoom-ramp/BRIEF.md and tmp/next191/LANE-RULES.md, then start.', '273 · zoom ramp'],
    ['Alex, Lena T. here. Please resume lane 275 from tmp/next191/275-topbar-polish/BRIEF.md: top bars of the same height', '275 · topbar polish'],
  ])('names the lane by its folder: %s', (text, title) => {
    expect(workTaskTitle(text)).toBe(title)
  })

  it('never returns the brief path the `lane` rule used to return ("lane 275 from tmp/…/BRIEF.md")', () => {
    expect(workTaskTitle('Please resume lane 275 from tmp/next191/275-topbar-polish/BRIEF.md: top bars')).not.toMatch(/tmp\/|BRIEF/)
  })

  it('drops the greeting and the vocative when there is no lane folder', () => {
    expect(workTaskTitle('Ada, Lena T. here. Excellent feasibility work. GO for phase 2 on the Claude path, as you designed it')).toBe('Excellent feasibility work')
    expect(workTaskTitle('Alex, one addition to 275 from the founder (screenshot: the bottom status bar reads')).toMatch(/^One addition to 275 from the founder/)
  })

  it('keeps a plain lane id and a sign-off rule as before (213)', () => {
    expect(workTaskTitle('Open lane 153/lanes-v1 now, §4 first.')).toBe('153/lanes-v1 · §4')
    expect(workTaskTitle('Lena T. (PM): implement storage contracts. Second line')).toBe('Implement storage contracts')
  })
})

/**
 * 272 r2d · F1 (verifier, VERDICT-r2b): the brief's own "Lane NNN · title" first line (LANE-RULES, 1 Oct) wins over any
 * lane folder the body cites; a folder counts only for the lane the first line names, or when none is named.
 * F2: a brief that points at a file is named by `<NAME>-BRIEF.md`, otherwise by its first real sentence, never by a path.
 */
describe('workTaskTitle · r2d', () => {
  it.each([
    ['Lane 286 · drawer polish.\nNoah, Lena T. here. Build on tmp/next191/272-mock-parity/272-r2b-259.patch; write to tmp/next191/286-drawer-polish/.', '286 · drawer polish'],
    ['Lane 290 · verify 283.\nUma, Lena T. here. Read tmp/next191/283-camera-fix/DELIVERY.md and write tmp/next191/290-verify-283/VERDICT.md', '290 · verify 283'],
    ['Lane 283 · camera fix.\nKai, Lena T. here. Brief: tmp/next191/283-camera-fix/BRIEF.md', '283 · camera fix'],
  ])('the "Lane NNN · title" first line wins over another lane\'s folder: %s', (text, title) => {
    expect(workTaskTitle(text)).toBe(title)
  })

  it.each([
    ['Lane 286 · drawer polish. Nils, Lena T. here. Build on tmp/next191/272-mock-parity/272-r2b-259.patch; write to tmp/next191/286-drawer-polish/.', '286 · drawer polish'],
    ['Lane 290 · verify 283. Uma, Lena T. here. Read tmp/next191/283-camera-fix/DELIVERY.md and write tmp/next191/290-verify-283/VERDICT.md', '290 · verify 283'],
    ['Lane 272 r2d - focused delta recheck. Lena, Lena T. here. Recheck tmp/next191/272-mock-parity/272-r2d-259.patch', '272 r2d · focused delta recheck'],
  ])('r2e: a ONE-LINE brief\'s header ends at its first sentence, with its round suffix (verifier G1/G2): %s', (text, title) => {
    expect(workTaskTitle(text)).toBe(title)
  })

  it('r2e: a URL stays intact and a pointer that is not a whole clause stays (verifier G3/G4)', () => {
    expect(workTaskTitle('Check https://api.example.com/v2/docs.html for the new API.')).toBe('Check https://api.example.com/v2/docs.html for the new API')
    expect(workTaskTitle('Read README.md and fix the build.')).toBe('Read README.md and fix the build')
    expect(workTaskTitle('Read docs/guide/SETUP.md and fix the build.')).toBe('Read and fix the build')
  })

  it('a folder counts only for the lane the first line names', () => {
    expect(workTaskTitle('Uma, Lena T. here. Please verify lane 290: read tmp/next191/283-camera-fix/DELIVERY.md, write tmp/next191/290-verify-283/VERDICT.md')).toBe('290 · verify 283')
    expect(workTaskTitle('Uma, Lena T. here. Please verify lane 290: read tmp/next191/283-camera-fix/DELIVERY.md')).not.toMatch(/283 · camera fix|tmp\//)
  })

  it.each([
    ['Read docs/briefs/E2E-COVERAGE-2-BRIEF.md in full and follow it exactly: separate worktree on a new branch tests/e2e-round2', 'E2E coverage 2'],
    ['Read docs/briefs/SUBSCRIPTIONS-BRIEF.md in full and follow it exactly (product options + recommendation)', 'Subscriptions'],
    ['New task. Read docs/briefs/YEARLY-BLOG-INCENTIVE-BRIEF.md in full and follow it exactly (diagnosis with read-only prod numbers)', 'Yearly blog incentive'],
  ])('a <NAME>-BRIEF.md pointer names the task: %s', (text, title) => {
    expect(workTaskTitle(text)).toBe(title)
  })

  it('a pointer to any other file is skipped and no path survives (live-1001e)', () => {
    const t = workTaskTitle('BIG LEAD → Nora Z.: your brief is in .agent-state/BIGLEAD_INBOX.md (2026-10-01 ~07:10Z section). Read it and start with TASK 1 (the debug-ZIP library): rescue /tmp/birdbite-debug-zips FIRST')
    expect(t).toBe('Read it and start with TASK 1 (the debug-ZIP library)')
    expect(workTaskTitle('Execute per tmp/pricing-currency-20260929/G2_G3_RUNBOOK.md: the two price updates')).not.toMatch(/\/|\.md/)
    // the same pointer once cleanWorkText has stripped its absolute path, then a numbered part and a directory path
    expect(workTaskTitle("(If an earlier copy is above, it's the same.) BIG LEAD → Nora Z.: your brief is in /Users/a/Work/BirdBite/.agent-state/BIGLEAD_INBOX.md (section \"2026-10-01 ~07:10Z\" → Nora Z.). TASK 1: the permanent debug-ZIP library at ~/Work/BirdBite-captures/<uid>/<YYYY-MM>/, as sha256-verified COPIES. Never move"))
      .toBe('The permanent debug-ZIP library, as sha256-verified COPIES')
    expect(workTaskTitle('BIG LEAD → Nora Z.: read your brief in /Users/a/Work/BirdBite/.agent-state/BIGLEAD_INBOX.md (section "2026-10-01 ~07:10Z", "→ Nora Z."). Rescue the debug ZIPs first')).toBe('Rescue the debug ZIPs first')
    expect(workTaskTitle('Ship the delivery fix. Note: release259 now has fail-closed typed delivery (lane 278, claude-screen.ts), so build on it.')).toBe('Ship the delivery fix')
  })

  it('ordinary first words before a comma are not names (verifier)', () => {
    expect(workTaskTitle('Today, rerun the full gate under a HEAVY slot.')).toBe('Today, rerun the full gate under a HEAVY slot')
    expect(workTaskTitle('Please, verify the patch against 259.')).toBe('Please, verify the patch against 259')
    expect(workTaskTitle('Nils, 264 came back REJECTED. Fix the two findings.')).toBe('264 came back REJECTED')
  })
})
