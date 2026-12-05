import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ARCHES, artifactNames, builderArgs, latestDownloadUrl, mergeMacFeeds, notaryEnv, publicVersion, releaseRepo, wrongArchBinaries } from './public-release.mjs'
import { nodeGypArgs } from './patch-node-pty.mjs'

const FEED = { owner: 'ExampleOrg', repo: 'example-app' }

test('publicVersion: X.Y.Z only; founder.N and prereleases are refused', () => {
  assert.equal(publicVersion('1.0.0'), '1.0.0')
  assert.equal(publicVersion('1.10.2'), '1.10.2')
  for (const v of ['1.0.0-founder.223', '1.0.0-beta.1', '1.0', 'v1.0.0', '', undefined]) assert.throws(() => publicVersion(v), /plain X\.Y\.Z/)
})

test('releaseRepo: both env vars required, no default (a private-repo fallback ships unreadable feeds)', () => {
  assert.deepEqual(releaseRepo({ HORMESIS_RELEASE_OWNER: ' ExampleOrg ', HORMESIS_RELEASE_REPO: 'example-app' }), FEED)
  assert.throws(() => releaseRepo({}), /HORMESIS_RELEASE_OWNER and HORMESIS_RELEASE_REPO.*no default/)
  assert.throws(() => releaseRepo({ HORMESIS_RELEASE_OWNER: 'ExampleOrg' }), /set HORMESIS_RELEASE_REPO/)
  assert.throws(() => releaseRepo({ HORMESIS_RELEASE_OWNER: 'a/b', HORMESIS_RELEASE_REPO: 'c' }), /not a GitHub owner\/repo/)
})

test('artifactNames: DMG name is version-free (stable page link); only the arm64 names contain "arm64"', () => {
  assert.deepEqual(artifactNames('1.0.1', 'arm64'), { dmg: 'Hormesis-Workspace-arm64.dmg', zip: 'Hormesis-Workspace-1.0.1-arm64-mac.zip' })
  assert.deepEqual(artifactNames('1.0.1', 'x64'), { dmg: 'Hormesis-Workspace-x64.dmg', zip: 'Hormesis-Workspace-1.0.1-x64-mac.zip' })
  // MacUpdater.filterFilesForArch treats a URL containing "arm64" as the arm64 build.
  assert.doesNotMatch(Object.values(artifactNames('1.0.1', 'x64')).join(), /arm64/)
  assert.throws(() => artifactNames('1.0.1', 'universal'), /unknown arch/)
  assert.equal(latestDownloadUrl(FEED, 'x64'), 'https://github.com/ExampleOrg/example-app/releases/latest/download/Hormesis-Workspace-x64.dmg')
})

test('builderArgs: literal arch names (never ${arch}, which expands to "" for x64), notarize on, feed from env', () => {
  const args = builderArgs({ version: '1.0.0', arch: 'x64', feed: FEED, outDir: 'dist-pack/public-x64' })
  assert.ok(args.includes('--x64') && !args.includes('--arm64'))
  assert.ok(args.includes('-c.mac.notarize=true') && args.includes('-c.dmg.sign=true'))
  assert.ok(args.includes('-c.dmg.artifactName=Hormesis-Workspace-x64.dmg'))
  assert.ok(args.includes('-c.mac.artifactName=Hormesis-Workspace-1.0.0-x64-mac.${ext}'))
  assert.ok(args.includes('-c.publish.owner=ExampleOrg') && args.includes('-c.publish.repo=example-app'))
  assert.doesNotMatch(args.join(' '), /\$\{arch\}/)
  const pack = builderArgs({ version: '1.0.0', arch: 'x64', feed: null, outDir: 'o', pack: true })
  assert.deepEqual(pack.slice(0, 3), ['electron-builder', '--mac', 'dir'])
  assert.ok(pack.includes('-c.mac.identity=null') && !pack.some((a) => a.startsWith('-c.publish')))
})

test('notaryEnv: only the keychain profile route reaches electron-builder', () => {
  const env = notaryEnv({ PATH: '/bin', APPLE_ID: 'x', APPLE_APP_SPECIFIC_PASSWORD: 'y', APPLE_API_KEY: 'z', APPLE_API_KEY_ID: 'k', APPLE_API_ISSUER: 'i' }, 'hormesis-notary')
  assert.deepEqual(env, { PATH: '/bin', APPLE_KEYCHAIN_PROFILE: 'hormesis-notary' })
})

// Measured on this Mac (26 Sep): `file` on the tree's native modules before and after the x64 cross-build.
const FILE_ARM = `/t/node_modules/node-pty/build/Release/pty.node:                  Mach-O 64-bit bundle arm64
/t/node_modules/node-pty/build/Release/spawn-helper:              Mach-O 64-bit executable arm64
/t/node_modules/better-sqlite3/build/Release/better_sqlite3.node: Mach-O 64-bit bundle arm64`
const FILE_X64 = `/t/node_modules/node-pty/build/Release/pty.node:     Mach-O 64-bit bundle x86_64
/t/node_modules/node-pty/build/Release/spawn-helper: Mach-O 64-bit executable x86_64`
const FILE_UNIVERSAL = `/t/Electron Framework: Mach-O universal binary with 2 architectures: [x86_64:Mach-O 64-bit dynamically linked shared library x86_64] [arm64]
/t/Electron Framework (for architecture x86_64):	Mach-O 64-bit dynamically linked shared library x86_64
/t/Electron Framework (for architecture arm64):	Mach-O 64-bit dynamically linked shared library arm64
/t/README.md: ASCII text`

test('wrongArchBinaries: host-arch natives in an x64 pack are named; universal and non-Mach-O pass', () => {
  assert.deepEqual(wrongArchBinaries(FILE_ARM, 'x64'), [
    '/t/node_modules/node-pty/build/Release/pty.node',
    '/t/node_modules/node-pty/build/Release/spawn-helper',
    '/t/node_modules/better-sqlite3/build/Release/better_sqlite3.node',
  ])
  assert.deepEqual(wrongArchBinaries(FILE_ARM, 'arm64'), [])
  assert.deepEqual(wrongArchBinaries(FILE_X64, 'x64'), [])
  assert.deepEqual(wrongArchBinaries(FILE_X64, 'arm64').length, 2)
  assert.deepEqual(wrongArchBinaries(FILE_UNIVERSAL, 'x64'), [])
  assert.deepEqual(wrongArchBinaries(FILE_UNIVERSAL, 'arm64'), [])
})

const feedFor = (arch, date) => ({
  version: '1.0.0',
  files: [
    { url: `Hormesis-Workspace-1.0.0-${arch}-mac.zip`, sha512: `zip-${arch}`, size: 1 },
    { url: `Hormesis-Workspace-${arch}.dmg`, sha512: `dmg-${arch}`, size: 2 },
  ],
  path: `Hormesis-Workspace-1.0.0-${arch}-mac.zip`,
  sha512: `zip-${arch}`,
  releaseDate: date,
})

test('mergeMacFeeds: both ZIPs, no DMGs, legacy path = x64 ZIP; the second arch no longer overwrites the first', () => {
  const merged = mergeMacFeeds([feedFor('arm64', '2026-09-27T10:00:00.000Z'), feedFor('x64', '2026-09-27T10:05:00.000Z')])
  assert.deepEqual(merged.files.map((f) => f.url), ['Hormesis-Workspace-1.0.0-arm64-mac.zip', 'Hormesis-Workspace-1.0.0-x64-mac.zip'])
  assert.equal(merged.path, 'Hormesis-Workspace-1.0.0-x64-mac.zip')
  assert.equal(merged.sha512, 'zip-x64')
  assert.equal(merged.releaseDate, '2026-09-27T10:05:00.000Z')
  assert.throws(() => mergeMacFeeds([feedFor('arm64', 'a')]), /expected 2/)
  assert.throws(() => mergeMacFeeds([feedFor('arm64', 'a'), { ...feedFor('x64', 'b'), version: '1.0.1' }]), /disagree on version/)
  assert.throws(() => mergeMacFeeds([feedFor('arm64', 'a'), feedFor('arm64', 'b')]), /exactly one arm64 and one x64/)
})

test('mergeMacFeeds output → electron-updater picks the right ZIP per Mac (its own filter, not a copy)', async () => {
  const { MacUpdater } = await import('electron-updater/out/MacUpdater.js').then((m) => m.default ?? m)
  const merged = mergeMacFeeds([feedFor('arm64', 'a'), feedFor('x64', 'b')])
  const files = merged.files.map((info) => ({ url: new URL(info.url, 'https://example.invalid/'), info }))
  assert.deepEqual(MacUpdater.filterFilesForArch(files, true).map((f) => f.info.url), ['Hormesis-Workspace-1.0.0-arm64-mac.zip'])
  assert.deepEqual(MacUpdater.filterFilesForArch(files, false).map((f) => f.info.url), ['Hormesis-Workspace-1.0.0-x64-mac.zip'])
})

test('nodeGypArgs: --arch cross-builds node-pty; no arch = host (the postinstall path)', () => {
  assert.deepEqual(nodeGypArgs(), ['node-gyp', 'rebuild'])
  assert.deepEqual(nodeGypArgs('x64'), ['node-gyp', 'rebuild', '--arch=x64'])
  assert.throws(() => nodeGypArgs('ia32'), /arm64 or x64/)
})

test('the tree ships free and the yml carries no feed and no arch-pinned targets', () => {
  const flags = readFileSync(new URL('../src/shared/feature-flags.ts', import.meta.url), 'utf8')
  assert.match(flags, /\n\s*licensing:\s*false,/)
  const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(yml, /^publish:/m, 'a yml feed would put a default (private) repo into every build')
  assert.match(yml, /^\s+target:\n\s+- dmg\n\s+- zip\n/m)
  assert.equal(ARCHES.join(), 'arm64,x64')
})

// ── r2 (verifier F, VERDICT-223-t2): every Mach-O in the app, node-pty prebuilds included ──
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packedArchViolations } from './public-release.mjs'

const PTY = join(dirname(fileURLToPath(import.meta.url)), '../node_modules/node-pty/prebuilds')
const ARM_BIN = join(PTY, 'darwin-arm64/pty.node') // real Mach-O arm64
const X64_BIN = join(PTY, 'darwin-x64/pty.node') // real Mach-O x86_64
const UNPACKED = 'Contents/Resources/app.asar.unpacked/node_modules'

/** A minimal .app: main executable + node-pty build/Release, all `arch`, plus `extra` [relPath, source] files. */
function fakeApp(arch, extra = []) {
  const root = mkdtempSync(join(tmpdir(), 'hw-archcheck-'))
  const app = join(root, 'Hormesis Workspace.app')
  const own = arch === 'arm64' ? ARM_BIN : X64_BIN
  const put = (rel, src) => { mkdirSync(dirname(join(app, rel)), { recursive: true }); cpSync(src, join(app, rel)) }
  put('Contents/MacOS/Hormesis Workspace', own)
  put(`${UNPACKED}/node-pty/build/Release/pty.node`, own)
  put('Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', own)
  // Frameworks are symlink-heavy; a link must not be read twice or break the walk.
  symlinkSync('A', join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/Current'))
  for (const [rel, src] of extra) put(rel, src)
  return { app, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('arch check: a clean app passes for both arches', () => {
  for (const arch of ['arm64', 'x64']) {
    const f = fakeApp(arch)
    try { assert.deepEqual(packedArchViolations(f.app, arch), []) } finally { f.done() }
  }
})

test('arch check: the OTHER arch node-pty prebuild is named (what shipped in r1)', () => {
  const f = fakeApp('arm64', [[`${UNPACKED}/node-pty/prebuilds/darwin-x64/pty.node`, X64_BIN]])
  try {
    assert.deepEqual(packedArchViolations(f.app, 'arm64').map((p) => p.slice(p.indexOf('node_modules'))), ['node_modules/node-pty/prebuilds/darwin-x64/pty.node'])
  } finally { f.done() }
})

test('arch check: a SAME-arch node-pty prebuild is refused too (unpatched ptmx-leak fallback)', () => {
  const f = fakeApp('x64', [[`${UNPACKED}/node-pty/prebuilds/darwin-x64/pty.node`, X64_BIN]])
  try {
    assert.deepEqual(packedArchViolations(f.app, 'x64').map((p) => p.slice(p.indexOf('node_modules'))), ['node_modules/node-pty/prebuilds/darwin-x64/pty.node'])
  } finally { f.done() }
})

test('arch check: a foreign Mach-O anywhere in the bundle, not only app.asar.unpacked, is named', () => {
  const f = fakeApp('x64', [['Contents/Frameworks/Helper.framework/Helper', ARM_BIN]])
  try {
    assert.deepEqual(packedArchViolations(f.app, 'x64').map((p) => p.slice(p.indexOf('Contents'))), ['Contents/Frameworks/Helper.framework/Helper'])
  } finally { f.done() }
})

test('yml: node-pty prebuilds are excluded for mac only (Windows packages load its win32 prebuilds)', () => {
  const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  const macBlock = yml.slice(yml.indexOf('\nmac:'), yml.indexOf('\ndmg:'))
  const topFiles = yml.slice(yml.indexOf('\nfiles:'), yml.indexOf('\nasarUnpack:'))
  assert.match(macBlock, /files:\n(\s+#.*\n)*\s+- "!node_modules\/node-pty\/prebuilds\/\*\*"/)
  const topPatterns = topFiles.split('\n').filter((l) => /^\s+- /.test(l))
  assert.ok(topPatterns.length > 3, 'top-level files block not found')
  assert.equal(topPatterns.some((l) => l.includes('prebuilds')), false, 'a top-level prebuilds exclusion would strip the win32 prebuilds Windows loads')
})

// ── r3: the packed app contains only what it loads (release224 shipped src/, docs/, scripts/, dist/src …) ──
import { createRequire } from 'node:module'
import { basename, resolve, sep } from 'node:path'
import { appContentViolations } from './public-release.mjs'

const DEV = { vitest: '^4', typescript: '^5', '@types/react': '^19' }
const CLEAN = ['/LICENSE', '/NOTICE', '/THIRD_PARTY_LICENSES.txt', '/package.json', '/dist', '/dist/main', '/dist/main/index.js', '/dist/preload/index.mjs', '/dist/renderer/index.html',
  '/dist/mcp-server/server.mjs', '/resources', '/resources/icon.png', '/resources/skill/SKILL.md', '/resources/agent-handbook/README.md',
  '/node_modules/react/index.js', '/node_modules/node-pty/src/unix/pty.cc', '/node_modules/better-sqlite3/test/x.js', '/node_modules/@iarna/toml/toml.js']

test('app content: a clean app passes (node_modules internals like node-pty/src are not ours to judge)', () => {
  assert.deepEqual(appContentViolations(CLEAN, { devDependencies: DEV }), {})
})

test('app content: what release224 shipped is refused, grouped (measured top level of its asar)', () => {
  const shipped224 = ['/src/main/index.ts', '/src/main/services/x.test.ts', '/docs/LEAD-GUIDE.md', '/scripts/founder-build.mjs', '/mcp-server/server.ts',
    '/.gate-pass/abc.json', '/.hormesis/graphs/g.json', '/vitest.config.ts', '/tsconfig.json', '/electron.vite.config.ts',
    '/dist/src/main/services/stalled-agents.test.js', '/dist/tsconfig.node.tsbuildinfo', '/dist/electron.vite.config.js']
  const bad = appContentViolations([...CLEAN, ...shipped224], { devDependencies: DEV })
  assert.deepEqual(Object.keys(bad).sort(), ['/.gate-pass', '/.hormesis', '/dist/electron.vite.config.js', '/dist/src', '/dist/tsconfig.node.tsbuildinfo',
    '/docs', '/electron.vite.config.ts', '/mcp-server', '/scripts', '/src', '/tsconfig.json', '/vitest.config.ts'])
  assert.equal(bad['/src'], 2)
})

test('app content: tests, tmp and devDependencies are refused even inside allowed directories', () => {
  const bad = appContentViolations(['/dist/main/foo.test.js', '/dist/renderer/tmp/x.json', '/resources/skill/tests/a.md', '/node_modules/vitest/index.js',
    '/node_modules/@types/react/index.d.ts', '/resources/secret.txt'], { devDependencies: DEV })
  assert.deepEqual(Object.keys(bad).sort(), ['/dist/main', '/dist/renderer', '/node_modules/@types', '/node_modules/vitest', '/resources/secret.txt', '/resources/skill'])
})

// The config-level guard, with electron-builder's OWN config loading (getConfig normalizes the top-level `files`
// into a file-set object, so a platform `files` list of only exclusions leaves the default matcher "only ignores"
// and electron-builder prepends "**/*": measured on 224).
test('electron-builder config: no platform packs "**/*" (the whole project)', async () => {
  // resolve(): no trailing slash. electron-builder only adds its default patterns (incl. the "**/*" fallback)
  // when a matcher's `from` === appDir, so a trailing slash here would hide the very defect this test is for.
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const req = createRequire(join(ROOT, 'package.json'))
  const { getConfig } = req('app-builder-lib/out/util/config/config.js')
  const { getMainFileMatchers } = req('app-builder-lib/out/fileMatcher.js')
  const config = await getConfig(ROOT, join(ROOT, 'electron-builder.yml'), { mac: { target: 'dmg' } })
  for (const platform of ['mac', 'win', 'linux']) {
    const packager = { info: { config, projectDir: ROOT, buildResourcesDir: 'resources', isPrepackedAppAsar: false, debugLogger: { isEnabled: false } } }
    const matchers = getMainFileMatchers(ROOT, '/dest', (s) => s, config[platform] ?? {}, packager, join(ROOT, 'dist-pack'), false)
    for (const m of matchers) assert.ok(!m.patterns.includes('**/*'), `${platform}: electron-builder would pack the whole project ("**/*" in ${JSON.stringify(m.patterns.slice(0, 4))}…)`)
  }
})

// 549 (#132): the Windows installer shipped node-pty's darwin-* prebuilds beside the win32 ones it loads. Judged by
// electron-builder's own node_modules walk: node_modules take only the EXCLUSIONS of `files`
// (getNodeModuleFileMatcher), so the main matcher's pattern order says nothing about them.
test('electron-builder config: Windows packs node-pty\'s win32 prebuilds and none of the macOS ones (mac packs none)', async () => {
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const req = createRequire(join(ROOT, 'package.json'))
  const { getConfig } = req('app-builder-lib/out/util/config/config.js')
  const { getNodeModuleFileMatcher, FileMatcher } = req('app-builder-lib/out/fileMatcher.js')
  const { NodeModuleCopyHelper } = req('app-builder-lib/out/util/NodeModuleCopyHelper.js')
  const packed = async (platform) => {
    const config = await getConfig(ROOT, join(ROOT, 'electron-builder.yml'), {})
    const info = { config, projectDir: ROOT, appInfo: { type: 'commonjs' }, debugLogger: { isEnabled: false }, getWorkspaceRoot: async () => ROOT }
    const modules = getNodeModuleFileMatcher(ROOT, '/dest', (s) => s, config[platform] ?? {}, info)
    const dep = join(ROOT, 'node_modules', 'node-pty')
    const matcher = new FileMatcher(dep, '/dest/node_modules/node-pty', modules.macroExpander, modules.patterns)
    const files = await new NodeModuleCopyHelper(matcher, info).collectNodeModules({ dir: dep, name: 'node-pty' }, ['.pdb'], 'node_modules/node-pty')
    return new Set(files.filter((f) => f.endsWith(`${sep}pty.node`) && f.includes(`${sep}prebuilds${sep}`)).map((f) => basename(dirname(f))))
  }
  assert.deepEqual([...await packed('win')].sort(), ['win32-arm64', 'win32-x64'])
  assert.deepEqual([...await packed('mac')], [])
})

test('yml: a platform files list never falls back to "**/*", and test output never ships', () => {
  const yml = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  const patterns = (block) => block.split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.replace(/^\s+- /, '').replace(/"/g, ''))
  const top = patterns(yml.slice(yml.indexOf('\nfiles:'), yml.indexOf('\nasarUnpack:')))
  const macBlock = yml.slice(yml.indexOf('\nmac:'), yml.indexOf('\ndmg:'))
  const macFiles = patterns(macBlock.slice(macBlock.indexOf('files:'), macBlock.indexOf('\n  icon:')))
  const winBlock = yml.slice(yml.indexOf('\nwin:'), yml.indexOf('\n  icon:', yml.indexOf('\nwin:')))
  const winFiles = patterns(winBlock.slice(winBlock.indexOf('files:'), winBlock.indexOf('\n  target:')))
  for (const [name, list] of [['files', top], ['mac.files', macFiles], ['win.files', winFiles]]) {
    // Only exclusions → electron-builder packs the whole project (src/, tests/, docs/…).
    assert.ok(list.some((p) => !p.startsWith('!')), `${name} has no positive pattern`)
    for (const bad of ['!dist/src/**', '!dist/*.tsbuildinfo']) assert.ok(list.includes(bad), `${name} lacks ${bad}`)
  }
  // mac.files also excludes the Windows-only FFI loader. Its native binaries ship only as Windows resources.
  assert.ok(macFiles.includes('!node_modules/koffi/**'))
  assert.ok(top.includes('!node_modules/@koromix/**'))
  assert.deepEqual(macFiles.filter((p) => !p.includes('node-pty/prebuilds') && p !== '!node_modules/koffi/**'), top)
  for (const notice of ['LICENSE', 'NOTICE', 'THIRD_PARTY_LICENSES.txt']) assert.ok(top.includes(notice), `packaging omits ${notice}`)
  // win.files = the top-level list + the darwin-only prebuilds exclusion (549).
  assert.deepEqual(winFiles.filter((p) => !p.includes('node-pty/prebuilds')), top)
})

// ── r4: what the allowed files contain (generic rules; the private name rules are tested in founder-release-denylist.test.mjs) ──
import { contentViolations, GENERIC_CONTENT_RULES } from './public-release.mjs'

test('content: a source map is refused by name AND by content (mcp-server/*.ts shipped in server.js.map)', () => {
  assert.deepEqual(Object.keys(appContentViolations(['/dist/mcp-server/server.js.map'])), ['/dist/mcp-server'])
  const bad = contentViolations([{ path: '/dist/mcp-server/server.js', text: '{"version":3,"sourcesContent":["export const x = 1"]}' }], GENERIC_CONTENT_RULES)
  assert.deepEqual(Object.keys(bad), ['internal.sourcemap'])
})

test('content: lane paths, real build trees, home paths and real account ids are named; matched text is never returned', () => {
  const files = [
    { path: '/dist/main/index.js', text: 'see tmp/next171/map-widgets and tmp/launch/LAUNCH.md; cut from /private/tmp/hw-225-release' },
    { path: '/dist/renderer/a.js', text: 'cwd /Users/someone/Work/x, profile acct_q7m2k9xz, base hormesis-founder-177-x' },
  ]
  const bad = contentViolations(files, GENERIC_CONTENT_RULES)
  assert.deepEqual(bad['internal.tmp-path'], { files: ['/dist/main/index.js', '/dist/renderer/a.js'], hits: 4 })
  assert.deepEqual(bad['pii.home-path'], { files: ['/dist/renderer/a.js'], hits: 1 })
  assert.deepEqual(bad['pii.account-id'], { files: ['/dist/renderer/a.js'], hits: 1 })
  assert.doesNotMatch(JSON.stringify(bad), /q7m2k9xz|someone|next171/)
})

test('content: the product\'s own conventions are not leaks (measured in release225 runtime files)', () => {
  const text = [
    'name yours /private/tmp/hw-<lane>-<HHMMSS>', 'symlinks node_modules to /private/tmp/hw-nm/<lockfile sha>',
    'e.g. /private/tmp/hormesis-founder-<N>', 'const DEFAULT_CLAUDE_ACCOUNT_ID = "acct_default_claude"',
    'projectPath: "/Users/me/Work/Acme"', 'e.g. "user@host.example"', 'write your hand-off note to tmp/handoff/<your name>.md',
  ].join('\n')
  assert.deepEqual(contentViolations([{ path: '/dist/main/index.js', text }], GENERIC_CONTENT_RULES), {})
})

// ── 280-r3 (verifier F1): no provider logo artwork in a build while FEATURES.officialProviderMarks is off ──
import { assertNoProviderMarks, officialMarksOn, providerMarkFragments, providerMarkHits, PROVIDER_MARK_DIR } from './public-release.mjs'
import { existsSync, readdirSync as lsDir, writeFileSync } from 'node:fs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pjoin = join
const marks = () => lsDir(pjoin(REPO, PROVIDER_MARK_DIR)).filter((n) => n.endsWith('.svg')).map((name) => ({ name, bytes: readFileSync(pjoin(REPO, PROVIDER_MARK_DIR, name)) }))
// 359: the logo files are on the founder line only; the public source has no such folder.
const noMarks = !existsSync(pjoin(REPO, PROVIDER_MARK_DIR)) && 'no logo files in this tree (the public source)'
/** Stand-ins with the four files' names and shape, for the checks that need no real artwork. */
const fakeMarks = () => ['antigravity-app.svg', 'claude-spark-clay.svg', 'openai-blossom-black.svg', 'openai-blossom-white.svg']
  .map((name, i) => ({ name, bytes: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" id="${name}"><path d="M${i}1 ${i}2 L${i}3 ${i}4 L${i}5 ${i}6 L${i}7 ${i}8 Z"/><desc>${name.repeat(4)}</desc></svg>\n`) }))

test('provider marks: the flag is read from feature-flags.ts source, and a missing flag is an error, not "off"', () => {
  assert.equal(officialMarksOn('export const FEATURES = {\n  officialProviderMarks: false,\n}'), false)
  assert.equal(officialMarksOn('export const FEATURES = {\n  officialProviderMarks: true,\n}'), true)
  assert.throws(() => officialMarksOn('export const FEATURES = {\n  providerMarks: false,\n}'), /officialProviderMarks flag not found/)
})

test('provider marks: each file is found the way a bundle would carry it — ?raw text (JS-escaped) or base64 (btoa)', { skip: noMarks }, () => {
  const fragments = providerMarkFragments(marks())
  assert.equal(fragments.length, 8)
  for (const { name, bytes } of marks()) {
    const asJs = `var a=${JSON.stringify(bytes.toString('latin1'))};`  // how a ?raw import lands in the bundle (quotes escaped)
    const asB64 = `src:"data:image/svg+xml;base64,${bytes.toString('base64')}"`
    assert.deepEqual(providerMarkHits([{ path: '/js', text: asJs }], fragments).map((h) => h.name), [name], `${name} as ?raw text`)
    assert.deepEqual(providerMarkHits([{ path: '/b64', text: asB64 }], fragments).map((h) => h.name), [name], `${name} as base64`)
  }
  // The neutral glyphs and an unrelated svg are not a hit.
  assert.deepEqual(providerMarkHits([{ path: '/x', text: '<path d="M12 1.5C12.9 8.4 15.6 11.1 22.5 12Z"/> <svg width="94" height="94">' }], fragments), [])
})

test('provider marks: a build carrying a mark fails while the switch is off, passes clean', () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'hw-280-marks-'))
  try {
    mkdirSync(pjoin(root, 'src/shared'), { recursive: true }); mkdirSync(pjoin(root, 'dist/renderer/assets'), { recursive: true }); mkdirSync(pjoin(root, PROVIDER_MARK_DIR), { recursive: true })
    for (const m of fakeMarks()) writeFileSync(pjoin(root, PROVIDER_MARK_DIR, m.name), m.bytes)
    writeFileSync(pjoin(root, 'src/shared/feature-flags.ts'), 'export const FEATURES = {\n  officialProviderMarks: false,\n} as const\n')
    const spark = fakeMarks().find((m) => m.name === 'claude-spark-clay.svg')
    writeFileSync(pjoin(root, 'dist/renderer/assets/index.js'), `const g='<path d="M12 4.5"/>';const s=${JSON.stringify(spark.bytes.toString('latin1'))};`)
    assert.throws(() => assertNoProviderMarks(root), /officialProviderMarks is off, but the built renderer carries[\s\S]*claude-spark-clay\.svg \(raw\) in \/dist\/renderer\/assets\/index\.js/)
    writeFileSync(pjoin(root, 'dist/renderer/assets/index.js'), `const g='<path d="M12 4.5"/>';`)
    assert.deepEqual(assertNoProviderMarks(root), { on: false, scanned: 1, fragments: 8 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// 359 (founder, 5 Dec 2026): the files stay in founder builds and never reach the public source or its builds.
test('provider marks: switch on (founder builds) — every file must be in the bundle, and the folder must be there', () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'hw-359-marks-'))
  try {
    mkdirSync(pjoin(root, 'src/shared'), { recursive: true }); mkdirSync(pjoin(root, 'dist/renderer/assets'), { recursive: true }); mkdirSync(pjoin(root, PROVIDER_MARK_DIR), { recursive: true })
    for (const m of fakeMarks()) writeFileSync(pjoin(root, PROVIDER_MARK_DIR, m.name), m.bytes)
    writeFileSync(pjoin(root, 'src/shared/feature-flags.ts'), 'export const FEATURES = {\n  officialProviderMarks: true,\n} as const\n')
    const bundle = (ms) => writeFileSync(pjoin(root, 'dist/renderer/assets/index.js'), ms.map((m) => `var a=${JSON.stringify(m.bytes.toString('latin1'))};`).join(''))
    bundle(fakeMarks().filter((m) => m.name === 'claude-spark-clay.svg'))
    assert.throws(() => assertNoProviderMarks(root), /officialProviderMarks is on, but the built renderer lacks antigravity-app\.svg, openai-blossom-black\.svg, openai-blossom-white\.svg/)
    bundle(fakeMarks())
    assert.deepEqual(assertNoProviderMarks(root), { on: true, scanned: 1, fragments: 8 })
    rmSync(pjoin(root, PROVIDER_MARK_DIR), { recursive: true })
    assert.throws(() => assertNoProviderMarks(root), /officialProviderMarks is on, but this tree has no src\/renderer\/assets\/provider-marks\//)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('provider marks: a tree without the folder (the public source) passes with the switch off, and says so', () => {
  const root = mkdtempSync(pjoin(tmpdir(), 'hw-359-nomarks-'))
  try {
    mkdirSync(pjoin(root, 'src/shared'), { recursive: true }); mkdirSync(pjoin(root, 'dist/renderer/assets'), { recursive: true })
    writeFileSync(pjoin(root, 'src/shared/feature-flags.ts'), 'export const FEATURES = {\n  officialProviderMarks: false,\n} as const\n')
    writeFileSync(pjoin(root, 'dist/renderer/assets/index.js'), `const g='<path d="M12 4.5"/>';`)
    assert.deepEqual(assertNoProviderMarks(root), { on: false, scanned: 1, fragments: 0, marks: 'absent' })
    rmSync(pjoin(root, 'dist/renderer/assets/index.js'))
    assert.throws(() => assertNoProviderMarks(root), /dist\/renderer is empty/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('provider marks: this tree\'s built renderer (when built) carries no mark while the switch is off', { skip: !existsSync(pjoin(REPO, 'dist/renderer')) && 'no dist/renderer here (run `npx electron-vite build` first)' }, () => {
  const r = assertNoProviderMarks(REPO)
  assert.ok(r.scanned > 0)
})

// 352: stale host prebuilds/test extensions survived cross-arch electron-rebuild.
test('electron-builder SQLite filters retain the rebuilt binding and reject stale binaries', () => {
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
  const req = createRequire(join(ROOT, 'package.json'))
  const { FileMatcher } = req('app-builder-lib/out/fileMatcher.js')
  const config = req('js-yaml').load(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'))
  const modulePath = 'node_modules/better-sqlite3/'
  for (const [name, patterns] of [['files', config.files], ['mac.files', config.mac.files]]) {
    const filter = new FileMatcher(ROOT, '/dest', (s) => s, patterns).createFilter()
    const accepts = (path) => filter(join(ROOT, modulePath, path), { isDirectory: () => false })
    for (const path of ['package.json', 'lib/database.js', 'build/Release/better_sqlite3.node']) {
      assert.equal(accepts(path), true, `${name} must retain ${path}`)
    }
    for (const path of ['bin/darwin-arm64-146/better_sqlite3.node', 'bin/darwin-x64-146/better_sqlite3.node', 'build/Release/test_extension.node', 'build/Release/old_extension.node']) {
      assert.equal(accepts(path), false, `${name} must exclude stale ${path}`)
    }
  }
})

test('content: an optional mask rewrites the text before every rule; none = unchanged; a mask must keep the length', () => {
  const files = [{ path: '/dist/main/index.js', text: 'see tmp/next191/x and /Users/somebody/y' }]
  assert.deepEqual(contentViolations(files, GENERIC_CONTENT_RULES), contentViolations(files, GENERIC_CONTENT_RULES, {}))
  const masked = contentViolations(files, GENERIC_CONTENT_RULES, { mask: (t) => t.replace('tmp/next191', 'xxxxxxxxxxx') })
  assert.deepEqual(Object.keys(masked), ['pii.home-path'])
  assert.throws(() => contentViolations(files, GENERIC_CONTENT_RULES, { mask: (t) => t.slice(1) }), /changed the length/)
})

// 544: exercise the actual Vite/Rollup tree shaker without a full app build.
/** ProviderMark.tsx bundled alone by Vite (no minify), with the flag as the source has it or switched on (founder builds). */
async function providerMarkBundle({ on = false } = {}) {
  const { build } = await import('vite')
  const result = await build({configFile:false,root:REPO,logLevel:'silent',plugins:[{
    name:'public-provider-entry',
    resolveId(id){if(id==='virtual:provider-check')return id},
    load(id){if(id==='virtual:provider-check')return "import {ProviderMark} from '/src/renderer/components/shared/ProviderMark.tsx'; console.log(ProviderMark)"},
    transform(code, id){if(on && id.endsWith('/src/shared/feature-flags.ts'))return code.replace(/(\n\s*officialProviderMarks:\s*)false(,)/, '$1true$2')}
  }],build:{write:false,minify:false,rollupOptions:{input:'virtual:provider-check',external:['react','react/jsx-runtime']}}})
  const outputs = (Array.isArray(result)?result:[result]).flatMap(r=>r.output)
  return outputs.map(f=>({path:f.fileName,text:f.type==='chunk'?f.code:String(f.source)}))
}

test('provider marks: public ProviderMark bundle drops every official asset', { skip: noMarks }, async () => {
  assert.deepEqual(providerMarkHits(await providerMarkBundle(), providerMarkFragments(marks())), [])
})

// 359: the files are loaded by glob (so a tree without them builds); with the switch on, every one of them is bundled.
test('provider marks: with the switch on (founder builds) the ProviderMark bundle carries every logo file', { skip: noMarks }, async () => {
  const hits = providerMarkHits(await providerMarkBundle({ on: true }), providerMarkFragments(marks()))
  assert.deepEqual([...new Set(hits.filter((h) => h.kind === 'raw').map((h) => h.name))].sort(), marks().map((m) => m.name).sort())
})
