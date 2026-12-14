import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { strictCommands } from './approval-allowlist'
import { founderClass } from '../../shared/approval-class'

export interface TriageRequest {
  command: string
  cwd: string
  /** Trusted host metadata, never inferred from the command or model output. */
  tree: string
  briefPath: string | null
  /** An npm row's resolved script with its arguments (host-read from the owned package), shown to the model. */
  script?: string
}
export interface TriageDecision { outcome: 'allow' | 'deny' | 'escalate'; tier: 1 | 2 | 3; rule: string; reason: string; model?: string }
interface Rule { id: string; description: string; pattern: RegExp; model?: boolean }
/** Each row is subordinate to the envelope AND the caller's live authority gate. */
export const APPROVAL_TRIAGE_RULES: readonly Rule[] = [
  { id: 'vitest', description: 'Local Vitest run, no install or arbitrary options', pattern: /^(?:npx --no-install |npx |)vitest run(?: .+)?$/ },
  { id: 'npm-test', description: 'Own-tree npm test', pattern: /^npm test(?: .+)?$/ },
  { id: 'typecheck', description: 'Own-tree typecheck or no-emit tsc', pattern: /^(?:npm run typecheck|(?:npx --no-install |npx |)tsc --noEmit)(?: .+)?$/ },
  { id: 'tsc-build', description: 'Own-tree tsc --build; every project of its chain writes inside the tree', pattern: /^(?:npx --no-install |npx |)tsc (?:--build|-b)(?: .+)?$/ },
  { id: 'node-test', description: 'Own-tree node test runner', pattern: /^node --test(?: .+)?$/ },
  { id: 'git-read', description: 'Read-only git status, diff, log or show', pattern: /^git (?:status|diff|log|show)(?: .+)?$/ },
  { id: 'clone-file', description: 'Clone a regular file within the owned tree', pattern: /^cp (?:-c|--reflink=auto) .+ .+$/ },
  { id: 'lane-test', description: 'Named test script requires bounded model review', pattern: /^npm run test:[a-zA-Z0-9:_-]+(?: .+)?$/, model: true },
]
const decision = (outcome: TriageDecision['outcome'], tier: TriageDecision['tier'], rule: string, reason: string): TriageDecision => ({ outcome, tier, rule, reason })
const contained = (root: string, path: string): boolean => { const r = relative(root, path); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)) }
const protectedPath = /(?:^|[/\\])(?:\.git|\.env(?:\.[^/\\]*)?|\.ssh|\.aws|\.claude|\.codex|\.agents|credentials?|secrets?)(?:[/\\]|$)/i
function realPath(path: string): string {
  try { return realpathSync(path) } catch {
    // Missing final output is OK; an unreadable/dangling existing link is not.
    try { lstatSync(path); throw new Error('unresolvable existing path') } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const parent = dirname(path)
    if (parent === path) throw new Error('unresolvable path')
    return resolve(realPath(parent), relative(parent, path))
  }
}
/** What an npm row may run (review 505 F1): one of the direct rows, nothing npm adds around it. */
const NPM_SCRIPT_BODY = /^(?:vitest run|tsc --noEmit|tsc (?:--build|-b)|node --test)(?: .+)?$/
const exists = (path: string): boolean => { try { lstatSync(path); return true } catch { return false } }
/**
 * npm runs the script of the NEAREST package (walking up from cwd), its pre/post lifecycle scripts, through a shell its
 * project `.npmrc` may replace, with `node_modules/.bin` first on PATH. Allowed only when that package is inside the
 * owned tree, nothing runs around the script, and the script plus its arguments is itself a direct safe row whose
 * binary is the package's own. Returns the resolved script, or why not; null for a command that is not npm.
 */
export function npmScriptOf(r: TriageRequest, argv: readonly string[], root: string): { script: string; dir: string } | { veto: string } | null {
  if (argv[0] !== 'npm') return null
  const name = argv[1] === 'test' ? 'test' : argv[1] === 'run' ? argv[2] : undefined
  const rest = argv.slice(name === 'test' ? 2 : 3)
  if (!name || (rest.length && rest[0] !== '--')) return { veto: 'npm form or option outside safe envelope' }
  let dir = realpathSync(r.cwd)
  for (;;) {
    if (!contained(root, dir)) return { veto: 'npm would use a package outside the owned tree' }
    if (exists(join(dir, 'package.json')) || exists(join(dir, 'node_modules'))) break
    if (dir === root) return { veto: 'no package inside the owned tree' }
    dir = dirname(dir)
  }
  const manifest = join(dir, 'package.json')
  if (!exists(manifest) || !contained(root, realpathSync(manifest))) return { veto: 'npm prefix has no owned package.json' }
  if (exists(join(dir, '.npmrc'))) return { veto: 'project .npmrc can change how npm runs scripts' }
  let scripts: Record<string, unknown>
  try { scripts = (JSON.parse(readFileSync(manifest, 'utf8'))?.scripts ?? {}) as Record<string, unknown> } catch { return { veto: 'package.json unreadable' } }
  const body = scripts[name]
  if (typeof body !== 'string') return { veto: `no ${name} script in the owned package` }
  if (scripts[`pre${name}`] !== undefined || scripts[`post${name}`] !== undefined) return { veto: 'npm lifecycle script would also run' }
  const script = [body.trim(), ...rest.slice(1)].join(' ')
  if (!NPM_SCRIPT_BODY.test(script)) return { veto: 'script runs something outside the safe table' }
  const bin = script.split(' ')[0]
  if (bin !== 'node') {
    const local = join(dir, 'node_modules', '.bin', bin)
    if (!exists(local) || !contained(root, realpathSync(local))) return { veto: 'script binary is not the owned package\'s own' }
  }
  return { script, dir }
}
/** tsconfig is JSONC: comments and trailing commas outside strings. */
function parseJsonc(text: string): unknown {
  let out = '', inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i], n = text[i + 1]
    if (inString) { out += c; if (c === '\\') { out += n ?? ''; i++ } else if (c === '"') inString = false; continue }
    if (c === '"') { inString = true; out += c; continue }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue }
    if (c === '/' && n === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 1; continue }
    out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}
const isFile = (path: string): boolean => { try { return statSync(path).isFile() } catch { return false } }
const isDir = (path: string): boolean => { try { return statSync(path).isDirectory() } catch { return false } }
/** What a tsc build can write; paths are relative to the config that sets them (an `extends` base: its own folder). */
const TSC_OUTPUTS = ['outDir', 'declarationDir', 'outFile', 'out', 'tsBuildInfoFile'] as const
type TsConfig = { options: Record<string, unknown>; raw: Record<string, unknown> }
function tsconfigFile(path: string): string | null {
  for (const f of [path, `${path}.json`, join(path, 'tsconfig.json')]) if (isFile(f)) return f
  return null
}
/** An `extends` target resolved the way tsc does, but ONLY inside the owned tree (a node_modules walk stops at it). */
function tsconfigBase(dir: string, ext: string, root: string): string | null {
  const roots: string[] = []
  if (ext.startsWith('.') || isAbsolute(ext)) roots.push(resolve(dir, ext))
  else for (let d = dir; ; d = dirname(d)) { roots.push(join(d, 'node_modules', ext)); if (d === root || !contained(root, d) || dirname(d) === d) break }
  for (const r of roots) { const f = tsconfigFile(r); if (f) return contained(root, realpathSync(f)) ? f : null }
  return null
}
function readTsconfig(path: string, root: string, depth = 0): TsConfig | string {
  if (depth > 16) return 'tsconfig extends chain too deep'
  if (!contained(root, realpathSync(path))) return 'tsconfig outside the owned tree'
  let raw: unknown
  try { raw = parseJsonc(readFileSync(path, 'utf8')) } catch { return 'tsconfig unreadable' }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'tsconfig unreadable'
  const config = raw as Record<string, unknown>, dir = dirname(path)
  let options: Record<string, unknown> = {}
  const bases = config.extends === undefined ? [] : Array.isArray(config.extends) ? config.extends : [config.extends]
  for (const ext of bases) {
    const base = typeof ext === 'string' ? tsconfigBase(dir, ext, root) : null
    if (!base) return 'tsconfig extends a config outside the owned tree'
    const b = readTsconfig(base, root, depth + 1)
    if (typeof b === 'string') return b
    options = { ...options, ...b.options }
  }
  const own = config.compilerOptions && typeof config.compilerOptions === 'object' ? config.compilerOptions as Record<string, unknown> : {}
  for (const [k, v] of Object.entries(own)) options[k] = ([...TSC_OUTPUTS, 'rootDir'] as readonly string[]).includes(k) && typeof v === 'string' ? resolve(dir, v) : v
  return { options, raw: config }
}
/** Where tsc writes a project's build info when tsBuildInfoFile is not set (TypeScript getTsBuildInfoEmitOutputFilePath;
 *  `tsc --build` writes it for every project): beside outFile, else outDir + the config path relative to rootDir (or its
 *  base name), else beside the config. Review 505 r2: rootDir 'src/deep' + outDir 'out' lands one level above the tree. */
function tsBuildInfoPath(configPath: string, o: Record<string, unknown>): string {
  if (typeof o.tsBuildInfoFile === 'string') return o.tsBuildInfoFile
  const strip = (p: string) => p.replace(/\.[^./\\]+$/, '')
  const out = typeof o.outFile === 'string' ? o.outFile : typeof o.out === 'string' ? o.out : null
  if (out) return `${strip(out)}.tsbuildinfo`
  const config = strip(configPath)
  if (typeof o.outDir !== 'string') return `${config}.tsbuildinfo`
  return `${typeof o.rootDir === 'string' ? resolve(o.outDir, relative(o.rootDir, config)) : join(o.outDir, basename(config))}.tsbuildinfo`
}
/** One project of a build and every project it references: each writes only inside the owned tree. */
function tscProject(path: string, root: string, seen: Set<string>): string | null {
  const real = realpathSync(path)
  if (seen.has(real)) return null
  seen.add(real)
  const c = readTsconfig(path, root)
  if (typeof c === 'string') return c
  for (const k of TSC_OUTPUTS) {
    const v = c.options[k]
    if (v === undefined) continue
    if (typeof v !== 'string' || !contained(root, realPath(v)) || protectedPath.test(v)) return `${k} outside the owned tree`
  }
  const info = tsBuildInfoPath(path, c.options)
  if (!contained(root, realPath(info)) || protectedPath.test(info)) return 'tsc build info would be written outside the owned tree'
  // No outDir/outFile: tsc writes each .js beside its source, wherever `include` reaches. A solution config (files: [])
  // has no sources of its own.
  const solution = Array.isArray(c.raw.files) && c.raw.files.length === 0 && c.raw.include === undefined
  if (c.options.noEmit !== true && !solution && ['outDir', 'outFile', 'out'].every((k) => typeof c.options[k] !== 'string')) return 'tsc would write beside its sources'
  for (const ref of Array.isArray(c.raw.references) ? c.raw.references : []) {
    const at = ref && typeof ref === 'object' && typeof (ref as { path?: unknown }).path === 'string' ? resolve(dirname(path), (ref as { path: string }).path) : null
    const file = at ? (isDir(at) ? join(at, 'tsconfig.json') : at) : null
    if (!file || !isFile(file) || !contained(root, realpathSync(file))) return 'tsconfig reference outside the owned tree'
    const v = tscProject(file, root, seen)
    if (v) return v
  }
  return null
}
/** `tsc --build [projects]`: the default project is the cwd's tsconfig.json. */
function tscBuildVeto(r: TriageRequest, argv: readonly string[], root: string): string | null {
  const at = argv.findIndex((w) => w === '--build' || w === '-b')
  const projects = argv.slice(at + 1).filter((w) => !w.startsWith('-'))
  for (const p of projects.length ? projects : ['.']) {
    const target = resolve(r.cwd, p)
    const file = isDir(target) ? join(target, 'tsconfig.json') : target
    if (!isFile(file)) return 'no tsconfig to build'
    const v = tscProject(file, root, new Set())
    if (v) return v
  }
  return null
}
/** Small shell subset: exactly one command, no redirects, expansions, control
 * operators, arbitrary flags, credentials, path traversal or symlink escapes. */
export function triageEnvelope(r: TriageRequest): string | null {
  if (!r.command || r.command.length > 4000 || /[;&|<>\n\r$`\\*?{}[\]~!]/.test(r.command)) return 'shell syntax outside safe envelope'
  if (founderClass('Bash', { command: r.command })) return 'classifier veto'
  if (!isAbsolute(r.cwd) || !isAbsolute(r.tree)) return 'unknown owned tree or cwd'
  const commands = strictCommands(r.command)
  if (!commands || commands.length !== 1 || commands[0].writes.length) return 'not one plain command'
  const argv = commands[0].argv
  if (argv.length > 128) return 'too many operands to triage safely'
  try {
    if (lstatSync(r.tree).isSymbolicLink()) return 'owned tree is a symlink'
    const root = realpathSync(r.tree)
    if (!contained(root, realpathSync(r.cwd))) return 'cwd outside owned tree'
    const tscBin = argv[0] === 'tsc' || (argv[0] === 'npx' && (argv[1] === 'tsc' || (argv[1] === '--no-install' && argv[2] === 'tsc')))
    for (const word of argv.slice(1)) {
      if (protectedPath.test(word) || word.split(/[/\\]/).includes('..')) return 'protected or traversing path'
      if (tscBin && (word === '--build' || word === '-b')) continue
      if (word.startsWith('-')) {
        if (!/^(?:--|--no-install|--test|--noEmit|--run|--maxWorkers=[1-4]|--reporter=(?:default|dot|verbose)|--short|--stat|--name-only|--oneline|--no-ext-diff|--no-textconv|--reflink=auto|-c)$/.test(word)) return 'option outside safe envelope'
      } else {
        if (word.includes(':') && !(argv[0] === 'npm' && argv[1] === 'run' && word === argv[2] && /^test:[a-zA-Z0-9:_-]+$/.test(word))) return 'non-path operand outside safe envelope'
        const path = realPath(resolve(r.cwd, word))
        if (!contained(root, path) || protectedPath.test(path)) return 'path outside owned tree or protected'
      }
    }
    if (argv[0] === 'npx') {
      const binary = argv[1] === '--no-install' ? argv[2] : argv[1]
      if (!['vitest', 'tsc'].includes(binary)) return 'network install risk'
      if (!contained(root, realpathSync(resolve(r.cwd, 'node_modules', '.bin', binary)))) return 'tool outside owned tree'
    }
    if (argv[0] === 'cp') {
      // `-c` is the macOS APFS clone, `--reflink=auto` its GNU equivalent (a reflink where the filesystem has one, else a
      // plain copy). Both are the same safe shape: exactly one flag, one source, one destination. `--reflink=always`
      // and bare `--reflink` stay outside the envelope.
      if (argv.length !== 4 || (argv[1] !== '-c' && argv[1] !== '--reflink=auto')) return 'only a single regular-file clone is safe'
      for (const path of argv.slice(2)) if (!contained(root, realPath(resolve(r.cwd, path)))) return 'clone outside owned tree'
      if (!lstatSync(resolve(r.cwd, argv[2])).isFile()) return 'clone source is not a regular file'
      // Review 505 F2: the EFFECTIVE destination (into a directory: its entry of the source's name) must not exist yet.
      let dest = resolve(r.cwd, argv[3])
      try { if (statSync(dest).isDirectory()) dest = join(dest, basename(argv[2])) } catch { /* not there yet */ }
      if (exists(dest)) return 'clone would overwrite an existing file'
      if (!contained(root, realPath(dest)) || protectedPath.test(dest)) return 'clone outside owned tree'
    }
    if (tscBin && argv.some((w) => w === '--build' || w === '-b')) {
      const v = tscBuildVeto(r, argv, root)
      if (v) return v
    }
    const npm = npmScriptOf(r, argv, root)
    if (npm && 'veto' in npm) return npm.veto
    if (npm) {
      const inner = triageEnvelope({ ...r, command: npm.script, cwd: npm.dir })
      if (inner) return `npm script: ${inner}`
    }
  } catch { return 'path ownership cannot be verified' }
  return null
}

export type TriageModel = (request: TriageRequest, rules: readonly Rule[], signal: AbortSignal) => Promise<{ outcome: string; reason: string; model: string }>
export async function triageApproval(r: TriageRequest, options: { revoked?: readonly string[]; model?: TriageModel; timeoutMs?: number } = {}): Promise<TriageDecision> {
  const veto = triageEnvelope(r)
  if (veto) return decision('escalate', 3, 'envelope', veto)
  const row = APPROVAL_TRIAGE_RULES.find(rule => rule.pattern.test(r.command))
  if (!row || options.revoked?.includes(row.id)) return decision('escalate', 3, row?.id ?? 'unlisted', row ? 'rule revoked' : 'no safe rule')
  if (!row.model) return decision('allow', 1, row.id, row.description)
  // The model sees what npm would actually run, never only the script's name (review 505 F1).
  let npm: ReturnType<typeof npmScriptOf>
  try { npm = npmScriptOf(r, strictCommands(r.command)?.[0]?.argv ?? [], realpathSync(r.tree)) } catch { npm = { veto: 'package ownership cannot be verified' } }
  if (npm && 'veto' in npm) return decision('escalate', 3, row.id, npm.veto)
  if (npm) r = { ...r, script: npm.script }
  if (!options.model) return decision('escalate', 3, row.id, 'no cheap model available')
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const answer = await Promise.race([
      options.model(r, APPROVAL_TRIAGE_RULES, controller.signal),
      new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('triage timeout')) }, options.timeoutMs ?? 10_000) }),
    ])
    if (!['allow', 'deny', 'escalate'].includes(answer.outcome) || typeof answer.reason !== 'string' || !answer.reason.trim() || answer.reason.length > 500) return decision('escalate', 3, row.id, 'invalid model response')
    // Recheck filesystem evidence after the asynchronous model call.
    const changed = triageEnvelope(r)
    if (changed) return decision('escalate', 3, row.id, changed)
    return { ...decision(answer.outcome as TriageDecision['outcome'], 2, row.id, answer.reason), model: answer.model }
  } catch { return decision('escalate', 3, row.id, 'model failed or timed out') }
  finally { clearTimeout(timer); controller.abort() }
}
