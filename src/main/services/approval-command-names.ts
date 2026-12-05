/**
 * 238 · the commands a shell line runs, as a human reading it would name them — for the one-line question on a
 * permission card ("Allow the agent to run cat and curl?"). A small, quote-aware reading of the line, not a shell.
 *
 * r2 (Verifier D r1): quotes and `\` escapes; stages split at `&& || ; | & ( ) { }` and newlines; redirections and their
 * targets are not commands; a heredoc's body is data; `$(…)` / `` `…` `` are stages of their own (`$(which node)` in
 * command position is node); `VAR=x`, wrappers and their option arguments are skipped; `cd`/`export`… are named only when
 * nothing else runs; PowerShell `&` / `.` run the word after them.
 * r3 (Verifier D r2 + PM rulings, 27 Sep):
 *  - shell keywords (if/then/elif/else/fi, do/done, while/until, for/select headers, `!`, `time`) are structure, never
 *    commands; `[` / `[[` / `test` are named "test"; `case`, function definitions and `coproc` can't be named with
 *    confidence; `$((…))` and `((…))` are data;
 *  - elevation is shown: sudo/doas → "rm as root" ("as deploy" for `-u deploy`);
 *  - a payload is a stage: find -exec/-execdir/-ok, xargs, bash|sh|zsh… -c "<literal>", ssh host "<literal>",
 *    eval "<literal>", env -S "<literal>" — its commands are named like any other stage;
 *  - substitution stages are named in line order (a stage's command, then the substitutions in its words);
 *  - a `#` starting a word comments to the end of the line;
 *  - FAIL-SAFE (PM ruling 6): anything that can't be named with confidence — an implausible word, a non-literal payload,
 *    `case`, a function definition, a `$(…)` standing in for the command — marks the line `unnamed`, and the question is
 *    then "run a command?" as a whole: never a partial list that could hide a stage.
 * r4 (Verifier D r3 + PM, fail-safe over more parsing): a `$(…)`/backtick inside arithmetic, a heredoc or here-string
 * fed to a shell or ssh, and `source`/`.` of anything but a plain file path make the line unnamed; `su` (its `-c` payload
 * runs as the user operand, default root) and `pkexec` (argv, as root) are elevation; shortening keeps " as <user>".
 * Never throws; linear in the line's length.
 */

/** Wrapper → its options that take an argument (the argument is not the command). */
const WRAPPERS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U', '--user', '--group', '--host', '--prompt', '--chdir', '--role', '--type', '--other-user', '--close-from']),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  time: new Set(['-f', '-o', '--format', '--output']),
  exec: new Set(['-a']),
  nohup: new Set(),
  command: new Set(),
  caffeinate: new Set(['-t', '-w']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  pkexec: new Set(['--user']),
}
/** Wrappers with one positional argument before the command (`timeout 10 make`). */
const POSITIONAL = new Set(['timeout'])
const ELEVATE = new Set(['sudo', 'doas', 'pkexec'])
/** Set-up steps: named only when the line runs nothing else. */
const PREAMBLE = new Set(['cd', 'pushd', 'popd', 'export', 'unset', 'set', 'Set-Location', 'Push-Location', 'Pop-Location', 'sl'])
/** Words that run the word after them (bash `source`/`.`, PowerShell `&`/`.`). */
const RUNS_NEXT = new Set(['source', '.', '&'])
/** Reserved words that are structure: skipped, and the stage goes on with the next word. */
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}'])
/** Headers whose whole stage is not a command (`for f in a b`, `select x in …`). */
const HEADERS = new Set(['for', 'select'])
/** Can't be named with confidence (fail-safe). */
const UNNAMEABLE = new Set(['case', 'esac', 'function', 'coproc'])
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish'])
const XARGS_ARG = new Set(['-I', '-i', '-n', '-P', '-L', '-l', '-s', '-d', '-E', '-e', '-a', '--max-args', '--max-procs', '--max-lines', '--delimiter', '--arg-file', '--replace'])
const SSH_ARG = new Set(['-i', '-p', '-l', '-o', '-F', '-J', '-L', '-R', '-D', '-b', '-c', '-e', '-m', '-O', '-S', '-W', '-w', '-E', '-B', '-I', '-Q'])
const LOOKUP = /^\s*(?:which|command\s+-v|type\s+-p)\s+([^\s;|&()]+)\s*$/
const PLAUSIBLE = /^[A-Za-z0-9_@%+~][A-Za-z0-9_@%+~.:-]{0,39}$/
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/
const SUB = '\uE000'
/** Arithmetic (`$((…))`, `((…))`): data, never a command. */
const ARITH = '\uE001'
/** Marks a stage fed by a heredoc or here-string (a shell or ssh reading it runs its body: fail-safe). */
const FED = '\uE002'
/** What `source` / `.` may run and still be named: a plain file path (no `$`, substitution or process substitution). */
const PLAIN_PATH = /^[A-Za-z0-9_@%+~.:\\/-]+$/
const MAX_DEPTH = 4

type Item = { t: 'w'; v: string } | { t: 'sep' } | { t: 'unnamed' }

export interface CommandNames {
  /** Distinct command names ("rm as root" when elevated), in the order the stages appear. */
  names: string[]
  /** Something runs that can't be named with confidence: the question must not name only part of the line. */
  unnamed: boolean
  /** Names from set-up steps only (cd, export…), used when nothing else runs. */
  preamble: string[]
}

export function commandNames(command: string, depth = 0): CommandNames {
  const out: CommandNames = { names: [], unnamed: false, preamble: [] }
  if (depth > MAX_DEPTH) { out.unnamed = true; return out }
  const subs: string[] = []
  const items = tokenize(command.replace(/[\uE000-\uE002]/g, ''), subs)
  const add = (list: string[], name: string) => { if (!list.includes(name)) list.push(name) }
  const merge = (inner: CommandNames, as: string | null) => {
    inner.names.forEach((n) => add(out.names, as && !/ as /.test(n) ? `${n} as ${as}` : n))
    if (inner.unnamed) out.unnamed = true
  }
  const used = new Set<number>()
  /** A payload shell line (bash -c, ssh, eval, env -S, su -c): read like any line — a command it can't name (`$CMD`,
   *  `${X}`) makes the line unnamed there; an argument like `"$1"` doesn't. A substitution the outer line already took
   *  out (`eval "$(curl …)"`) can't be read at all: unnamed. */
  const payload = (text: string | undefined, as: string | null) => {
    if (text === undefined || text.trim() === '') return
    if (/[\uE000-\uE002]/.test(text)) { out.unnamed = true; return }
    merge(commandNames(text, depth + 1), as)
  }
  /** The substitutions written in these words run too — in line order, after the stage's own command. */
  const subsIn = (words: string[], as: string | null) => {
    for (const w of words) for (const m of w.matchAll(new RegExp(`${SUB}(\\d+)${SUB}`, 'g'))) {
      const n = Number(m[1]); if (used.has(n)) continue
      used.add(n); merge(commandNames(subs[n] ?? '', depth + 1), as)
    }
  }
  /** Names one stage's words (recursing into payloads). */
  const stage = (all: string[], inherited: string | null) => {
    const fed = all.includes(FED), words = fed ? all.filter((w) => w !== FED) : all
    let i = 0, as = inherited
    while (i < words.length) {
      const w = words[i]
      if (KEYWORDS.has(w) || ASSIGN.test(w) || w === ARITH) { i++; continue } // if/then/do…, FOO=1, (( i++ ))
      if (HEADERS.has(w)) { subsIn(words.slice(i), as); return } // for f in …; select x in …
      if (UNNAMEABLE.has(w)) { out.unnamed = true; return }
      const wrapper = WRAPPERS[basename(w)]
      if (wrapper) {
        const name = basename(w)
        let user: string | null = null, split: string | undefined
        i++
        while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
          const f = words[i++]
          if (f === '--') break
          if (wrapper.has(f) && !f.includes('=')) {
            const arg = words[i++]
            if ((f === '-u' || f === '--user') && ELEVATE.has(name)) user = arg ?? null
            if (name === 'env' && (f === '-S' || f === '--split-string')) split = arg
          } else if (f.startsWith('--user=') && ELEVATE.has(name)) user = f.slice(7)
          else if (!f.startsWith('--') && f.length > 2 && wrapper.has(f.slice(0, 2))) {
            // r4: a value attached to its option (`sudo -udeploy`, `nice -n10`)
            if (f.startsWith('-u') && ELEVATE.has(name)) user = f.slice(2)
            if (name === 'env' && f.startsWith('-S')) split = f.slice(2)
          }
        }
        while (i < words.length && ASSIGN.test(words[i])) i++ // env FOO=1 cmd
        if (POSITIONAL.has(name) && i < words.length) i++
        if (ELEVATE.has(name)) as = user ?? 'root'
        if (split !== undefined) { payload(split, as); subsIn(words.slice(i), as); return }
        continue
      }
      break
    }
    let at = i
    if (words[at] !== undefined && RUNS_NEXT.has(words[at])) {
      at++
      // r4: `source <(curl …)`, `. $X`: what it runs can't be known — only a plain file path is named.
      // r5: a /dev/ (stdin, fd/N) or /proc/self/fd path, or a stage fed a heredoc / here-string, sources that input.
      if (words[at] !== undefined && (fed || !PLAIN_PATH.test(words[at]) || /^\/(?:dev\/|proc\/self\/fd\/)/.test(words[at]))) { out.unnamed = true; subsIn(words, as); return }
    }
    const word = words[at]
    subsIn(words.slice(0, at), as) // `X="$(printf …)"`, `X=$(date) make`: what runs before the command, in line order
    if (word === undefined) return
    if (word === '[' || word === '[[' || word === 'test') { add(out.names, as ? `test as ${as}` : 'test'); subsIn(words.slice(at + 1), as); return }
    const only = new RegExp(`^${SUB}(\\d+)${SUB}$`).exec(word)
    let name: string | null
    if (only) {
      // `$(which node)` standing in for the command is node; any other `$(…)` there runs what it prints: unnameable.
      const n = Number(only[1]), m = LOOKUP.exec(subs[n] ?? '')
      used.add(n)
      if (m) name = plausible(basename(m[1])); else { merge(commandNames(subs[n] ?? '', depth + 1), as); name = null }
    } else name = word.includes(SUB) || word.includes(ARITH) ? null : plausible(basename(word))
    if (name === null) { out.unnamed = true; subsIn(words.slice(at + 1), as); return }
    if (PREAMBLE.has(name)) add(out.preamble, name)
    else add(out.names, as ? `${name} as ${as}` : name)
    const args = words.slice(at + 1)
    // Payloads: the commands this one runs for you are stages too.
    if (name === 'find') {
      for (let k = 0; k < args.length; k++) if (/^-(?:exec|execdir|ok|okdir)$/.test(args[k])) {
        let e = k + 1; while (e < args.length && args[e] !== ';' && args[e] !== '+') e++
        stage(args.slice(k + 1, e), as); k = e
      }
    } else if (name === 'xargs') {
      let k = 0
      while (k < args.length && args[k].startsWith('-')) { const f = args[k++]; if (XARGS_ARG.has(f)) k++ }
      if (k < args.length) stage(args.slice(k), as)
    } else if (SHELLS.has(name)) {
      if (fed) { out.unnamed = true; return } // r4: `bash <<'EOF'` / `sh -s <<< …` runs its body
      const c = args.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a))
      if (c >= 0) payload(args[c + 1], as)
    } else if (name === 'su') {
      // r4: su runs its `-c` payload as the user operand (default root); `su` alone opens a shell and is named as itself.
      let k = 0, cmd: string | undefined, user: string | null = null
      while (k < args.length) {
        const a = args[k++]
        if (a === '-c' || a === '--command') cmd = args[k++]
        else if (a.startsWith('--command=')) cmd = a.slice(10)
        else if (a === '-' || a === '-l' || a === '--login' || a === '-m' || a === '-p') continue
        else if (a === '-s' || a === '--shell') k++
        else if (!a.startsWith('-') && user === null) user = a
      }
      payload(cmd, user ?? 'root')
    } else if (name === 'ssh') {
      if (fed) { out.unnamed = true; return } // r4: `ssh host <<'EOF'` runs its body remotely
      let k = 0
      while (k < args.length && args[k].startsWith('-')) { const f = args[k++]; if (SSH_ARG.has(f)) k++ }
      payload(args.slice(k + 1).join(' '), null) // runs on the host, as whoever ssh logs in as
    } else if (name === 'eval') payload(args.join(' '), as)
    subsIn(args, as)
  }
  let words: string[] = []
  for (const it of items) {
    if (it.t === 'w') words.push(it.v)
    else if (it.t === 'unnamed') out.unnamed = true
    else { stage(words, null); words = [] }
  }
  stage(words, null)
  // Substitutions no stage reached (a safety net: every one runs, so every one is named).
  subs.forEach((s, n) => { if (!used.has(n)) { used.add(n); merge(commandNames(s, depth + 1), null) } })
  return out
}

/** The first command a human would name, or null (Verifier D's probe pins this). */
export function commandWord(command: string): string | null {
  const n = commandNames(command)
  const first = n.names[0] ?? n.preamble[0] ?? null
  return first ? first.replace(/ as .+$/, '') : null
}

/** "cat", "cat and curl", "cat, curl and jq", "cat, curl, jq and 2 more" — or null when the line can't be named whole.
 *  `short` shortens each name (the question fits the headline so "and N more" is never cut). */
export function commandPhrase(command: string, short = Infinity): string | null {
  const n = commandNames(command)
  // r4: shorten only the command word — " as root" / " as deploy" always stays whole.
  const shorten = (x: string) => { const [cmd, as] = x.split(/(?= as )/); return (cmd.length > short ? `${cmd.slice(0, short)}…` : cmd) + (as ?? '') }
  const names = (n.names.length ? n.names : n.preamble).map(shorten)
  if (n.unnamed || names.length === 0) return null
  if (names.length === 1) return names[0]
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
}

function basename(word: string): string {
  return word.split(/[\\/]/).pop() ?? word
}

function plausible(name: string): string | null {
  return PLAUSIBLE.test(name) ? name : null
}

/** Words, stage separators and fail-safe marks of one line; `$(…)`/`` `…` `` bodies go to `subs` (a placeholder stays). */
function tokenize(src: string, subs: string[]): Item[] {
  const items: Item[] = []
  const heredocs: string[] = []
  let word = '', inWord = false, i = 0
  const end = () => { if (inWord) { items.push({ t: 'w', v: word }); word = ''; inWord = false } }
  const sep = () => { end(); items.push({ t: 'sep' }) }
  const sub = (body: string) => { subs.push(body); word += `${SUB}${subs.length - 1}${SUB}`; inWord = true }
  /** Index just past the `))` that closes an arithmetic `((` opened before `from` (depth 2 at `from`). */
  const arith = (from: number): number => {
    let depth = 2, j = from
    for (; j < src.length && depth > 0; j++) { if (src[j] === '(') depth++; else if (src[j] === ')') depth-- }
    // r4: `$(( $(wc -l < f) + 1 ))` — a command inside arithmetic still runs: the line can't be named with confidence.
    if (/\$\(|`/.test(src.slice(from, j))) items.push({ t: 'unnamed' })
    return j
  }
  /** The body of `$(` from `from` (just past the paren) to its matching `)`; returns the index after it. */
  const paren = (from: number): number => {
    let depth = 1, j = from, q: string | null = null
    for (; j < src.length; j++) {
      const c = src[j]
      if (q) { if (c === q) q = null; else if (c === '\\' && q === '"') j++; continue }
      if (c === "'" || c === '"') q = c
      else if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
    }
    sub(src.slice(from, j))
    return j + 1
  }
  const tick = (from: number): number => { const j = src.indexOf('`', from); const stop = j < 0 ? src.length : j; sub(src.slice(from, stop)); return stop + 1 }
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') {
      sep(); i++
      // A heredoc's body is data: skip its lines up to the delimiter line.
      while (heredocs.length && i < src.length) {
        const nl = src.indexOf('\n', i), line = src.slice(i, nl < 0 ? src.length : nl)
        i = nl < 0 ? src.length : nl + 1
        if (line.replace(/^\t+/, '').trim() === heredocs[0]) heredocs.shift()
      }
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') { end(); i++; continue }
    if (c === '#' && !inWord) { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue } // a comment
    if (c === "'") { inWord = true; const j = src.indexOf("'", i + 1); const stop = j < 0 ? src.length : j; word += src.slice(i + 1, stop); i = stop + 1; continue }
    if (c === '"') {
      inWord = true; i++
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length && '"\\$`'.includes(src[i + 1])) { word += src[i + 1]; i += 2; continue }
        if (src[i] === '$' && src[i + 1] === '(' && src[i + 2] === '(') { word += ARITH; i = arith(i + 3); continue }
        if (src[i] === '$' && src[i + 1] === '(') { i = paren(i + 2); continue }
        if (src[i] === '`') { i = tick(i + 1); continue }
        word += src[i++]
      }
      i++; continue
    }
    if (c === '\\') {
      const n = src[i + 1]
      if (n === '\n') { i += 2; continue } // line continuation
      if (n !== undefined && ' \t"\'$`\\|&;()<>!{}*?[]#~'.includes(n)) { word += n; inWord = true; i += 2; continue }
      word += c; inWord = true; i++; continue // C:\tools\rg.exe, \rm
    }
    if (c === '$' && src[i + 1] === '(' && src[i + 2] === '(') { word += ARITH; inWord = true; i = arith(i + 3); continue } // $((…))
    if (c === '$' && src[i + 1] === '(') { inWord = true; i = paren(i + 2); continue }
    if (c === '`') { inWord = true; i = tick(i + 1); continue }
    // Process substitution `<(…)` / `>(…)`: a substitution (its commands run; as an argument it's a path).
    if ((c === '<' || c === '>') && src[i + 1] === '(') { end(); inWord = true; i = paren(i + 2); continue }
    // Redirections: `2>&1`, `>f`, `>> f`, `&> f`, `<f`, `<<'EOF'`. A pending all-digit word is the fd, not a word.
    if (c === '>' || c === '<' || (c === '&' && src[i + 1] === '>')) {
      if (inWord && /^\d+$/.test(word)) { word = ''; inWord = false } else end()
      const op = /^(&>>|&>|>>|>&|<&|<<<|<<-|<<|<>|>\||>|<)/.exec(src.slice(i))![1]
      i += op.length
      const dup = (op === '>&' || op === '<&') ? /^(\d+-?|-)/.exec(src.slice(i)) : null
      if (dup) { i += dup[0].length; continue }
      while (src[i] === ' ' || src[i] === '\t') i++
      let target = '', q: string | null = null
      while (i < src.length && (q || !/[\s;&|()<>]/.test(src[i]))) {
        const ch = src[i++]
        if (q) { if (ch === q) q = null; else target += ch }
        else if (ch === "'" || ch === '"') q = ch
        else target += ch
      }
      if ((op === '<<' || op === '<<-') && target) heredocs.push(target) // its body is data (skipped at the next newline)
      if (op === '<<' || op === '<<-' || op === '<<<') items.push({ t: 'w', v: FED }) // r4: a shell or ssh would run it
      continue
    }
    if (c === '&' && src[i + 1] === '&') { sep(); i += 2; continue }
    if (c === '|' && src[i + 1] === '|') { sep(); i += 2; continue }
    if (c === '(' && src[i + 1] === '(' && !inWord) { end(); items.push({ t: 'w', v: ARITH }); i = arith(i + 2); continue } // ((…))
    if (c === '(' && inWord && src[i + 1] === ')') { items.push({ t: 'unnamed' }); end(); i += 2; continue } // f() { …; }
    if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')') { sep(); i++; continue }
    // `{ …; }` groups; a brace inside a word or followed by more (`{}` in `-exec rm {} +`) is just text.
    if ((c === '{' || c === '}') && !inWord && (i + 1 >= src.length || /[\s;]/.test(src[i + 1]))) { sep(); i++; continue }
    word += c; inWord = true; i++
  }
  end()
  return items
}
