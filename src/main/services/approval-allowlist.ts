import { readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'

/**
 * Approve from map r4 (PM, 24 Sep): a lead may ALLOW only what is on an explicit
 * safe allowlist. Everything else, including anything this module cannot parse,
 * is the founder's. It replaces "anything outside the founder-only denylist",
 * which three verifier rounds showed leaks by syntax (r2: 4, r3: 7 cases).
 *
 * Two gates, BOTH required, per simple command:
 *   1. the founder's own allow rules (`permissions.allow` in ~/.claude/settings.json,
 *      read live, never copied): an action he has not approved for himself, a
 *      lead cannot approve for him;
 *   2. a per-verb safety check here: those rules are prefix rules written for
 *      his own sessions, and several are broader than "safe" (`python3:*`,
 *      `node -e:*` and `awk:*` run arbitrary code, `find:*` can -delete,
 *      `git branch:*` can -D, `cp:*` can write anywhere). A verb with a founder
 *      rule but no check here stays with the founder.
 * The founder-only denylist (shared/approval-class) still vetoes on top.
 *
 * Shell is accepted only in a strict subset: words, '…', "…" without $ or `,
 * separated by && || ; | or newline; `< file`; `>`/`>>` only to /dev/null or a
 * file inside the roots. No substitution, expansion, heredoc, subshell,
 * background, assignment or ~.
 */

export type AllowRule =
  | { tool: 'Bash'; words: string[]; exact: boolean }
  | { tool: 'Edit'; dir: string; exact: boolean }
  | { tool: 'Read' | 'Glob' | 'Grep' }

export interface LeadPolicy {
  rules: AllowRule[]
  /** Where a lead may let an agent write: the pane's project, and tmp. */
  roots: string[]
  /** The agent's working directory (the hook's cwd), for relative paths. */
  cwd: string | null
}

export type Allowable = { ok: true } | { ok: false; why: string }
const no = (why: string): Allowable => ({ ok: false, why })
const OK: Allowable = { ok: true }

// ── The founder's rules ─────────────────────────────────────────────────────

/** Claude Code allow rules this gate understands. Any other form is ignored,
 *  which can only narrow what a lead may allow. */
export function parseAllowRules(list: unknown): AllowRule[] {
  if (!Array.isArray(list)) return []
  const out: AllowRule[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const s = raw.trim()
    if (s === 'Read' || s === 'Glob' || s === 'Grep') { out.push({ tool: s }); continue }
    let m = /^Bash\((.+)\)$/.exec(s)
    if (m) {
      const body = m[1]
      const prefix = body.endsWith(':*') ? body.slice(0, -2) : body
      if (prefix.includes('*') || !prefix.trim()) continue
      out.push({ tool: 'Bash', words: prefix.trim().split(/\s+/), exact: !body.endsWith(':*') })
      continue
    }
    m = /^Edit\((.+)\)$/.exec(s)
    if (m) {
      let p = m[1].replace(/^\/\//, '/')
      if (p.startsWith('~/')) p = join(homedir(), p.slice(2))
      if (!isAbsolute(p)) continue
      if (p.endsWith('/**')) { const d = p.slice(0, -3); if (!d.includes('*')) out.push({ tool: 'Edit', dir: normalize(d), exact: false }) }
      else if (!p.includes('*')) out.push({ tool: 'Edit', dir: normalize(p), exact: true })
    }
  }
  return out
}

export const FOUNDER_SETTINGS_PATH = () => join(homedir(), '.claude', 'settings.json')

let cache: { path: string; mtimeMs: number; size: number; rules: AllowRule[] } | null = null
/** The founder's allow rules, read live (re-read when the file changes).
 *  Missing or unreadable → none: every prompt goes to the founder. */
export function readFounderAllowRules(path = FOUNDER_SETTINGS_PATH()): AllowRule[] {
  try {
    const st = statSync(path)
    if (cache && cache.path === path && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.rules
    const rules = parseAllowRules(JSON.parse(readFileSync(path, 'utf8'))?.permissions?.allow)
    cache = { path, mtimeMs: st.mtimeMs, size: st.size, rules }
    return rules
  } catch {
    return []
  }
}

/** Shared temp roots a lead may let an agent write in, derived portably (r6, windows-paths guard):
 *  the OS temp dir and its real path, plus every directory a founder `Edit(<dir>/**)` rule names
 *  that IS a shared temp dir on disk (world-writable + sticky, like /tmp). Read from the rules, so no
 *  macOS literal lives here, and an Edit rule for an ordinary folder (a workspace) never widens the roots. */
export function tmpRoots(rules: AllowRule[]): string[] {
  const out = new Set<string>()
  const add = (d: string) => { out.add(d); try { out.add(realpathSync(d)) } catch { /* keep the literal */ } }
  add(tmpdir())
  for (const r of rules) {
    if (r.tool !== 'Edit' || r.exact) continue
    try {
      const st = statSync(r.dir)
      if (st.isDirectory() && (st.mode & 0o1000) !== 0 && (st.mode & 0o002) !== 0) add(r.dir)
    } catch { /* missing: not a root */ }
  }
  return [...out]
}

// ── Paths ───────────────────────────────────────────────────────────────────

/** Real path of `p` (the longest existing prefix resolved), so a symlink in
 *  tmp cannot point a write at ~/.zshrc. */
function realish(p: string): string {
  let head = normalize(p); const tail: string[] = []
  for (let guard = 0; guard < 64; guard++) {
    try { return join(realpathSync(head), ...tail.reverse()) } catch { /* climb */ }
    const up = dirname(head)
    if (up === head) break
    tail.push(head.slice(up.length).replace(/^\//, '')); head = up
  }
  return normalize(p)
}
const within = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : dir + '/')
/** r5 (PM): any .git/ directory is git's control area (config, hooks run code). APFS is case-insensitive. */
const GIT_DIR = /(?:^|[/=:])\.git(?:\/|$)/i
/** Inside a root and NOT inside any .git/ — after symlinks are resolved. */
function inRoots(p: string, roots: string[]): boolean {
  const r = realish(p)
  if (GIT_DIR.test(r) || GIT_DIR.test(normalize(p))) return false
  return roots.some((d) => within(r, realish(d)))
}
function absPath(p: string, cwd: string | null): string | null {
  if (!p) return null
  if (isAbsolute(p)) return normalize(p)
  return cwd && isAbsolute(cwd) ? resolve(cwd, p) : null
}

// ── Strict shell subset ─────────────────────────────────────────────────────

const WRITE_REDIRECT = /^(?:[12]?>>?|&>>?)$/
const PLAIN_TARGET = /^[A-Za-z0-9_./@%+,:=-]+$/

/** One simple command: its words, and the files its redirections write. */
export interface Segment { argv: string[]; writes: string[] }

/** Simple commands of `src` in the strict subset, or null when it leaves it. */
export function strictCommands(src: string): Segment[] | null {
  const out: Segment[] = []
  let cur: string[] = []
  let writes: string[] = []
  let word = ''
  let inWord = false
  const endWord = () => { if (inWord) { cur.push(word); word = ''; inWord = false } }
  const endCmd = (): boolean => { endWord(); if (!cur.length) return false; out.push({ argv: cur, writes }); cur = []; writes = []; return true }
  /** A plain redirection target at `j` (after spaces); returns [target, end] or null. */
  const target = (j: number): [string, number] | null => {
    while (src[j] === ' ' || src[j] === '\t') j++
    let k = j
    while (k < src.length && !/[\s;|&<>]/.test(src[k])) k++
    const t = src.slice(j, k)
    return t && PLAIN_TARGET.test(t) ? [t, k - 1] : null
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === "'") {
      const j = src.indexOf("'", i + 1); if (j < 0) return null
      word += src.slice(i + 1, j); inWord = true; i = j; continue
    }
    if (c === '"') {
      // Inside "…" only $ ` and \ are special: `\|` is literal, `\$` a literal $.
      let j = i + 1
      for (; j < src.length && src[j] !== '"'; j++) {
        const d = src[j]
        if (d === '\\') { const e = src[j + 1]; if (e === undefined) return null; if ('$`"\\\n'.includes(e)) { word += e; j++ } else word += d; continue }
        if (d === '$' || d === '`' || d === '!') return null
        word += d
      }
      if (j >= src.length) return null
      inWord = true; i = j; continue
    }
    if (c === ' ' || c === '\t') { endWord(); continue }
    if (c === '\n' || c === ';') { if (!endCmd()) { if (c === ';') return null } continue }
    if (c === '&' && src[i + 1] === '&') { if (!endCmd()) return null; i++; continue }
    if (c === '|') { if (!endCmd()) return null; if (src[i + 1] === '|') i++; continue }
    if (c === '<') {
      // `< file` only reads; `<<` (heredoc) and `<(…)` are code.
      if (inWord && !/^\d?$/.test(word)) endWord(); else { word = ''; inWord = false }
      if (src[i + 1] === '<' || src[i + 1] === '(' || src[i + 1] === '&') return null
      const t = target(i + 1); if (!t) return null
      i = t[1]; continue
    }
    if (c === '>' || (c === '&' && src[i + 1] === '>')) {
      let op = (inWord && /^\d$/.test(word) ? word : '') + (c === '&' ? '&>' : '>')
      if (inWord && !/^\d$/.test(word)) endWord(); else { word = ''; inWord = false }
      if (c === '&') i++
      if (src[i + 1] === '>') { op += '>'; i++ }
      if (!WRITE_REDIRECT.test(op)) return null
      if (src[i + 1] === '&') { // 2>&1, >&2
        if (!/^[12]?>$/.test(op) || !'12'.includes(src[i + 2] ?? 'x')) return null
        i += 2; continue
      }
      const t = target(i + 1); if (!t) return null
      if (t[0] !== '/dev/null') writes.push(t[0])
      i = t[1]; continue
    }
    if (/[$`\\(){}!#&*?[\]~^\x00-\x08\x0b-\x1f\x7f]/.test(c)) return null
    word += c; inWord = true
  }
  endWord()
  if (cur.length) out.push({ argv: cur, writes })
  else if (writes.length || (out.length && /(?:&&|\|\|?)\s*$/.test(src))) return null
  return out.length ? out : null
}

// ── Per-verb safety checks ──────────────────────────────────────────────────

type Check = (argv: string[], p: LeadPolicy) => string | null
const flags = (a: string[]) => a.slice(1).filter((x) => x.startsWith('-'))
const operands = (a: string[], from = 1) => a.slice(from).filter((x) => !x.startsWith('-'))
const reads: Check = () => null
const refuse = (why: string): Check => () => why
const noFlags = (bad: RegExp, why: string): Check => (a) => (flags(a).some((f) => bad.test(f)) ? why : null)

/** Writes: every path operand (sources too) inside the roots. */
const writesIn = (okFlag: RegExp): Check => (a, p) => {
  for (const f of flags(a)) if (!okFlag.test(f)) return `${a[0]} ${f} is not on the lead allowlist`
  const ops = operands(a)
  if (!ops.length) return `${a[0]} with no path`
  for (const o of ops) {
    const abs = absPath(o, p.cwd)
    if (!abs) return `${a[0]}: a relative path with no known working directory`
    if (!inRoots(abs, p.roots)) return `${a[0]} writes outside the project and tmp, or into .git/ (${o})`
  }
  return null
}

const LOCAL_URL = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:[/?#][^\s]*)?$/
const CURL_BOOL = /^(?:-[sSfiv]+|--silent|--show-error|--fail|--include|--verbose|--compressed|-N|--no-buffer)$/
const CURL_VALUE = /^(?:-X|--request|-H|--header|-d|--data|--data-raw|--data-binary|--json|-m|--max-time|--connect-timeout|-w|--write-out)$/
const curlLocal: Check = (a) => {
  let urls = 0
  for (let k = 1; k < a.length; k++) {
    const x = a[k]
    if (CURL_BOOL.test(x)) continue
    if (CURL_VALUE.test(x)) { if (a[k + 1] === undefined) return `curl ${x} needs a value`; k++; continue }
    if (/^-/.test(x)) return `curl ${x} is not on the lead allowlist`
    if (!LOCAL_URL.test(x)) return `curl to a non-local target (${x.slice(0, 80)})`
    urls++
  }
  return urls ? null : 'curl with no local URL'
}

const SED_PRINT = /^(?:(?:\d+|\$)(?:,(?:\d+|\$))?p)(?:;(?:(?:\d+|\$)(?:,(?:\d+|\$))?p))*$/
const sedPrint: Check = (a) => {
  if (a[1] !== '-n') return 'sed without -n'
  if (!a[2] || !SED_PRINT.test(a[2])) return 'sed -n with a script other than line-range prints'
  return a.slice(3).some((x) => x.startsWith('-')) ? 'sed with more options' : null
}

const GIT_READ_BAD = /^(?:--output(?:=.*)?|-o|--ext-diff|--exec(?:=.*)?|--upload-pack(?:=.*)?)$/
const GIT_BRANCH_FLAG = /^(?:-a|--all|-r|--remotes|-v|-vv|--verbose|-l|--list|--show-current|--no-color|--color(?:=\w+)?|--sort=.+|--format=.+|--contains|--no-contains|--merged|--no-merged|--points-at|--column|--no-column)$/
const GIT_BRANCH_ARGFLAG = new Set(['-l', '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at'])
const git: Check = (a) => {
  const sub = a[1]
  const rest = a.slice(2)
  switch (sub) {
    case 'status': case 'log': case 'diff': case 'show': case 'cat-file': case 'rev-parse': case 'blame':
      return rest.some((x) => GIT_READ_BAD.test(x)) ? `git ${sub} with an option that writes or runs` : null
    case 'stash': return rest[0] === 'list' ? null : 'git stash other than list'
    case 'branch':
      for (let k = 0; k < rest.length; k++) {
        const x = rest[k]
        if (GIT_BRANCH_FLAG.test(x)) continue
        if (!x.startsWith('-') && k > 0 && GIT_BRANCH_ARGFLAG.has(rest[k - 1])) continue
        return `git branch ${x} changes branches`
      }
      return null
    default: return `git ${sub ?? ''} is not on the lead allowlist`
  }
}

const NPM_SCRIPT = /^(?:test(?:[:-][\w:.-]+)?|typecheck(?::strict)?|build:mcp)$/
const npm: Check = (a) => {
  if (a[1] === 'test') return null
  if (a[1] === 'run' && a[2] && NPM_SCRIPT.test(a[2])) return null
  return `npm ${a.slice(1, 3).join(' ')} is not tests or typecheck`
}
const TSC_WRITES = /^--(?:outDir|outFile|declarationDir|tsBuildInfoFile|rootDir)(?:=.*)?$/
const npx: Check = (a) => {
  if (a[1] === 'vitest') return null
  if (a[1] === 'tsc') return a.some((x) => TSC_WRITES.test(x)) ? 'tsc writing outside its config' : null
  if (a[1] === 'asar') return a[2] === 'list' || a[2] === 'l' ? null : 'asar other than list'
  return `npx ${a[1] ?? ''} is not on the lead allowlist`
}

const CHECKS: Record<string, Check> = {
  ls: reads, cat: reads, head: reads, tail: reads, wc: reads, grep: reads, diff: reads,
  shasum: reads, sha256sum: reads, stat: reads, which: reads, echo: reads, printf: reads,
  df: reads, du: reads, pgrep: reads, lsof: reads, ps: reads, jq: reads, uptime: reads,
  file: noFlags(/^-[a-zA-Z]*C/, 'file -C writes a magic file'),
  rg: noFlags(/^--pre(?:-glob)?(?:=.*)?$/, 'rg --pre runs a program'),
  find: (a) => (a.some((x) => /^-(?:exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/.test(x)) ? 'find that runs, deletes or writes' : null),
  sed: sedPrint,
  date: (a) => (a.slice(1).every((x) => /^\+/.test(x) || /^-[uRj]+$/.test(x)) ? null : 'date that may set the clock'),
  sysctl: (a) => (a.slice(1).some((x) => /^-[a-zA-Z]*w/.test(x) || x.includes('=')) ? 'sysctl that writes' : null),
  node: (a) => (a[1] === '--check' && a.length === 3 && !a[2].startsWith('-') ? null : 'node other than --check <file>'),
  patch: (a) => (a.includes('--dry-run') ? null : 'patch without --dry-run'),
  codesign: (a) => (a.some((x) => /^(?:-s|--sign|-f|--force|--remove-signature)$/.test(x)) ? 'codesign that signs' : null),
  git, npm, npx, curl: curlLocal,
  mkdir: writesIn(/^-[pv]+$/),
  touch: writesIn(/^-[amc]+$/),
  cp: writesIn(/^-[rRpavnfcXPHL]+$/),
  // A founder rule exists for these, but they run arbitrary code: founder.
  python3: refuse('python3 runs arbitrary code'),
  awk: refuse('awk can run commands and write files'),
}

function ruleMatches(r: Extract<AllowRule, { tool: 'Bash' }>, argv: string[]): boolean {
  if (argv.length < r.words.length) return false
  const last = r.words.length - 1
  for (let k = 0; k < last; k++) if (argv[k] !== r.words[k]) return false
  if (r.exact) return argv.length === r.words.length && argv[last] === r.words[last]
  return argv[last].startsWith(r.words[last])
}

const EXPANSION = /[*?[\]{}~$`!^]/
export function bashAllowable(command: string, p: LeadPolicy): Allowable {
  if (!command.trim()) return no('an empty command')
  const cmds = strictCommands(command)
  if (!cmds) return no('the command uses shell features the lead allowlist does not accept (substitution, redirection, heredoc, subshell, background, variables)')
  const bashRules = p.rules.filter((r): r is Extract<AllowRule, { tool: 'Bash' }> => r.tool === 'Bash')
  let cwd = p.cwd
  for (const { argv, writes } of cmds) {
    // r5 (PM, fail closed): a glob or expansion character ANYWHERE in ANY word, quoted or
    // not, flags included — the checks below read words literally; zsh `=cmd` too.
    for (const w of [...argv, ...writes]) {
      if (EXPANSION.test(w) || w.startsWith('=')) return no(`a glob or expansion character in \`${w.slice(0, 60)}\``)
      if (GIT_DIR.test(w)) return no(`touches a .git/ directory (\`${w.slice(0, 60)}\`)`)
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) return no('a command prefixed with a variable assignment')
    for (const w of writes) {
      const abs = absPath(w, cwd)
      if (!abs || !inRoots(abs, p.roots)) return no(`writes a file outside the project and tmp, or into .git/ (> ${w})`)
    }
    if (argv[0] === 'cd' && !writes.length) {
      // Claude Code's own rule: cd inside the working area needs no approval.
      const to = argv.length === 2 ? absPath(argv[1], cwd) : null
      if (!to || !inRoots(to, p.roots)) return no('cd outside the project and tmp, or into .git/')
      cwd = to
      continue
    }
    if (!bashRules.some((r) => ruleMatches(r, argv))) return no(`\`${argv.slice(0, 3).join(' ')}\` is not among the founder's allowed commands`)
    const check = CHECKS[argv[0]]
    if (!check) return no(`\`${argv[0]}\` has no lead-safety check`)
    const bad = check(argv, { ...p, cwd })
    if (bad) return no(bad)
  }
  return OK
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** May a lead allow this tool call? Only when it is on the allowlist. */
export function leadAllowable(tool: string, input: unknown, p: LeadPolicy): Allowable {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (tool === 'Bash') return bashAllowable(str(i.command), p)
  if (tool === 'Read' || tool === 'Glob' || tool === 'Grep') {
    return p.rules.some((r) => r.tool === tool) ? OK : no(`${tool} is not among the founder's allowed tools`)
  }
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const raw = str(i.file_path) || str(i.notebook_path)
    if (!isAbsolute(raw)) return no('an edit without an absolute path')
    const path = normalize(raw)
    const real = realish(path)
    const ruled = p.rules.some((r) => r.tool === 'Edit' && (r.exact ? real === realish(r.dir) : within(real, realish(r.dir))))
    if (!ruled) return no('an edit outside the founder\'s allowed edit paths')
    if (!inRoots(path, p.roots)) return no('an edit outside the project and tmp, or inside .git/')
    return OK
  }
  return no(`${tool} is not on the lead allowlist`)
}
