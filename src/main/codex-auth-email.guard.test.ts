import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * 212 (PM ruling): main may read Codex's auth.json ONLY to decode the id_token's `email` claim, in ONE small module.
 * This guard fails if any other shipped source reads (or even names) auth.json, if that module grows a way to log,
 * send or expose anything, or if anything but the Codex usage reader imports it.
 */
const ROOT = join(__dirname, '..', '..')
const DIRS = ['src/main', 'src/preload', 'src/shared', 'src/renderer', 'mcp-server']
const THE_MODULE = 'src/main/services/codex-auth-email.ts'

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx|mjs|js|cjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}
/** Code only: block and line comments removed (a comment may say the file is never read). */
const code = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')

describe('212: auth.json is read in exactly one place, for the email claim only', () => {
  const files = DIRS.flatMap((d) => sources(join(ROOT, d)))

  it('scans a real tree', () => {
    expect(files.length).toBeGreaterThan(300)
    expect(files.map((f) => relative(ROOT, f))).toContain(THE_MODULE)
  })

  it('no other source names auth.json, or builds it from "auth" + ".json"', () => {
    // A line with both a quoted "auth" and a ".json" also counts ('auth' + '.json', `${'auth'}.json`, …). A bare
    // 'auth' elsewhere is not a file (e.g. the GitHub CLI's "not authenticated" error kind).
    const names = (line: string) => /auth\.json/i.test(line) || (/['"`]auth/i.test(line) && /\.json['"`]|['"`]json['"`]/i.test(line))
    const hits = files.flatMap((f) => relative(ROOT, f) === THE_MODULE ? [] : code(f).split('\n').flatMap((l, i) => (names(l) ? [`${relative(ROOT, f)}:${i + 1}`] : [])))
    expect(hits).toEqual([])
  })

  it('the module reads one file, and has no way to log, send, store or expose it', () => {
    const src = code(join(ROOT, THE_MODULE))
    expect(src.match(/auth\.json/g)).toHaveLength(1)
    expect(src.match(/\breadFile\(/g)).toHaveLength(1)
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort()
    expect(imports).toEqual(['../../shared/codex-usage', 'fs/promises', 'path'])
    expect(src).not.toMatch(/console\.|getLogger|\blog\.|writeFile|appendFile|ipcMain|webContents|fetch\(|http|process\.env|localStorage/)
    expect([...src.matchAll(/^export (?:const|function|class|type) (\w+)/gm)].map((m) => m[1]).sort())
      .toEqual(['CodexAuthEmailReader', 'ReadAuthText', 'codexAuthEmail', 'emailFromCodexAuth', 'readCodexAuthText'])
  })

  it('only the Codex usage reader imports it', () => {
    const importers = files.filter((f) => /from '[^']*codex-auth-email'/.test(code(f))).map((f) => relative(ROOT, f))
    expect(importers).toEqual(['src/main/services/codex-usage.ts'])
  })
})
