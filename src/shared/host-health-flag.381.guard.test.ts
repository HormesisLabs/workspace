import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import { FEATURES } from './feature-flags'

/**
 * 381 (founder card 64fc6ac6, 8 Oct): host health ships in the PUBLIC build under its own flag `hostHealth`; the
 * rest of the founder's tooling stays behind `founderTools`. This pins the split in the source:
 *  - the two status-bar pills ride `hostHealth`, on in the committed flags and never rewritten by a build script;
 *  - the report reaches a window only as this build may show it (`rendererHealthReport`), at all three exits;
 *  - `founderTools` gates exactly the surfaces listed here — a new gate is a decision, not a drift;
 *  - no extra sampling came with it: the governor reads the shared process snapshot (334b) and the pills poll nothing.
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
const code = (text: string) => text.split('\n').filter((t) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(t)).join('\n')

describe('381: the hostHealth / founderTools split', () => {
  it('hostHealth is on in the committed flags (both builds)', () => {
    expect(FEATURES.hostHealth).toBe(true)
    expect(read('src/shared/feature-flags.ts')).toMatch(/\n\s*hostHealth:\s*true,/)
  })

  it('no build script rewrites it, and the public build refuses a tree without it or with founderTools on', () => {
    expect(read('scripts/founder-build.mjs')).not.toMatch(/hostHealth/)
    const pub = read('scripts/public-build.mjs')
    expect(pub).toMatch(/if \(!\/\\n\\s\*hostHealth:\\s\*true,\/\.test\(flags\)\) throw new Error/)
    expect(pub).toMatch(/if \(!\/\\n\\s\*founderTools:\\s\*false,\/\.test\(flags\)\) throw new Error/)
  })

  it('the Host chip and the Workspace pill ride hostHealth, not founderTools', () => {
    const bar = read('src/renderer/components/shared/StatusBar.tsx')
    expect(bar).toMatch(/\{FEATURES\.hostHealth && <HostChip \/>\}/)
    expect(bar).toMatch(/\{FEATURES\.hostHealth && <HealthPill \/>\}/)
    expect(code(bar)).not.toMatch(/FEATURES\.founderTools/)
  })

  it('every way the report reaches a window goes through rendererHealthReport', () => {
    const index = read('src/main/services/workspace-health/index.ts')
    expect(index).toMatch(/export const rendererHealthReport = \(report: HealthReport\): HealthReport => \(FEATURES\.founderTools \? report : publicHealthReport\(report\)\)/)
    expect(index).toMatch(/publish: \(report\) => \{ const view = rendererHealthReport\(report\); for \(const win of BrowserWindow\.getAllWindows\(\)\) win\.webContents\.send\(IPC\.HEALTH_UPDATED, view\) \}/)
    const handlers = read('src/main/ipc/handlers.ts')
    expect(handlers).toMatch(/ipcMain\.handle\(IPC\.HEALTH_REPORT, \(\) => rendererHealthReport\(workspaceHealth\(\)\.report\(\)\)\)/)
    expect(handlers).toMatch(/ipcMain\.handle\(IPC\.HEALTH_REFRESH, async \(\) => rendererHealthReport\(await workspaceHealth\(\)\.evaluate\(\)\)\)/)
    // …and nothing else sends the report or the channel.
    const senders = sources(join(ROOT, 'src', 'main')).filter((f) => /IPC\.HEALTH_(UPDATED|REPORT|REFRESH)/.test(code(readFileSync(f, 'utf8')))).map((f) => relative(ROOT, f)).sort()
    expect(senders).toEqual(['src/main/ipc/handlers.ts', 'src/main/services/workspace-health/index.ts'])
  })

  it('founderTools gates exactly these surfaces', () => {
    const gates = sources(join(ROOT, 'src')).flatMap((f) => {
      const n = (code(readFileSync(f, 'utf8')).match(/FEATURES\.founderTools/g) ?? []).length
      return n ? [`${relative(ROOT, f)} ×${n}`] : []
    }).sort()
    expect(gates).toEqual([
      // /login intercept in a Claude pane.
      'src/main/services/accounts/login-intercept-host.ts ×1',
      // G1b A4: permission rules copied between Claude profiles (the 207 sync, a new profile's settings seed).
      'src/main/services/accounts/permission-sync.ts ×1',
      // 426: Help → "Record a 60 s performance profile…". The recorder port exists in founder builds only, and the menu
      // draws the item only when it has that port (app-menu.ts), so a public build has neither the item nor the code path.
      'src/main/services/app-menu-host.ts ×1',
      // G1 A1: Time Machine snapshot thinning without automatic cleanup turned on.
      'src/main/services/disk-keeper-host.ts ×1',
      // ALIGN r2 (1.0.7): the hook a user installs carries the typed prompt for a verified relay only in a founder build.
      'src/main/services/hook-toast-script.ts ×1',
      // The governor's alarms: red, clear, "janitor freed".
      'src/main/services/host-governor.ts ×3',
      // G1 A3 r2: a lane's gate command (an agent's shell line), dropped at create and refused at the run; a branch lane
      // keeps its merge check.
      'src/main/services/lanes/host.ts ×2',
      'src/main/services/lanes/routes.ts ×1',
      // G1b A11: the login shell's whole environment saved to disk (a public build saves PATH and launch metadata).
      'src/main/services/login-env.ts ×1',
      // 487: the performance snapshot refuses to start in a public build.
      'src/main/services/perf-snapshot/host.ts ×1',
      // G1 A2 r2: no agent from project files (.hormesis/agents): the supervisor's start, its tick, runNow and deliverTo,
      // the run-now and template routes, and the Secretary routing of a lead's notices.
      'src/main/services/perma-agents/host.ts ×1',
      'src/main/services/perma-agents/routes.ts ×4',
      'src/main/services/perma-agents/secretary-host.ts ×2',
      'src/main/services/perma-agents/supervisor.ts ×3',
      // ALIGN r2/r3 (1.0.7): what the founder's verified relay keeps of a human's typing: the composer snapshot, the
      // prompt record, the noted typed text, the verify itself, the noted pastes, and a founderQuote on queueInput (×6);
      // the snapshot's transcript read for the idle-clock shadow (×1, with idleClockV2).
      'src/main/services/pty-manager.ts ×7',
      // RC F3: a project's stored Railway ids and the Railway token (API route and IPC go through it).
      'src/main/services/railway-link.ts ×2',
      // G1 A10: Railway's GraphQL API, and a secret's Railway destination (at the request and at the use).
      'src/main/services/railway.ts ×1',
      // G1 A2 r3: restart recovery reads an old perma binding only where a supervisor runs; elsewhere an ordinary pane.
      'src/main/services/restart-resume/index.ts ×1',
      'src/main/services/secrets/routes.ts ×2',
      // G1 A9: the approval helper's model call (a tool-free Claude turn) when the setting is unset (×1).
      // B-8 (G3): the work drive (the founder's own SSD): a public build reads every project as internal (×2).
      'src/main/services/settings.ts ×3',
      // ALIGN r2 (1.0.7): the idle-clock shadow (its obligation scope and the dry archive read), founder diagnostics only.
      'src/main/services/tab-store.ts ×2',
      // B-8 (G3): the founder's own drive root, which every probe and listing of it asks for.
      'src/main/services/work-volume/core.ts ×1',
      // G1 A3 r2: a repository's hooks during Workspace's own git calls (core.hooksPath=/dev/null in a public build).
      'src/main/services/worker-trees/git-env.ts ×1',
      // G1 A3: the checkout's own node-pty repair script while dependencies are copied.
      'src/main/services/worker-trees/patch-deps.ts ×1',
      // Health's red toast, and which report a window reads.
      'src/main/services/workspace-health/index.ts ×2',
      // 487: the window answers the snapshot's heap samples only in a founder build.
      'src/preload/index.ts ×1',
      // The panel's Context row and its empty line; 487: the "Save performance snapshot" row.
      'src/renderer/components/shared/HealthPill.tsx ×3',
      // B-8: the Work drive field.
      'src/renderer/components/shared/ProjectSettingsOverlay.tsx ×1',
      // Settings → Railway, the MCP / Codex repair buttons and their hint; 410: the hand-setup text's developer wording
      // (its intro and its note), which a public user reads in plain words (settings-copy.ts).
      'src/renderer/components/shared/SettingsOverlay.tsx ×6',
      // 470: incident diagnostics for missing Home cards, logging only in founder builds.
      'src/renderer/views/HomeActivityMap.tsx ×1',
      // 439 (D5): the org's name only ("Hormesis Labs" in the founder build, neutral in the public one); shared keys
      // themselves ship in both builds.
      'src/shared/secrets.ts ×1',
    ])
  })

  it('no extra sampling: the governor lists processes from the shared snapshot and the pills start no timer of their own', () => {
    const governor = code(read('src/main/services/host-governor.ts'))
    expect(governor).toMatch(/const table = await readWinProcessTable\(\)/)
    expect(governor).toMatch(/ps: process\.platform === 'win32' \? winProcsReader\(\) : async \(\) => \(await readSharedProcessSnapshot\(\)\)\.rows/)
    expect(governor).not.toMatch(/run\('ps'|execFile\('ps'/)
    expect(code(read('src/renderer/components/shared/HostChip.tsx'))).not.toMatch(/setInterval|setTimeout|\.refresh\(/)
    expect(code(read('src/renderer/stores/workspaceHealth.ts'))).not.toMatch(/setInterval|setTimeout|\.refresh\(/)
    // The pill itself: its only timers live in the OPEN panel (the age tick, and the founder's Context row).
    const pill = code(read('src/renderer/components/shared/HealthPill.tsx'))
    expect(pill.match(/setInterval\(/g)).toHaveLength(2)
    expect(pill.slice(pill.indexOf('export function HealthPill()'))).not.toMatch(/setInterval|setTimeout/)
  })
})
