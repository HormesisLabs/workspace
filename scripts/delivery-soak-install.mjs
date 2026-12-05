/**
 * 324 delivery soak: the tree's OWN boot install (claude-config.ts `installIntoClaude({ withHooks: true,
 * onlyInstallIfMissing: true })`, exactly what src/main/index.ts runs at boot), pointed at the soak rig's Claude
 * settings instead of the founder's.
 *
 * Why the rig runs it and not the app: the soak's app is a SECONDARY instance (its own userData and port), and a
 * secondary refuses every global Claude config write (instance.ts assertPrimaryForGlobalWrite). So the soak bundles
 * the tree's claude-config.ts with esbuild (into a temp dir; the tree is never written), with `electron` and
 * `electron-log/main` stubbed (userData = the rig's userData, so the script lands at <userData>/hook-toast.js beside
 * the secondary's api-key), and runs it in a child node process before every app start, the way the primary's boot
 * does. The hook entries, the hook-toast.js script and the preserve-or-upgrade decision are therefore the tree's own:
 * release266 writes poll hooks with no `timeout` (and preserves them), 320 writes and upgrades to its 7-day timeout.
 *
 * The rig's Claude runs with `--settings <rig>/claude/settings.json --setting-sources project,local`, so these hooks
 * are the only Workspace hooks it loads (the founder's ~/.claude/settings.json is never read or written).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const ELECTRON_STUB = `
const path = require('path')
const ud = process.env.HW_SOAK_USERDATA
if (!ud) throw new Error('HW_SOAK_USERDATA unset')
module.exports = {
  app: {
    getPath: (n) => (n === 'logs' ? path.join(ud, 'logs') : ud),
    getAppPath: () => process.env.HW_SOAK_TREE,
    getVersion: () => '0.0.0-soak',
    isPackaged: false,
    on: () => {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { on: () => {}, handle: () => {} },
}
`
const LOG_STUB = `
const out = []
const say = (lvl) => (...a) => { out.push(lvl + ' ' + a.map(String).join(' ')) }
const scope = () => ({ info: say('info'), warn: say('warn'), error: say('error'), debug: () => {}, verbose: () => {} })
module.exports = { default: { scope, transports: { file: {}, console: {} }, info: say('info'), warn: say('warn'), error: say('error'), debug: () => {}, initialize: () => {} }, __out: out }
module.exports.scope = scope
`
const RUNNER = `
const { installIntoClaude } = require('./claude-config.cjs')
const args = JSON.parse(process.env.HW_SOAK_INSTALL_ARGS)
installIntoClaude({ withHooks: true, onlyInstallIfMissing: args.onlyInstallIfMissing, paths: { mcpJson: args.mcpJson, settings: args.settings } })
  .then((r) => { process.stdout.write(JSON.stringify(r)); process.exit(0) })
  .catch((e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1) })
`

/** Bundle <tree>/src/main/services/claude-config.ts with the stubs. Returns the bundle dir. */
export async function bundleInstaller(tree, outDir = mkdtempSync(join(tmpdir(), 'hw-soak-install-'))) {
  const { build } = await import(resolve(tree, 'node_modules/esbuild/lib/main.js'))
  writeFileSync(join(outDir, 'electron-stub.cjs'), ELECTRON_STUB)
  writeFileSync(join(outDir, 'electron-log-stub.cjs'), LOG_STUB)
  writeFileSync(join(outDir, 'run.cjs'), RUNNER)
  const stubs = {
    name: 'soak-stubs',
    setup(b) {
      b.onResolve({ filter: /^electron$/ }, () => ({ path: join(outDir, 'electron-stub.cjs') }))
      b.onResolve({ filter: /^electron-log(\/main)?$/ }, () => ({ path: join(outDir, 'electron-log-stub.cjs') }))
    },
  }
  await build({
    entryPoints: [resolve(tree, 'src/main/services/claude-config.ts')],
    bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: join(outDir, 'claude-config.cjs'),
    logLevel: 'silent', plugins: [stubs],
    // Native / optional modules a transitive import may name; the install never calls them.
    external: ['better-sqlite3', 'node-pty', 'fsevents'],
  })
  return outDir
}

/**
 * One boot install into the rig. `env` must already be hermetic (no HORMESIS_* of the launching pane). Never run as a
 * secondary (it would refuse) — the rig's own paths are the only targets, and HW_SOAK_USERDATA keeps the script and
 * key path inside the rig.
 */
export function runBootInstall({ bundleDir, tree, rig, env, onlyInstallIfMissing = true }) {
  const settings = join(rig.claudeDir, 'settings.json')
  const mcpJson = join(rig.claudeDir, 'mcp.json')
  const r = spawnSync(process.execPath, [join(bundleDir, 'run.cjs')], {
    cwd: bundleDir,
    encoding: 'utf8',
    env: { ...env, HW_SOAK_USERDATA: rig.userData, HW_SOAK_TREE: tree, HW_SOAK_INSTALL_ARGS: JSON.stringify({ settings, mcpJson, onlyInstallIfMissing }) },
    timeout: 60_000,
  })
  if (r.status !== 0) throw new Error(`boot install failed (${r.status}): ${(r.stderr || '').slice(0, 2000)}`)
  const report = JSON.parse(r.stdout)
  const written = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : null
  const hooks = written?.hooks ?? null
  return { report, settings, hooks, loadProblems: hookLoadProblems(hooks) }
}

/** `"<node>" "<script>" <kind> # marker` → { node, script }, for every Workspace hook command in `hooks`. */
export function hookScripts(hooks) {
  const out = new Map()
  for (const blocks of Object.values(hooks ?? {})) {
    for (const b of blocks ?? []) {
      for (const h of b.hooks ?? []) {
        const m = /^"([^"]+)"\s+"([^"]+hook-toast[^"]*)"\s+\w+/.exec(h.command ?? '')
        if (m) out.set(`${m[1]}\0${m[2]}`, { node: m[1], script: m[2] })
      }
    }
  }
  return [...out.values()]
}

/**
 * 324 r2: would Node LOAD each hook script the way Claude runs it? `node --check` parses it with the same module rules
 * as a real run (the nearest package.json's "type" decides CommonJS vs ESM) and runs none of it. Found by the 327
 * verifier: with --out inside the repo (package.json "type": "module") the rig's hook-toast.js loaded as ESM, failed
 * with "SyntaxError: Illegal return statement", every hook died, and the soak tested nothing. No hook scripts at all is
 * a problem too.
 */
export function hookLoadProblems(hooks) {
  const scripts = hookScripts(hooks)
  if (!scripts.length) return ['no Workspace hook command in the rig settings']
  const problems = []
  for (const { node, script } of scripts) {
    const r = spawnSync(node, ['--check', script], { encoding: 'utf8', timeout: 20_000 })
    if (r.status !== 0) problems.push(`${script} does not load with ${node}: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').slice(0, 6).join(' | ')}`)
  }
  return problems
}
