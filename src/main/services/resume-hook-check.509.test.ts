import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkResumeNoHook, profilePaths, type ResumeHookDeps } from './resume-hook-check'

// 509 item 7: a pane moved between two account folders, resumed on the one without Workspace's hooks, never hears a
// message. Two real folders: A provisioned with the hooks, B without (provisioned before them, or edited since).
const MARKER = 'hormesis-workspace-toast'
const settingsHaveWorkspaceHooks = (settings: string, marker: string) => readFileSync(settings, 'utf8').includes(marker)
let dir: string, a: string, b: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw509-acct-'))
  a = join(dir, 'acct_a'); b = join(dir, 'acct_b')
  mkdirSync(a); mkdirSync(b)
  writeFileSync(join(a, 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ command: `node ${MARKER}.js` }] }] } }))
  writeFileSync(join(b, 'settings.json'), JSON.stringify({ permissions: { allow: [] } }))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function deps(over: Partial<ResumeHookDeps> = {}) {
  const told: Array<[string, string]> = []
  const installs: string[] = []
  const d: ResumeHookDeps = {
    pane: () => ({ paneId: 'pane-1', name: 'Nora C.' }),
    configDir: (id) => (id === 'acct_a' ? a : id === 'acct_b' ? b : null),
    paths: (cfg) => profilePaths(cfg, { mcpJson: join(dir, 'default.json'), settings: join(dir, 'default-settings.json') }),
    hooksInstalled: (settings) => settingsHaveWorkspaceHooks(settings, MARKER),
    install: vi.fn(async (paths) => { installs.push(paths.settings); writeFileSync(paths.settings, JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: MARKER }] }] } })); return { hooks: { status: 'installed' } } }),
    leadOf: () => ({ sessionId: 'lead-session' }),
    tell: async (s, t) => { told.push([s, t]) },
    log: () => {},
    ...over,
  }
  return { d, told, installs }
}

describe('509 item 7 · a resumed pane with no wake hook', () => {
  it('moved to an account folder WITHOUT the hooks: they are reinstalled there, and its lead is told it needs a restart', async () => {
    const { d, told, installs } = deps()
    const r = await checkResumeNoHook({ id: 's1', accountProfileId: 'acct_b', resumedForMs: 91_000 }, d)
    expect(r).toEqual({ hooks: 'reinstalled', told: true })
    expect(installs).toEqual([join(b, 'settings.json')])
    expect(settingsHaveWorkspaceHooks(join(b, 'settings.json'), MARKER)).toBe(true)
    expect(told).toHaveLength(1)
    expect(told[0][0]).toBe('lead-session')
    expect(told[0][1]).toMatch(/Nora C\. \(pane pane-1\) was resumed 91 s ago/)
    expect(told[0][1]).toMatch(/missing from its account folder .*acct_b.* reinstalled/)
  })

  it('moved to a folder WITH the hooks: nothing is written, and the lead is told to look at the pane', async () => {
    const { d, told, installs } = deps()
    expect(await checkResumeNoHook({ id: 's1', accountProfileId: 'acct_a', resumedForMs: 95_000 }, d)).toEqual({ hooks: 'present', told: true })
    expect(installs).toEqual([])
    expect(told[0][1]).toMatch(/installed in its account folder/)
  })

  it('an install that fails says so; no lead (or the pane is its own lead) is a log line only', async () => {
    const failing = deps({ install: async () => { throw new Error('secondary instance: not the primary') } })
    expect(await checkResumeNoHook({ id: 's1', accountProfileId: 'acct_b', resumedForMs: 91_000 }, failing.d)).toEqual({ hooks: 'missing', told: true })
    expect(failing.told[0][1]).toMatch(/could not be reinstalled \(secondary instance/)
    const alone = deps({ leadOf: () => undefined })
    expect(await checkResumeNoHook({ id: 's1', accountProfileId: 'acct_a', resumedForMs: 91_000 }, alone.d)).toEqual({ hooks: 'present', told: false })
    expect(alone.told).toEqual([])
  })
})
