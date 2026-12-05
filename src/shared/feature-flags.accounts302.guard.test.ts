import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * 302 (founder, 3 Oct): multiple Claude accounts ship in the PUBLIC build, under their own flag `accounts`. (Host
 * load and Workspace Health were founder-only then; since 381 their pills ride `hostHealth`, pinned in
 * host-health-flag.381.guard.test.ts.) This pins the
 * split in the source so a later surface cannot drift back behind the wrong flag:
 *  - no `FEATURES.founderTools` line gates an accounts surface (account chips, the move menu, plan usage);
 *  - every accounts surface is gated by `FEATURES.accounts`;
 *  - the switch path in main and the MCP server reads neither flag (it is the same in both builds);
 *  - founder-build.mjs never rewrites `accounts` (it is on in both builds as committed).
 */

const ROOT = join(__dirname, '..', '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** Code, not comments. */
const codeLines = (text: string) => text.split('\n').map((t, i) => ({ line: i + 1, text: t })).filter(({ text: t }) => !/^\s*(\/\/|\*|\/\*)/.test(t))

describe('302: the accounts / founderTools split', () => {
  const files = sources(join(ROOT, 'src'))

  it('scans a real tree', () => {
    expect(files.length).toBeGreaterThan(300)
  })

  it('no founderTools gate mentions an account, a move target or plan usage', () => {
    const hits = files.flatMap((f) => codeLines(readFileSync(f, 'utf8'))
      .filter(({ text }) => /FEATURES\.founderTools|\bfounderTools\b/.test(text))
      .filter(({ text }) => /account|planUsage|moveTarget|forPane/i.test(text.replace(/FEATURES\.accounts\b/g, '').replace(/\baccounts = true\b/, '').replace(/\(t !== 'accounts' \|\| accounts\)/, '')))
      .map(({ line, text }) => `${relative(ROOT, f)}:${line}: ${text.trim().slice(0, 120)}`))
    expect(hits).toEqual([])
  })

  it.each([
    ['src/renderer/components/shared/StatusBar.tsx', /\{FEATURES\.accounts && <AccountChips /],
    ['src/renderer/components/terminal/TerminalPane.tsx', /if \(FEATURES\.accounts && paneKind === 'claude' && claudeSessionId && paneId\)/],
    ['src/renderer/layouts/WorkspaceLayout.tsx', /if \(!FEATURES\.accounts\) return/],
    ['src/renderer/views/HomeActivityMap.tsx', /\{FEATURES\.accounts&&activityAgent\?\.accountLabel&&/],
    ['src/renderer/views/HomeActivityMap.tsx', /\{FEATURES\.accounts&&active\.agent\?\.accountLabel&&/],
    ['src/renderer/components/shared/SettingsOverlay.tsx', /tabsFor\(FEATURES\.licensing, FEATURES\.founderTools, FEATURES\.accounts\)/],
  ])('%s gates its accounts surface with FEATURES.accounts', (file, pattern) => {
    expect(read(file)).toMatch(pattern)
  })

  it('every "Enable usage" entry to plan usage is gated by FEATURES.accounts', () => {
    const src = read('src/renderer/components/shared/ThroughputInstruments.tsx')
    expect(src.match(/planUsage === 'off' && FEATURES\.accounts &&/g)).toHaveLength(3)
    expect(src).not.toMatch(/planUsage === 'off' && FEATURES\.founderTools/)
  })

  it('the Host and Workspace Health pills follow neither accounts flag nor founderTools (381: hostHealth)', () => {
    const bar = read('src/renderer/components/shared/StatusBar.tsx')
    expect(bar).toMatch(/\{FEATURES\.hostHealth && <HostChip \/>\}/)
    expect(bar).toMatch(/\{FEATURES\.hostHealth && <HealthPill \/>\}/)
  })

  it('the switch path in main and the MCP server reads no build flag', () => {
    const path = ['switch.ts', 'switch-host.ts', 'move-when-idle.ts', 'move-when-idle-host.ts', 'accounts-ipc.ts', 'profiles.ts', 'provision.ts']
      .map((n) => `src/main/services/accounts/${n}`)
    for (const f of [...path, 'mcp-server/server.ts']) expect(read(f), f).not.toMatch(/FEATURES\.(founderTools|accounts)/)
  })

  it('founder-build never rewrites the accounts flag', () => {
    expect(read('scripts/founder-build.mjs')).not.toMatch(/\baccounts:/)
  })
})
