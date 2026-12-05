/** 410 (alpha audit S2, tmp/next191/400-alpha-readiness/AREA-A.md): Settings copy a public user reads.
 *  (a) "including graphs" while graphs are off; (b) the "Claude & Codex" tab label wrapped onto two lines; (c) the notification
 *  setting named Notification Center / Action Center / libnotify on a Mac; (d) the hand-setup text was developer wording.
 *  Founder mode keeps its own wording. The tab row is measured in headless Chromium with the app's CSS. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appCss, chromiumBinary, inChromium } from '../../views/home/chromium-page.testutil'

const flags = vi.hoisted(() => ({ founderTools: false, agentGraphs: false }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const m = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...m, FEATURES: new Proxy(m.FEATURES, { get: (t, k) => (k === 'founderTools' || k === 'agentGraphs' ? flags[k] : t[k as keyof typeof t]) }) }
})

import { SettingsOverlay } from './SettingsOverlay'

function stub() {
  Object.assign(window.workspace, {
    projects: { scanRootInfo: async () => ({ root: '/Users/sam/Work', exists: false }) },
    settings: {
      get: async () => ({ general: {}, railway: { hasToken: false, hasWebhookSecret: false }, notifications: { nativeEnabled: true, minSeverity: 'info', muteAll: false } }),
      getMcpPaths: async () => ({ appPath: '/app', mcpEntry: '/app/server.js', mcpEntryDev: '/dev/server.js', nodeExecutable: '/usr/bin/node' }),
      getClaudeInstallStatus: async () => ({ mcp: 'installed', hooks: 'installed' }),
      getCodexInstallStatus: async () => ({ codexPresent: true, mcp: 'installed', notify: 'installed' }),
      getGlobalConfigConsent: async () => ({ answer: 'allowed', at: 1, secondary: false, codexPresent: true, changes: [{ path: '/Users/sam/.claude.json', change: 'Adds one MCP server' }] }),
    },
  })
}
const text = () => (document.body.textContent ?? '').replace(/\s+/g, ' ')
afterEach(() => { cleanup(); flags.founderTools = false; flags.agentGraphs = false })

describe('410 S2 · Settings copy', () => {
  it('public build, graphs off: the approval policy does not mention graphs; setting Claude up by hand is in plain words', async () => {
    stub()
    render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
    await screen.findByText(/Applies to new and resumed agents\./)
    expect(text()).not.toMatch(/including graphs/)
    expect(text()).toMatch(/Set up by hand: if you would rather edit ~\/\.claude\.json yourself, paste this into its mcpServers section\./)
    expect(text()).toMatch(/It points at the copy of Workspace you are running\./)
    expect(text()).not.toMatch(/Electron|bundled node|hand-edit/)
  })
  it('a build with graphs says so; founder mode keeps its developer wording', async () => {
    flags.founderTools = true; flags.agentGraphs = true
    stub()
    render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
    await screen.findByText(/Applies to new and resumed agents, including graphs\./)
    expect(text()).toMatch(/Manual install \(if you'd rather hand-edit ~\/\.claude\.json\)/)
    expect(text()).toMatch(/Uses Electron's bundled node/)
  })
  it('the notification setting names no operating system\'s parts', async () => {
    stub()
    render(<SettingsOverlay onClose={() => {}} initialTab="notifications" />)
    await screen.findByText('System notifications')
    expect(text()).toMatch(/show a notification from your system\. Clicking it brings Workspace forward\./)
    expect(text()).not.toMatch(/libnotify|Action Center|Notification Center/)
  })
})

describe.skipIf(!chromiumBinary)('410 S2b · rendered: every Settings tab label is one line', () => {
  it('public and founder tab rows at 1400 and 900 px: no label wraps, none is clipped, the row is one line', async () => {
    const pages: Array<{ html: string; width: number; height: number; mode: string }> = []
    for (const founder of [false, true]) {
      flags.founderTools = founder; flags.agentGraphs = founder
      stub()
      render(<SettingsOverlay onClose={() => {}} initialTab="mcp" />)
      await screen.findByText(/Applies to new and resumed agents/)
      const html = document.body.innerHTML; cleanup()
      const css = await appCss(html)
      for (const width of [1400, 900]) pages.push({ mode: founder ? 'founder' : 'public', width, height: 900, html: `<html data-theme="dark"><head><style>${css}</style></head><body style="margin:0">${html}</body></html>` })
    }
    const out = inChromium<{ mode: string; width: number; tabs: Array<{ label: string; lines: number; h: number; clipped: boolean }> }>(pages, `
      await page.setContent(input.html); await page.evaluate(() => document.fonts.ready)
      return page.evaluate(({ mode, width }) => ({ mode, width, tabs: [...document.querySelectorAll('nav button')].map(b => { const r = document.createRange(); r.selectNodeContents(b)
        return { label: b.textContent.trim(), lines: new Set([...r.getClientRects()].filter(q => q.width > 1).map(q => Math.round(q.top))).size, h: b.getBoundingClientRect().height, clipped: b.scrollWidth > b.clientWidth + 1 } }) }), { mode: input.mode, width: input.width })`)
    expect(out).toHaveLength(4)
    for (const o of out) {
      expect(o.tabs.map(t => t.label), `${o.mode} ${o.width}`).toContain('Claude & Codex')
      for (const t of o.tabs) expect([t.lines, t.h, t.clipped], `${o.mode} ${o.width} "${t.label}"`).toEqual([1, 24, false])
    }
  }, 120_000)
})
