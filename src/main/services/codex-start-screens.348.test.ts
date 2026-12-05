import { describe, expect, it } from 'vitest'
import { CODEX_IDLE_SCREEN_KEYS, CODEX_START_SCREEN_TABLE, START_LINE_MIN, codexStartScreenTrace } from './codex-start-screens'
import { deriveStartScreenTable } from './codex-start-screens.testutil'

// release348 T-E1K2AY (review the agent, REVIEW-R2.md: "UserPromptSubmit" was on a recording but not in the hand-picked
// list). The table is the recordings: re-derived here from every CODEX_* fixture and pane C's bytes, it must equal the
// shipped one, and every recorded line must hold on its own. A new recording that is not in the table fails this file.

/** The block to paste into codex-start-screens.ts when the recordings change. */
function literal(recordings: Array<{ name: string; keys: string[] }>, idle: string[]): string {
  const q = (s: string) => JSON.stringify(s)
  return ['// GENERATED TABLE BEGIN (codex-start-screens.348.test.ts prints this block when the fixtures change)',
    'export const CODEX_START_SCREEN_TABLE: ReadonlyArray<{ name: string; keys: readonly string[] }> = [',
    ...recordings.flatMap((r) => [`  { name: ${q(r.name)}, keys: [`, ...r.keys.map((k) => `    ${q(k)},`), '  ] },']),
    ']', 'export const CODEX_IDLE_SCREEN_KEYS: readonly string[] = [', ...idle.map((k) => `  ${q(k)},`), ']',
    '// GENERATED TABLE END'].join('\n')
}

describe('the Codex start-screen table is derived from the recordings', () => {
  it('the shipped table equals the one derived from every recorded start screen (minus Codex\'s idle-screen lines)', async () => {
    const { recordings, idle } = await deriveStartScreenTable()
    const shipped = { recordings: CODEX_START_SCREEN_TABLE.map((r) => ({ name: r.name, keys: [...r.keys] })), idle: [...CODEX_IDLE_SCREEN_KEYS] }
    expect(shipped, `the recordings changed: paste this into codex-start-screens.ts\n${literal(recordings, idle)}\n`).toEqual({ recordings, idle })
  })

  it('every recorded line, drawn alone, is start-screen evidence', async () => {
    const { recordings } = await deriveStartScreenTable()
    const missed = recordings.flatMap((r) => r.keys.filter((k) => codexStartScreenTrace([k]) === null).map((k) => `${r.name}: ${k}`))
    expect(missed).toEqual([])
    expect(recordings.length, "ten CODEX_* fixtures and pane C").toBeGreaterThanOrEqual(11)
  })

  it('a piece of a recorded line, and a line reflowed across two, still holds', () => {
    expect(codexStartScreenTrace(['UserPromptSubmit'])).toMatch(/CODEX_HOOKS/)
    expect(codexStartScreenTrace(['stay disabled. Trusted project'])).toMatch(/RESTRICTED/)
    expect(codexStartScreenTrace(['  Hooks  eed'])).not.toBeNull()
  })

  it('Codex\'s idle screen lines, and lines shorter than START_LINE_MIN, are not evidence by themselves', () => {
    for (const k of CODEX_IDLE_SCREEN_KEYS) expect(codexStartScreenTrace([k]), k).toBeNull()
    expect(codexStartScreenTrace(['›', '0', '1.'].filter((l) => l.length < START_LINE_MIN))).toBeNull()
    expect(codexStartScreenTrace(['  ~/Work/HormesisWorkspace/tmp/codex-start-check/check-1133-775b/solo'])).toBeNull()
  })
})
