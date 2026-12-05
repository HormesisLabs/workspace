import { readdir } from 'fs/promises'
import { join } from 'path'

/**
 * 558 M2: every Claude transcript file under the account roots, from ONE listing: a readdir per root and per project
 * folder. A cold transcript search used to stat `<root>/<folder>/<id>.jsonl` in every folder of every root for each
 * lookup, and a miss was remembered for 1 s: on the founder's fleet (7 roots, 1,464 folders, 435 panes whose session id
 * has no transcript anywhere) that was ~640k file calls per GC pass, 10.7 % of a core in his main profile (`newest`,
 * conversation-tail.ts). Now a lookup that misses its own folder reads this index: no file call for a miss, one stat
 * per listed copy for a hit.
 *
 * Freshness: an index serves lookups for TRANSCRIPT_INDEX_MS, then the next cold lookup lists again; concurrent builds
 * share one listing. Any explicit invalidation (account move, restore: `invalidateConversationPathCache`) drops it. A
 * file the index lists that is gone is evidence the layout moved, so the caller rebuilds once (`fresh`). The pane's own
 * folder is never read from here (the resolver stats it on every lookup), so a transcript appearing where its pane runs
 * is seen at once; one appearing in another folder is seen within TRANSCRIPT_INDEX_MS.
 */
export const TRANSCRIPT_INDEX_MS = 60_000

export interface TranscriptIndex {
  /** File name (`<id>.jsonl`) → every `<root>/<folder>/<name>` listed, roots in order. */
  readonly byName: ReadonlyMap<string, readonly string[]>
  readonly builtAt: number
  /** readdir calls the listing took (roots + folders). */
  readonly listings: number
}

let current: { key: string; generation: number; index: TranscriptIndex } | null = null
let building: { key: string; generation: number; promise: Promise<TranscriptIndex> } | null = null
let generation = 0

/** Forget the listing (a move or restore changed the layout); the next cold lookup lists again. */
export function invalidateTranscriptIndex(): void {
  generation++
  current = null
  building = null
}

async function list(roots: readonly string[]): Promise<TranscriptIndex> {
  const byName = new Map<string, string[]>()
  let listings = 0
  for (const root of roots) {
    let folders: string[]
    listings++
    try { folders = await readdir(root) } catch { continue }
    for (const folder of folders) {
      let names: string[]
      listings++
      // Not a folder (a stray file), or gone since the root was listed: nothing to find there, as a stat would say.
      try { names = await readdir(join(root, folder)) } catch { continue }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue
        const at = byName.get(name)
        const path = join(root, folder, name)
        if (at) at.push(path)
        else byName.set(name, [path])
      }
    }
  }
  return { byName, builtAt: Date.now(), listings }
}

/** The listing for `roots`, reused while younger than TRANSCRIPT_INDEX_MS (`fresh`: list again now). */
export function transcriptIndex(roots: readonly string[], opts: { fresh?: boolean } = {}): Promise<TranscriptIndex> {
  const key = JSON.stringify(roots)
  const gen = generation
  if (!opts.fresh && current?.key === key && current.generation === gen && Date.now() - current.index.builtAt < TRANSCRIPT_INDEX_MS) {
    return Promise.resolve(current.index)
  }
  if (building?.key === key && building.generation === gen) return building.promise
  const promise = list(roots).then((index) => {
    if (gen === generation) current = { key, generation: gen, index }
    return index
  }).finally(() => { if (building?.promise === promise) building = null })
  building = { key, generation: gen, promise }
  return promise
}
