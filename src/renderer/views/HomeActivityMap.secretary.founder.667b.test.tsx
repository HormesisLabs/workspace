/** 667b in founder mode: the same suite with the flags a founder build flips (`scripts/founder-build.mjs`): the name row
 *  reserves a different provider width under `officialProviderMarks`, and the project header gains the Pulse chip. */
import { expect, it, vi } from 'vitest'

vi.mock('../../shared/feature-flags', async importOriginal => {
  const real = await importOriginal<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true, officialProviderMarks: true, projectPulse: true, agentGraphs: true } }
})

it('runs with the founder flags on', async () => {
  const { FEATURES } = await import('../../shared/feature-flags')
  expect([FEATURES.founderTools, FEATURES.officialProviderMarks, FEATURES.projectPulse, FEATURES.agentGraphs]).toEqual([true, true, true, true])
})

await import('./HomeActivityMap.secretary.667b.test')
