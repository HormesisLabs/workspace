import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * Source-level guard against re-introducing POSIX-only path handling.
 *
 * These tests run on macOS, where every hard-coded `/` and every
 * `lastIndexOf('/')` works perfectly — which is exactly why this class of bug
 * keeps landing and is only discovered on Windows, by a user, as a file that
 * cannot be found. `mcpServerArgsPath()` shipped
 * `…\app.asar.unpacked/dist/mcp-server/server.js` (a path written verbatim
 * into `.claude.json`); `isInstalledDmg()` shipped a `lastIndexOf('/')` that
 * makes the whole path the "name" on Windows, so the anchored match could
 * never fire and the installed artifact lost its protection from the janitor.
 * Both are fixed; this stops the next one.
 *
 * The rules below are deliberately narrow — they catch the two mechanical
 * mistakes (build a path by concatenating a separator; split a path on `/`
 * only) rather than trying to judge intent. Each allowlist entry names a file
 * AND a reason, so the cost of an exemption is writing down why it is one.
 *
 * ADDING AN ALLOWLIST ENTRY IS A DECISION, NOT A FIX. A module that is
 * genuinely macOS-only (the APFS lane-copy machinery, `/dev/ptmx` accounting,
 * the `/private/tmp` candidate roots) belongs here. A module that merely
 * happens to run on macOS today does not — use `path.join` / `path.basename`,
 * which cost nothing and are correct on both.
 */

const ROOTS = ['src/main', 'src/shared', 'src/preload', 'mcp-server'].map((d) => resolve(d))
const REPO = resolve('.')

/**
 * Files exempt from the POSIX-path rules, with the reason. The reason is not
 * decoration: it is what a reviewer reads before letting the next entry in.
 */
const ALLOW: Record<string, string> = {
  'src/main/services/disk-keeper-host.ts':
    'macOS-only Time Machine snapshot keeper; startDiskKeeper refuses every other platform, and measures the same /private/tmp volume as the registered-copy janitor.',
  'src/main/services/lane-copy/plan.ts':
    'APFS/`cp -c` lane copies under /private/tmp — a macOS-only developer facility, not app behaviour. Its own normalize() is a deliberate POSIX lexical folder, and `/tmp`→`/private/tmp` is a macOS fact.',
  'src/main/services/lane-copy/host.ts':
    'Same facility: shells out to `cp -cR` and `du`, neither of which exists on Windows. Reported in WINDOWS-READINESS.md as refuse-with-a-reason, not port.',
  'src/main/services/scratch-gc/host.ts':
    'Scratch roots are literally /private/tmp/claude-<uid> and /private/tmp/hw-* — macOS paths, named as constants.',
  'src/main/services/scratch-gc/ops.ts':
    'QA-19: the janitor\'s disk side, moved verbatim out of host.ts into its worker — the same /private/tmp scratch and dist-pack shapes.',
  'src/main/services/scratch-gc/registry.ts':
    'Validates the same /private/tmp scratch paths it is handed.',
  'src/main/services/scratch-gc/policy.ts':
    'Classifies the same /private/tmp roots; the paths appear in doc comments and union members.',
  'src/main/services/scratch-gc/selector.ts':
    'Same /private/tmp roots, in doc comments.',
  'src/main/services/host-governor.ts':
    'CANDIDATE_TREE matches the release candidate trees, which only exist under /private/tmp on the build Mac.',
  'src/main/services/pty-budget.ts':
    '/dev/ptmx and /proc/self/fd are the kernel interfaces being read; there is no Windows analogue and the function returns null there.',
  'src/main/services/workspace-health/live-source.ts':
    'Reads /dev/ptmx out of lsof and /proc/<pid>/fd — same kernel interfaces, already platform-branched.',
  'src/main/services/pane-archive-signals.ts':
    'Parses `ps` output and Claude`s own /bin/zsh Bash-tool command lines: POSIX text being matched, not paths being built.',
  'src/shared/host-governor.ts':
    'shortCommand() formats `ps` output, which is POSIX text on the platforms `ps` exists on.',
  'src/main/services/accounts/discover.ts':
    'Reads CLAUDE_CONFIG_DIR out of a `ps` line; the leading-/ test is what makes it a POSIX absolute path.',
  'src/main/services/claude-statusline-script.ts':
    'Emits source code for a script, not paths for this process.',
  'src/main/services/lanes/host.ts':
    'Lane gates run in the same /private/tmp candidate trees the release lives in; TMP is that root, named as a constant.',
  'src/main/services/mcp-server-entry.ts':
    'nodeCandidatePaths() lists per-platform install locations; the POSIX list sits in the `else` of an explicit isWin branch and has its own platform-parameterised tests.',
  'src/shared/monitor-interpreter.ts':
    '509: reads a monitor manifest\'s `interpreter`, which is POSIX text by contract, and names the Unix system bin dirs (/usr/bin, /opt/homebrew/bin) a system interpreter must sit in. Inert on Windows: no such dir exists, so main refuses an absolute interpreter there at resolve.',
  'src/main/services/issue-providers/github.ts':
    'Prepends homebrew/system bin dirs so the `gh` CLI resolves in a stripped PATH. Inert on Windows (the dirs do not exist), so a no-op rather than a bug — the missing Windows equivalent is W-11 in WINDOWS-READINESS.md.',
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) continue
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (/\.tsx?$/.test(p) && !/\.(test|spec)\.tsx?$/.test(p)) out.push(p)
  }
  return out
}

const FILES = ROOTS.flatMap(sourceFiles)

/** Strip line and block comments so a path in prose is never a finding.
 *  Block comments are replaced by their own newlines, so reported line
 *  numbers still point at the real line. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => (/^\s*(\/\/|\*)/.test(l) ? '' : l))
    .join('\n')
}

interface Hit { file: string; line: number; text: string }

/**
 * Lines within this many of an explicit `win32` / `process.platform` mention
 * are exempt: a POSIX literal sitting in the other arm of a platform branch is
 * the CORRECT code, and flagging it would train people to widen the allowlist
 * instead of reading the rule. Small on purpose — it must cover a ternary and
 * a short early-return guard, not a whole function.
 */
const BRANCH_CONTEXT = 6

function scan(re: RegExp): Hit[] {
  const hits: Hit[] = []
  for (const file of FILES) {
    const rel = relative(REPO, file)
    if (ALLOW[rel]) continue
    const lines = code(readFileSync(file, 'utf8')).split('\n')
    lines.forEach((text, i) => {
      re.lastIndex = 0
      if (!re.test(text)) return
      const near = lines.slice(Math.max(0, i - BRANCH_CONTEXT), i + BRANCH_CONTEXT + 1).join('\n')
      if (/win32|process\.platform|platform ===/.test(near)) return
      hits.push({ file: rel, line: i + 1, text: text.trim().slice(0, 140) })
    })
  }
  return hits
}

/**
 * 435 S3 r10 (the agent): the ONE exception to "split no path on /". A git ref name ("refs/heads/hw/x") is git's own
 * syntax and uses "/" on every OS; splitting it on `path.sep` would be the bug. Exactly this line, in exactly this file,
 * is allowed: a ref is split there and nowhere else. A path is never passed to it (it is named for refs).
 */
const GIT_REF_SPLIT = { file: 'src/main/services/worker-trees/git-ref.ts', text: "export const splitRefName = (ref: string): string[] => ref.split('/')" }

const show = (hits: Hit[]) => hits.map((h) => `  ${h.file}:${h.line}  ${h.text}`).join('\n')

describe('windows readiness: no new POSIX-only path handling', () => {
  it('has files to scan (a broken glob would make every test below vacuously pass)', () => {
    expect(FILES.length).toBeGreaterThan(200)
  })

  /**
   * `somePath + '/a/b'` is the mcpServerArgsPath bug verbatim. `join()` is the
   * same length and correct on both platforms.
   */
  it('builds no path by concatenating a "/" onto a variable', () => {
    const hits = scan(/[A-Za-z_$\])]\s*\+\s*['"`]\/[A-Za-z0-9_.$-]/)
    expect(hits, `Use path.join() instead of concatenating a separator:\n${show(hits)}`).toEqual([])
  })

  /**
   * `p.lastIndexOf('/')` is the isInstalledDmg bug verbatim: on Windows the
   * answer is -1, so `slice(0)` returns the WHOLE path as the "basename".
   * `path.basename` / `path.dirname` split on both separators on Windows.
   */
  it('takes no basename or dirname by hand with lastIndexOf("/")', () => {
    const hits = scan(/lastIndexOf\(\s*['"`]\/['"`]\s*\)/)
    expect(hits, `Use path.basename() / path.dirname():\n${show(hits)}`).toEqual([])
  })

  /**
   * `p.split('/')` silently returns a one-element array for `C:\a\b`. Either
   * use path.sep / path.parse, or normalise both separators first — the form
   * `p.replace(/\\/g, '/').split('/')` (preview-path.ts) is accepted because
   * it does exactly that.
   */
  it('splits no path on "/" alone', () => {
    const hits = scan(/\.split\(\s*['"`]\/['"`]\s*\)/).filter(
      // Already normalised, or not a path at all: a URL, or Chromium's
      // console-message `sourceId`, which is a URL whatever the OS.
      (h) => !/replace\(\s*\/\\\\\/g/.test(h.text) && !/pathname|url|href|\bURL\b|sourceId/i.test(h.text),
    ).filter((h) => !(h.file === GIT_REF_SPLIT.file && h.text === GIT_REF_SPLIT.text))
    expect(hits, `Split on path.sep, or normalise separators first:\n${show(hits)}`).toEqual([])
  })

  /**
   * A literal macOS path in shipping code is a file the app will not find on
   * Windows. `app.getPath('userData'| 'home'| 'temp')`, `os.homedir()` and
   * `os.tmpdir()` are the portable answers; the allowlist above holds the
   * modules that are macOS-only on purpose.
   */
  it('hard-codes no macOS-only location', () => {
    // The literal must BE a path, not a sentence that mentions one: bounded
    // on both sides by its own quotes, and short. Tool descriptions and error
    // messages that name /private/tmp are documentation, not file access.
    // Backticks are excluded: a template or an inline-code span inside a tool
    // description is documentation. A real hard-coded path is a plain string.
    const hits = scan(/(['"])(\/private\/tmp|\/Users\/|~\/Library\/|\/Library\/Application Support|\/opt\/homebrew|\/usr\/local\/bin|\/bin\/(?:zsh|bash|sh))[^'"`\s]{0,40}\1/)
    expect(hits, `Use app.getPath()/os.homedir()/os.tmpdir(), or add a reasoned allowlist entry:\n${show(hits)}`).toEqual([])
  })

  /** 435 S3 r10: the git-ref exception stays one line: the helper exists as written, and its file splits nothing else. */
  it('allows only the one git-ref split helper, as written', () => {
    const lines = code(readFileSync(resolve(GIT_REF_SPLIT.file), 'utf8')).split('\n').map((l) => l.trim()).filter(Boolean)
    expect(lines).toEqual([GIT_REF_SPLIT.text])
  })

  /** Every allowlist entry must still name a real file, and say why. */
  it('keeps the allowlist honest: every entry exists and carries a reason', () => {
    for (const [rel, why] of Object.entries(ALLOW)) {
      expect(FILES.map((f) => relative(REPO, f)), `allowlisted file is gone — drop the entry: ${rel}`).toContain(rel)
      expect(why.length, `allowlist entry needs a real reason: ${rel}`).toBeGreaterThan(40)
    }
  })
})

describe('windows readiness: the fixes this lane made stay fixed', () => {
  it('mcpServerArgsPath joins instead of concatenating', () => {
    const src = readFileSync(resolve('src/main/services/mcp-server-entry.ts'), 'utf8')
    expect(src).not.toContain(`+ '/dist/mcp-server/server.js'`)
    expect(src).toContain(`join(appPath.replace(/\\.asar$/, '.asar.unpacked'), 'dist', 'mcp-server', 'server.js')`)
  })

  it('isInstalledDmg takes a real basename', () => {
    // QA-19: isInstalledDmg moved with the listing into the scratch-gc worker's ops.
    const src = readFileSync(resolve('src/main/services/scratch-gc/ops.ts'), 'utf8')
    expect(src).toContain('const name = basename(dmgPath)')
  })

  /**
   * Every terminal font stack must end in something Windows actually ships.
   * Without one, a Windows box with no Nerd Font installed falls through to
   * Chromium's generic `monospace` — Courier New — and the terminal loses its
   * metrics, box drawing and powerline glyphs.
   */
  it('every terminal font preset names a font Windows ships', () => {
    // Read, don't import: `terminal-prefs.ts` is a renderer file, and this
    // guard is a node-project file. `await import(...)` across that boundary
    // is TS6307 under `tsc -p tsconfig.node.json`. Every other rule here
    // judges source as text; this one does too.
    const src = readFileSync(resolve('src/renderer/lib/terminal-prefs.ts'), 'utf8')
    const families = [...src.matchAll(/family:\s*\n?\s*'([^']*)'/g)].map((m) => m[1])
    expect(families.length, 'no font stacks matched — the rule would pass vacuously').toBeGreaterThan(3)
    for (const family of families) {
      expect(
        /Cascadia Mono|Consolas|Courier New|ui-monospace/.test(family),
        `a preset falls through to Courier New on Windows: ${family}`,
      ).toBe(true)
    }
  })
})
