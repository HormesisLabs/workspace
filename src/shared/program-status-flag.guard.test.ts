import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, it, expect } from 'vitest'
import { FEATURES } from './feature-flags'

// 579: OSC 7501 is founder-first (PM, 5 Nov). The one entry point is the PTY stream: with the flag off nothing is answered and
// nothing is read, so `hung` and `statusSource` cannot arise. pty-manager-program-status.579.test.ts proves that at runtime.
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

describe('the programStatus flag (579)', () => {
  it('the public build has it off (a tree with founderTools off is the public one)', () => {
    if (!FEATURES.founderTools) expect(FEATURES.programStatus, 'public build: programStatus must stay false').toBe(false)
  })

  it('founder-build.mjs turns it on', () => {
    const script = read('scripts/founder-build.mjs')
    const flip = /nextFlags = nextFlags\.replace\(\/(.*programStatus.*)\/([a-z]*)\s*,\s*'\$1true\$2'\)/.exec(script)
    expect(flip, 'founder-build.mjs no longer flips programStatus').not.toBeNull()
    const re = new RegExp(flip![1]!, flip![2])
    const publicFlags = read('src/shared/feature-flags.ts').replace(/(\n\s*programStatus:\s*)true(,)/, '$1false$2')
    expect(publicFlags.replace(re, '$1true$2')).toMatch(/\n\s*programStatus:\s*true,/)
  })

  it('Pulse reads `hung` as a running turn in both its uses: the stall check and Interrupt and resume', () => {
    const host = read('src/main/services/pulse/host.ts')
    expect(host).toContain('const state = paneLivenessState(raw)')
    expect(host).toContain("if (paneLivenessState(state) !== 'working') return false")
  })

  it('the PTY stream is the only way in, and it checks the flag', () => {
    const pty = read('src/main/services/pty-manager.ts')
    expect(pty.match(/new ProgramStatusTracker\(\)/g)).toHaveLength(1)
    expect(pty).toMatch(/if \(FEATURES\.programStatus\) \{\n[^\n]*\n[^\n]*\n\s*for \(const reply of \(session\.programStatus \?\?= new ProgramStatusTracker\(\)\)/)
  })
})
