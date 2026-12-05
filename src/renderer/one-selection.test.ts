import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * EXACTLY ONE TAB is the selection — and it is marked wherever it appears.
 *
 * The earlier wording of this rule was "exactly one ROW in the sidebar carries
 * the fill", which sounds the same and is not. The active pane can legitimately
 * appear in BOTH Recent and the project tree; marking it in both is one thing
 * shown twice, and suppressing it in one place only makes the human wonder
 * whether the two lists mean different things. What must never happen is two
 * DIFFERENT tab ids both looking selected — the AJ bug, where every project's
 * last-active tab claimed Tier 1.
 *
 * The hierarchy:
 *   active tab      — TIER 1: full-height accent rail + heavier full-strength
 *                     text, NO fill. One TAB, any number of rows showing it.
 *   project's last  — TIER 2: a pale fill and nothing else. Several on screen
 *                     at once; a hint about where you'd return, not a state.
 *                     Tree only — meaningless in a cross-project list.
 *   current project — SCOPE: weight + full-strength icon + containment rail
 *   group w/ active — weight only
 * Hover is not selection and keeps its own lighter treatment.
 *
 * The rail and the Tier-2 fill are TOKENS spelled in ONE place
 * (layouts/sidebarSlots), so the rail's contrast is measurable
 * (theme-contrast.test.ts), the treatment cannot drift by hand-tuning a
 * class, and the two lists are identical by construction rather than by copy.
 *
 * A render test can only check the components it mounts; this checks the whole
 * renderer, which is where the rule actually has to hold.
 */

const RENDERER = __dirname

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full))
      continue
    }
    if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$/.test(entry)) continue
    out.push(full)
  }
  return out
}

/** Every non-comment line applying `bg-[rgb(var(--<token>))]`, repo-wide. */
function applicationsOf(token: string): string[] {
  const needle = `bg-[rgb(var(--${token}))]`
  const hits: string[] = []
  for (const file of sourceFiles(RENDERER)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const trimmed = line.trim()
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return // comments explain it
        if (line.includes(needle)) hits.push(`${relative(RENDERER, file)}:${i + 1}`)
      })
  }
  return hits
}

describe('one selected background', () => {
  it('spells the TIER 1 fill in exactly one place', () => {
    // Tier 1 is rail + fill + weight. The fill was briefly retired in favour of
    // the rail alone; in use the row never looked picked, so it is back. What
    // matters now is the same thing that matters for every other tier cue: it
    // is spelled ONCE and both lists consume that constant, so the tree and
    // Recent cannot drift into looking like different states.
    const hits = applicationsOf('bg-selected')
    expect(hits, `--bg-selected must be spelled once, found: ${hits.join(', ')}`).toHaveLength(1)
    expect(hits[0]).toContain('sidebarSlots')
  })

  it('spells the Tier-1 rail in exactly one place', () => {
    // Not "one ROW is marked" — the selected TAB is marked wherever it appears,
    // so both the tree and Recent paint it. What must stay singular is the
    // TREATMENT: one constant, consumed by both, so they cannot drift into
    // looking like different states (TASK AU).
    const hits: string[] = []
    for (const file of sourceFiles(RENDERER)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*)/.test(line)) return
          if (/ACCENT_RAIL\s*=/.test(line)) hits.push(`${relative(RENDERER, file)}:${i + 1}`)
        })
    }
    expect(hits, `ACCENT_RAIL must be defined once, found: ${hits.join(', ')}`).toHaveLength(1)
    expect(hits[0]).toContain('sidebarSlots')
  })

  it('spells the TIER 2 hint in exactly one place too', () => {
    // The pale fill is one rung down, not a licence to sprinkle fills around:
    // a second surface adopting it would put the sidebar back to several rows
    // competing, just at a quieter volume.
    const hits = applicationsOf('bg-selected-weak')
    expect(hits, `--bg-selected-weak must be spelled once, found: ${hits.join(', ')}`).toHaveLength(1)
    expect(hits[0]).toContain('sidebarSlots')
  })

  it('keeps the TIER 2 hint out of the Recent list', () => {
    // "Where you'd land if you came back to THIS project" has no meaning in a
    // cross-project list. Several of them there would be exactly the competing
    // -selections problem the tier system exists to prevent.
    const recent = readFileSync(join(RENDERER, 'components/sidebar/RecentAgents.tsx'), 'utf8')
    expect(recent).not.toContain('SIDEBAR_ROW_RETURN_HINT')
    expect(recent).not.toContain('bg-selected-weak')
  })

  it('never gives a sidebar row an accent-tinted fill by hand', () => {
    // The fill is a TOKEN so its contrast is testable (theme-contrast.test.ts).
    // An ad-hoc bg-[rgb(var(--accent))]/N on a row would bypass that and
    // reintroduce a second filled row.
    const offenders: string[] = []
    for (const file of sourceFiles(RENDERER)) {
      if (!/sidebar|WorkspaceLayout/.test(file)) continue
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (line.trim().startsWith('//')) return
          if (/hover:bg-\[rgb\(var\(--accent\)\)\]/.test(line)) return // hover is fine
          // Drag-over is a momentary DROP affordance on the row under the
          // cursor — it exists only mid-drag and disappears on drop. The rule
          // is about resting state: at rest, exactly one row is filled.
          if (/dragOver|DragOver/.test(line)) return
          if (/[^:]bg-\[rgb\(var\(--accent\)\)\]\/\d/.test(line)) {
            offenders.push(`${relative(RENDERER, file)}:${i + 1}: ${line.trim().slice(0, 80)}`)
          }
        })
    }
    expect(offenders).toEqual([])
  })
})
