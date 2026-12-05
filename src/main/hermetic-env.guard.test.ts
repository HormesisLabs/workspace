import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import { hermeticEnv, isInheritedRouteVar } from '../shared/hermetic-env'

/**
 * 212: no test may hand a child process the environment it inherited.
 *
 * release211's build failed because claude-statusline-script.test.ts spawned
 * the generated script with `{ ...process.env }` from a Workspace pane: the
 * pane's HORMESIS_API_PORT won, the test's own server received nothing, and
 * the fake payloads went to the LIVE app on 7020. Every child a test starts —
 * child_process or node-pty — must be given `env:` explicitly, built with
 * hermeticEnv(process.env, { …what the test means }) or written out in full.
 *
 * A call that omits `env` inherits everything, so it counts as a leak too. An
 * intentional pass-through (a fake `claude` handing its env to its own hook)
 * carries a `hermetic-env: <reason>` comment inside the call or on its line.
 */

const REPO = resolve('.')
const ROOTS = ['src', 'scripts'].map((d) => resolve(d))
const TEST_FILE = /\.test\.(ts|tsx|mjs)$/
const SPAWN_FNS = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']
const ALIAS = /promisify\((\w+)\)/g
const MARKER = /hermetic-env:/
const SELF = resolve('src/main/hermetic-env.guard.test.ts')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__fixtures__') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (TEST_FILE.test(name)) out.push(p)
  }
  return out
}

/** The argument text of the call whose `(` is at `open`: parens balanced, quoted strings skipped. */
function callArgs(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === "'" || c === '"') {
      for (i++; i < src.length && src[i] !== c && src[i] !== '\n'; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

const lineOf = (src: string, at: number): string => src.slice(src.lastIndexOf('\n', at) + 1, (src.indexOf('\n', at) + 1 || src.length + 1) - 1)
const lineNo = (src: string, at: number): number => src.slice(0, at).split('\n').length

/**
 * The local names through which `src` can start a REAL process: child_process /
 * node-pty functions bound by import (renamed or not), by `require` destructuring,
 * or as `createRequire(…)('node-pty').spawn`, plus namespace imports. A module the
 * file vi.mock()s is skipped — its calls reach the mock, not the OS — and a
 * test-local helper that merely happens to be called `spawn` is not a binding.
 */
function spawnBindings(src: string): { fns: Set<string>; namespaces: Set<string> } {
  const fns = new Set<string>()
  const namespaces = new Set<string>()
  for (const mod of ['child_process', 'node-pty']) {
    if (new RegExp(`vi\\.mock\\(\\s*['"](?:node:)?${mod}['"]`).test(src)) continue
    const bind = (list: string, sep: RegExp): void => {
      for (const part of list.split(',')) {
        const [from, as] = part.replace(/\btype\s+/, '').split(sep).map((s) => s.trim())
        if (SPAWN_FNS.includes(from)) fns.add(as || from)
      }
    }
    const q = `['"](?:node:)?${mod}['"]`
    for (const x of src.matchAll(new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*${q}`, 'g'))) bind(x[1], /\s+as\s+/)
    for (const x of src.matchAll(new RegExp(`\\{([^}]*)\\}\\s*=\\s*require\\(\\s*${q}\\s*\\)`, 'g'))) bind(x[1], /\s*:\s*/)
    for (const x of src.matchAll(new RegExp(`import\\s*\\*\\s*as\\s+(\\w+)\\s+from\\s*${q}`, 'g'))) namespaces.add(x[1])
    for (const x of src.matchAll(new RegExp(`(\\w+)\\s*=\\s*[^\\n;]*\\(\\s*${q}\\s*\\)\\.(\\w+)`, 'g'))) if (SPAWN_FNS.includes(x[2])) fns.add(x[1])
  }
  return { fns, namespaces }
}

/** Every spawn in `src` that passes the inherited environment through. */
function leakingSpawns(src: string): Array<{ line: number; call: string; why: string }> {
  const { fns, namespaces } = spawnBindings(src)
  const alts = [...fns, ...[...namespaces].map((n) => `${n}\\.(?:${SPAWN_FNS.join('|')})`)]
  const out: Array<{ line: number; call: string; why: string }> = []
  if (!alts.length) return out
  for (const m of src.matchAll(new RegExp(`(?<![.\\w$])(${alts.join('|')})!?\\(`, 'g'))) {
    const args = callArgs(src, m.index! + m[0].length - 1)
    if (MARKER.test(args) || MARKER.test(lineOf(src, m.index!))) continue
    const call = `${m[1]}(${args.replace(/\s+/g, ' ').slice(0, 90)}…)`
    if (!/\benv\b/.test(args)) out.push({ line: lineNo(src, m.index!), call, why: 'no env: the child inherits process.env' })
    else if (/\.\.\.\s*process\.env\b|\benv\s*:\s*process\.env\b(?!\s*\.)/.test(args)) out.push({ line: lineNo(src, m.index!), call, why: 'process.env passed through unfiltered' })
  }
  for (const m of src.matchAll(ALIAS)) {
    if (!fns.has(m[1]) || MARKER.test(lineOf(src, m.index!))) continue
    out.push({ line: lineNo(src, m.index!), call: m[0], why: 'a promisified alias hides its calls from this guard: mark it and pass env at every call' })
  }
  return out
}

describe('hermetic test spawns (212)', () => {
  it('no test file spawns a child with the inherited environment', () => {
    const files = ROOTS.flatMap((r) => walk(r)).filter((f) => f !== SELF)
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((f) => leakingSpawns(readFileSync(f, 'utf8')).map((l) => `${relative(REPO, f)}:${l.line} ${l.why} — ${l.call}`))
    expect(offenders).toEqual([])
  })

  it('the scanner catches what it claims to (so a green run means something)', () => {
    const head = "import { spawn, spawnSync, exec, execSync, execFileSync, execFile } from 'child_process'\n"
    expect(leakingSpawns(head + 'spawn(process.execPath, [f], { env: { ...process.env, X: "1" } })')).toHaveLength(1)
    expect(leakingSpawns(head + "spawnSync(cmd, { shell: true, input })")).toHaveLength(1)
    expect(leakingSpawns(head + "execFileSync('/bin/sh', ['-c', 'echo (x'], { env: process.env })")).toHaveLength(1)
    expect(leakingSpawns(head + 'const run = promisify(execFile)')).toHaveLength(1)
    // every binding form: renamed, require-destructured, createRequire, namespace, node-pty
    expect(leakingSpawns("import { spawn as sp } from 'node:child_process'\nsp('x', [])")).toHaveLength(1)
    expect(leakingSpawns("const { execSync } = require('child_process')\nexecSync(cmd, { shell: '/bin/sh' })")).toHaveLength(1)
    expect(leakingSpawns("let spawn = null\nspawn = createRequire(import.meta.url)('node-pty').spawn\nspawn!('/bin/cat', [], { cols: 80 })")).toHaveLength(1)
    expect(leakingSpawns("import * as cp from 'child_process'\ncp.execFileSync('git', ['status'])")).toHaveLength(1)
    expect(leakingSpawns("import { spawn } from 'node-pty'\nspawn('/bin/sh', [], { cols: 80, rows: 24 })")).toHaveLength(1)
    // hermetic forms pass
    expect(leakingSpawns(head + 'spawn(process.execPath, [f], { env: hermeticEnv(process.env, { X: "1" }) })')).toEqual([])
    expect(leakingSpawns(head + "execFileSync('git', a, { cwd, env: { PATH: process.env.PATH ?? '' } })")).toEqual([])
    expect(leakingSpawns(head + "execSync(c, { env: process.env /* hermetic-env: by design */ })")).toEqual([])
    // not a real process: RegExp#exec, a test-local helper named spawn, a vi.mock()ed module
    expect(leakingSpawns(head + '/a/.exec(s)')).toEqual([])
    expect(leakingSpawns('function spawn(kind) { return pm.spawn(kind) }\nspawn()')).toEqual([])
    expect(leakingSpawns("vi.mock('node-pty', () => ({ spawn: vi.fn() }))\nimport { spawn } from 'node-pty'\nspawn('x', [])")).toEqual([])
  })

  it('no route variable reaches a test worker (the vitest global setup stripped them)', () => {
    expect(Object.keys(process.env).filter(isInheritedRouteVar)).toEqual([])
  })

  it('hermeticEnv drops every route variable and keeps only what the caller adds back', () => {
    const base = { PATH: '/bin', HOME: '/h', HORMESIS_API_PORT: '7020', HORMESIS_API_KEY_PATH: '/k', HORMESIS_PANE_ID: 'p', HORMESIS_TERM_THEME: 'dark', CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/x', UNDEF: undefined }
    expect(hermeticEnv(base)).toEqual({ PATH: '/bin', HOME: '/h' })
    expect(hermeticEnv(base, { HORMESIS_PANE_ID: 'pty-test', USER_EXIT: '3' })).toEqual({ PATH: '/bin', HOME: '/h', HORMESIS_PANE_ID: 'pty-test', USER_EXIT: '3' })
    expect(base.HORMESIS_API_PORT).toBe('7020') // the input is not mutated
  })

  it('the build script strips exactly what the tests strip (scripts/hermetic-env.mjs ≡ src/shared/hermetic-env.ts)', async () => {
    const mjs = (await import(/* @vite-ignore */ resolve('scripts/hermetic-env.mjs'))) as { isInheritedRouteVar: (n: string) => boolean; hermeticEnv: typeof hermeticEnv }
    const names = ['HORMESIS_API_PORT', 'HORMESIS_', 'HORMESIS_X_Y', 'hormesis_api_port', 'XHORMESIS_API_PORT', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CONFIG_DIRS', 'CODEX_HOME', 'CODEX_HOMES', 'PATH', 'HOME', 'CLAUDE_CODE_ENTRYPOINT']
    for (const n of names) expect(mjs.isInheritedRouteVar(n), n).toBe(isInheritedRouteVar(n))
    const base = Object.fromEntries(names.map((n) => [n, 'v']))
    expect(mjs.hermeticEnv(base, { A: '1' })).toEqual(hermeticEnv(base, { A: '1' }))
  })
})
