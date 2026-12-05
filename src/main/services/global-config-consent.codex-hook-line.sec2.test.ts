import { describe, expect, it, vi } from 'vitest'

/**
 * Security fix 2 (REVIEW-OUTSIDER-SECURITY-CODEX blocker 2, 359/BRIEF-SECURITY-FIXES.md): the consent list must say, at
 * the point the person decides, that the Codex hook can approve as well as report. In BOTH builds: the public flags as
 * shipped, and the flags `scripts/founder-build.mjs` (`patch`) turns on for a founder build.
 */
const mode = vi.hoisted(() => ({ founder: false }))
const FOUNDER_ON = new Set(['founderTools', 'officialProviderMarks', 'projectPulse', 'antigravity', 'programStatus', 'workspaceLink', 'agentGraphs'])
vi.mock('../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => mode.founder && FOUNDER_ON.has(String(k)) ? true : mode.founder && k === 'licensing' ? false : Reflect.get(t, k) }) }
})
vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-sec2-user-data', isPackaged: false } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./codex-config', async (orig) => ({
  ...(await orig<typeof import('./codex-config')>()),
  isCodexPresent: async () => true,
  codexConfigTargets: () => ({ config: '/h/.codex/config.toml', hooks: '/h/.codex/hooks.json', skill: '/h/.agents/skills/hormesis-workspace' }),
}))

import { describeGlobalConfigChanges } from './global-config-consent'
import { FEATURES } from '../../shared/feature-flags'

describe('security fix 2: the Codex hook line on the consent screen', () => {
  it.each([{ build: 'public', founder: false }, { build: 'founder', founder: true }])('$build build: says the hook can approve Workspace MCP calls and matching process-inspection commands without another Codex prompt', async ({ founder }) => {
    mode.founder = founder
    expect(FEATURES.founderTools).toBe(founder)
    const hooks = (await describeGlobalConfigChanges()).find((c) => c.path === '/h/.codex/hooks.json')
    expect(hooks?.change).toBe('Adds hooks that report when Codex asks for input or approval. If you trust this hook in Codex, it can approve Workspace MCP calls and matching process-inspection commands in Workspace panes without another Codex prompt.')
  })
})
