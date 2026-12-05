import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: true, getAppPath: () => '', getPath: () => '' } }))
vi.mock('./login-env', () => ({ getCachedLoginEnv: () => null }))
vi.mock('./api-auth', () => ({ getApiKey: () => 'k', getApiKeyPath: () => '/tmp/k' }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))

import { reclaimsDevServerEntry } from './mcp-server-entry'
import { mergeCodexConfig } from './codex-config'
import { PANE_ROUTE_ENV_VARS } from './pane-route'

// The paths of #129, as measured on the Windows 11 install.
const DEV = 'C:\\Users\\ada\\Work\\HormesisWorkspace\\dist\\mcp-server\\server.js'
const OWN = 'C:\\Users\\ada\\AppData\\Local\\Programs\\hormesis-workspace\\resources\\app.asar.unpacked\\dist\\mcp-server\\server.js'
const NODE = '/usr/local/bin/node' // absolute for path.isAbsolute on any host (the merge checks it)
const win = { packaged: true, platform: 'win32' as const, tempDirs: ['C:\\Users\\ada\\AppData\\Local\\Temp'] }

describe('549 #129: an installed app takes its agents back from a dev checkout\'s MCP server', () => {
  it('reclaims an entry on a dev checkout\'s dist/mcp-server/server.js', () => {
    expect(reclaimsDevServerEntry(DEV, OWN, win)).toBe(true)
  })

  it('keeps its own server, whatever the case or separators', () => {
    expect(reclaimsDevServerEntry(OWN.toLowerCase().replace(/\\/g, '/'), OWN, win)).toBe(false)
  })

  it('keeps a server the human pointed at, another installed copy, and everything in a dev run', () => {
    expect(reclaimsDevServerEntry('D:\\mine\\server.js', OWN, win)).toBe(false)
    expect(reclaimsDevServerEntry('D:\\Old\\resources\\app.asar.unpacked\\dist\\mcp-server\\server.js', OWN, win)).toBe(false)
    expect(reclaimsDevServerEntry(DEV, OWN, { packaged: false, platform: 'win32' })).toBe(false)
  })

  it('549 r2: never off Windows, and never from an app that runs in a temp folder', () => {
    const dev = '/Users/ada/Work/HormesisWorkspace/dist/mcp-server/server.js'
    const tail = 'Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js'
    expect(reclaimsDevServerEntry(dev, `/Applications/${tail}`, { packaged: true, platform: 'darwin' })).toBe(false)
    // Sonnet probe M1: a packaged primary run from a release tree under /private/tmp.
    expect(reclaimsDevServerEntry(dev, `/private/tmp/hw-1-release/${tail}`, { packaged: true, platform: 'darwin' })).toBe(false)
    const temp = 'C:\\Users\\ada\\AppData\\Local\\Temp'
    expect(reclaimsDevServerEntry(DEV, `${temp}\\hw-rig\\resources\\app.asar.unpacked\\dist\\mcp-server\\server.js`, { ...win, tempDirs: [temp] })).toBe(false)
    expect(reclaimsDevServerEntry(DEV, OWN, { ...win, tempDirs: [temp] })).toBe(true)
  })

  it('codex: the boot merge ("only if missing") re-points a working dev-checkout entry when packaged, and only then', () => {
    const raw = `[mcp_servers.hormesis-workspace]\ncommand = ${JSON.stringify(NODE)}\nargs = [${JSON.stringify(DEV)}]\nenv_vars = ${JSON.stringify([...PANE_ROUTE_ENV_VARS])}\n\n[mcp_servers.hormesis-workspace.env]\nHORMESIS_API_KEY = "k"\n`
    const desired = { command: NODE, args: [OWN], env: { HORMESIS_API_KEY: 'k' }, env_vars: [...PANE_ROUTE_ENV_VARS] }
    const fileExists = () => true
    const packaged = mergeCodexConfig(raw, desired, null, { onlyInstallIfMissing: true, fileExists, packaged: true, platform: 'win32' })
    expect(packaged.mcp).toBe('updated')
    expect(packaged.out).toContain(JSON.stringify(OWN))
    const dev = mergeCodexConfig(raw, desired, null, { onlyInstallIfMissing: true, fileExists, packaged: false, platform: 'win32' })
    expect(dev.mcp).toBe('unchanged')
  })
})
