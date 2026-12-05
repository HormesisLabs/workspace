/**
 * Public release helpers — pure, shared by scripts/public-build.mjs and its
 * tests (scripts/public-release.test.mjs). Nothing here touches the keychain,
 * the network or the tree; the build passes facts in and gets decisions out.
 *
 * Public builds differ from founder builds (scripts/founder-build.mjs) in four
 * ways, each enforced here rather than remembered:
 *   - VERSION: plain X.Y.Z (1.0.0, 1.0.1 …). A founder.N or any prerelease
 *     suffix is refused: update-notifier treats `-founder.N` as manual-update.
 *   - FEED: mandatory HTTPS HORMESIS_UPDATE_URL (generic static hosting).
 *     GitHub requires explicit HORMESIS_UPDATE_PROVIDER=github; no fallback.
 *   - ARCH: one run per arch (arm64, x64), native modules rebuilt for that arch
 *     and checked with `file` before packing. Not universal: npmRebuild is off,
 *     so a universal pack would merge two copies of the SAME host-arch .node.
 *   - NOTARIZED: electron-builder only warns and skips when it finds no notary
 *     credentials, and never notarizes the DMG. The build requires a notarytool
 *     keychain profile and notarizes + staples the DMG itself.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const ARCHES = ['arm64', 'x64']
export const DEFAULT_NOTARY_PROFILE = 'hormesis-notary'
const FILE_ARCH = { arm64: 'arm64', x64: 'x86_64' }

/** Public versions are X.Y.Z only. Returns the version or throws why not. */
export function publicVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
    throw new Error(`public builds need a plain X.Y.Z version in package.json (got "${version}"); founder.N and prerelease suffixes are for founder builds`)
  }
  return version
}

/** The feed repo from the environment, or throw. Names only; no token is read. */
export function releaseRepo(env) {
  const owner = (env.HORMESIS_RELEASE_OWNER ?? '').trim()
  const repo = (env.HORMESIS_RELEASE_REPO ?? '').trim()
  const missing = [!owner && 'HORMESIS_RELEASE_OWNER', !repo && 'HORMESIS_RELEASE_REPO'].filter(Boolean)
  if (missing.length) throw new Error(`set ${missing.join(' and ')} to the PUBLIC GitHub repo that hosts the releases; there is no default`)
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) throw new Error(`not a GitHub owner/repo: "${owner}/${repo}"`)
  return { owner, repo }
}

export function releaseFeed(env) {
  const provider = (env.HORMESIS_UPDATE_PROVIDER ?? 'generic').trim()
  if (provider === 'github') return { provider, ...releaseRepo(env) }
  if (provider !== 'generic') throw new Error(`unsupported update provider: ${provider}`)
  const value = (env.HORMESIS_UPDATE_URL ?? '').trim()
  if (!value) throw new Error('set HORMESIS_UPDATE_URL to the public HTTPS update folder; there is no default')
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('HORMESIS_UPDATE_URL must be HTTPS, without credentials, query or fragment')
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return { provider, url: url.href }
}

/** Artifact names, literal per arch. `${arch}` is not used: electron-builder
 *  expands it to "" for its default arch (x64). The DMG name carries no version
 *  so /releases/latest/download/<name> is a stable link for the page; "arm64"
 *  in a name is exactly what MacUpdater.filterFilesForArch keys on. */
export function artifactNames(version, arch) {
  if (!ARCHES.includes(arch)) throw new Error(`unknown arch ${arch}`)
  return { dmg: `Hormesis-Workspace-${arch}.dmg`, zip: `Hormesis-Workspace-${version}-${arch}-mac.zip` }
}

/** The page's download link for one arch: stable across releases. */
export function latestDownloadUrl(feed, arch) {
  const name = artifactNames('0.0.0', arch).dmg
  if (feed.provider === 'generic') return new URL(name, feed.url).href
  return `https://github.com/${feed.owner}/${feed.repo}/releases/latest/download/${name}`
}

/**
 * electron-builder CLI args for one arch (execFileSync, no shell: the `${ext}`
 * macro reaches electron-builder verbatim). `pack: true` = an unsigned .app in
 * a folder, for the smoke only: no DMG, no feed, never distributed.
 */
export function builderArgs({ version, arch, feed, outDir, pack = false }) {
  const names = artifactNames(version, arch)
  const common = [`--${arch}`, `-c.directories.output=${outDir}`, '--publish', 'never']
  if (pack) return ['electron-builder', '--mac', 'dir', ...common, '-c.mac.identity=null', '-c.mac.notarize=false']
  return [
    'electron-builder', '--mac', ...common,
    '-c.mac.notarize=true',
    '-c.dmg.sign=true',
    `-c.dmg.artifactName=${names.dmg}`,
    `-c.mac.artifactName=${names.zip.replace(/\.zip$/, '.${ext}')}`,
    ...(feed.provider === 'generic'
      ? ['-c.publish.provider=generic', `-c.publish.url=${feed.url}`]
      : ['-c.publish.provider=github', `-c.publish.owner=${feed.owner}`, `-c.publish.repo=${feed.repo}`, '-c.publish.releaseType=release']),
  ]
}

/**
 * Environment for electron-builder: the notary keychain PROFILE only. The other
 * credential routes electron-builder checks first (Apple ID + password, API key)
 * are removed so the profile is what is used, deterministically.
 */
export function notaryEnv(env, profile) {
  const next = { ...env, APPLE_KEYCHAIN_PROFILE: profile }
  for (const k of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) delete next[k]
  return next
}

/**
 * `file <paths…>` output → the Mach-O paths with no slice for `arch`. A
 * universal binary prints one line per slice ("… (for architecture x86_64)"),
 * so lines are grouped by path and a path passes when any line names the arch.
 */
export function wrongArchBinaries(fileOutput, arch) {
  const want = new RegExp(`\\b${FILE_ARCH[arch]}\\b`)
  const byPath = new Map()
  for (const line of fileOutput.split('\n')) {
    if (!line.includes('Mach-O')) continue
    const path = line.replace(/ \(for architecture [\w]+\)/, '').split(':')[0].trim()
    byPath.set(path, (byPath.get(path) ?? false) || want.test(line.slice(line.indexOf(':'))))
  }
  return [...byPath].filter(([, ok]) => !ok).map(([path]) => path)
}

/**
 * Merge the per-arch latest-mac.yml files (already parsed) into one feed.
 * `files` from both; the legacy top-level path/sha512 point at the x64 ZIP,
 * which every Mac can run. The DMG entries are dropped: the updater installs
 * from the ZIP, and stapling rewrites the DMG after its hash was recorded.
 */
export function mergeMacFeeds(feeds) {
  if (feeds.length !== ARCHES.length) throw new Error(`expected ${ARCHES.length} per-arch feeds, got ${feeds.length}`)
  const versions = new Set(feeds.map((f) => f.version))
  if (versions.size !== 1) throw new Error(`per-arch feeds disagree on version: ${[...versions].join(', ')}`)
  const files = feeds.flatMap((f) => f.files ?? []).filter((f) => f.url.endsWith('.zip'))
  const arm = files.filter((f) => f.url.includes('arm64'))
  const intel = files.filter((f) => !f.url.includes('arm64'))
  if (arm.length !== 1 || intel.length !== 1) throw new Error(`need exactly one arm64 and one x64 ZIP in the feed, got ${arm.length} + ${intel.length}`)
  const releaseDate = feeds.map((f) => f.releaseDate).sort().at(-1)
  return { version: feeds[0].version, files: [...arm, ...intel], path: intel[0].url, sha512: intel[0].sha512, releaseDate }
}

/** Every regular file under `dir`; symlinks are not followed (framework Versions/Current links point inside the bundle). */
function regularFiles(dir) {
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...regularFiles(p))
    else if (e.isFile()) out.push(p)
  }
  return out
}

/** Binaries a mac app must never ship, whatever their arch: node-pty's prebuilds are the UNPATCHED addon
 *  (ptmx leak), a silent fallback if build/Release fails to load, and the other arch's are dead weight. */
export const FORBIDDEN_IN_MAC_APP = [/\/node_modules\/node-pty\/prebuilds\//]

/**
 * What a packed .app ships that it must not: every Mach-O ANYWHERE in the bundle (main binary, Frameworks,
 * helpers, app.asar.unpacked — nothing skipped) that has no slice for `arch`, plus any FORBIDDEN_IN_MAC_APP
 * path. Non-Mach-O files (PE prebuilds, scripts, assets) are only subject to the forbidden list.
 */
export function packedArchViolations(app, arch) {
  const files = regularFiles(app)
  const forbidden = files.filter((f) => FORBIDDEN_IN_MAC_APP.some((re) => re.test(f)))
  const foreign = []
  for (let i = 0; i < files.length; i += 200) {
    foreign.push(...wrongArchBinaries(execFileSync('file', files.slice(i, i + 200), { encoding: 'utf8', maxBuffer: 64 << 20 }), arch))
  }
  return [...new Set([...forbidden, ...foreign])]
}

// ── r3 (26–27 Sep): what the app may contain, checked on the PACKED app ──────
// 224 shipped the whole project (src/, docs/, scripts/, tests, configs, dist/src compiled tests with real
// names) because a mac `files` list with only exclusions made electron-builder prepend "**/*". A config
// can drift again; the packed asar cannot lie, so every build checks it against this allowlist.
export const APP_ALLOW = {
  dist: ['main', 'preload', 'renderer', 'mcp-server'],
  resources: [/^icon\./, 'skill', 'agent-handbook'],
}
const FORBIDDEN_SEGMENT = new Set(['src', 'docs', 'scripts', 'tests', 'test', '__tests__', 'tmp', '.gate-pass', '.hormesis'])
const FORBIDDEN_NAME = /\.(test|spec)\.[cm]?[jt]sx?$|\.tsbuildinfo$|\.map$/

/**
 * Pure: packed paths ('/dist/main/index.js', relative to the asar root or app.asar.unpacked) → the ones that
 * must not ship, grouped ({ '/src': 1510, '/dist/src': 2819, … }). Allowed: /package.json,
 * /dist/{main,preload,renderer,mcp-server}/…, /resources/{icon.*,skill,agent-handbook}…, and /node_modules/<pkg>
 * for any package that is not a devDependency. Outside node_modules, a src/docs/scripts/tests/tmp segment or
 * a *.test.* / *.spec.* / *.tsbuildinfo name is refused even inside an allowed directory.
 */
export function appContentViolations(paths, { devDependencies = {} } = {}) {
  const dev = new Set(Object.keys(devDependencies))
  const bad = {}
  // Group key: the top segment, or two under the allowed roots (so '/dist/src', '/node_modules/vitest', but '/scripts').
  const flag = (segs) => { const key = '/' + segs.slice(0, segs[0] in APP_ALLOW || segs[0] === 'node_modules' ? 2 : 1).join('/'); bad[key] = (bad[key] ?? 0) + 1 }
  const allowedIn = (list, name) => list.some((a) => (typeof a === 'string' ? a === name : a.test(name)))
  for (const p of paths) {
    const segs = p.split('/').filter(Boolean)
    if (segs.length === 0) continue
    const [top, second] = segs
    if (top === 'node_modules') {
      if (!second) continue
      const pkg = second.startsWith('@') && segs[2] ? `${second}/${segs[2]}` : second
      if (dev.has(pkg)) flag(segs)
      continue
    }
    if (segs.some((s) => FORBIDDEN_SEGMENT.has(s)) || FORBIDDEN_NAME.test(segs.at(-1))) { flag(segs); continue }
    if (segs.length === 1) { if (['package.json', 'LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.txt'].includes(top) || top in APP_ALLOW) continue; flag(segs); continue }
    if (!(top in APP_ALLOW) || !allowedIn(APP_ALLOW[top], second)) flag(segs)
  }
  return bad
}

/** The packed app's content: every asar entry plus every file under app.asar.unpacked, as '/…' paths. */
export function packedAppPaths(app, requireFrom) {
  const resources = join(app, 'Contents/Resources')
  const asar = requireFrom('@electron/asar')
  const inAsar = asar.listPackage(join(resources, 'app.asar'), { isPack: false })
  const unpackedDir = join(resources, 'app.asar.unpacked')
  let unpacked = []
  try { unpacked = regularFiles(unpackedDir).map((f) => f.slice(unpackedDir.length)) } catch { /* no unpacked dir */ }
  return [...inAsar, ...unpacked]
}

/** Throws a summary naming every forbidden group, the way a release gate must: loud and specific. */
export function assertAppContent(app, { requireFrom, devDependencies }) {
  const bad = appContentViolations(packedAppPaths(app, requireFrom), { devDependencies })
  const groups = Object.entries(bad).sort((a, b) => b[1] - a[1])
  if (groups.length) {
    const total = groups.reduce((n, [, c]) => n + c, 0)
    throw new Error(`packed app ships ${total} file(s) outside the allowlist (dist/{main,preload,renderer,mcp-server}, resources/{icon.*,skill,agent-handbook}, package.json, production node_modules):\n${groups.map(([k, c]) => `    ${k}  ×${c}`).join('\n')}\n  in ${app}`)
  }
}

// ── r4 (27 Sep): what the allowed files CONTAIN ──────────────────────────────
// r3 fixed WHICH files ship; the verifier then found what the allowed files carried: the mcp-server TS
// inside a sourcemap, a real SSH host id in a UI hint, the founder's e-mail, other products' names and
// tmp/ paths in bundle comments and skill prose. This scans every packed text file outside node_modules
// (third-party code is not ours to rewrite; its hits were measured as false positives).
//
// GENERIC rules live here (they name nobody). Rules that name people, customers or other products live in
// scripts/founder-release-denylist.mjs, which build_public.py's `scripts/founder-*` EXCLUDE keeps out of
// the public repo: a public denylist would itself publish what it guards.
export const GENERIC_CONTENT_RULES = [
  // Lane/brief paths and real build trees. NOT the product's documented scratch convention
  // (`/private/tmp/hw-<lane>-<HHMMSS>`, `hormesis-founder-<N>`, `/private/tmp/hw-nm/`): scratch GC and
  // lane copies are features, and their tool prose teaches agents that placeholder form. Nor
  // `tmp/handoff/<your name>.md`: the context-rotation hand-off path the app itself asks agents to write.
  ['internal.tmp-path', /tmp\/next\d+|tmp\/launch|tmp\/demo|\/tmp\/hw-\d{3}|hormesis-founder-\d{3}/],
  ['pii.home-path', /\/Users\/(?!x\/|me\/|you\/|name\/|username\/|<)[A-Za-z0-9_.-]+/],
  // Real Claude account profile ids are acct_<random>; `acct_default_claude` is the app's own constant.
  ['pii.account-id', /acct_(?!default_)[a-z0-9]{6,}/],
  ['internal.sourcemap', /"sourcesContent"\s*:/],
]
const BINARY_EXT = /\.(png|icns|ico|jpe?g|gif|webp|woff2?|ttf|otf|node|wasm|zip|gz|dylib)$/i

/** Pure: [{ path, text }] × [[name, RegExp]] → { rule: { files: [path…], hits } }. Matched text is never returned.
 *  `mask` (optional) rewrites each file's text before ANY rule runs, keeping its length: the private denylist uses it to blank
 *  the one allowed address so the rules themselves never change (scripts/founder-release-denylist.mjs). */
export function contentViolations(files, rules, { mask } = {}) {
  const out = {}
  for (const { path, text: raw } of files) {
    const text = mask ? mask(raw) : raw
    if (text.length !== raw.length) throw new Error(`content mask changed the length of ${path}`)
    for (const [name, re] of rules) {
      const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
      const n = (text.match(g) ?? []).length
      if (n) { const r = (out[name] ??= { files: [], hits: 0 }); r.files.push(path); r.hits += n }
    }
  }
  return out
}

/** Every packed text file outside node_modules: asar entries (read through @electron/asar) + app.asar.unpacked. */
export function packedTextFiles(app, requireFrom) {
  const resources = join(app, 'Contents/Resources')
  const asar = requireFrom('@electron/asar')
  const archive = join(resources, 'app.asar')
  const files = []
  const keep = (p) => !p.startsWith('/node_modules/') && !BINARY_EXT.test(p)
  const unpackedDir = join(resources, 'app.asar.unpacked')
  let unpacked = []
  try { unpacked = regularFiles(unpackedDir) } catch { /* none */ }
  const unpackedPaths = new Set(unpacked.map((f) => f.slice(unpackedDir.length)))
  for (const p of asar.listPackage(archive, { isPack: false })) {
    // The asar also lists its unpacked entries; those are read from disk below, once.
    if (!keep(p) || unpackedPaths.has(p)) continue
    let buf
    try { buf = asar.extractFile(archive, p.slice(1)) } catch { continue } // a directory, or an unpacked entry
    files.push({ path: p, text: buf.toString('utf8') })
  }
  for (const f of unpacked) {
    const p = f.slice(unpackedDir.length)
    if (keep(p)) files.push({ path: p, text: readFileSync(f, 'utf8') })
  }
  return files
}

/** Throws naming each rule, its hit count and files (never the matched text). */
export function assertAppText(app, { requireFrom, rules, mask }) {
  const bad = contentViolations(packedTextFiles(app, requireFrom), rules, { mask })
  const names = Object.keys(bad)
  if (names.length) {
    throw new Error(`packed app text matches the content denylist (${names.length} rule(s); matched text not printed):\n${names.map((n) => `    ${n}  ×${bad[n].hits}  in ${bad[n].files.slice(0, 6).join(', ')}${bad[n].files.length > 6 ? `, +${bad[n].files.length - 6} more` : ''}`).join('\n')}\n  in ${app}`)
  }
}

// ── 280-r3 (verifier F1): the providers' official marks must not ship while FEATURES.officialProviderMarks is off ──
// Anthropic's and OpenAI's logo files sit in src/renderer/assets/provider-marks/ for the day both give written permission
// (docs/legal/PROVIDER-MARKS.md). Until then no byte of them may be in a build: v2 shipped all three SVGs inside
// dist/renderer because an eager initialiser kept them alive. Checked on the built renderer, after `electron-vite build`.
export const PROVIDER_MARK_DIR = 'src/renderer/assets/provider-marks'

/** Pure: the flag's value in feature-flags.ts source. Throws if the flag line is missing (a renamed flag must not pass). */
export function officialMarksOn(flagsSource) {
  const m = /\n\s*officialProviderMarks:\s*(true|false),/.exec(flagsSource)
  if (!m) throw new Error('officialProviderMarks flag not found in src/shared/feature-flags.ts')
  return m[1] === 'true'
}

/** Pure: fragments that identify each mark file in a bundle — its first path data (as raw ?raw text would carry it, quote-
 *  free so JS string escaping can't hide it) and a 3-aligned middle chunk in base64 (a substring of the file's own base64). */
export function providerMarkFragments(svgs) {
  return svgs.flatMap(({ name, bytes }) => {
    const d = / d="([^"]{24})/.exec(bytes.toString('latin1'))?.[1] ?? /data:image\/png;base64,([A-Za-z0-9+/=]{64})/.exec(bytes.toString('latin1'))?.[1]
    if (!d) throw new Error(`${name}: no path data to look for`)
    const at = 3 * Math.floor(bytes.length / 6)
    return [{ name, kind: 'raw', text: d }, { name, kind: 'base64', text: bytes.subarray(at, at + 36).toString('base64') }]
  })
}

/** Pure: [{ path, text }] × fragments → [{ path, name, kind }] for every fragment found. */
export function providerMarkHits(files, fragments) {
  return files.flatMap(({ path, text }) => fragments.filter((f) => text.includes(f.text)).map(({ name, kind }) => ({ path, name, kind })))
}

/**
 * After the renderer build: with the switch off, dist/renderer must hold no fragment of any mark file. Throws naming them.
 * 359 (founder, 5 Dec 2026): the files are on the founder line only. A tree without the folder (the public source) has
 * nothing to find, and passes. With the switch on (founder builds) the folder must be there and every file in the bundle,
 * so a founder build cannot lose the logos without failing.
 */
export function assertNoProviderMarks(root) {
  const on = officialMarksOn(readFileSync(join(root, 'src/shared/feature-flags.ts'), 'utf8'))
  const dir = join(root, PROVIDER_MARK_DIR)
  const present = existsSync(dir)
  if (on && !present) throw new Error(`FEATURES.officialProviderMarks is on, but this tree has no ${PROVIDER_MARK_DIR}/: the build would draw the plain glyphs`)
  const svgs = present ? readdirSync(dir).filter((n) => n.endsWith('.svg')).map((name) => ({ name, bytes: readFileSync(join(dir, name)) })) : []
  const fragments = providerMarkFragments(svgs)
  const files = regularFiles(join(root, 'dist/renderer')).filter((f) => !BINARY_EXT.test(f)).map((f) => ({ path: f.slice(root.length), text: readFileSync(f, 'latin1') }))
  if (!files.length) throw new Error('dist/renderer is empty: build the renderer before checking it for provider marks')
  const hits = providerMarkHits(files, fragments)
  if (on) {
    const missing = svgs.map((s) => s.name).filter((name) => !hits.some((h) => h.name === name))
    if (missing.length) throw new Error(`FEATURES.officialProviderMarks is on, but the built renderer lacks ${missing.join(', ')}: the build would draw the plain glyphs`)
    return { on, scanned: files.length, fragments: fragments.length }
  }
  if (hits.length) throw new Error(`FEATURES.officialProviderMarks is off, but the built renderer carries the providers' logo artwork (no written permission on file):\n${hits.map((h) => `    ${h.name} (${h.kind}) in ${h.path}`).join('\n')}`)
  return { on, scanned: files.length, fragments: fragments.length, ...(present ? {} : { marks: 'absent' }) }
}


/** The dist:public gate's vitest arguments: HW_GATE_MAX_WORKERS workers (a whole number 1-16), 2 when unset. P1 (public 1.0.6)
 *  runs its one full suite with 1 worker on a loaded machine; a bad value refuses the build rather than falling back. */
export function gateTestArgs(env = process.env) {
  const raw = (env.HW_GATE_MAX_WORKERS ?? '').trim()
  if (raw === '') return ['--maxWorkers=2']
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 16) throw new Error(`HW_GATE_MAX_WORKERS must be a whole number from 1 to 16, not "${raw}"`)
  return [`--maxWorkers=${Number(raw)}`]
}
