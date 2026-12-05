#!/usr/bin/env node
/**
 * Public build: signed, notarized + stapled DMGs and update ZIPs for Apple
 * Silicon AND Intel, plus one merged latest-mac.yml for the auto-update feed.
 * Rules live in scripts/public-release.mjs; this file only orchestrates.
 *
 *   HORMESIS_UPDATE_URL=https://hormesislabs.com/workspace/updates/ npm run dist:public
 *   npm run dist:public -- --pack-only    unsigned .app per arch in dist-pack/public-pack-<arch>/,
 *                                         for the x64 (Rosetta) smoke. No DMG, no feed. Never distribute.
 *   npm run dist:public -- --first-run    also run scripts/first-run-test.mjs on the host-arch DMG once it is
 *                                         notarized (opt-in: needs a GUI login session, about 2 minutes).
 *
 * Refuses (before building anything) without: a plain X.Y.Z version, the feed
 * HTTPS URL (or explicit GitHub option), a Developer ID identity, and a working notarytool keychain profile
 * (APPLE_KEYCHAIN_PROFILE, default "hormesis-notary"; FOUNDER-STEPS.md). The
 * profile is checked with `notarytool history`, which prints no secret; the
 * password stays in the keychain and is never read here.
 *
 * Uploads nothing. The output folder dist-pack/public/ holds exactly the files
 * a static host needs; see docs/RELEASING.md.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { fullThirdPartyLicenses } from './third-party-notices.mjs'
import { hermeticEnv } from './hermetic-env.mjs'
import { resolveSigningIdentity, cscNameFor, parseCodesignInfo, BUNDLE_ID } from './founder-signing.mjs'
import { enforceDiskFloor } from './disk-floor.mjs'
import { guiSessionProblem } from './first-run-lib.mjs'
import { ARCHES, DEFAULT_NOTARY_PROFILE, artifactNames, builderArgs, latestDownloadUrl, assertAppContent, assertAppText, assertNoProviderMarks, GENERIC_CONTENT_RULES, gateTestArgs, mergeMacFeeds, notaryEnv, packedArchViolations, publicVersion, releaseFeed, wrongArchBinaries } from './public-release.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 311: below 15 GB free the build refuses before anything is built.
enforceDiskFloor({ path: ROOT, what: 'public build' })
// js-yaml is electron-builder's own YAML reader/writer (4.x: `load` builds plain data only).
// Resolved through app-builder-lib, which depends on it, so no new dependency and no reliance on hoisting.
const require = createRequire(import.meta.url)
const yaml = createRequire(require.resolve('app-builder-lib/package.json'))('js-yaml')
const packOnly = process.argv.includes('--pack-only')
// 369: off by default until the first-run test is green on its own (the du-after-quit defect, lane 373).
const firstRun = process.argv.includes('--first-run')
if (firstRun && packOnly) throw new Error('--first-run tests the notarized DMG; --pack-only makes none')
// Before the build spends an hour: the first-run test needs the logged-in desktop session (not ssh or CI).
const firstRunRefused = firstRun ? guiSessionProblem() : null
if (firstRunRefused) throw new Error(`--first-run refused: ${firstRunRefused}`)
const HOST_ARCH = process.arch === 'arm64' ? 'arm64' : 'x64'

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts })
const out = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' }); return { code: r.status ?? 1, text: `${r.stdout ?? ''}${r.stderr ?? ''}` } }
const sha = (algo, file, enc) => createHash(algo).update(readFileSync(file)).digest(enc)

// ── Preflight: every refusal happens here, before anything is built ─────────
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const version = publicVersion(PKG.version)
const flags = readFileSync(join(ROOT, 'src/shared/feature-flags.ts'), 'utf8')
if (!/\n\s*licensing:\s*false,/.test(flags)) throw new Error('FEATURES.licensing must be false in a public build (the download is free)')
if (!/\n\s*founderTools:\s*false,/.test(flags)) throw new Error('FEATURES.founderTools must be false in a public build')
// 381: host health is a listed public feature (the landing page's feature map); its pills ride their own flag.
if (!/\n\s*hostHealth:\s*true,/.test(flags)) throw new Error('FEATURES.hostHealth must be true in a public build (host health is on the feature list)')
if (!/\n\s*officialProviderMarks:\s*false,/.test(flags)) throw new Error('FEATURES.officialProviderMarks must be false in a public build (no written permission to ship provider logos)')
// The names the app must never carry live in a PRIVATE file (never in the public repo: make-public-snapshot.mjs
// leaves this file out). Without it the text check would pass on nothing, so a release build refuses.
// 484: --pack-only (unsigned, never distributed) is what a source checkout without the file can build: generic rules only.
let CONTENT_RULES
let CONTENT_MASK
try {
  const { PRIVATE_CONTENT_RULES, PRIVATE_CONTENT_MASK } = await import('./founder-release-denylist.mjs')
  CONTENT_RULES = [...GENERIC_CONTENT_RULES, ...PRIVATE_CONTENT_RULES]
  CONTENT_MASK = PRIVATE_CONTENT_MASK
} catch {
  if (!packOnly) throw new Error('scripts/founder-release-denylist.mjs is missing: a public build must scan the packed app for private names (see docs/PUBLIC-RELEASE.md)')
  console.warn('  scripts/founder-release-denylist.mjs not found: --pack-only checks the generic content rules only')
  CONTENT_RULES = GENERIC_CONTENT_RULES
  CONTENT_MASK = (text) => text
}

let feed = null
let identity = null
let profile = null
if (!packOnly) {
  feed = releaseFeed(process.env)
  const listing = (() => { try { return execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }) } catch { return '' } })()
  identity = resolveSigningIdentity({ listing, env: process.env }).identity
  if (!identity) throw new Error('no Developer ID Application identity in the keychain (or CSC_NAME); a public build is never ad-hoc signed')
  profile = (process.env.APPLE_KEYCHAIN_PROFILE ?? '').trim() || DEFAULT_NOTARY_PROFILE
  const check = out('xcrun', ['notarytool', 'history', '--keychain-profile', profile])
  if (check.code !== 0) throw new Error(`notarytool keychain profile "${profile}" does not work (FOUNDER-STEPS.md step 3): ${check.text.split('\n').find(Boolean) ?? 'no output'}`)
}
console.log(`\n→ public ${version}  arches=${ARCHES.join('+')}  ${packOnly ? 'PACK-ONLY (unsigned, not for distribution)' : `feed=${feed.provider === 'generic' ? feed.url : `github:${feed.owner}/${feed.repo}`}  signing="${identity}"  notary profile="${profile}"`}\n`)

/** Native modules for one arch, then prove it with `file` (a cross-compile that silently built the host arch ships a broken app). */
function nativesFor(arch) {
  run('npx', ['electron-rebuild', '--only', 'better-sqlite3', '--force', '--arch', arch])
  run('node', ['scripts/patch-node-pty.mjs', '--arch', arch])
  const bins = ['node_modules/better-sqlite3/build/Release/better_sqlite3.node', 'node_modules/node-pty/build/Release/pty.node', 'node_modules/node-pty/build/Release/spawn-helper']
  const wrong = wrongArchBinaries(out('file', bins).text, arch)
  if (wrong.length) throw new Error(`native modules not built for ${arch}: ${wrong.join(', ')}`)
}

/** Every Mach-O in the packed app must be this arch (scripts/public-release.mjs packedArchViolations). */
function checkPackedArch(app, arch) {
  const wrong = packedArchViolations(app, arch)
  if (wrong.length) throw new Error(`${arch} app contains binaries it must not ship: ${wrong.join(', ')}`)
}

function findApp(dir) {
  const macDir = readdirSync(dir).find((d) => d.startsWith('mac'))
  const app = macDir && join(dir, macDir, 'Hormesis Workspace.app')
  if (!app || !existsSync(app)) throw new Error(`no packed app under ${dir}`)
  return app
}

/** Gatekeeper's own verdict, the one a stranger's Mac will reach. */
function verifyNotarized(app, dmg) {
  const exec = out('spctl', ['-a', '-vvv', '-t', 'exec', app])
  if (exec.code !== 0 || !/source=Notarized Developer ID/.test(exec.text)) throw new Error(`Gatekeeper rejects ${app}:\n${exec.text}`)
  for (const target of [app, dmg]) {
    const staple = out('xcrun', ['stapler', 'validate', target])
    if (staple.code !== 0) throw new Error(`no stapled ticket on ${target}:\n${staple.text}`)
  }
  const open = out('spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', dmg])
  if (open.code !== 0 || !/source=Notarized Developer ID/.test(open.text)) throw new Error(`Gatekeeper rejects ${dmg}:\n${open.text}`)
  const info = parseCodesignInfo(out('codesign', ['-dv', '--verbose=2', app]).text)
  const expectedTeam = identity.match(/\(([A-Z0-9]{10})\)$/)?.[1]
  if (!expectedTeam || info.teamId !== expectedTeam || info.identifier !== BUNDLE_ID || !info.signed || !info.hardenedRuntime) throw new Error(`unexpected signature on ${app}: ${JSON.stringify(info)}`)
}

// ── Gate, bundle, then one pack per arch ────────────────────────────────────
try {
  const notices = fullThirdPartyLicenses(ROOT, readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).text
  if (readFileSync(join(ROOT, 'THIRD_PARTY_LICENSES.txt'), 'utf8') !== notices) {
    throw new Error('Production licences changed: refresh THIRD_PARTY_LICENSES.txt before packaging')
  }
  if (!packOnly) {
    run('npm', ['run', 'typecheck'])
    run('npm', ['run', 'typecheck:strict'])
    run('npm', ['test', '--', ...gateTestArgs(process.env)], { env: hermeticEnv(process.env) })
  }
  run('npx', ['electron-vite', 'build'], { env: { ...process.env, HW_OFFICIAL_UPDATES: packOnly ? '0' : '1' } })
  // 280-r3: no provider logo artwork in the bundle while its switch is off (no written permission yet).
  console.log(`provider marks: ${JSON.stringify(assertNoProviderMarks(ROOT))}`)
  run('npm', ['run', 'test:mcp'], { env: hermeticEnv(process.env) })

  const release = join(ROOT, 'dist-pack', 'public-staging')
  if (!packOnly) { rmSync(release, { recursive: true, force: true }); mkdirSync(release, { recursive: true }) }
  const feeds = []
  const manifest = []
  for (const arch of ARCHES) {
    const outDir = `dist-pack/public-${packOnly ? 'pack-' : ''}${arch}`
    rmSync(join(ROOT, outDir), { recursive: true, force: true })
    nativesFor(arch)
    const env = packOnly
      ? { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
      : { ...notaryEnv(process.env, profile), CSC_NAME: cscNameFor(identity), CSC_IDENTITY_AUTO_DISCOVERY: 'false' }
    run('npx', builderArgs({ version, arch, feed, outDir, pack: packOnly }), { env })
    const app = findApp(join(ROOT, outDir))
    const names = artifactNames(version, arch)
    const dmg = join(ROOT, outDir, names.dmg)
    try {
      const packed = join(app, 'Contents', 'Resources', 'app.asar')
      if (require('@electron/asar').extractFile(packed, 'THIRD_PARTY_LICENSES.txt').toString('utf8') !== notices) {
        throw new Error('Packaged third-party licence text differs from the verified source')
      }
      checkPackedArch(app, arch)
      assertAppContent(app, { requireFrom: require, devDependencies: PKG.devDependencies })
      assertAppText(app, { requireFrom: require, rules: CONTENT_RULES, mask: CONTENT_MASK })
      if (!packOnly) {
        // electron-builder notarized + stapled the app before making the DMG/ZIP;
        // the DMG itself it only signed. Notarize and staple it here.
        run('xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', profile, '--wait'])
        run('xcrun', ['stapler', 'staple', dmg])
        verifyNotarized(app, dmg)
      }
    } catch (err) {
      // A refused arch leaves no public-named DMG/ZIP behind for anyone to pick up by hand.
      rmSync(join(ROOT, outDir), { recursive: true, force: true })
      throw err
    }
    if (packOnly) { console.log(`\n  • ${arch}: ${app}\n`); continue }

    feeds.push(yaml.load(readFileSync(join(ROOT, outDir, 'latest-mac.yml'), 'utf8')))
    for (const f of [names.dmg, names.zip, `${names.zip}.blockmap`]) {
      copyFileSync(join(ROOT, outDir, f), join(release, f))
      manifest.push({ file: f, arch, bytes: readFileSync(join(release, f)).length, sha256: sha('sha256', join(release, f), 'hex') })
    }
  }

  if (!packOnly) {
    const merged = mergeMacFeeds(feeds)
    // The feed must describe the bytes being uploaded: re-hash each ZIP from the release folder.
    for (const f of merged.files) {
      const file = join(release, f.url)
      if (sha('sha512', file, 'base64') !== f.sha512) throw new Error(`latest-mac.yml sha512 does not match ${f.url}`)
    }
    writeFileSync(join(release, 'latest-mac.yml'), yaml.dump(merged, { lineWidth: -1 }))
    const links = Object.fromEntries(ARCHES.map((a) => [a, latestDownloadUrl(feed, a)]))
    writeFileSync(join(release, 'RELEASE-MANIFEST.json'), JSON.stringify({ version, tag: `v${version}`, feed, identity, notarized: true, links, files: manifest, at: new Date().toISOString() }, null, 2) + '\n')
    const checksumFiles = [...manifest.map(m => m.file), 'latest-mac.yml', 'RELEASE-MANIFEST.json'].sort()
    writeFileSync(join(release, 'SHA256SUMS'), checksumFiles.map(f => `${sha('sha256', join(release, f), 'hex')}  ${f}\n`).join(''))
    const destination = join(ROOT, 'dist-pack', 'public')
    rmSync(destination, { recursive: true, force: true })
    renameSync(release, destination)
    const assets = [...checksumFiles, 'SHA256SUMS'].map((f) => `"dist-pack/public/${f}"`).join(' ')
    console.log(`\n✓ public ${version} built, notarized and stapled for ${ARCHES.join(' + ')} → dist-pack/public/`)
    if (firstRun) {
      // A new user's install, first launch, relaunch and update, on the exact DMG that ships (scripts/first-run-test.mjs).
      const evidence = join(ROOT, 'dist-pack', 'first-run', HOST_ARCH)
      rmSync(evidence, { recursive: true, force: true })
      run('node', ['scripts/first-run-test.mjs', '--dmg', join(destination, artifactNames(version, HOST_ARCH).dmg), '--out', evidence], { env: hermeticEnv(process.env) })
      console.log(`  First-run test (${HOST_ARCH}) passed → dist-pack/first-run/${HOST_ARCH}/report.json`)
    }
    console.log(`  Download links:\n${ARCHES.map((a) => `    ${a}: ${links[a]}`).join('\n')}`)
    if (feed.provider === 'generic') console.log(`  Upload dist-pack/public/ to ${feed.url}; upload latest-mac.yml last (docs/RELEASING.md).`)
    else console.log(`  Upload (founder, after the go):\n    gh release create v${version} --repo ${feed.owner}/${feed.repo} --title "Hormesis Workspace ${version}" --notes-file <notes.md> ${assets}\n`)
  }
} finally {
  // Leave the tree's native modules on the HOST arch: `npm run dev` and the
  // test suite load them next, and an x64 sqlite binding fails on arm64.
  try { nativesFor(HOST_ARCH) } catch (err) { console.error(`\n  ! could not restore ${HOST_ARCH} native modules: ${err.message}\n    run: npx electron-rebuild --only better-sqlite3 --force && npm run patch:pty\n`) }
}
