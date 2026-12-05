/** the agent's lead-type r1 review (§32): "lead" must never overwrite the state channel. A lead's halo keeps the stroke
 *  and fill its state paints (needs-you ≠ waiting ≠ working); the lead tint applies only where no state paints. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(__dirname, 'working.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const leadRules = css.split('}').filter(r => /\[data-role='lead'\]/.test(r) && /home-map-halo/.test(r))

describe('lead styling leaves the state channel alone', () => {
  it('a lead halo rule sets a stroke only behind the full state/selection :not() (272: the --border-strong edge)', () => {
    for (const r of leadRules.filter(r => /stroke/.test(r)))
      for (const s of ['working', 'waiting', 'review', 'needs-you', 'failed', 'accepted']) expect(r, r.trim()).toContain(`[data-work='${s}']`)
  })
  it('the lead sheet excludes every state that paints its own fill', () => {
    const tint = leadRules.find(r => /fill/.test(r))!
    for (const state of ['working', 'waiting', 'review', 'needs-you', 'failed', 'accepted']) expect(tint, state).toContain(`[data-work='${state}']`)
    // Codex/Reviewer r2 review: the selection channel (selected .14, related, wait-depth) keeps its own fill on a lead too.
    for (const sel of ["[data-selected='true']", "[data-multiselected='true']", "[data-related='true']", '[data-wait-depth]']) expect(tint, sel).toContain(sel)
    expect(tint).toMatch(/:not\(/)
  })
})
