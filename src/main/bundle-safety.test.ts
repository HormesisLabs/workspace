import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * Source-level guard for a whole class of bugs that only appears in a BUILT
 * app and fails silently there.
 *
 * electron-vite bundles the entire main process into `dist/main/index.js`
 * (plus a few hashed lazy chunks). No `tab-store.js` / `database.js` exists on
 * disk next to it, so a runtime `require('./tab-store')` — resolved through
 * `createRequire(import.meta.url)`, which the bundler does NOT rewrite —
 * throws MODULE_NOT_FOUND in every packaged build. It works fine in vitest and
 * in any unit test, which is precisely why it survived: the pattern was used
 * to dodge import cycles, sat inside a `catch {}`, and quietly disabled toast
 * project branding and the retheme-panes action for months.
 *
 * Static `import` (or `await import()`), which the bundler resolves at build
 * time, is the correct way to reference a sibling module — cycles included, as
 * long as the reference is used at call time rather than module-eval time.
 *
 * Bare requires of real node_modules / node builtins (`require('fs')`) are
 * fine: those resolve from the asar's node_modules at runtime.
 */

const MAIN_DIR = join(__dirname)

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...tsFiles(full))
      continue
    }
    if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue
    if (entry.endsWith('.test.ts') || entry.endsWith('.test.tsx')) continue
    out.push(full)
  }
  return out
}

// `require('./x')` or `require("../x")` — a RELATIVE runtime require.
const RELATIVE_REQUIRE = /\brequire\(\s*['"]\.\.?\//

describe('main process bundle safety', () => {
  it('never resolves a sibling module through a runtime require()', () => {
    const offenders: string[] = []
    for (const file of tsFiles(MAIN_DIR)) {
      const src = readFileSync(file, 'utf8')
      src.split('\n').forEach((line, i) => {
        // Comments explaining WHY the pattern is banned mention it verbatim.
        const trimmed = line.trim()
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
        if (RELATIVE_REQUIRE.test(line)) {
          offenders.push(`${relative(MAIN_DIR, file)}:${i + 1}: ${line.trim()}`)
        }
      })
    }
    expect(offenders, 'use a static/dynamic import — see this file\'s header').toEqual([])
  })

  it('detects the pattern it is meant to catch', () => {
    // Guard the guard: the previous session shipped a regex that matched
    // nothing and therefore protected nothing.
    expect(RELATIVE_REQUIRE.test("const { tabStore } = require('./tab-store')")).toBe(true)
    expect(RELATIVE_REQUIRE.test('const x = require("../shared/thing")')).toBe(true)
    expect(RELATIVE_REQUIRE.test("const { readFileSync } = require('fs')")).toBe(false)
    expect(RELATIVE_REQUIRE.test("import { tabStore } from './tab-store'")).toBe(false)
  })
})
