import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join, relative, resolve } from 'path'

/**
 * 607 guard: `saveInteraction` (interaction-database.ts) is the only writer of the interactions table.
 *
 * `InteractionStore.historySince` keeps its last read until `interactionWrites` (bumped by saveInteraction) moves; that
 * read is a full scan of the table on the main thread (release331 freeze). A row written any other way on the app's
 * connection would leave the hand-off waits, Agent GC and Health on a stale history. Write through saveInteraction, or
 * bump the count in the same change.
 */
const ROOTS = ['src/main', 'src/shared', 'mcp-server'].map(d => resolve(d))
const sources = (dir: string): string[] => {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? (e.name === 'node_modules' || e.name === 'dist' ? [] : sources(join(dir, e.name)))
        : /\.(ts|mjs|js)$/.test(e.name) && !/\.test\.(ts|mjs|js)$/.test(e.name) ? [join(dir, e.name)] : [])
  } catch { return [] }
}
// INSERT [OR x] INTO / REPLACE INTO / UPDATE [OR x] / DELETE FROM, then the table itself (not interactions_* or interaction_*).
const WRITE = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:main\.)?["`]?interactions["`]?(?![\w])/gi

describe('607: one writer for the interactions table', () => {
  it('no SQL outside saveInteraction inserts, updates or deletes interactions rows', () => {
    const hits = ROOTS.flatMap(sources).flatMap(f => {
      const text = readFileSync(f, 'utf8')
      return [...text.matchAll(WRITE)].map(m => `${relative(resolve('.'), f)}:${text.slice(0, m.index).split('\n').length}: ${m[0].replace(/\s+/g, ' ')}`)
    })
    // The one allowed: saveInteraction's upsert (line numbers in a failure point at any other).
    expect(hits.map(h => h.replace(/:\d+:/, ':'))).toEqual(['src/main/services/interaction-database.ts: INSERT INTO interactions'])
  })

  it('the pattern catches the forms a new writer would use', () => {
    const caught = (sql: string) => [...sql.matchAll(WRITE)].length
    expect(caught("db.prepare('UPDATE interactions SET closed=1 WHERE id=?')")).toBe(1)
    expect(caught('DELETE FROM\n  interactions WHERE archived=1')).toBe(1)
    expect(caught('INSERT OR REPLACE INTO main.interactions (id) VALUES (?)')).toBe(1)
    expect(caught('UPDATE interaction_notices SET attempts=1; INSERT INTO interactions_x VALUES (1)')).toBe(0)
  })
})
