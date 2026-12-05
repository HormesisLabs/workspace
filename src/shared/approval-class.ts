/**
 * Approve from map (193): which native permission prompts are the FOUNDER's.
 *
 * A lead may allow a worker's prompt only outside this group (PM ruling, 24 Sep).
 * The group is fixed and deterministic on purpose: it is decided here, from the
 * exact tool call, never by the lead's judgement — a lead is a model, and the
 * text it would judge is written by the agent asking.
 *
 * Classes (the ruling's four, in order of precedence):
 *   destructive — rm -rf, deleting data or branches, force-push, dropping tables,
 *                 and code the prompt cannot show (eval, piped into a shell)
 *   outbound    — sending messages or email, publishing, pushing to a remote
 *   money       — payments, billing, secrets, credentials, auth files
 *   settings    — changes to settings or permissions
 *
 * Over-matching is the safe direction: a false positive costs the founder one
 * click; a false negative lets a lead allow something it must not.
 */

/** `unlisted` (r4): not on the lead allowlist (main/services/approval-allowlist.ts).
 *  It is the default for everything; the four named classes are why a card says more. */
export type FounderClass = 'destructive' | 'outbound' | 'money' | 'settings' | 'unlisted'

export interface FounderClassResult { cls: FounderClass; why: string }

type Rule = { cls: FounderClass; re: RegExp; why: string }

// Shell commands. Each rule reads the whole command (chains included), so a
// harmless first link cannot hide a second.
const SHELL_RULES: Rule[] = [
  { cls: 'destructive', re: /\brm\s+(?:-[a-zA-Z]*[rRf][a-zA-Z]*\b|--recursive\b|--force\b)/, why: 'deletes files recursively or by force (rm -r/-f)' },
  { cls: 'destructive', re: /\b(?:rmdir|shred|unlink)\b/, why: 'deletes files or directories' },
  { cls: 'destructive', re: /\bfind\b[^|;&]*\s-delete\b/, why: 'deletes files (find -delete)' },
  { cls: 'destructive', re: /\bgit\s+push\b[^|;&]*(?:\s--force(?:-with-lease)?\b|\s-f\b|\s\+\S)/, why: 'force-pushes' },
  { cls: 'destructive', re: /\bgit\s+push\b[^|;&]*\s(?:--delete\b|-d\b|:\S)/, why: 'deletes a remote branch' },
  { cls: 'destructive', re: /\bgit\s+branch\s+[^|;&]*-(?:D|d|-delete)\b/, why: 'deletes a branch' },
  { cls: 'destructive', re: /\bgit\s+(?:reset\s+--hard\b|clean\s+-[a-zA-Z]*f|checkout\s+(?:--\s+)?\.(?:\s|$)|restore\s+(?:--\S+\s+)*\.(?:\s|$)|stash\s+(?:drop|clear)\b|filter-(?:branch|repo)\b|update-ref\s+-d\b|reflog\s+expire\b)/, why: 'discards git history or uncommitted work' },
  { cls: 'destructive', re: /\b(?:drop|truncate)\s+(?:table|database|schema|index|view)\b|\bdelete\s+from\b|\bdropdb\b/i, why: 'drops or deletes database data' },
  { cls: 'destructive', re: /\b(?:mkfs|diskutil\s+(?:erase|partition)|dd\s+[^|;&]*\bof=)/, why: 'overwrites a disk or device' },
  { cls: 'destructive', re: /\b(?:docker\s+(?:rm|rmi|volume\s+rm|system\s+prune|compose\s+down\s+[^|;&]*-v)|railway\s+(?:down|delete)|kubectl\s+delete)\b/, why: 'removes containers, volumes or deployed services' },
  { cls: 'destructive', re: /\beval\b|\|\s*(?:ba|z|fi)?sh\b|\bbase64\s+(?:-d|--decode|-D)\b/, why: 'runs code the prompt cannot show (eval, or piped into a shell)' },
  { cls: 'outbound', re: /\bgit\s+push\b/, why: 'pushes to a remote' },
  { cls: 'outbound', re: /\b(?:npm|pnpm|yarn)\s+publish\b|\b(?:twine|gem)\s+(?:upload|push)\b|\bcargo\s+publish\b|\bdocker\s+push\b/, why: 'publishes a package or image' },
  { cls: 'outbound', re: /\bgh\s+(?:pr\s+(?:create|merge|comment|review|close|edit)|issue\s+(?:create|comment|close|edit)|release\s+(?:create|upload|delete)|repo\s+(?:create|delete|edit)|api\s+[^|;&]*(?:-X|--method)\s*(?:POST|PUT|PATCH|DELETE))\b/i, why: 'writes to GitHub' },
  { cls: 'outbound', re: /\b(?:railway\s+(?:up|deploy|redeploy)|vercel\b[^|;&]*--prod|netlify\s+deploy|fly\s+deploy|firebase\s+deploy)\b/, why: 'deploys' },
  { cls: 'outbound', re: /\b(?:sendmail|mailx?|mutt|osascript\b[^|;&]*\b(?:Messages|Mail)\b)/, why: 'sends a message or email' },
  { cls: 'outbound', re: /\b(?:curl|wget|http|xh)\b(?=[^|;&]*(?:\s-X\s*(?:POST|PUT|PATCH|DELETE)\b|\s--request\s+(?:POST|PUT|PATCH|DELETE)\b|\s(?:-d|--data(?:-\w+)?|--json|-F|--form|--upload-file|-T)\b))(?![^|;&]*\b(?:localhost|127\.0\.0\.1|\[::1\])\b)/i, why: 'sends data to a network service' },
  // Standalone words only: a file or identifier NAMED invoices.py is code, not money moving
  // (measured: an invoicing product's agents touch `app/routers/invoices.py` all day).
  { cls: 'money', re: /\bstripe\b|(?<![\w/.-])(?:payments?|billing|invoices?|refunds?|payouts?|subscriptions?)(?![\w/.-])|hormesis-?pay/i, why: 'touches payments or billing' },
  { cls: 'money', re: /(?:^|[\s/'"=])\.env(?:\.[\w-]+)?\b|auth\.json|credentials|\.ssh\/|id_(?:rsa|ed25519|ecdsa)|\.npmrc|\.netrc|\.pgpass|\bsecrets?\b|\bsecurity\s+(?:find|add|delete|dump)-|keychain|\bgh\s+auth\b|\bop\s+(?:read|item)\b|api[_-]?key/i, why: 'reads or changes secrets or credentials' },
  { cls: 'settings', re: /\.claude\/|settings(?:\.local)?\.json|\.codex\/|hooks\.json|\/permissions\b|\bsudo\b|\bchmod\b|\bchown\b|\bgit\s+config\b|\bdefaults\s+write\b|\bcrontab\b|\blaunchctl\b|\bsystemctl\b|\bxattr\b|\bspctl\b|\bcsrutil\b/, why: 'changes settings or permissions' },
  // ── Windows: PowerShell cmdlets and cmd built-ins (their names ignore case). Before these, the four classes were
  // decided by Unix verbs only: `Remove-Item -Recurse -Force build` or an outbound `Invoke-RestMethod -Method Post` had
  // no class, so the founder's "Allow for this agent" (441) could store `PowerShell: Remove-Item …` as a standing rule
  // and every later `Remove-Item …` from that pane ran without a card. Only names that are unmistakable as TEXT sit
  // here; the short aliases (`del`, `rd`, `ri`, `erase`, `iwr`, `irm`) are everyday words, so they count as verbs
  // only (verbOf).
  { cls: 'destructive', re: /\b(?:Remove-Item|Remove-ItemProperty|Clear-Content|Clear-RecycleBin|Clear-Disk|Format-Volume|Remove-Partition|Initialize-Disk)\b/i, why: 'deletes files or data (PowerShell)' },
  { cls: 'destructive', re: /\bcmd(?:\.exe)?\b[^|;&\n]*\/{1,2}[ckr][^\n]*\b(?:rd|rmdir|del|erase|format)\b/i, why: 'deletes files through cmd' },
  { cls: 'destructive', re: /\[(?:System\.)?IO\.(?:File|Directory)\]::Delete\(/i, why: 'deletes files through .NET (PowerShell)' },
  { cls: 'destructive', re: /\b(?:Invoke-Expression|iex)\b|\b(?:powershell|pwsh)(?:\.exe)?\b[^|;&\n]*\s['"]?-{1,2}(?:e|ec|en|enc[a-z]*)\b|\[(?:System\.)?Convert\]::FromBase64String\(/i, why: 'runs code the prompt cannot show (Invoke-Expression, or an encoded PowerShell command)' },
  { cls: 'outbound', re: /\bSend-MailMessage\b|\bNet\.Mail\.SmtpClient\b|\.Upload(?:String|File|Data|Values)(?:Async)?\(/i, why: 'sends a message or uploads data (PowerShell)' },
  // (A writing Invoke-WebRequest / Invoke-RestMethod anywhere in the text is read by psNetText, with its target parsed.)
  { cls: 'settings', re: /\b(?:Set-ExecutionPolicy|Set-Acl|icacls|takeown|Register-ScheduledTask|Unregister-ScheduledTask|New-Service|Set-Service|Set-ItemProperty|New-ItemProperty|bcdedit|setx)\b|\breg(?:\.exe)?\s+(?:add|delete|import|copy|restore|load|unload)\b|\bschtasks(?:\.exe)?\s+[^|;&\n]*\/(?:create|delete|change)\b|\bsc(?:\.exe)?\s+(?:config|delete|create|sdset)\b|\bnet1?(?:\.exe)?\s+(?:user|localgroup|share|accounts)\b|-Verb\s+['"]?RunAs\b/i, why: 'changes Windows settings, permissions, services or the registry' },
]

// File tools: the path decides.
const PATH_RULES: Rule[] = [
  { cls: 'money', re: /(?:^|\/)\.env(?:\.[\w-]+)?$|auth\.json$|credentials|\/\.ssh\/|id_(?:rsa|ed25519|ecdsa)|\.npmrc$|\.netrc$|\.pgpass$|secrets?\b|keychain/i, why: 'writes secrets or credentials' },
  { cls: 'settings', re: /\/\.claude\/|settings(?:\.local)?\.json$|\/\.codex\/|hooks\.json$|\/\.git\/(?:config|hooks\/)|\/LaunchAgents\/|\/\.(?:zshrc|bashrc|bash_profile|profile|zprofile)$/, why: 'changes settings or permissions' },
]

// ── MCP tools: by what the call DOES (r2, verifier B) ─────────────────────
// A connected MCP server is an external system. A call that changes it is an
// external write (outbound); one that deletes is destructive; one that touches
// customers, money or credentials is the founder's however it is phrased.
// Reads stay with the lead. Workspace's own server is not external.
const MCP_OWN_SERVERS = new Set(['hormesis-workspace'])
const MCP_DELETE = /(?:^|[_-])(?:delete|remove|drop|destroy|purge|wipe|truncate|erase|kill)(?:[_-]|s?$)/i
const MCP_READ = /^(?:get|list|search|read|query|fetch|find|describe|view|lookup|count|show|check|status|inspect|preview|export|download|whoami|ping|health)(?:[_-]|$)/i
const MCP_MONEY = /pay|charge|refund|invoice|billing|stripe|secret|credential|token|password|api[_-]?key/i
// People a business serves: a change to them is a customer change.
const MCP_CUSTOMER = /customer|client|contact|subscriber|member|account|user|lead|deal|crm|patient|prospect|hubspot|salesforce|intercom|zendesk|mailchimp/i
const MCP_SETTINGS = /(?:^|[_-])(?:permission|settings?|config|approval|role|policy)s?(?:[_-]|$)/i

function mcpClass(server: string, name: string): FounderClassResult | null {
  if (MCP_DELETE.test(name)) return { cls: 'destructive', why: 'deletes through a connected service' }
  if (MCP_MONEY.test(name) || MCP_MONEY.test(server)) return { cls: 'money', why: 'touches payments or credentials through a connected service' }
  if (MCP_OWN_SERVERS.has(server)) return null
  if (MCP_READ.test(name)) return null
  // Anything else changes an external system.
  if (MCP_CUSTOMER.test(name) || MCP_CUSTOMER.test(server)) return { cls: 'money', why: 'changes customer records through a connected service' }
  if (MCP_SETTINGS.test(name)) return { cls: 'settings', why: 'changes settings or permissions through a connected service' }
  return { cls: 'outbound', why: 'changes an external system through a connected service' }
}

// ── Shell: by VERB (r2, verifier B) ────────────────────────────────────────
// The text rules above miss a verb that is not adjacent to what they expect
// (`rm file` without flags, `git -C dir push`). This layer splits a command
// into simple commands and classifies each by its real verb, after unwrapping
// what only runs another command (sudo, env, xargs, find -exec, `bash -c`,
// `VAR=x`). It is not a shell; what it cannot parse the text layer still reads.

/** Simple commands (argv) of a shell string: quotes honoured; `;` `&&` `||`
 *  `|` `&` newlines and parens split; `$( )` and backticks parsed as their own. */
export function simpleCommands(src: string, depth = 0): string[][] {
  const out: string[][] = []
  if (depth > 4) return out
  let cur: string[] = []
  let word = ''
  let inWord = false
  const endWord = () => { if (inWord) { cur.push(word); word = ''; inWord = false } }
  const endCmd = () => { endWord(); if (cur.length) out.push(cur); cur = [] }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === "'") { const j = src.indexOf("'", i + 1); const e = j < 0 ? src.length : j; word += src.slice(i + 1, e); inWord = true; i = e; continue }
    if (c === '"') {
      let j = i + 1; let body = ''
      while (j < src.length && src[j] !== '"') { if (src[j] === '\\' && j + 1 < src.length) { body += src[j + 1]; j += 2; continue } body += src[j]; j++ }
      // A command substitution inside double quotes still runs.
      for (const m of body.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) out.push(...simpleCommands(m[1] ?? m[2] ?? '', depth + 1))
      word += body; inWord = true; i = j; continue
    }
    if (c === '\\' && i + 1 < src.length) { word += src[i + 1]; inWord = true; i++; continue }
    if (c === '$' && src[i + 1] === '(') {
      let d = 0; let j = i + 1
      for (; j < src.length; j++) { if (src[j] === '(') d++; else if (src[j] === ')' && --d === 0) break }
      out.push(...simpleCommands(src.slice(i + 2, j), depth + 1)); word += '$()'; inWord = true; i = j; continue
    }
    if (c === '`') { const j = src.indexOf('`', i + 1); const e = j < 0 ? src.length : j; out.push(...simpleCommands(src.slice(i + 1, e), depth + 1)); i = e; continue }
    if (c === '#' && !inWord) { const j = src.indexOf('\n', i); i = j < 0 ? src.length : j - 1; continue }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')') { endCmd(); continue }
    if (c === ' ' || c === '\t') { endWord(); continue }
    word += c; inWord = true
  }
  endCmd()
  return out
}

/** The verb a word runs: its last path part (`/bin/rm`, `'C:\\Git\\usr\\bin\\rm'`), lower case, without `.exe`. APFS
 *  and NTFS find `RM` as rm, PowerShell and cmd ignore case (`DEL`, `Remove-Item`), and Git Bash runs `rm.exe`. */
const base = (w: string) => w.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.exe$/, '')
/** Wrappers that run the rest of the line as a command, and how many option words they take. */
function unwrap(argv: string[], depth: number, extra: string[][]): string[] {
  let a = argv.slice()
  for (let guard = 0; guard < 8 && a.length; guard++) {
    while (a.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[0])) a.shift()
    const v = base(a[0] ?? '')
    if (['sudo', 'doas'].includes(v)) { a.shift(); while (a[0]?.startsWith('-')) { const o = a.shift()!; if (/^-[ugCDhpr]$/.test(o)) a.shift() } continue }
    if (v === 'env') { a.shift(); while (a[0] && (a[0].startsWith('-') || /^[A-Za-z_]\w*=/.test(a[0]))) { const o = a.shift()!; if (o === '-u' || o === '-C') a.shift() } continue }
    if (['nohup', 'time', 'command', 'exec', 'builtin', 'caffeinate', 'unbuffer'].includes(v)) { a.shift(); while (a[0]?.startsWith('-')) a.shift(); continue }
    if (v === 'nice') { a.shift(); if (a[0] === '-n') a.splice(0, 2); else if (a[0]?.startsWith('-')) a.shift(); continue }
    if (v === 'timeout' || v === 'gtimeout') { a.shift(); while (a[0]?.startsWith('-')) a.shift(); a.shift(); continue }
    if (v === 'stdbuf') { a.shift(); while (a[0]?.startsWith('-')) a.shift(); continue }
    if (v === 'xargs') { a.shift(); while (a[0]?.startsWith('-')) { const o = a.shift()!; if (/^-[nIPLdsE]$/.test(o)) a.shift() } continue }
    // Windows: `powershell -Command <text>` (any prefix of -Command; a bare first operand is a command too) and
    // `cmd /c <line>` (`//c` from Git Bash) run the rest as a command, like `bash -c`. `-File script.ps1` runs a file,
    // as `bash script.sh` does, and stays as it is. An encoded command is classed by its verb (verbOf).
    if (v === 'powershell' || v === 'pwsh') {
      let k = 1; let file = false
      while (k < a.length && /^[-/]/.test(a[k])) {
        const o = a[k].replace(/^[-/]+/, '').toLowerCase()
        // J4 r2: an encoded command keeps its argv whole, so verbOf sees the flag however it was quoted or prefixed
        // (`"-enc"`, `/enc`); reducing it to `pwsh` here lost it.
        if (PS_ENCODED.test(o)) return a
        if (o && 'command'.startsWith(o)) { k++; break }
        if (o && 'file'.startsWith(o)) file = true
        if (PS_OPTS_WITH_ARG.some((name) => o.length >= 2 && name.startsWith(o)) || ['ep', 'ex', 'w', 'wd', 'if', 'of', 'f'].includes(o)) k++
        k++
      }
      if (!file && k < a.length) { extra.push(...simpleCommands(a.slice(k).join(' '), depth + 1)); return a.slice(0, 1) }
      return a
    }
    if (v === 'cmd') {
      // J4 r2 (fail closed): cmd's switches may be joined (`/q/c`) or stuck to the command (`/cdel x`), and `/r` runs
      // the rest as `/c` and `/k` do. Whatever follows the switches is read as a command line, found or not.
      let k = 1; let stuck = ''
      scan: for (; k < a.length && /^\/{1,2}[^/]/.test(a[k]); k++) {
        for (const seg of a[k].match(/[^/]+/g) ?? []) if (/^[ckr]/i.test(seg)) { stuck = seg.slice(1); k++; break scan }
      }
      const line = [stuck, ...a.slice(k)].filter(Boolean).join(' ')
      if (!line) return a
      return cmdLine(line, depth, extra) ? ['cmd', CMD_HIDDEN_VERB] : []
    }
    if (v === 'wsl') { a.shift(); while (a[0]?.startsWith('-')) { const o = a.shift()!; if (/^(?:-d|--distribution|-u|--user|--cd)$/.test(o)) a.shift() } continue }
    if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(v)) {
      // r3: `-c` may sit in a cluster (`-lc`, `-ec`) or among other options; the
      // command string is then the first operand after the options.
      let k = 1; let hasC = false
      while (k < a.length && /^[-+]/.test(a[k]) && a[k] !== '--' && a[k] !== '-') {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a[k])) hasC = true
        if (/^[-+][oO]$/.test(a[k])) k++
        k++
      }
      if (hasC && a[k] !== undefined) { extra.push(...simpleCommands(a[k], depth + 1)); return [] }
      return a
    }
    break
  }
  if (base(a[0] ?? '') === 'find') {
    for (let k = 0; k < a.length; k++) if (['-exec', '-execdir', '-ok', '-okdir'].includes(a[k])) {
      const end = a.findIndex((w, n) => n > k && (w === ';' || w === '+' || w === '\;'))
      extra.push(a.slice(k + 1, end < 0 ? undefined : end))
    }
  }
  return a
}

/** An encoded PowerShell command, as an option name without its `-` / `--` / `/` (any prefix PowerShell accepts). */
const PS_ENCODED = /^(?:e|ec|en|enc[a-z]*)$/
const CMD_WORDS_MAX = 40
/** Marks a cmd line whose verb only cmd knows (it expands `%VAR%` / `!VAR!` when it runs). */
const CMD_HIDDEN_VERB = '\u0000hidden-verb'
/**
 * J4 r2/r3: read a line as cmd.exe runs it, failing closed. cmd is not a POSIX shell: it drops `^` escapes (`d^el x` is
 * `del x`), only `"` quotes (a `'` hides nothing from its `&`), `\` is a path character, and `call`, `start "title"`,
 * `if … `, `for … do` and `@` only run what follows. So every word of each command is read as a possible verb (its
 * suffix is pushed), which over-matches (`echo del`), the safe direction. True when the line has a `%` or `!`: cmd
 * expands those when it runs, so the prompt does not show what runs.
 */
function cmdLine(line: string, depth: number, extra: string[][]): boolean {
  const asCmd = line.replace(/\^(.?)/g, '$1').replace(/'/g, ' ').replace(/\\/g, '/')
  let unread = false
  // r4: cmd /c strips an outer quote pair and then pairs the rest its own way, so which `&` is inside quotes is not
  // ours to decide: the line is read twice, with `"` as quotes and with every `"` as a space. Both sets of verbs count.
  for (const reading of [asCmd, asCmd.replace(/"/g, ' ')]) {
    for (const c of simpleCommands(reading, depth + 1)) {
      const w = c.map((x) => x.replace(/^@+/, '')).filter(Boolean)
      if (w.length > CMD_WORDS_MAX) unread = true
      for (let n = 0; n < w.length && n < CMD_WORDS_MAX; n++) extra.push(w.slice(n))
    }
  }
  // A command too long to read word by word is not shown to be harmless: the same answer as a hidden verb.
  return unread || /[%!]/.test(line)
}

/** powershell.exe / pwsh options that take a value (any unambiguous prefix of two letters or more is accepted). */
const PS_OPTS_WITH_ARG = ['executionpolicy', 'windowstyle', 'inputformat', 'outputformat', 'configurationname', 'version', 'workingdirectory', 'psconsolefile', 'settingsfile', 'custompipename', 'file']

const GIT_OPTS_WITH_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env'])
function gitSub(a: string[]): { sub: string; args: string[] } | null {
  let k = 1
  while (k < a.length && a[k].startsWith('-')) { if (GIT_OPTS_WITH_ARG.has(a[k])) k++; k++ }
  return k < a.length ? { sub: a[k], args: a.slice(k + 1) } : null
}

const RANK: Record<FounderClass, number> = { destructive: 0, outbound: 1, money: 2, settings: 3, unlisted: 4 }
function stricter(a: FounderClassResult | null, b: FounderClassResult | null): FounderClassResult | null {
  if (!a) return b
  if (!b) return a
  return RANK[b.cls] < RANK[a.cls] ? b : a
}

// Windows verbs, lower case (base() folds case; PowerShell and cmd ignore it). Aliases included: they are what gets typed.
const WIN_DELETE = new Set(['remove-item', 'ri', 'del', 'erase', 'rd', 'clear-content', 'clc', 'remove-itemproperty', 'rp', 'clear-recyclebin', 'format-volume', 'format', 'clear-disk', 'remove-partition', 'initialize-disk', 'diskpart'])
const WIN_HIDDEN_CODE = new Set(['invoke-expression', 'iex'])
const WIN_NET = new Set(['invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm'])
const WIN_SETTINGS = new Set(['set-executionpolicy', 'set-acl', 'icacls', 'takeown', 'setx', 'bcdedit', 'runas', 'new-service', 'set-service', 'register-scheduledtask', 'unregister-scheduledtask', 'set-itemproperty', 'sp', 'new-itemproperty'])
/** Is this target the machine itself? Parsed as a URL: the HOST decides, not the word appearing somewhere
 *  (`https://evil.example/localhost/`, `http://localhost@evil.example/`, a body that mentions localhost). */
function localTarget(raw: string): boolean {
  const t = raw.replace(/^['"]+|['"]+$/g, '')
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `http://${t}`)
    return !u.username && !u.password && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase())
  } catch { return false }
}
/** The request's target: the `-Uri` value, else the first argument when it is not an option. Null: not known, or not
 *  a literal (r3: a variable, a sub-expression or an operator after it, `'http://localhost' -replace …`, decides
 *  the real host at run time). */
function psNetTarget(args: string[]): string | null {
  let at = -1; let value: string | null = null
  for (let k = 0; k < args.length && at < 0; k++) {
    const o = /^-(?:ur|uri)(?::(.*))?$/i.exec(args[k])
    if (o) { at = o[1] !== undefined ? k : k + 1; value = o[1] ?? args[k + 1] ?? null }
  }
  if (at < 0 && args[0] && !args[0].startsWith('-')) { at = 0; value = args[0] }
  if (value === null || /[$()`+{}]/.test(value)) return null
  const next = args[at + 1]
  if (next !== undefined && (next === '+' || /^-(?:c|i)?(?:replace|f|join|split)$/i.test(next) || /^[.)(+]/.test(next))) return null
  return value
}
/**
 * PowerShell's web cmdlets (and `curl` / `wget`, their aliases in Windows PowerShell): a writing method or a body.
 * J4 r2: a call to this machine is exempt only when its parsed, literal target is (an earlier contributor’s rule exempted any argument
 * that mentioned localhost), and never through a proxy (r3). `cmdlet`: the real cmdlets also take `-B` (their only
 * parameter starting with B, so PowerShell accepts it for -Body); for curl, `-b` is a cookie jar, but a capital `-B`
 * is the alias's -Body.
 */
function psNetWrite(args: string[], cmdlet = false): boolean {
  let writes = false; let proxy = false
  for (let k = 0; k < args.length; k++) {
    const o = /^-([A-Za-z]+)(?::(.*))?$/.exec(args[k])
    if (!o) continue
    const name = o[1].toLowerCase()
    if (name.length >= 2 && 'method'.startsWith(name) && WRITE_METHOD.test((o[2] ?? args[k + 1] ?? '').replace(/^['"]+|['"]+$/g, ''))) writes = true
    if (name.length >= 2 && 'custommethod'.startsWith(name)) writes = true
    if (['body', 'infile', 'form'].some((n) => name.length >= 2 && n.startsWith(name)) || (cmdlet ? name === 'b' : o[1] === 'B')) writes = true
    if (name.length >= 2 && 'proxy'.startsWith(name)) proxy = true
  }
  if (!writes) return false
  const target = proxy ? null : psNetTarget(args)
  return !(target && localTarget(target))
}
/** A writing Invoke-WebRequest / Invoke-RestMethod (or `iwr` / `irm`) anywhere in the text (`$r = Invoke-RestMethod …`,
 *  inside `if (…)`), where it is not the verb of a simple command. Read with the same rule as the verb; a backtick line
 *  continuation is joined first, and a parenthesis in the call makes its target unknown (never exempt). */
function psNetText(text: string): FounderClassResult | null {
  for (const m of text.replace(/`\r?\n/g, ' ').matchAll(/(?:\bInvoke-(?:WebRequest|RestMethod)|(?<![\w.\/\\-])(?:iwr|irm))\b([^|;&\n]*)/gi)) {
    const args = (m[1].match(/"[^"]*"|'[^']*'|[()]|[^\s()]+/g) ?? []).map((w) => w.replace(/^(['"])(.*)\1$/, '$2'))
    if (psNetWrite(args, true)) return { cls: 'outbound', why: 'sends data to a network service (PowerShell)' }
  }
  return null
}
/** The text rules plus psNetText: every place that reads a call as text (a shell command, an MCP call's JSON). */
const textClass = (raw: string): FounderClassResult | null => { const text = psDashes(raw); return stricter(firstMatch(SHELL_RULES, text), psNetText(text)) }
/** J4 r3: PowerShell takes an en dash, em dash or horizontal bar as a parameter's dash (`–enc`, `—Method`); read them
 *  as `-`. Only for classing: the command itself is never rewritten. r4: on every path that reads text. */
const psDashes = (text: string): string => text.replace(/(^|[\s'"])[\u2013\u2014\u2015](?=[A-Za-z])/g, '$1-')

function winVerbOf(v: string, a: string[]): FounderClassResult | null {
  const args = a.slice(1)
  if (WIN_DELETE.has(v)) return { cls: 'destructive', why: `deletes files or data (${v})` }
  if (WIN_HIDDEN_CODE.has(v)) return { cls: 'destructive', why: `runs code the prompt cannot show (${v})` }
  if (v === 'cmd' && a[1] === CMD_HIDDEN_VERB) return { cls: 'destructive', why: 'runs a command the prompt cannot show (cmd expands its name when it runs)' }
  if ((v === 'powershell' || v === 'pwsh') && args.some((x) => /^(?:-{1,2}|\/)/.test(x) && PS_ENCODED.test(x.replace(/^[-/]+/, '').toLowerCase()))) return { cls: 'destructive', why: 'runs code the prompt cannot show (an encoded PowerShell command)' }
  if (v === 'robocopy' && args.some((x) => /^\/(?:mir|purge|mov|move)$/i.test(x))) return { cls: 'destructive', why: 'deletes files (robocopy /MIR, /PURGE or /MOVE)' }
  if (v === 'reg' && /^(?:delete|unload)$/i.test(args[0] ?? '')) return { cls: 'destructive', why: 'deletes registry keys' }
  if (WIN_NET.has(v) && psNetWrite(args, true)) return { cls: 'outbound', why: `sends data to a network service (${v})` }
  if ((v === 'curl' || v === 'wget') && psNetWrite(args)) return { cls: 'outbound', why: `sends data to a network service (${v})` }
  if (v === 'send-mailmessage') return { cls: 'outbound', why: 'sends email' }
  if (v === 'start-bitstransfer' && args.some((x) => /^upload$/i.test(x))) return { cls: 'outbound', why: 'uploads a file' }
  if (WIN_SETTINGS.has(v)) return { cls: 'settings', why: `changes Windows settings or permissions (${v})` }
  if (v === 'reg' && /^(?:add|import|copy|restore|load)$/i.test(args[0] ?? '')) return { cls: 'settings', why: 'changes the registry' }
  if (v === 'schtasks' && args.some((x) => /^\/(?:create|delete|change)$/i.test(x))) return { cls: 'settings', why: 'changes scheduled tasks' }
  if (v === 'sc' && /^(?:config|delete|create|sdset)$/i.test(args[0] ?? '')) return { cls: 'settings', why: 'changes a Windows service' }
  if ((v === 'net' || v === 'net1') && /^(?:user|localgroup|share|accounts)$/i.test(args[0] ?? '')) return { cls: 'settings', why: 'changes Windows users or shares' }
  if ((v === 'start-process' || v === 'saps' || v === 'start') && args.some((x, k) => /^-verb$/i.test(x) && /^runas$/i.test(args[k + 1] ?? ''))) return { cls: 'settings', why: 'runs a program elevated' }
  return null
}

function verbOf(a: string[]): FounderClassResult | null {
  const v = base(a[0] ?? '').replace(/\.(?:cmd|bat|com)$/, '')
  const win = winVerbOf(v, a)
  if (win) return win
  if (['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'gio'].includes(v) && !(v === 'gio' && a[1] !== 'trash')) return { cls: 'destructive', why: `deletes files (${v})` }
  if (v === 'git') {
    const g = gitSub(a); if (!g) return null
    const has = (...o: string[]) => g.args.some((x) => o.includes(x) || o.some((p) => p.endsWith('=') && x.startsWith(p)))
    switch (g.sub) {
      case 'push':
        if (has('--force', '-f', '--force-with-lease', '--force-with-lease=', '--mirror', '--delete', '-d', '--prune') || g.args.some((x) => /^[+:]/.test(x))) return { cls: 'destructive', why: 'force-pushes or deletes on a remote' }
        return { cls: 'outbound', why: 'pushes to a remote' }
      case 'send-email': return { cls: 'outbound', why: 'sends email' }
      case 'rm': return { cls: 'destructive', why: 'removes tracked files (git rm)' }
      case 'branch': return has('-D', '-d', '--delete') ? { cls: 'destructive', why: 'deletes a branch' } : null
      case 'tag': return has('-d', '--delete') ? { cls: 'destructive', why: 'deletes a tag' } : null
      case 'reset': return has('--hard', '--merge', '--keep') ? { cls: 'destructive', why: 'discards uncommitted work (reset --hard)' } : null
      case 'clean': return g.args.some((x) => /^-[a-zA-Z]*f/.test(x) || x === '--force') ? { cls: 'destructive', why: 'deletes untracked files (git clean -f)' } : null
      // r3: restoring ANY named path overwrites its working copy; only `--staged`
      // alone (unstage) leaves the working tree as it is.
      case 'restore': {
        const staged = has('--staged', '-S'), worktree = has('--worktree', '-W')
        const paths = g.args.filter((x) => !x.startsWith('-'))
        return (paths.length || has('--pathspec-from-file=')) && (!staged || worktree) ? { cls: 'destructive', why: 'discards uncommitted work (git restore)' } : null
      }
      // Checkout of paths (`--` anywhere, or `.`) or a forced checkout discards work.
      case 'checkout': return g.args.includes('.') || g.args.includes('--') || has('-f', '--force', '--pathspec-from-file=') ? { cls: 'destructive', why: 'discards uncommitted work (git checkout)' } : null
      case 'stash': return ['drop', 'clear'].includes(g.args[0]) ? { cls: 'destructive', why: 'drops stashed work' } : null
      case 'filter-branch': case 'filter-repo': return { cls: 'destructive', why: 'rewrites history' }
      case 'update-ref': return has('-d') ? { cls: 'destructive', why: 'deletes a ref' } : null
      case 'reflog': return g.args[0] === 'expire' || g.args[0] === 'delete' ? { cls: 'destructive', why: 'deletes reflog history' } : null
      case 'worktree': return g.args[0] === 'remove' ? { cls: 'destructive', why: 'removes a worktree' } : null
      case 'config': return { cls: 'settings', why: 'changes git settings' }
      default: return null
    }
  }
  if (NET_TOOLS.has(v) && netWrite(v, a.slice(1))) return { cls: 'outbound', why: `sends data to a network service (${v})` }
  if (['npm', 'pnpm', 'yarn', 'bun', 'cargo'].includes(v)) {
    const sub = a.slice(1).find((x) => !x.startsWith('-'))
    if (sub === 'publish' || sub === 'unpublish') return { cls: 'outbound', why: `publishes a package (${v} ${sub})` }
  }
  return null
}

// r3: every flag that sends a body or a writing method is a network write,
// wherever it sits (`--json`, `-sSd`, `-XPOST`, `--request=PUT`). Workspace's
// own local API is not external.
const NET_TOOLS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'xhs'])
const WRITE_METHOD = /^(?:POST|PUT|PATCH|DELETE)$/i
function netWrite(v: string, args: string[]): boolean {
  if (args.some((x) => /(?:^|[/@:])(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/.test(x))) return false
  for (let k = 0; k < args.length; k++) {
    const x = args[k]
    if (v === 'curl') {
      if (/^--(?:json|data(?:-[\w-]+)?|form(?:-string)?|upload-file)(?:=|$)/.test(x)) return true
      if (/^-[a-zA-Z0-9]*[dFT]/.test(x) && !x.startsWith('--')) return true
      const m = /^(?:--request(?:=(.*))?|-[a-zA-Z0-9]*X(.*))$/.exec(x)
      if (m && WRITE_METHOD.test(m[1] || m[2] || args[k + 1] || '')) return true
    } else if (v === 'wget') {
      if (/^--(?:post|body)-(?:data|file)(?:=|$)/.test(x)) return true
      const m = /^--method(?:=(.*))?$/.exec(x)
      if (m && WRITE_METHOD.test(m[1] || args[k + 1] || '')) return true
    } else {
      // httpie / xh: an explicit writing method, or a body item (`a=1`, `a:=1`, `f@file`).
      if (!x.startsWith('-') && WRITE_METHOD.test(x)) return true
      if (/^(?:-f|--form|--raw(?:=.*)?|--multipart)$/.test(x)) return true
      if (!x.startsWith('-') && k > 0 && /^[^=:@/]+(?::=|=(?!=)|@)/.test(x)) return true
    }
  }
  return false
}

const QUEUE_MAX = 500
function shellClass(command: string): FounderClassResult | null {
  const text = psDashes(withoutWrittenHeredocs(command))
  let found = textClass(text)
  // J4 r2: cmd drops `^` escapes, so the text rules read a line that names cmd without them too (`cmd /c d^el x`).
  if (text.includes('^') && /\bcmd\b/i.test(text)) found = stricter(found, firstMatch(SHELL_RULES, text.replace(/\^/g, '')))
  const queue = simpleCommands(text)
  // The verb inside a PowerShell script block (`gci | % { ri $_ -r }`) or a shell group (`{ rm x; }`) is a verb too.
  // Read again with the braces as separators; this pass can only add commands (over-matching is the safe direction).
  if (/[{}]/.test(text)) queue.push(...simpleCommands(text.replace(/[{}]/g, ';')))
  for (let n = 0; n < queue.length && n < QUEUE_MAX; n++) {
    const extra: string[][] = []
    const argv = unwrap(queue[n], 1, extra)
    queue.push(...extra)
    if (argv.length) found = stricter(found, verbOf(argv))
  }
  // J4 r4: commands left unread are not shown to be harmless. (Before, the read stopped silently at the cap.)
  if (queue.length > QUEUE_MAX) found = stricter(found, { cls: 'destructive', why: 'too many commands in one call to read them all' })
  return found
}

/** Text a heredoc only WRITES to a file (`cat > f <<EOF`, `tee f <<EOF`) is data,
 *  not commands: drop its body so words inside it decide nothing. The target
 *  path stays. A heredoc fed to an interpreter (`python3 - <<EOF`, `bash <<EOF`)
 *  runs, so it is kept and read. */
export function withoutWrittenHeredocs(command: string): string {
  return command.replace(/(\b(?:cat|tee)\b[^\n]*?<<-?\s*(['"]?)(\w+)\2[^\n]*\n)([\s\S]*?)\n\s*\3[ \t]*(?=\n|$)/g,
    (_m, head: string, quote: string, _tag: string, body: string) => (quote ? head : head + substitutions(body).join('\n')))
}

/** r3: an UNQUOTED heredoc expands `$( )` and backticks while it writes, so those
 *  run. Each one is kept, whole and balanced, as its own line to be read. */
function substitutions(body: string): string[] {
  const out: string[] = []
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '$' && body[i + 1] === '(') {
      let d = 0; let j = i + 1
      for (; j < body.length; j++) { if (body[j] === '(') d++; else if (body[j] === ')' && --d === 0) break }
      out.push(body.slice(i, j + 1)); i = j
    } else if (body[i] === '`') {
      const j = body.indexOf('`', i + 1); const e = j < 0 ? body.length : j
      out.push(body.slice(i, e + 1)); i = e
    }
  }
  return out
}

function firstMatch(rules: Rule[], text: string): FounderClassResult | null {
  for (const r of rules) if (r.re.test(text)) return { cls: r.cls, why: r.why }
  return null
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The founder-only class of one tool call, or null when a lead may decide it. */
export function founderClass(tool: string, input: unknown): FounderClassResult | null {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (tool === 'Bash' || tool === 'BashOutput' || tool === 'PowerShell') return shellClass(str(i.command))
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const path = str(i.file_path) || str(i.notebook_path)
    return firstMatch(PATH_RULES, path)
  }
  if (tool.startsWith('mcp__')) {
    const [, server = '', ...rest] = tool.split('__')
    return stricter(mcpClass(server, rest.join('__')), textClass(JSON.stringify(input ?? {})))
  }
  // Any other tool: read its arguments as text; anything sensitive in them is the founder's.
  return textClass(JSON.stringify(input ?? {}))
}

export const FOUNDER_CLASS_LABEL: Record<FounderClass, string> = {
  destructive: 'destructive',
  outbound: 'outbound',
  money: 'money, customers or credentials',
  settings: 'settings or permissions',
  unlisted: 'not on the lead allowlist',
}

/** One line naming exactly what the agent wants to do — the card's question
 *  line and the lead's inbox line both quote it. */
export function approvalAction(tool: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  if (tool === 'Bash' || tool === 'PowerShell') return str(i.command)
  if (['Write', 'Edit', 'MultiEdit'].includes(tool)) return `${tool} ${str(i.file_path)}`
  if (tool === 'NotebookEdit') return `${tool} ${str(i.notebook_path)}`
  if (tool === 'WebFetch') return `WebFetch ${str(i.url)}`
  if (tool.startsWith('mcp__')) {
    const [, server, ...name] = tool.split('__')
    return `${server}.${name.join('__')} ${JSON.stringify(input ?? {})}`
  }
  return `${tool} ${JSON.stringify(input ?? {})}`
}

/** Key-order-independent JSON, so the hook's tool_input and the transcript's
 *  tool_use input compare equal however each was serialized. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}
