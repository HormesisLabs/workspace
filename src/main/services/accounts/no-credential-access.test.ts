import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * T4.5 — Workspace never touches provider credentials. Accounts work by
 * pointing Claude Code at a config directory and letting the human sign in
 * with Claude's own flow; nothing in the app may read a credential store to
 * "help". This scans every shipped source file (main, preload, shared, MCP
 * server) so a future shortcut fails here, not in a review.
 * One narrow exception (212, PM ruling): main/services/codex-auth-email.ts reads Codex's auth.json for the
 * id_token's `email` claim only — display, nothing else leaves it; codex-auth-email.guard.test.ts pins it to that file.
 */

const ROOT = join(__dirname, '..', '..', '..', '..')
const DIRS = ['src/main', 'src/preload', 'src/shared', 'mcp-server']

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** Code, not comments: a line comment or block-comment line may name a file to say it is never read. */
function codeLines(file: string): Array<{ line: number; text: string }> {
  return readFileSync(file, 'utf8').split('\n')
    .map((text, i) => ({ line: i + 1, text }))
    .filter(({ text }) => !/^\s*(\/\/|\*|\/\*)/.test(text))
}

describe('T4.5: no code path reads provider credentials', () => {
  const files = DIRS.flatMap((d) => sources(join(ROOT, d)))

  it('scans a real tree', () => {
    expect(files.length).toBeGreaterThan(100)
  })

  it('never calls the macOS Keychain', () => {
    const hits = files.flatMap((f) => codeLines(f).filter(({ text }) => /find-generic-password|find-internet-password|SecKeychain|keytar/.test(text)).map(({ line }) => `${relative(ROOT, f)}:${line}`))
    expect(hits).toEqual([])
  })

  it('names .credentials.json only in the never-shared list', () => {
    const hits = files.flatMap((f) => codeLines(f).filter(({ text }) => text.includes('.credentials.json') && !/export const NEVER_SHARED = /.test(text)).map(({ line }) => `${relative(ROOT, f)}:${line}`))
    expect(hits).toEqual([])
  })

  it('accounts-auto: discovery and import open no file themselves (identity reads .claude.json only) and never name auth.json', () => {
    for (const name of ['discover.ts', 'discover-host.ts', 'process-env.ts']) {
      const code = codeLines(join(ROOT, 'src/main/services/accounts', name)).map((l) => l.text).join('\n')
      expect(code, name).not.toMatch(/readFileSync|readFile\(|createReadStream|openSync|\.credentials|auth\.json|security /)
    }
    const identity = codeLines(join(ROOT, 'src/main/services/accounts/identity.ts')).map((l) => l.text).join('\n')
    expect(identity).not.toMatch(/\.credentials|auth\.json|find-generic-password/)
  })

  it('730: the Settings sign-in renewal reads only transcripts under a folder\'s projects/, never a credential', () => {
    const code = codeLines(join(ROOT, 'src/main/services/accounts/login-renew.ts')).map((l) => l.text).join('\n')
    expect(code).not.toMatch(/\.credentials|auth\.json|security |Keychain|keychain|\.claude\.json/)
    const joins = code.match(/(?<![.\w])join\([^)]*\)/g) ?? []
    expect(joins.length).toBeGreaterThan(0)
    expect(joins.filter((j) => !/^join\((claudeDir, 'projects'|projects, name, )/.test(j))).toEqual([])
  })
})
