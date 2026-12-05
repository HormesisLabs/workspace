#!/usr/bin/env node
/**
 * Founder build — the paid gate off, a founder.N version, arm64 only.
 *
 * Temporarily patches the exact working-tree contents and restores them in
 * finally. Uncommitted changes are included in the build and preserved.
 * Concurrent edits are left intact, with originals backed up for recovery.
 *
 * Signing (docs/RELEASE-CHECKLIST.md "Founder builds — signing"): the app is
 * signed with the founder's Developer ID Application identity from the login
 * keychain — `CSC_NAME` names it, or the one such identity found there is
 * used. The certificate is never read or stored by this script; electron-builder
 * hands the name to codesign. Without an identity the build is ad-hoc signed
 * with the real bundle identifier (scripts/founder-afterpack.cjs) and the notes
 * must say "unsigned". Notarization is off for founder builds unless --notarize.
 *
 * Usage: npm run dist:founder [-- <number>] [-- --both-arch] [-- --graphs] [-- --no-mount] [-- --unsigned] [-- --notarize]
 *        [-- --previous-release <dir>] (required to forgive an unchanged test flake)
 *        [-- --no-delivery-soak]  (324: skips the real-Claude delivery gate; recorded in the signing record)
 *        [-- --no-codex-check]    (445: skips the real-Codex start/resume gate; recorded in the signing record)
 */
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir, loadavg, homedir } from 'node:os'
import { resolveSigningIdentity, parseCodesignInfo, parseDesignatedRequirement, describeSigning, cscNameFor, BUNDLE_ID } from './founder-signing.mjs'
import { runGate, sourceCommit, gateFingerprint, readPassRecord, writePassRecord, FULL_ARGS, releaseDiff } from './founder-gate.mjs'
import { hermeticEnv } from './hermetic-env.mjs'
import { assertAppContent, assertNoProviderMarks } from './public-release.mjs'
import { createRequire } from 'node:module'
import { enforceDiskFloor } from './disk-floor.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 311: below 15 GB free the build refuses BEFORE anything is patched or packed.
enforceDiskFloor({ path: ROOT, what: 'founder build' })
const PKG = resolve(ROOT, 'package.json')
const FLAGS = resolve(ROOT, 'src/shared/feature-flags.ts')
const originals = new Map([PKG, FLAGS].map(path => [path, readFileSync(path, 'utf8')]))
const patched = new Map()

const args = process.argv.slice(2)
const bothArch = args.includes('--both-arch')
const withGraphs = args.includes('--graphs')
const noMount = args.includes('--no-mount')
const unsigned = args.includes('--unsigned')
const notarize = args.includes('--notarize')
const explicit = args.find((a) => /^\d+$/.test(a))
const previousIndex = args.indexOf('--previous-release')
if (previousIndex >= 0 && (!args[previousIndex + 1] || args[previousIndex + 1].startsWith('--'))) throw new Error('--previous-release requires a directory')
const previousRelease = previousIndex >= 0 ? resolve(args[previousIndex + 1]) : undefined
// Compare the unpatched candidate to the unpatched release, before founder flags change.
const comparison = releaseDiff(ROOT, previousRelease)
let testGate = null

// 717: the app records the commit it was built from, so Workspace can tell which lanes are installed. Only from a
// clean tree (read before the version and flag patches): uncommitted changes are built too, and no commit names them.
process.env.HW_BUILD_COMMIT = sourceCommit(ROOT)

const run = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit' })
// Test runs get a hermetic env (212): a build started from a Workspace pane must
// not hand the pane's HORMESIS_* route (or CLAUDE_CONFIG_DIR / CODEX_HOME) to
// the suite, whose spawned scripts would then post to the live app.
const runTests = (cmd) => execSync(cmd, { cwd: ROOT, stdio: 'inherit', env: hermeticEnv(process.env) })

/** Next founder number = highest already sitting in dist-pack, plus one. */
function nextFounderNumber() {
  if (explicit) return Number(explicit)
  let max = 0
  try {
    for (const f of readdirSync(resolve(ROOT, 'dist-pack'))) {
      const m = f.match(/founder\.(\d+)/)
      if (m) max = Math.max(max, Number(m[1]))
    }
  } catch {
    /* no dist-pack yet */
  }
  return max + 1
}

function patch(version) {
  const pkg = readFileSync(PKG, 'utf8')
  const next = pkg.replace(/("version":\s*)"[^"]+"/, `$1"${version}"`)
  if (next === pkg) throw new Error('version string not found in package.json')
  patched.set(PKG, next)
  writeFileSync(PKG, next)

  const flags = readFileSync(FLAGS, 'utf8')
  // Founder builds: no licensing, and the founder's own tools (governor alarms,
  // Host/Health pills, Railway, Accounts) on. The public build ships the file as is.
  let nextFlags = flags.replace(/(\n\s*licensing:\s*)true(,)/, '$1false$2')
  if (!/\n\s*licensing:\s*false,/.test(nextFlags)) throw new Error('licensing flag not found in feature-flags.ts')
  nextFlags = nextFlags.replace(/(\n\s*founderTools:\s*)false(,)/, '$1true$2')
  if (!/\n\s*founderTools:\s*true,/.test(nextFlags)) throw new Error('founderTools flag not found in feature-flags.ts')
  // Founder requested official marks for private builds (5 Oct 2026). Older fixtures may omit the flag.
  nextFlags = nextFlags.replace(/(\n\s*officialProviderMarks:\s*)false(,)/, '$1true$2')
  // Project Pulse (360) ships in founder builds first (PM, 7 Oct). Older fixtures may omit the flag.
  nextFlags = nextFlags.replace(/(\n\s*projectPulse:\s*)false(,)/, '$1true$2')
  // Workspace link (529) ships in founder builds only (brief). Older fixtures may omit the flag.
  nextFlags = nextFlags.replace(/(\n\s*antigravity:\s*)false(,)/, '$1true$2')
  // OSC 7501 (579) soaks on the founder's fleet before a public build (PM, 5 Nov). Older fixtures may omit the flag.
  nextFlags = nextFlags.replace(/(\n\s*programStatus:\s*)false(,)/, '$1true$2')
  nextFlags = nextFlags.replace(/(\n\s*workspaceLink:\s*)false(,)/, '$1true$2')
  if (withGraphs) {
    nextFlags = nextFlags.replace(/(\n\s*agentGraphs:\s*)false(,)/, '$1true$2')
    if (!/\n\s*agentGraphs:\s*true,/.test(nextFlags)) throw new Error('agentGraphs flag not found')
  }
  patched.set(FLAGS, nextFlags)
  writeFileSync(FLAGS, nextFlags)
}

function revert() {
  const conflicts = []
  for (const [path, content] of patched) {
    const original = originals.get(path)
    if (readFileSync(path, 'utf8') === content) {
      writeFileSync(path, original)
    } else {
      const backup = resolve(mkdtempSync(resolve(tmpdir(), 'hormesis-founder-')), path === PKG ? 'package.json' : 'feature-flags.ts')
      writeFileSync(backup, original)
      conflicts.push(`Concurrent edit to ${path}; original saved to ${backup}. Restore the release version/licensing flags before committing.`)
    }
  }
  if (conflicts.length) throw new Error(conflicts.join('\n'))
}

/**
 * One vitest run: the default reporter for the console, the JSON reporter for
 * the gate's decision (scripts/founder-gate.mjs), and founder-gate-reporter.mjs
 * for the unhandled errors the JSON leaves out. `files` narrows a retry.
 */
function runSuite({ mode, files = [], args = FULL_ARGS }) {
  const dir = mkdtempSync(resolve(tmpdir(), 'hormesis-gate-'))
  const out = resolve(dir, 'vitest-report.json')
  const runFile = resolve(dir, 'gate-run.json')
  const reporter = resolve(ROOT, 'scripts/founder-gate-reporter.mjs')
  const r = spawnSync('npm', ['test', '--', ...args, '--reporter=default', '--reporter=json', `--outputFile.json=${out}`, `--reporter=${reporter}`, ...files], {
    cwd: ROOT, stdio: 'inherit', env: hermeticEnv(process.env, { FOUNDER_GATE_RUN_FILE: runFile }),
  })
  let report = null
  let unhandled = null
  try { report = JSON.parse(readFileSync(out, 'utf8')) } catch { /* no report: judged red */ }
  let failures = null
  try {
    const run = JSON.parse(readFileSync(runFile, 'utf8'))
    unhandled = run.unhandledErrors
    failures = run.failureEvidence ?? null // 390 r2: every failure of every failed file, or null (nothing re-verified)
  } catch { /* no record: a failed run is judged red */ }
  if (r.error) console.error(`  • ${mode} suite could not start: ${r.error.message}`)
  rmSync(dir, { recursive: true, force: true })
  return { exitCode: r.status ?? 1, report, unhandled, failures }
}

/**
 * 324 release gate: the delivery soak's short scenarios (A idle 2 min, D sleep → wake, G busy, H human draft; under
 * 10 min) on the tree just built. It runs its own secondary instance and its own isolated Claude panes, so it gets
 * the launching account (CLAUDE_CONFIG_DIR) but never the pane's HORMESIS_* route (the soak drops those itself).
 * A red soak fails the build. `--no-delivery-soak` skips it LOUDLY, for a build that cannot reach Claude at all;
 * the skip is written into the signing record so the release notes cannot miss it.
 */
const skipDeliverySoak = args.includes('--no-delivery-soak')
let deliverySoak = { ran: false, skipped: skipDeliverySoak }
function runDeliverySoak() {
  if (skipDeliverySoak) {
    console.log('\n  • !!! delivery soak SKIPPED (--no-delivery-soak): agent-to-agent delivery is NOT verified for this build !!!\n')
    return
  }
  const out = mkdtempSync(resolve(tmpdir(), 'hw-delivery-soak-gate-'))
  console.log(`\n  • delivery soak (short: A, D, G, H) → ${out}\n`)
  // The soak's Claude panes need a folder their account already trusts (it never answers a trust dialog); a release
  // tree under /private/tmp is not one. HW_SOAK_CWD_ROOT wins; else the founder's workspace repo, when it exists.
  const cwdRoot = process.env.HW_SOAK_CWD_ROOT || (existsSync(resolve(homedir(), 'Work/HormesisWorkspace')) ? resolve(homedir(), 'Work/HormesisWorkspace/tmp/delivery-soak') : undefined)
  // 509: HW_SOAK_ACCOUNT=<id|label> runs the soak's Claude on that Workspace account (its folder; no auth is copied).
  const soakAccount = process.env.HW_SOAK_ACCOUNT ? ['--account', process.env.HW_SOAK_ACCOUNT] : []
  const soak = spawnSync(process.execPath, [resolve(ROOT, 'scripts/delivery-soak.mjs'), '--short', '--tree', ROOT, '--out', out, ...soakAccount], {
    cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...(cwdRoot ? { HW_SOAK_CWD_ROOT: cwdRoot } : {}) },
  })
  deliverySoak = { ran: true, status: soak.status, cwdRoot: cwdRoot ?? null, report: resolve(out, 'report.md') }
  if (soak.status === 2) throw new Error(`delivery soak could not run (exit 2: a rig error, nothing was measured); see ${resolve(out, 'report.md')} and its timeline.jsonl`)
  // 509: exit 3 = only scenarios the account could not exercise (a receiver's first output was a usage/rate-limit stop).
  if (soak.status === 3) throw new Error(`delivery soak NOT EXERCISED (exit 3): the soak's Claude account is at its usage limit, so delivery was not measured for this build; re-run it with --account <id> on an account with quota (HW_SOAK_ACCOUNT), see ${resolve(out, 'report.md')}`)
  if (soak.status !== 0) throw new Error(`delivery soak failed (exit ${soak.status}): agent messages are not delivered by this build; see ${resolve(out, 'report.md')}`)
}

/**
 * 445 release gate: the Codex release check (scripts/codex-start-check.mjs) on the tree just built: real Codex panes in
 * their own secondary instance; fresh spawns take their brief, sleeping panes resume their OWN conversation by
 * message, unarchive and reveal, also after quit + reopen, and a Codex start that dies is recovered. A red check fails
 * the build; `--no-codex-check` skips it LOUDLY (a build host without Codex), written into the signing record.
 */
const skipCodexCheck = args.includes('--no-codex-check')
let codexCheck = { ran: false, skipped: skipCodexCheck }
function runCodexCheck() {
  if (skipCodexCheck) {
    console.log('\n  • !!! Codex release check SKIPPED (--no-codex-check): Codex start and resume are NOT verified for this build !!!\n')
    return
  }
  const out = mkdtempSync(resolve(tmpdir(), 'hw-codex-start-check-gate-'))
  console.log(`\n  • Codex release check (fresh spawn, sleep → wake, quit → reopen) → ${out}\n`)
  const cwdRoot = process.env.HW_SOAK_CWD_ROOT || (existsSync(resolve(homedir(), 'Work/HormesisWorkspace')) ? resolve(homedir(), 'Work/HormesisWorkspace/tmp/codex-start-check') : undefined)
  if (cwdRoot) mkdirSync(cwdRoot, { recursive: true })
  const check = spawnSync(process.execPath, [resolve(ROOT, 'scripts/codex-start-check.mjs'), '--tree', ROOT, '--out', out, ...(cwdRoot ? ['--cwd-root', cwdRoot] : [])], {
    cwd: ROOT, stdio: 'inherit', env: process.env,
  })
  codexCheck = { ran: true, status: check.status, cwdRoot: cwdRoot ?? null, report: resolve(out, 'report.md') }
  if (check.status === 2) throw new Error(`Codex release check could not run (exit 2: a rig error, nothing was measured); see ${resolve(out, 'report.md')} and its timeline.jsonl`)
  if (check.status !== 0) throw new Error(`Codex release check failed (exit ${check.status}): Codex agents do not start or resume correctly in this build; see ${resolve(out, 'report.md')}`)
}

/** Identity NAME only — from CSC_NAME or the keychain listing; hashes and certs never leave `security`. */
function signingIdentity() {
  let listing = ''
  if (!unsigned && !process.env.CSC_NAME) {
    try { listing = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }) } catch { listing = '' }
  }
  return resolveSigningIdentity({ listing, env: process.env, unsigned })
}

/** What the packed app is actually signed as (the truth for the notes + evidence). codesign reports on stderr. */
function inspectSignature(app) {
  const codesign = (...a) => { const r = spawnSync('codesign', a, { encoding: 'utf8' }); return `${r.stdout ?? ''}${r.stderr ?? ''}` }
  return { ...parseCodesignInfo(codesign('-dv', '--verbose=2', app)), designatedRequirement: parseDesignatedRequirement(codesign('-d', '-r-', app)) }
}

const n = nextFounderNumber()
const base = JSON.parse(readFileSync(PKG, 'utf8')).version.replace(/-founder\.\d+$/, '')
const version = `${base}-founder.${n}`
const signing = signingIdentity()
if (notarize && signing.identity && !(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID)) {
  throw new Error('--notarize needs APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD and APPLE_TEAM_ID in the environment')
}

console.log(`\n→ founder.${n}  (${version})  arch=${bothArch ? 'arm64+x64' : 'arm64'}  signing=${signing.identity ? `"${signing.identity}" (${signing.reason})` : `ad-hoc (${signing.reason})`}${notarize && signing.identity ? '  notarize=yes' : ''}\n`)

try {
  patch(version)
  // Cap test workers so packaging does not compete with the live agent fleet.
  run('npm run typecheck')
  // STRICT TOO. `typecheck` is `tsc --noEmit` on the app config; it does not
  // cover the test projects, so a TS6133 in a test file never blocked a founder
  // build. 182 shipped with exactly that -- a dead `import` in its own new
  // live-boot test -- and the gate was green. The check existed and its result
  // was never read, which is the same family as a check that reads nothing.
  run('npm run typecheck:strict')
  // Tests run on the PATCHED tree (flags as shipped), so the fingerprint is
  // taken here, after patch(). A green full run for this exact fingerprint is
  // recorded in .gate-pass/ and skips the suite next time. Unchanged failed files
  // get at most two isolated retries; all attempts reach signing JSON. Red still reverts.
  // A tsconfig the gate cannot fully resolve disables the cache (full run, no record).
  const gateFp = gateFingerprint(ROOT)
  if (comparison.problem) console.log(`  • ${comparison.problem}`)
  testGate = runGate({
    previousRelease,
    changedFiles: comparison.files,
    onRecord: record => {
      testGate = record
      mkdirSync(resolve(ROOT, 'dist-pack'), { recursive: true })
      writeFileSync(resolve(ROOT, `dist-pack/Hormesis Workspace-${version}-test-gate.json`), JSON.stringify(record, null, 2) + '\n')
    },
    fingerprint: gateFp.fingerprint,
    cacheDisabled: gateFp.cacheDisabled,
    root: ROOT,
    readRecord: (fp) => readPassRecord(ROOT, fp),
    writeRecord: (fp, record) => writePassRecord(ROOT, fp, { ...record, version }),
    runSuite,
    log: (line) => console.log(`\n  • ${line}\n`),
    loadavg,
    now: () => new Date().toISOString(),
  })
  run('npx electron-vite build')
  // 280-r3: no provider logo artwork in the bundle while its switch is off (no written permission yet).
  console.log(`  • provider marks: ${JSON.stringify(assertNoProviderMarks(ROOT))}`)
  runTests('npm run test:mcp')
  // 324: agent-to-agent delivery against the REAL app (this build, as a secondary instance) and the REAL claude CLI.
  // release265/266 shipped with every idle agent losing its wake hook after 600 s, behind green mocked tests (320).
  runDeliverySoak()
  runCodexCheck()
  // Without --force this is a no-op when better-sqlite3 already matches the
  // current Electron ABI, which is the common case across founder rebuilds.
  run('npx electron-rebuild --only better-sqlite3')
  // node-pty 1.1.0 leaks a /dev/ptmx fd per spawn (D27); the patch fixes the
  // source and rebuilds build/Release/pty.node, which loads before the leaky
  // prebuilds. Idempotent, and it fails the build rather than ship the leak.
  run('node scripts/patch-node-pty.mjs')
  // electron-builder.yml lists mac targets without arch lists ([dmg, zip]),
  // so the CLI arch flags decide. Founder builds want the DMG only: the ZIP
  // exists for the public auto-update feed (scripts/public-build.mjs), which
  // founder.N builds never read. A string mac.target REPLACES the yml list
  // (an array would be unioned with it: builder-util-runtime deepAssign).
  // --both-arch packs x64 with the host's (arm64) native modules; the public
  // build rebuilds them per arch, this path does not.
  // Signing: with an identity, electron-builder signs with hardened runtime +
  // resources/entitlements.mac.plist (electron-builder.yml) using CSC_NAME.
  // Without one, identity=null skips its signing and the afterPack hook
  // ad-hoc signs with the real bundle identifier instead.
  const signArgs = signing.identity
    ? ` -c.mac.notarize=${notarize ? 'true' : 'false'}`
    : ' -c.mac.identity=null -c.mac.notarize=false -c.afterPack=scripts/founder-afterpack.cjs'
  const env = signing.identity
    ? { ...process.env, CSC_NAME: cscNameFor(signing.identity), CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
    : { ...process.env, HORMESIS_FOUNDER_ADHOC: '1', CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
  execSync(`npx electron-builder --mac ${bothArch ? '--arm64 --x64' : '--arm64'} -c.mac.target=dmg${signArgs} --publish never`, { cwd: ROOT, stdio: 'inherit', env })
} finally {
  revert()
}

// Record what the packed app is signed as, next to the DMG, for the evidence file and the notes.
const packedApp = resolve(ROOT, 'dist-pack/mac-arm64/Hormesis Workspace.app')
// The packed app holds only what it loads (scripts/public-release.mjs appContentViolations). release224
// shipped src/, docs/, scripts/, configs and dist/src (compiled tests with real names) and nothing noticed.
for (const app of [packedApp, ...(bothArch ? [resolve(ROOT, 'dist-pack/mac/Hormesis Workspace.app')] : [])]) {
  assertAppContent(app, { requireFrom: createRequire(PKG), devDependencies: JSON.parse(readFileSync(PKG, 'utf8')).devDependencies })
}
const signed = inspectSignature(packedApp)
if (signed.identifier !== BUNDLE_ID) throw new Error(`packed app identifier is ${signed.identifier}, expected ${BUNDLE_ID}`)
if (signing.identity && !signed.signed) throw new Error(`asked to sign with "${signing.identity}" but the packed app is not Developer ID signed`)
const signingRecord = { version, identityName: signing.identity, reason: signing.reason, notarized: Boolean(notarize && signing.identity), ...signed, deliverySoak, codexCheck, testGate, at: new Date().toISOString() }
writeFileSync(resolve(ROOT, `dist-pack/Hormesis Workspace-${version}-signing.json`), JSON.stringify(signingRecord, null, 2) + '\n')
console.log(`\n  • ${describeSigning(signed)}\n  • designated requirement: ${signed.designatedRequirement ?? 'unknown'}\n`)

const dmg = resolve(ROOT, `dist-pack/Hormesis Workspace-${version}-arm64.dmg`)
if (noMount) {
  console.log(`\n✓ Built ${dmg}\n`)
  process.exit(0)
}
const volume = `/Volumes/Hormesis Workspace ${version}`

// Unmount any older founder volume so the Finder shows one obvious target.
for (const v of readdirSync('/Volumes')) {
  if (v.startsWith('Hormesis Workspace ') && v !== `Hormesis Workspace ${version}`) {
    try {
      execFileSync('hdiutil', ['detach', `/Volumes/${v}`, '-quiet'])
    } catch {
      /* in use — leave it */
    }
  }
}
execFileSync('hdiutil', ['attach', dmg, '-nobrowse'], { stdio: 'inherit' })

console.log(`\n✓ founder.${n} built and mounted at ${volume}\n`)
