/** 313 guard (PM, 3 Oct): project positions have ONE write point. 329 r3: the layout document is ONE for every mounted map
 *  (home/layout-store.ts); it is replaced only inside the store's `put`, which runs the project-position guard, and reached
 *  only through `layoutStore.write` (useHomeLayout's `writeLayout`, with a cause; an automatic write needs the writer lease).
 *  The document reaches storage only through the store's `flush` (persistLayout) and home-layout.ts. A new path that
 *  assigns the document, or saves it, anywhere else fails here: route it through writeLayout with a cause. */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..')
const files = (dir: string): string[] => readdirSync(dir).flatMap(name => { const p = join(dir, name); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) && !/\.(test|guard\.test|cases)\.tsx?$|\.fixtures?\.ts$|\.data\.ts$|testutil/.test(name) ? [p] : [] })
const sources = files(ROOT).map(p => ({ path: relative(ROOT, p), text: readFileSync(p, 'utf8') }))

it('the layout document is assigned only inside writeLayout', () => {
  const offenders: string[] = []
  for (const { path, text } of sources) text.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line) || !/\b(layout|layoutDocument)\.current!?\s*(\?\?|\|\||&&)?=(?!=)/.test(line)) return
    const inWriter = path === 'views/home/layout-store.ts' && /^\s+if \(!before\) \{ layout\.current = next; return next \}$|^\s+layout\.current = guarded$/.test(line)
    if (!inWriter) offenders.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`)
  })
  expect(offenders).toEqual([])
})

it('the layout document reaches storage only through the layout store\'s flush and home-layout.ts', () => {
  const offenders: string[] = []
  for (const { path, text } of sources) text.split('\n').forEach((line, i) => {
    if (/localStorage\.setItem\(\s*HOME_LAYOUT_KEY|['"]hw\.home\.layout\.v1['"]/.test(line) && path !== 'views/home-layout.ts') offenders.push(`${path}:${i + 1}`)
    if (/\b(saveLayout|persistLayout)\(/.test(line) && path !== 'views/home-layout.ts' && !(path === 'views/home/layout-store.ts' && /^\s+const result = persistLayout\(layout\.current\)$/.test(line))) offenders.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`)
  })
  expect(offenders).toEqual([])
})

it('329: the store\'s document is replaced only in put, and an automatic write needs the writer lease', () => {
  const store = sources.find(s => s.path === 'views/home/layout-store.ts')!.text
  // `put` is reached only from the store's write and its load; nothing exports it.
  expect(store.match(/\bput\(/g)?.length).toBe(3) // its definition, layoutStore.write, load
  expect(store).not.toMatch(/export\s+(function\s+put|const\s+put)/)
  expect(store).toMatch(/if \(write\.cause\.startsWith\('user-'\)\) layoutStore\.claim\(from\)\n\s+else if \(writer !== from && mounts\.has\(from\)\) return layoutDocument\.current/)
  // layoutDocument is read-only: a getter, no setter.
  expect(store).not.toMatch(/set current\(/)
  // The hook writes only through the store (no document of its own).
  const hook = sources.find(s => s.path === 'views/useHomeLayout.ts')!.text
  expect(hook).toMatch(/const layout = layoutDocument\n/)
  expect(hook).toMatch(/const writeLayout = \(next: HomeLayout, write: LayoutWrite\): HomeLayout => layoutStore\.write\(/)
})

it('every commit names its cause and what it acted on (the guard needs both)', () => {
  const hook = sources.find(s => s.path === 'views/useHomeLayout.ts')!.text
  const calls = hook.split('\n').filter(l => /\bcommit\(/.test(l) && !/const commit =/.test(l))
  expect(calls.length).toBeGreaterThan(10)
  for (const l of calls) expect(l, l.trim().slice(0, 100)).toMatch(/cause: /)
})

/** 319 r3 (verifier, VERDICT-r2 fix 3): an IN-PLACE write to the document's positions is the same unguarded path (the next save
 *  stores it): `layout.current!.positions[k] = …`, `….positions[k].x = …`, `Object.assign(layout.current…`, `delete
 *  layout.current….positions[k]`. The document's own `viewport` and arrangeHome's anchors (it adds missing entries, never
 *  rewrites an existing x/y) are not position writes. An aliased ref (`const r = layout; r.current = d`) is beyond a text guard. */
const IN_PLACE_WRITE = [
  /\blayout\.current!?\??\.positions\s*\[[^\]]*\]\s*(\.\s*[xy]\s*)?(\?\?|\|\||&&|[+\-*/])?=(?!=)/,
  /\.positions\s*\[[^\]]*\]\s*\.\s*[xy]\s*(\?\?|\|\||&&|[+\-*/])?=(?!=)/,
  /\bObject\.assign\(\s*layout\.current/,
  /\bdelete\s+layout\.current!?\??\.positions/,
]
it('nothing writes the document\'s positions in place (only writeLayout replaces it)', () => {
  const offenders: string[] = []
  for (const { path, text } of sources) text.split('\n').forEach((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
    if (IN_PLACE_WRITE.some(re => re.test(line))) offenders.push(`${path}:${i + 1}: ${line.trim().slice(0, 120)}`)
  })
  expect(offenders).toEqual([])
})
it('the in-place patterns catch the verifier\'s mutants and pass the legitimate writes', () => {
  const caught = (l: string) => IN_PLACE_WRITE.some(re => re.test(l))
  for (const m of ['layout.current!.positions[k] = { x: 1, y: 2, parents: [] }', 'layout.current.positions[key].x = 40', 'Object.assign(layout.current.positions, moved)',
    'Object.assign(layout.current!, { positions })', 'delete layout.current!.positions[key]', 'layout.current!.positions[k] ??= entry', 'doc.positions[k].y += 20']) expect(caught(m), m).toBe(true)
  for (const ok of ['layout.current!.viewport = next', 'const e = layout.current!.positions[k]', 'if (layout.current!.positions[k] === undefined) return', 'arrangeHome(raw, layout.current!)']) expect(caught(ok), ok).toBe(false)
})
