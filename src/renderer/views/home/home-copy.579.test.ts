import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { stateWord } from './home-copy'

// 579: the real app showed a lowercase `hung` beside Idle and Working: both word tables fall back to the raw state.
describe('the Home map says Not responding', () => {
  it('in the shared word table', () => {
    expect(stateWord('hung')).toBe('Not responding')
  })
  it('and in the map card\'s own table, which falls back the same way', () => {
    const source = readFileSync(join(process.cwd(), 'src/renderer/views/HomeActivityMap.tsx'), 'utf8')
    expect(source).toMatch(/const status = \(state: string\) => \(\{[^\n]*\bhung: 'Not responding'/)
  })
})
