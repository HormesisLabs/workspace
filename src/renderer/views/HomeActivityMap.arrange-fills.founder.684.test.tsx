/** 684 in founder mode: the same suite with the flags a founder build flips (`scripts/founder-build.mjs`), so card widths
 *  (official provider marks) and project headers (Pulse) are the founder's when Arrange packs. */
import { expect, it, vi } from 'vitest'

vi.mock('../../shared/feature-flags', async importOriginal => {
  const real = await importOriginal<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true, officialProviderMarks: true, projectPulse: true, agentGraphs: true } }
})

it('runs with the founder flags on', async () => {
  const { FEATURES } = await import('../../shared/feature-flags')
  expect([FEATURES.founderTools, FEATURES.officialProviderMarks, FEATURES.projectPulse, FEATURES.agentGraphs]).toEqual([true, true, true, true])
})

await import('./HomeActivityMap.arrange-fills.684.test')
