import { describe, expect, it } from 'vitest'
import { chromiumBinary, inChromium } from './chromium-page.testutil'

// 440 (the agent): `inChromium` hands its inputs to a child script on stdin. Read chunk by chunk with `raw += chunk`, each
// Buffer was decoded alone, so a multi-byte character split across a chunk boundary (64 KiB) arrived as two U+FFFD:
// release303's integration turned card-essentials.316r2 red that way ("the agent — Agent" → "the agent �� Agent").
// Here runs of '—' (3 bytes in UTF-8) longer than several chunks, after prefixes of 0, 1 and 2 bytes, so a boundary
// falls inside a character in at least one of them however the chunks align, plus a '·' (2 bytes) after each run.
describe.skipIf(!chromiumBinary)('440: inChromium delivers multi-byte text intact across stdin chunk boundaries', () => {
  it('every input string comes back byte for byte', () => {
    const inputs = [0, 1, 2].map(pad => ({ s: 'x'.repeat(pad) + '—'.repeat(70_000) + '·Ida C. — Agent·' }))
    const out = inChromium<string>(inputs, 'return input.s')
    expect(out).toHaveLength(3)
    out.forEach((s, i) => {
      expect(s.includes('�'), `input ${i}: no replacement character`).toBe(false)
      expect(s === inputs[i].s, `input ${i}: identical`).toBe(true)
    })
  }, 120_000)
})
