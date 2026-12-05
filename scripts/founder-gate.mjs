import { execFileSync } from 'node:child_process'
/**
 * Founder-build test gate: cached passes and bounded isolated flake retries.
 * A failed full run may retry each failed file ALONE (one worker), at most twice.
 * Only tests and their transitive imports unchanged versus --previous-release
 * can be forgiven. Missing comparison/import evidence and unhandled errors stay
 * red. Every attempt is returned for the signing JSON and printed with host load.
 *
 * 390: a failed file that cannot be forgiven BECAUSE the verified release diff
 * shows its test, its imports or its configuration changed is re-VERIFIED when
 * everything it failed on was a timeout: it reruns alone, ONCE, with the same
 * arguments, on this very tree. Green there is a pass of the changed code
 * itself; anything else is red. A failure that is not a timeout in such a file
 * stays red with no rerun, as does a file with no diff evidence (no previous
 * release, imports that cannot be resolved), and no file reruns while any must
 * stay red. Both runs are in the record (`verify: true`, green-after-verify).
 * "Everything was a timeout" is read from founder-gate-reporter.mjs's complete
 * record of the file (every module and suite error, a state for every test:
 * timeoutOnlyEvidence), never from the JSON report alone, which drops hook
 * failures; without that record the file stays red. A record carries policy
 * 390 once a re-verification was attempted, passed or not.
 * r3: the alone run has 30 s so a slow test is seen, not killed, but it counts
 * as green only when each test that had timed out finished within its
 * ORIGINAL limit (5 s unless the test sets its own; withinOriginalLimits).
 * Both durations and both limits are in the record (`budget`).
 * r4: `budget` is on every re-verification attempt, red ones too; and the
 * policy is versioned (VERIFY_POLICY), so a pass cached under an earlier rule
 * is never skipped on.
 *
 * Fingerprint: every input the suite reads. Every file under src (tests read
 * JSON fixtures there too), package-lock.json, package.json with its version
 * blanked, every root config file (ROOT_CONFIG), vitest.config.ts and its
 * setupFiles, the tsconfigs the transform reads (resolveTsconfigs: every
 * tsconfig*.json in the tree plus what they link to, FAIL-CLOSED — an
 * unresolved form disables the cache for the build), plus OUTSIDE_SRC_INPUTS,
 * which lists the files outside src that tests read. founder-gate.test.mjs
 * fails when a test names an outside file this misses, or a tsconfig is not
 * covered. Deleting an input drops its line, so that moves it too. Any entry
 * met on the way that is not a plain file or directory (symlink, socket, FIFO,
 * device, or one that cannot be stat'ed or read) disables the cache (entryKind; its one allowed link is the root
 * CLAUDE.md → AGENTS.md alias).
 * Order-independent; on the shipped tree it equals
 *   { find src mcp-server resources/skill resources/agent-handbook -type f -exec shasum {} + ;
 *     shasum package-lock.json vitest.config.ts tsconfig*.json node_modules/@electron-toolkit/tsconfig/tsconfig*.json
 *     <the listed files>; } | LC_ALL=C sort -k2 | shasum
 */
import { createHash } from 'node:crypto'
import { retryEligibility } from './founder-gate-diff.mjs'
export { releaseDiff, retryEligibility } from './founder-gate-diff.mjs'
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, statSync, lstatSync, readlinkSync } from 'node:fs'
import { resolve, relative, sep, dirname, isAbsolute } from 'node:path'

export const GATE_DIR = '.gate-pass'
export const FULL_ARGS = ['--maxWorkers=2']
// hookTimeout too: a beforeAll that timed out under load is retried like a test.
export const RETRY_ARGS = ['--maxWorkers=1', '--testTimeout=30000', '--hookTimeout=30000']
/** 390: vitest's default per-test limit, the one the full run timed out on. A re-verified test that needed longer
 *  than this ALONE is recorded (`slow`); r3: whether it is ACCEPTED is decided against its own original limit (withinOriginalLimits). */
export const DEFAULT_TEST_TIMEOUT_MS = 5000
/**
 * 390 r4: the policy a re-verification is judged and recorded under. It is a VERSION: a cached green-after-verify
 * record is reused only if it carries exactly this value, so a pass recorded under an earlier rule (390 = r1/r2,
 * before the original-limit bound) cannot be skipped on. Raise it whenever the rule for accepting a re-verified
 * file changes.
 */
export const VERIFY_POLICY = 390.2
/** 390 r3: the limit RETRY_ARGS gives the alone run. Enough to OBSERVE a slow test; never the limit a pass is judged by. */
export const RETRY_LIMIT_MS = 30000
/** 390: retryEligibility's refusals that say the release diff was read and names a change in the file's closure
 *  (changed test / changed test configuration / changed path named by test closure / changed imported input). */
const CHANGED_REASON = /^changed (?:test|test configuration|path named by test closure|imported input): /

// --- fingerprint ----------------------------------------------------------------

/**
 * Read by the vitest suite from outside src/ (measured 24 Sep 2026): directories are walked.
 *   mcp-server/            workspace-guidance, surfaces, supervision/store (imports), no-credential-access
 *                          and windows-paths.guard (scan the whole directory)
 *   scripts/patch-node-pty.mjs   pty-ptmx-leak (imports it)
 *   scripts/hermetic-env.mjs     hermetic-env.guard (imports it: the build's strip ≡ the tests' strip)
 *   scripts/public-build.mjs     host-health-flag.381.guard (reads it; missing here until 390, so founder-gate.test's own check was red)
 *   resources/skill/       workspace-guidance (SKILL.md)
 *   resources/agent-handbook/  agent-handbook (the role guides; read by main at runtime)
 *   README.public.md       agent-handbook-tools.guard (N5e: the public README, checked for promises a public build breaks)
 *   scripts/public-overlay/  agent-handbook-tools.guard (N5e: the public docs pages, walked)
 *   docs/…PHILOSOPHY.md, docs/LEAD-GUIDE.md, electron-builder.yml   workspace-guidance
 *   docs/GUIDELINES.md     agent-handbook.guard (the interface guidelines the handbook cites)
 *   .hormesis/graphs/home-operations-console.json                   tab-store
 *   resources/link/        link/gateway.529 (runs the shipped hormesis-link helper)
 *   .gitattributes         scratch-gc/archive.328 (names it); 529 added the file (the Windows .cmd keeps CRLF)
 */
export const OUTSIDE_SRC_INPUTS = [
  'mcp-server',
  'scripts/patch-node-pty.mjs',
  'scripts/hermetic-env.mjs',
  'scripts/disk-floor.mjs',
  'scripts/pty-quit-harness.mjs',
  'scripts/founder-build.mjs',
  'scripts/public-build.mjs',
  'resources/skill',
  'resources/agent-handbook',
  'README.public.md',
  'scripts/public-overlay',
  'resources/link',
  '.gitattributes',
  'docs/HORMESIS-WORKSPACE-PHILOSOPHY.md',
  'docs/LEAD-GUIDE.md',
  'docs/GUIDELINES.md',
  'docs/legal/PROVIDER-MARKS.md',
  'electron-builder.yml',
  '.hormesis/graphs/home-operations-console.json',
]
const SKIP_DIRS = new Set(['node_modules', 'dist'])

/**
 * Root-level config the build or test toolchain reads (PM, 25 Sep: 182 shipped once without Tailwind utilities).
 * A rule, not a list: any root file matching one of these is an input, so a new config is picked up unedited.
 *   *.config.{js,cjs,mjs,ts,cts,mts,json}   vite, vitest, electron-vite, postcss, tailwind, playwright, …
 *   .postcssrc*, .browserslistrc            postcss / autoprefixer
 *   .env, .env.*                            vite and vitest load them from the root
 * Also inputs: package-lock.json, package.json (version blanked, see below), the tsconfigs (resolveTsconfigs)
 * and electron-builder.yml (OUTSIDE_SRC_INPUTS).
 */
export const ROOT_CONFIG = [/^[\w.-]+\.config\.(?:[cm]?[jt]s|json)$/, /^\.(?:postcssrc|browserslistrc)(?:\.\w+)?$/, /^\.env(?:\..+)?$/]

/**
 * package.json is hashed with its top-level "version" value blanked: the build rewrites it to 1.0.0-founder.N
 * before the fingerprint is taken, so a pass record must survive a new N. The blanking is the build's own
 * regex (founder-build.mjs patch(): first "version" match). If that match is not the top-level field, or the
 * file is not strict JSON, the cache is disabled: never hash a package.json whose blanking hid something else.
 */
const VERSION_FIELD = /("version":\s*)"[^"]+"/
export function packageJsonForFingerprint(text) {
  let pkg, blanked
  try { pkg = JSON.parse(text) } catch { return { problem: 'not strict JSON' } }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return { problem: 'not a JSON object' }
  const out = text.replace(VERSION_FIELD, '$1""')
  try { blanked = JSON.parse(out) } catch { return { problem: 'blanking "version" broke the JSON' } }
  const restored = 'version' in pkg ? { ...blanked, version: pkg.version } : blanked
  if (JSON.stringify(restored) !== JSON.stringify(pkg) || ('version' in pkg && blanked.version !== '')) {
    return { problem: 'the first "version" match is not the top-level version field' }
  }
  return { text: out }
}

const sha1 = (data) => createHash('sha1').update(data).digest('hex')

/** `shasum` lines sorted by path, then shasum of that text: order-independent. */
export function fingerprintOf(entries) {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return sha1(sorted.map(e => `${e.sha1}  ${e.path}\n`).join(''))
}

/** setupFiles paths named in a vitest config, normalised to tree-relative. */
export function setupFilesFrom(configText) {
  const m = configText.match(/setupFiles:\s*\[([^\]]*)\]/)
  if (!m) return []
  return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map(x => x[1].replace(/^\.\//, ''))
}

/**
 * FAIL-CLOSED on entry kinds (verifier E, 202). What an entry is, by lstat (a
 * link is never followed): { kind: 'file' | 'dir' } or { problem, code }. A
 * symlink, socket, FIFO or device, or an entry lstat cannot read, is a problem:
 * the tools follow links (vite reads a linked tsconfig, vitest collects a linked
 * test file), so hashing around one would let a pass record vouch for a tree
 * whose real input changed. Every walker and every named input goes through this.
 *
 * 506: given `root`, ONE link counts as a file: the tracked root alias CLAUDE.md → AGENTS.md (git mode 120000, so
 * every checkout and worktree has it; release trees have neither), and only while it is exactly that: at the root,
 * its target text `AGENTS.md`, and AGENTS.md a regular file. Any other link, a chain, a link out of the tree, or the
 * same name below the root is still a problem. It is no gate input; were it one, reading it reads AGENTS.md, the only
 * target it can have. Without this, the tsconfig walk saw it in every checkout and disabled the cache.
 */
export function entryKind(abs, root) {
  let st
  try { st = lstatSync(abs) } catch (e) { return { problem: `cannot stat (${e.code ?? e.message})`, code: e.code } }
  if (st.isFile()) return { kind: 'file' }
  if (st.isDirectory()) return { kind: 'dir' }
  if (st.isSymbolicLink()) {
    try {
      if (root && abs === resolve(root, 'CLAUDE.md') && readlinkSync(abs) === 'AGENTS.md'
        && lstatSync(resolve(root, 'AGENTS.md')).isFile()) return { kind: 'file' }
    } catch { /* unreadable link or no AGENTS.md: fail closed */ }
    return { problem: 'symbolic link' }
  }
  if (st.isSocket()) return { problem: 'socket' }
  if (st.isFIFO()) return { problem: 'FIFO' }
  if (st.isCharacterDevice() || st.isBlockDevice()) return { problem: 'device' }
  return { problem: 'not a regular file or directory' }
}

/** Plain files under `dir` (tree-relative), skipping `skip` directories; any other entry, or a directory that cannot be read, adds `<path>: <why>` to problems. */
function walk(root, dir, skip, problems) {
  let names
  try { names = readdirSync(resolve(root, dir || '.')) } catch (e) { problems.push(`${dir || '.'}: cannot read directory (${e.code ?? e.message})`); return [] }
  const out = []
  for (const name of names) {
    const rel = dir ? `${dir}/${name}` : name
    const k = entryKind(resolve(root, rel), root)
    if (k.kind === 'dir') { if (!skip.has(name)) out.push(...walk(root, rel, skip, problems)) }
    else if (k.kind === 'file') out.push(rel)
    else problems.push(`${rel}: ${k.problem}`)
  }
  return out
}

/**
 * Toolchain inputs no test names: vite 8/rolldown's TS/JSX transform reads
 * tsconfig natively, outside JS fs (verifier E: dropping
 * `useDefineForClassFields: false` flips a test while tsc still passes).
 *
 * FAIL-CLOSED (verifier D, 201; PM: no chasing forms). Every tsconfig*.json in
 * the tree is checked, plus every file one of them links to. Only these forms
 * are resolved:
 *   - strict JSON, an object
 *   - extends: a string, either "./…"/"../…" ending in .json inside the tree, or
 *     "<package>/<path>.json" found by node lookup in node_modules, in a package
 *     with no exports map (the real tree: @electron-toolkit/tsconfig/tsconfig.node.json)
 *   - references: an array of { path } naming a file, or a directory holding
 *     tsconfig.json, inside the tree
 * Anything else — JSONC/JSON5, array extends, an extensionless or bare-package
 * extends, a missing target, a link out of the tree — adds a reason to
 * `problems`, and a non-empty `problems` disables the pass cache for the build.
 * Resolved files, including the package ones, are hashed into the fingerprint.
 */
const TSCONFIG_WALK_SKIP = new Set(['node_modules', 'dist', 'dist-pack', '.git', GATE_DIR])
const toRel = (root, abs) => relative(root, abs).split(sep).join('/')
const insideTree = (root, abs) => { const r = relative(root, abs); return r !== '' && !r.startsWith('..') && !isAbsolute(r) }
const isFile = (abs) => existsSync(abs) && statSync(abs).isFile()

const tsconfigsOnDisk = (root, problems) => walk(root, '', TSCONFIG_WALK_SKIP, problems).filter((rel) => /^tsconfig.*\.json$/.test(rel.slice(rel.lastIndexOf('/') + 1)))

/** `extends` value → { abs } or { problem } (the problem text omits the file name). */
function resolveExtends(root, here, value) {
  if (Array.isArray(value)) return { problem: 'extends is an array' }
  if (typeof value !== 'string') return { problem: `extends is ${typeof value}` }
  if (isAbsolute(value)) return { problem: `extends "${value}" is absolute` }
  if (value.startsWith('./') || value.startsWith('../')) {
    if (!value.endsWith('.json')) return { problem: `extends "${value}" is not a .json path` }
    const abs = resolve(here, value)
    if (!insideTree(root, abs)) return { problem: `extends "${value}" leaves the tree` }
    return isFile(abs) ? { abs } : { problem: `extends "${value}": missing` }
  }
  const m = value.match(/^((?:@[^/]+\/)?[^/@.][^/]*)\/(.+\.json)$/)
  if (!m) return { problem: `extends "${value}" names a package without an explicit .json file` }
  const [, pkg, sub] = m
  // node lookup: <dir>/node_modules/<pkg> from the config's directory up to the tree root.
  for (let dir = here; insideTree(root, dir) || dir === root; dir = dirname(dir)) {
    const pkgDir = resolve(dir, 'node_modules', pkg)
    if (existsSync(pkgDir)) {
      let manifest = {}
      try { manifest = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8')) } catch { return { problem: `extends "${value}": package ${pkg} has no readable package.json` } }
      if (manifest.exports !== undefined) return { problem: `extends "${value}": package ${pkg} has an exports map` }
      const abs = resolve(pkgDir, sub)
      return insideTree(root, abs) && isFile(abs) ? { abs } : { problem: `extends "${value}": missing` }
    }
    if (dir === root) break
  }
  return { problem: `extends "${value}": missing` }
}

function resolveReference(root, here, ref) {
  if (!ref || typeof ref !== 'object' || typeof ref.path !== 'string') return { problem: 'a reference has no string path' }
  if (isAbsolute(ref.path)) return { problem: `reference "${ref.path}" is absolute` }
  const target = resolve(here, ref.path)
  if (!insideTree(root, target)) return { problem: `reference "${ref.path}" leaves the tree` }
  if (existsSync(target) && statSync(target).isDirectory()) {
    const abs = resolve(target, 'tsconfig.json')
    return isFile(abs) ? { abs } : { problem: `reference "${ref.path}": missing` }
  }
  return isFile(target) ? { abs: target } : { problem: `reference "${ref.path}": missing` }
}

/** { files: every tsconfig read or linked (tree-relative), problems: why the cache must be off ([] = fully resolved) }. */
export function resolveTsconfigs(root) {
  const files = new Set()
  const problems = []
  const queue = tsconfigsOnDisk(root, problems)
  while (queue.length) {
    const rel = queue.shift()
    if (files.has(rel)) continue
    files.add(rel)
    const abs = resolve(root, rel)
    let text, cfg
    try { text = readFileSync(abs, 'utf8') } catch (e) { problems.push(`${rel}: cannot read (${e.code ?? e.message})`); continue }
    try { cfg = JSON.parse(text) } catch { problems.push(`${rel}: not strict JSON (comments, trailing commas or JSON5)`); continue }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) { problems.push(`${rel}: not a JSON object`); continue }
    const here = dirname(abs)
    const links = []
    if (cfg.extends !== undefined) links.push(resolveExtends(root, here, cfg.extends))
    if (cfg.references !== undefined) {
      if (!Array.isArray(cfg.references)) links.push({ problem: 'references is not an array' })
      else for (const ref of cfg.references) links.push(resolveReference(root, here, ref))
    }
    for (const link of links) {
      if (link.problem) problems.push(`${rel}: ${link.problem}`)
      else queue.push(toRel(root, link.abs))
    }
  }
  return { files: [...files], problems }
}

function inputPaths(root) {
  const config = 'vitest.config.ts'
  const ts = resolveTsconfigs(root)
  const problems = [...ts.problems]
  const paths = new Set()
  // A named input: every directory on its way must be a plain directory, and it must be a plain file or a
  // directory (walked). `optional`: a missing input is skipped (its line drops, which moves the fingerprint).
  const add = (rel, optional = false) => {
    const parts = rel.split('/')
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join('/')
      const k = entryKind(resolve(root, at), root)
      if (optional && k.code === 'ENOENT') return
      if (k.problem) { problems.push(`${at}: ${k.problem}`); return }
      if (i < parts.length && k.kind !== 'dir') { problems.push(`${at}: not a directory`); return }
      if (i === parts.length) {
        if (k.kind === 'dir') for (const f of walk(root, rel, SKIP_DIRS, problems)) paths.add(f)
        else paths.add(rel)
      }
    }
  }
  for (const p of ['src', 'package.json', 'package-lock.json', config, ...ts.files]) add(p)
  let rootNames = []
  try { rootNames = readdirSync(root) } catch (e) { problems.push(`.: cannot read directory (${e.code ?? e.message})`) }
  for (const name of rootNames) if (ROOT_CONFIG.some((re) => re.test(name))) add(name)
  let configText = ''
  try { configText = readFileSync(resolve(root, config), 'utf8') } catch { /* reported by add(config) */ }
  for (const p of setupFilesFrom(configText)) add(p)
  for (const p of OUTSIDE_SRC_INPUTS) add(p, true)
  return { paths: [...paths], problems }
}

/** Every input file, directories expanded. A deleted input drops its line, which moves the fingerprint. */
export function fingerprintPaths(root) {
  return inputPaths(root).paths
}

/** { fingerprint, cacheDisabled: reasons } — a non-empty cacheDisabled means: run the full suite, record nothing. */
export function gateFingerprint(root) {
  const { paths, problems } = inputPaths(root)
  const entries = []
  for (const path of paths) {
    let data
    try { data = readFileSync(resolve(root, path)) } catch (e) { problems.push(`${path}: cannot read (${e.code ?? e.message})`); continue }
    if (path === 'package.json') {
      const pkg = packageJsonForFingerprint(data.toString('utf8'))
      if (pkg.problem) { problems.push(`package.json: ${pkg.problem}`); continue }
      data = pkg.text
    }
    entries.push({ path, sha1: sha1(data) })
  }
  return { fingerprint: fingerprintOf(entries), cacheDisabled: [...new Set(problems)] }
}

export function treeFingerprint(root) {
  return gateFingerprint(root).fingerprint
}

// --- reading a vitest JSON report -----------------------------------------------

const TIMEOUT_TEXT = /^(?:Error: )?(?:Test|Hook) timed out in \d+ms/
const TIMEOUT_PLACEHOLDER = 'Error: STACK_TRACE_ERROR'

export function isTimeoutFailure(text) {
  const first = String(text ?? '').split('\n', 1)[0].trim()
  return TIMEOUT_TEXT.test(first) || first === TIMEOUT_PLACEHOLDER
}

const relPath = (root, file) => relative(root, file).split(sep).join('/')

/** Every failure in the report, each tagged timeout/other, plus the failed files. */
export function classifyReport(report, root) {
  const failures = []
  const failedFiles = []
  for (const file of report?.testResults ?? []) {
    if (file.status !== 'failed') continue
    const path = relPath(root, file.name)
    failedFiles.push(path)
    const before = failures.length
    if (file.message) failures.push({ file: path, test: null, kind: isTimeoutFailure(file.message) ? 'timeout' : 'other', detail: file.message.split('\n', 1)[0] })
    for (const a of file.assertionResults ?? []) {
      if (a.status !== 'failed') continue
      const messages = a.failureMessages?.length ? a.failureMessages : ['']
      const kind = messages.every(isTimeoutFailure) ? 'timeout' : 'other'
      failures.push({ file: path, test: a.fullName ?? a.title, kind, detail: messages[0].split('\n', 1)[0] })
    }
    // A failed file we cannot explain is never waved through as a timeout.
    if (failures.length === before) failures.push({ file: path, test: null, kind: 'other', detail: 'failed with no failure detail in the report' })
  }
  return { failures, failedFiles, timeoutOnly: failures.length > 0 && failures.every(f => f.kind === 'timeout') }
}

const TEST_STATES = new Set(['passed', 'failed', 'skipped'])
const isStrings = (x) => Array.isArray(x) && x.every(s => typeof s === 'string')

/**
 * 390 r2: is every failure of `file` a timeout, on COMPLETE evidence? The JSON report cannot say: it keeps one module
 * error and none of a nested suite's (a failed beforeAll/afterAll), so a hook timeout beside an assertion failure
 * reads as timeout-only there. `evidence` is founder-gate-reporter.mjs's record of the same run: every module error,
 * every suite's errors, and a state for every test. Anything missing, unknown or not a timeout answers no, with the
 * reason; the JSON report must agree on which tests the file has.
 */
export function timeoutOnlyEvidence({ evidence, report, file, root }) {
  const no = reason => ({ ok: false, reason })
  if (evidence?.version !== 1 || !Array.isArray(evidence.files)) return no('the run left no structured failure record')
  const entries = evidence.files.filter(f => typeof f?.file === 'string' && relPath(root, f.file) === file)
  if (entries.length !== 1) return no(`the failure record has ${entries.length} entries for this file`)
  const e = entries[0]
  if (e.state !== 'failed') return no(`the failure record says the file is ${JSON.stringify(e.state)}, not failed`)
  if (!isStrings(e.errors) || !Array.isArray(e.suites) || !Array.isArray(e.tests)) return no('the failure record is malformed')
  if (e.suites.some(s => typeof s?.name !== 'string' || !isStrings(s.errors))) return no('the failure record has a malformed suite')
  if (e.tests.some(t => typeof t?.name !== 'string' || !isStrings(t.errors))) return no('the failure record has a malformed test')
  const unknown = e.tests.find(t => !TEST_STATES.has(t.state))
  if (unknown) return no(`test ${JSON.stringify(unknown.name)} has no final state (${JSON.stringify(unknown.state)})`)
  const silent = e.tests.find(t => t.state === 'failed' && !t.errors.length)
  if (silent) return no(`test ${JSON.stringify(silent.name)} failed with no error on record`)
  const inReport = (report?.testResults ?? []).filter(f => relPath(root, f.name) === file)
  if (inReport.length !== 1 || (inReport[0].assertionResults ?? []).length !== e.tests.length) return no('the failure record and the JSON report disagree on the tests of this file')
  const all = [...e.errors, ...e.suites.flatMap(s => s.errors), ...e.tests.flatMap(t => t.errors)]
  if (!all.length) return no('the failure record has no error for this file')
  const other = all.find(text => !TIMEOUT_TEXT.test(text.trim()))
  if (other !== undefined) return no(`not only timeouts: ${other}`)
  return { ok: true }
}

const LIMIT_MS = /^(?:Test|Hook) timed out in (\d+)ms/
const limitOf = (errors) => Math.min(...errors.map(text => Number(LIMIT_MS.exec(text.trim())?.[1] ?? NaN)))

/**
 * 390 r3: did the alone run finish within the ORIGINAL limits? RETRY_ARGS gives it 30 s so a slow test is observed
 * and not killed, but passing under 30 s proves only that. Alone on a quiet worker a timing flake fits its own limit
 * easily; a test that needs longer is a real slowdown. So, from the two runs' failure records:
 * - every test that timed out in the full run must have passed alone within the limit its timeout named ("Test timed
 *   out in 5000ms": 5 s unless the test sets its own);
 * - a hook that timed out has no duration of its own on record, so the WHOLE file's alone duration must fit the
 *   hook's limit (it contains the hook; stricter, never looser).
 * Anything missing or unknown answers no. Returns the measurements either way, for the record.
 */
export function withinOriginalLimits({ full, alone, file, root, retryLimitMs }) {
  const entryOf = (evidence) => {
    const entries = evidence?.version === 1 && Array.isArray(evidence.files) ? evidence.files.filter(f => typeof f?.file === 'string' && relPath(root, f.file) === file) : []
    return entries.length === 1 && Array.isArray(entries[0].tests) ? entries[0] : null
  }
  const before = entryOf(full), after = entryOf(alone)
  const num = n => (typeof n === 'number' && Number.isFinite(n) ? n : null)
  const limit = errors => { const ms = limitOf(errors); return Number.isFinite(ms) ? ms : null }
  // r4: everything known is measured first, whatever the verdict will be: a failed re-verification keeps its limits
  // and durations too. What is not on record is null, with the reason in `unavailable`.
  const tests = [], hooks = []
  const passedAlone = new Set()
  for (const t of before ? before.tests.filter(t => t.state === 'failed') : []) {
    const again = after ? after.tests.filter(a => a.name === t.name) : []
    const limitMs = limit(Array.isArray(t.errors) ? t.errors : []), aloneMs = again.length === 1 ? num(again[0].durationMs) : null
    if (again.length === 1 && again[0].state === 'passed') passedAlone.add(t.name)
    tests.push({ test: t.name, limitMs, fullMs: num(t.durationMs), aloneMs, within: limitMs !== null && aloneMs !== null && aloneMs <= limitMs && passedAlone.has(t.name) })
  }
  const hookErrors = before ? [...(Array.isArray(before.errors) ? before.errors : []).map(e => ['file', e]), ...(Array.isArray(before.suites) ? before.suites : []).flatMap(s => (Array.isArray(s.errors) ? s.errors : []).map(e => [s.name, e]))] : []
  for (const [where, error] of hookErrors) {
    const limitMs = limit([error]), fileAloneMs = after ? num(after.durationMs) : null
    hooks.push({ where, limitMs, fileAloneMs, measured: 'whole file alone (a hook has no duration on record)', within: limitMs !== null && fileAloneMs !== null && fileAloneMs <= limitMs && after?.state === 'passed' })
  }
  const unavailable = !before ? 'the full run left no failure record for this file'
    : !after ? 'the alone run left no timing record for this file'
      : !tests.length && !hooks.length ? 'nothing that timed out is on record' : null
  const no = reason => ({ ok: false, reason, tests, hooks, retryLimitMs, ...(unavailable ? { unavailable } : {}) })
  if (unavailable) return no(unavailable)
  if (after.state !== 'passed') return no(`the alone run's record says the file is ${JSON.stringify(after.state)}`)
  const over = [...tests.filter(t => !t.within).map(t => t.aloneMs === null || t.limitMs === null || !passedAlone.has(t.test) ? `${t.test}: no alone duration or original limit on record` : `${t.test}: ${t.aloneMs} ms alone, over its original ${t.limitMs} ms limit`),
    ...hooks.filter(h => !h.within).map(h => h.fileAloneMs === null || h.limitMs === null ? `hook of ${h.where}: no alone duration or original limit on record` : `hook of ${h.where}: the file took ${h.fileAloneMs} ms alone, over the hook's original ${h.limitMs} ms limit`)]
  if (over.length) return no(`passed alone only under the ${retryLimitMs} ms re-verify limit, not within the original one: ${over.join('; ')}`)
  return { ok: true, tests, hooks, retryLimitMs }
}

// --- decisions ------------------------------------------------------------------

export function planGate({ fingerprint, record }) {
  if (record && record.fingerprint === fingerprint && record.result === 'green') {
    return { skip: true, line: `tests: skipped — fingerprint ${fingerprint} passed full suite at ${record.at}` }
  }
  return { skip: false }
}

const describe = (f) => `${f.file}${f.test ? ` > ${f.test}` : ''}: ${f.kind === 'timeout' ? 'timeout' : f.detail}`

/**
 * `unhandled`: the run's unhandled errors from founder-gate-reporter.mjs, or
 * null when it wrote nothing. Checked first: an unhandled error is red on any
 * exit code, and a failed run without the record cannot rule one out.
 */
function unhandledRed(run, exitCode, unhandled) {
  if (unhandled?.length) return { verdict: 'red', reason: `${unhandled.length} unhandled error(s):\n${unhandled.map(e => `    ${e}`).join('\n')}` }
  if (exitCode !== 0 && !Array.isArray(unhandled)) return { verdict: 'red', reason: `${run} exited ${exitCode} with no unhandled-error record, so an unhandled error cannot be ruled out` }
  return null
}

export function judgeFull({ exitCode, report, unhandled, root }) {
  const bad = unhandledRed('suite', exitCode, unhandled)
  if (bad) return bad
  if (exitCode === 0) return { verdict: 'green' }
  if (!report) return { verdict: 'red', reason: `suite exited ${exitCode} with no JSON report` }
  const classified = classifyReport(report, root)
  if (!classified.failures.length) return { verdict: 'red', reason: `suite exited ${exitCode} with no failed test in the report` }
  return { verdict: 'retry', files: classified.failedFiles, classified }
}

export function judgeRetry({ exitCode, report, unhandled, files, root }) {
  const bad = unhandledRed('retry', exitCode, unhandled)
  if (bad) return bad
  if (!report) return { verdict: 'red', reason: `retry exited ${exitCode} with no JSON report` }
  if (!Array.isArray(unhandled)) return { verdict: 'red', reason: 'retry has no unhandled-error record' }
  const status = new Map((report.testResults ?? []).map(f => [relPath(root, f.name), f.status]))
  if (status.size !== files.length || [...status.keys()].some(file => !files.includes(file))) return { verdict: 'red', reason: `retry did not run exactly the requested file(s) alone: ${files.join(', ')}` }
  const notPassed = files.filter(f => status.get(f) !== 'passed')
  if (exitCode !== 0 || notPassed.length) {
    const failed = classifyReport(report, root).failures.map(f => `    ${describe(f)}`)
    const missing = notPassed.filter(f => !status.has(f)).map(f => `    ${f}: did not run in the retry`)
    return { verdict: 'red', reason: `retry exited ${exitCode}:\n${[...failed, ...missing].join('\n')}` }
  }
  return { verdict: 'green' }
}

/** 390: tests of a passed alone run that took longer than the default limit, slowest first. */
function slowTests(report) {
  const out = []
  for (const file of report?.testResults ?? []) for (const a of file.assertionResults ?? []) {
    if (typeof a.duration === 'number' && a.duration > DEFAULT_TEST_TIMEOUT_MS) out.push({ test: a.fullName ?? a.title ?? '?', ms: Math.round(a.duration) })
  }
  return out.sort((a, b) => b.ms - a.ms)
}

// --- the sequence -----------------------------------------------------------------

const counts = (report) => report ? `${report.numPassedTests ?? '?'} passed, ${report.numFailedTests ?? '?'} failed of ${report.numTotalTests ?? '?'} tests in ${report.testResults?.length ?? '?'} files` : 'no JSON report'
const summary = (mode, run) => ({ mode, exitCode: run.exitCode, passed: run.report?.numPassedTests ?? null, failed: run.report?.numFailedTests ?? null, total: run.report?.numTotalTests ?? null, unhandled: run.unhandled?.length ?? null })

/**
 * deps: fingerprint, root, readRecord(fp), writeRecord(fp, record),
 * runSuite({mode:'full'} | {mode:'retry', files, args}) → {exitCode, report, unhandled},
 * log(line), loadavg() → [1,5,15], now() → ISO string,
 * cacheDisabled: reasons from gateFingerprint (non-empty → no skip, no record).
 * Returns {outcome}; throws on red. Writes a record only after a green verdict.
 */
export function runGate(deps) {
  const { fingerprint, root, previousRelease, changedFiles, readRecord, writeRecord, runSuite, log, loadavg, now, cacheDisabled = [], onRecord = () => {} } = deps
  const cacheOn = cacheDisabled.length === 0
  if (!cacheOn) log(`tests: cache disabled — ${cacheDisabled.join('; ')} — running the full suite`)
  const stored = cacheOn ? readRecord(fingerprint) : null
  // A pass that leaned on reruns is only as good as the release diff it was judged against, and on the policy that judged it.
  const rerunPolicy = { 'green-after-retry': 347, 'green-after-verify': VERIFY_POLICY }[stored?.outcome]
  const retryCacheValid = rerunPolicy === undefined || (stored.retryPolicy === rerunPolicy && stored.previousRelease === previousRelease && JSON.stringify(stored.changedFiles) === JSON.stringify(changedFiles))
  const plan = cacheOn && retryCacheValid ? planGate({ fingerprint, record: stored }) : { skip: false }
  if (plan.skip) {
    log(plan.line)
    for (const r of stored.runs ?? []) if (r.mode === 'retry') log(`tests: CACHED ${r.verify ? 'RE-VERIFIED ' : ''}ALONE ${r.file} attempt ${r.attempt}/${r.verify ? 1 : 2}: ${r.result}; load ${r.load.join(' ')}`)
    const result = { ...stored, outcome: 'skipped', cachedOutcome: stored.outcome }
    onRecord(result)
    return result
  }

  const load = () => `load average: ${loadavg().map(n => n.toFixed(2)).join(' ')}`
  log(`${load()}  (fingerprint ${fingerprint})`)
  const before = loadavg(), fullStarted = Date.now()
  const full = runSuite({ mode: 'full' })
  const first = judgeFull({ exitCode: full.exitCode, report: full.report, unhandled: full.unhandled, root })
  const runs = [{ ...summary('full', full), durationMs: Date.now() - fullStarted, load: before, loadAfter: loadavg(), result: first.verdict === 'green' ? 'green' : 'red' }]
  const eligibility = []
  // The policy a record was judged under is the one that was ATTEMPTED: a re-verification that failed is still VERIFY_POLICY.
  let verifyAttempted = false
  const record = (result, outcome) => ({ fingerprint, result, outcome, retryPolicy: verifyAttempted ? VERIFY_POLICY : 347, previousRelease: previousRelease ?? null, changedFiles: changedFiles ?? null, at: now(), load: loadavg(), runs, eligibility })
  const red = reason => {
    const rec = record('red', 'red')
    onRecord(rec)
    throw Object.assign(new Error(`test gate red: ${reason}`), { gateRecord: rec })
  }
  const green = outcome => {
    const rec = record('green', outcome)
    if (cacheOn) writeRecord(fingerprint, rec)
    onRecord(rec)
    return rec
  }
  if (first.verdict === 'green') return green('green')
  if (first.verdict === 'red') return red(`run 1, full; no retry: ${first.reason}`)

  log(`tests: run 1 (full) ${counts(full.report)} — ${first.classified.timeoutOnly ? 'all timeouts' : 'failed tests'}, no unhandled errors:\n${first.classified.failures.map(f => `    ${describe(f)}`).join('\n')}`)
  const rejected = []
  /** file → true when it cannot be forgiven and is re-verified instead (390). */
  const toVerify = new Set()
  for (const file of [...new Set(first.files)]) {
    const check = retryEligibility({ root, previousRelease, changedFiles, file })
    if (check.eligible) { eligibility.push({ file, ...check }); continue }
    // 390: not forgivable. Re-verified only when the diff itself is the reason (retryEligibility's "changed …"
    // answers: the comparison ran and found the change), and only for timeouts (every failure of this file, and at
    // least one): a pass alone on this tree is then a pass of the changed code. Missing evidence stays red, and any
    // other failure in a changed file is a real one until someone looks.
    const mine = first.classified.failures.filter(f => f.file === file)
    const timeoutOnly = mine.length > 0 && mine.every(f => f.kind === 'timeout')
    const changed = CHANGED_REASON.test(check.reason ?? '')
    // r2: the JSON report loses failures (a nested suite's hook, a second module error), so "timeouts only" also
    // needs the reporter's complete record of this file. Without it, or with anything else in it, the file stays red.
    const proof = timeoutOnly && changed ? timeoutOnlyEvidence({ evidence: full.failures, report: full.report, file, root }) : null
    const verify = proof?.ok === true
    eligibility.push({ file, ...check, verify, ...(proof && !proof.ok ? { evidence: proof.reason } : {}) })
    if (verify) {
      toVerify.add(file)
      log(`tests: !!! ${file} cannot be forgiven — ${check.reason}; timeouts only, so it is RE-VERIFIED alone, once !!!`)
    } else {
      const why = !changed ? '' : proof ? `, and no re-verification: ${proof.reason}` : ', and not only timeouts so no re-verification'
      log(`tests: !!! ${file} STAYS RED — ${check.reason}; no flake forgiveness${why} !!!`)
      rejected.push(`${file}: ${check.reason}`)
    }
  }
  if (rejected.length) return red(rejected.join('\n'))
  for (const file of [...new Set(first.files)]) {
    const verify = toVerify.has(file)
    const attempts = verify ? 1 : 2
    const what = verify ? 'RE-VERIFY ALONE' : 'ALONE'
    let passed = false
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const at = now(), before = loadavg(), started = Date.now()
      log(`tests: !!! ${what} ${file} attempt ${attempt}/${attempts} (${RETRY_ARGS.join(' ')}) — ${load()} !!!`)
      if (verify) verifyAttempted = true
      const again = runSuite({ mode: 'retry', files: [file], args: RETRY_ARGS })
      let judged = judgeRetry({ ...again, files: [file], root })
      const durationMs = Date.now() - started
      const slow = verify && judged.verdict === 'green' ? slowTests(again.report) : null
      // r3: green under the 30 s re-verify limit is accepted only if what had timed out now fits its ORIGINAL limit.
      // r4: measured on EVERY re-verification attempt, passed or not, so a red one keeps its limits and durations.
      const budget = verify ? withinOriginalLimits({ full: full.failures, alone: again.failures, file, root, retryLimitMs: RETRY_LIMIT_MS }) : null
      if (budget && !budget.ok && judged.verdict === 'green') judged = { verdict: 'red', reason: budget.reason }
      runs.push({ ...summary('retry', again), file, files: [file], attempt, ...(verify ? { verify: true, slow, budget: { retryLimitMs: budget.retryLimitMs, tests: budget.tests, hooks: budget.hooks, ...(budget.unavailable ? { unavailable: budget.unavailable } : {}) } } : {}), result: judged.verdict, reason: judged.reason ?? null, at, durationMs, load: before, loadAfter: loadavg() })
      log(`tests: run ${runs.length} (${verify ? 're-verify' : 'retry'} ALONE ${file} attempt ${attempt}/${attempts}) ${counts(again.report)} — ${judged.verdict === 'green' ? 'passed' : `RED: ${judged.reason}`}; ${durationMs} ms; ${load()}`)
      if (budget?.ok && judged.verdict === 'green') log(`tests: ${file} within its original limits alone: ${[...budget.tests.map(x => `${x.test} ${x.aloneMs}/${x.limitMs} ms`), ...budget.hooks.map(x => `hook of ${x.where}: file ${x.fileAloneMs}/${x.limitMs} ms`)].join('; ')}`)
      if (judged.verdict === 'green') { passed = true; break }
      // An unhandled error cannot be excused by a later clean process.
      if (!Array.isArray(again.unhandled) || again.unhandled.length) break
    }
    if (!passed) rejected.push(`${file}: failed its ${verify ? 'alone re-verification' : 'isolated retry'}`)
  }
  if (rejected.length) return red(rejected.join('\n'))
  if (!toVerify.size) {
    log('tests: !!! all failed files passed ALONE and are unchanged with their imports versus the previous release; gate green !!!')
    return green('green-after-retry')
  }
  log(`tests: !!! all failed files passed ALONE; ${toVerify.size} of them changed versus the previous release and timed out only, re-verified ALONE on this tree: ${[...toVerify].join(', ')}; gate green !!!`)
  return green('green-after-verify')
}


// --- file-backed records ------------------------------------------------------------

export function readPassRecord(root, fingerprint) {
  const path = resolve(root, GATE_DIR, `${fingerprint}.json`)
  if (!existsSync(path)) return null
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}

export function writePassRecord(root, fingerprint, record) {
  mkdirSync(resolve(root, GATE_DIR), { recursive: true })
  writeFileSync(resolve(root, GATE_DIR, `${fingerprint}.json`), JSON.stringify(record, null, 2) + '\n')
}

/** 717: HEAD of `root` when no file differs from it, untracked files included (packaging can take them, e.g.
 *  resources/agent-handbook/), else '' (also when git cannot be read). Ignored files don't count. */
export function sourceCommit(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try { return git('status', '--porcelain', '--untracked-files=all') ? '' : git('rev-parse', 'HEAD') } catch { return '' }
}
