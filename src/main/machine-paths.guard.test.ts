import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * Source-level guard: no code that ships may name ONE machine's paths.
 *
 * release227 shipped `join(home, 'Work', 'HormesisWorkspace', 'tmp', 'orchestrator-inbox', 'INBOX.md')`
 * twice (retire-host, context-caps/live): the founder's checkout, hard-coded, read and appended on every
 * machine. It was harmless elsewhere only because `existsSync` failed there, and it survived review because
 * on the founder's Mac it works. The Orchestrator's inbox is a per-project convention
 * (`<projectPath>/tmp/orchestrator-inbox/INBOX.md`, see orchestrator-inbox.ts); nothing needs the literal.
 * The same goes for a real home directory (`/Users/<someone>`, or Claude's encoded `-Users-<someone>-…`)
 * left in code or a comment: it names a person and it is wrong on every other machine.
 *
 * Tests and fixtures are out of scope (they are not packed and use placeholder homes). Doc examples use
 * a placeholder user: x, me, you, foo, name, username, u, someone, or <anything>.
 */

const ROOTS = ['src/main', 'src/shared', 'src/preload', 'src/renderer', 'mcp-server'].map((d) => resolve(d))
const REPO = resolve('.')
const SOURCE = /\.(ts|tsx|js|mjs|cjs)$/
const NOT_SHIPPED = /\.(test|spec)\.[cm]?[jt]sx?$|\.fixtures?\.ts$|\.data\.ts$|(^|\/)__fixtures__\//

const PLACEHOLDER = '(?:x|me|you|foo|name|username|u|someone|<[^>]*>)'
const RULES: Array<[string, RegExp]> = [
  ['the founder\'s checkout path', /Work[/\\]HormesisWorkspace\b/],
  ['the founder\'s checkout built from segments', /['"`]Work['"`]\s*,\s*['"`]HormesisWorkspace['"`]/],
  ['a real home directory', new RegExp(`/Users/(?!${PLACEHOLDER}(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+`)],
  ['a real home directory, Claude-encoded', new RegExp(`-Users-(?!${PLACEHOLDER}-)[A-Za-z0-9._]+-`)],
]

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (SOURCE.test(name) && !NOT_SHIPPED.test(relative(REPO, p))) out.push(p)
  }
  return out
}

describe('no machine-specific paths in shipped source', () => {
  it('scans a real tree (a guard that reads nothing proves nothing)', () => {
    const files = ROOTS.flatMap(sources)
    expect(files.length).toBeGreaterThan(300)
    expect(files.some((f) => f.endsWith('retire-host.ts'))).toBe(true)
  })

  it.each(RULES)('no %s', (_what, rule) => {
    const hits: string[] = []
    for (const f of ROOTS.flatMap(sources)) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (rule.test(line)) hits.push(`${relative(REPO, f)}:${i + 1}`) })
    }
    expect(hits).toEqual([])
  })

  it('the rules catch what they are for, and pass placeholders', () => {
    const bad = [
      "join(app.getPath('home'), 'Work', 'HormesisWorkspace', 'tmp')",
      '~/Work/HormesisWorkspace/tmp/orchestrator-inbox/INBOX.md',
      '/Users/jdoe/Work/app',
      '`-Users-jdoe-Work-X` → `/Users/jdoe/Work/X`',
    ]
    const ok = ['`/Users/x`', 'strips a hard-coded `/Users/<name>` prefix', 'hw-file:///Users/foo/bar.png', '/c/Users/<u>', 'the `/Users/<you>` prefix', 'projectPath: "/Users/me/Work/Acme"']
    for (const line of bad) expect(RULES.some(([, r]) => r.test(line)), line).toBe(true)
    for (const line of ok) expect(RULES.some(([, r]) => r.test(line)), line).toBe(false)
  })
})
