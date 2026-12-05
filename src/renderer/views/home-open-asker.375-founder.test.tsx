import { vi } from 'vitest'
import { openAskerSpec } from './home-open-asker.375.shared'

// 375: founder build (founder-build.mjs flips founderTools, officialProviderMarks and agentGraphs).
vi.mock('../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../shared/feature-flags')>()
  return { ...m, FEATURES: { ...m.FEATURES, founderTools: true, officialProviderMarks: true, agentGraphs: true } }
})

openAskerSpec('founder')
