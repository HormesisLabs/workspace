import { expect, it } from 'vitest'
import { terminalFitKey } from './terminal-fit-key'

it('invalidates geometry reuse for font metrics, monitor scale and external terminal resizes', () => {
  const term = { cols: 120, rows: 40, options: { fontFamily: 'mono', fontSize: 13, lineHeight: 1, letterSpacing: 0, fontWeight: 400, fontWeightBold: 700 } }
  const key = terminalFitKey(800, 600, term, 2)
  expect(terminalFitKey(800, 600, { ...term }, 2)).toBe(key)
  for (const [width, height, dpr] of [[801, 600, 2], [800, 601, 2], [800, 600, 1]]) {
    expect(terminalFitKey(width, height, term, dpr)).not.toBe(key)
  }
  expect(terminalFitKey(800, 600, { ...term, cols: 119 }, 2)).not.toBe(key)
  expect(terminalFitKey(800, 600, { ...term, rows: 39 }, 2)).not.toBe(key)
  for (const options of [{ fontFamily: 'new' }, { fontSize: 14 }, { lineHeight: 1.2 }, { letterSpacing: 1 }, { fontWeight: 500 }, { fontWeightBold: 800 }]) {
    expect(terminalFitKey(800, 600, { ...term, options: { ...term.options, ...options } }, 2)).not.toBe(key)
  }
})
