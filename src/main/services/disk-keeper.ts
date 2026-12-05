/** 623: deterministic policy; all effects are injected. Free space means statfs bavail × bsize. */
export const GIB = 1024 ** 3
export const KEEPER_FLOOR = 25 * GIB
export const KEEPER_CRITICAL = 15 * GIB
export const KEEPER_TICK_MS = 5 * 60_000
export const THIN_COOLDOWN_MS = 10 * 60_000
export const COPY_IDLE_MS = 2 * 60 * 60_000
export interface KeeperSnapshot { at: number; freeBytes: number; thinnedBytes: number; errors: string[] }
export interface KeeperAction { action: string; before: number; after: number | null; freed: number | null; error?: string }
export interface KeeperDeps {
  now(): number
  free(): Promise<number>
  thin(bytes: number): Promise<void>
  /** G1 A1: thinning Time Machine's local snapshots deletes recoverable history, so it runs only when the human turned
   *  on automatic cleanup (or in the founder's build). Read on every tick: a change in Settings applies at the next one. */
  thinAllowed(): boolean
  cleanup(): Promise<void>
  log(entry: KeeperAction): void
}
export function eligibleKeeperCopy(c: { path: string; kind: string; registered?: boolean; decision: string; mtime: number; link?: boolean }, now: number): boolean {
  return c.kind === 'hw-dir' && c.registered === true && c.decision === 'delete' && !c.link &&
    /^\/private\/tmp\/hw-[A-Za-z0-9._-]+$/.test(c.path) && !c.path.includes('..') &&
    !/-(release|stage)$|-public-/.test(c.path) && Number.isFinite(c.mtime) && now - c.mtime >= COPY_IDLE_MS
}
export class DiskKeeper {
  private pending: Promise<void> | null = null
  private lastThin = -Infinity
  private current: KeeperSnapshot | null = null
  constructor(private readonly deps: KeeperDeps) {}
  snapshot(): KeeperSnapshot | null { return this.current }
  tick(): Promise<void> {
    return this.pending ??= this.run().finally(() => { this.pending = null })
  }
  private async read(): Promise<number> {
    const free = await this.deps.free()
    if (!Number.isFinite(free) || free < 0) throw new Error('Invalid free disk reading')
    return free
  }
  private async run(): Promise<void> {
    // A failed measurement must not leave a stale healthy/low reading in Health.
    this.current = null
    let free = await this.read()
    let thinned = 0
    const errors: string[] = []
    const publish = () => { this.current = { at: this.deps.now(), freeBytes: free, thinnedBytes: thinned, errors: [...errors] } }
    publish() // Health need not wait for a potentially slow rescue scan.
    const act = async (action: string, effect: () => Promise<void>): Promise<void> => {
      const before = free
      let error: string | undefined
      try { await effect() } catch (e) { error = String(e); errors.push(`${action}: ${error}`) }
      let after: number | null = null
      try { after = await this.read() } catch (error) { this.current = null; throw error } finally {
        this.deps.log({ action, before, after, freed: after === null ? null : Math.max(0, after - before), ...(error ? { error } : {}) })
      }
      free = after!
      if (action === 'thin') thinned = Math.max(0, free - before)
      publish()
    }
    if (free < KEEPER_FLOOR) {
      const now = this.deps.now()
      if (this.deps.thinAllowed() && now - this.lastThin >= THIN_COOLDOWN_MS) {
        this.lastThin = now // Failed attempts also consume the cooldown.
        const needed = Math.ceil(KEEPER_FLOOR - free)
        await act('thin', () => this.deps.thin(needed))
      }
      if (free < KEEPER_FLOOR) await act('cleanup', () => this.deps.cleanup())
    }
    publish()
  }
}
