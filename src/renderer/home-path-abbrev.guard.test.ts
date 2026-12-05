import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'

/**
 * 549 (#43): the renderer shortens a home folder to `~` with `prettyPath` (src/shared/paths.ts), which knows
 * `/Users/<u>`, `/home/<u>` and `C:\Users\<u>`. A hand-written `/^\/Users\/[^/]+/` shortens only the Mac form, so
 * Windows showed the whole `C:\Users\<u>\…` there (and the line's truncate then hid the informative tail). Fourteen
 * files had it; cb49bbf1 moved them to prettyPath. This keeps the next one out.
 */

const RENDERER = __dirname
const EXCLUDE = /\.test\.tsx?$/
/** A regex literal anchored at a Mac or Linux home folder: `/^\/Users\/`, `/^\/home\/`. */
const MAC_ONLY_HOME = /\/\^\\\/(?:Users|home)\\\//

function sources(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (/\.tsx?$/.test(entry) && !EXCLUDE.test(entry)) out.push(p)
  }
  return out
}

describe('549 #43: home folders are shortened with prettyPath, not a Mac-only regex', () => {
  it('no renderer source anchors a regex at /Users/ or /home/', () => {
    const offenders = sources(RENDERER).flatMap((file) =>
      readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (MAC_ONLY_HOME.test(line) ? [`${relative(RENDERER, file)}:${i + 1}: ${line.trim()}`] : [])),
    )
    expect(offenders, 'use prettyPath from src/shared/paths.ts').toEqual([])
  })
})
