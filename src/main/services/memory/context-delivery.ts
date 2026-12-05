import { mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export type ContextDeliveryAction = 'publishUpdate' | 'listUpdates' | 'readUpdates' | 'acknowledgeUpdate'
export interface ContextUpdate {
  id: string
  recipientId: string
  requestKey: string
  version: string
  content: string
  author: string
  status: 'available' | 'delivered' | 'acknowledged'
  availableAt: number
  deliveredAt?: number
  acknowledgedAt?: number
  /** 434: who published it through the API (the caller's PTY session, from Workspace's own caller identity; never the
   *  free-text `author`). Main-only: set by `annotate`, never by a request. */
  publishedBy?: string
  /** 434: the interaction that carried it to the recipient's pane (`memory/update-delivery.ts`). */
  deliveryInteractionId?: string
  /** 434: when the publisher and the recipient's lead were told it had not landed (once). */
  undeliveredToldAt?: number
  /** 509: how many times the sweep sent it again after its delivery died (`claimResend`). */
  resends?: number
}
/** 434: the main-only fields `annotate` may set. */
export type ContextUpdateDeliveryNote = Partial<Pick<ContextUpdate, 'publishedBy' | 'deliveryInteractionId' | 'undeliveredToldAt'>>
interface Data { schema: 1; updates: ContextUpdate[] }
function required(value: unknown, field: string, limit = 500): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) {
    throw new Error(`${field} must be non-empty text (up to ${limit} characters)`)
  }
  return value // Preserve exact content and version bytes for retries.
}

/**
 * 434a2 (the agent, 15 Oct): one readUpdates put about 90k characters of old backlog into a lead's context: 97 updates
 * nobody had read, under a recipientId that is a PTY session. Recipients on the live store held 98, 133 and 546 unread
 * updates (the 546 mostly Workspace's own question router), so listUpdates and readUpdates return a PAGE: newest first,
 * at most `limit` updates (default and maximum below) and about `PAGE_CHARS` characters of content (always at least
 * one). To go further back, pass `beforeId`: the id of the last update a page returned; the next page starts strictly
 * after it. readUpdates marks delivered only what it returned.
 * r2 (the agent, P1): the order and the cursor are (availableAt, id), never the time alone. `availableAt` is a
 * millisecond clock, so updates share one (the router writes several per close), and a time-only cursor skipped the
 * rest of a group a page had split. The id makes the order total for the existing backlog too; the cursor names a
 * record, so a page boundary inside a same-millisecond group loses and repeats nothing.
 */
/**
 * 509 item 9 (27 Oct, the agent): every publishUpdate was refused fleet-wide at a hard cap of 5000 records that counted
 * ACKNOWLEDGED ones (3908 of 5000; 1338 of them the question router's closed questions); BirdBite lost worker reports.
 * Now an acknowledged record older than ARCHIVE_RETENTION_MS moves to `<store>-archive.jsonl` beside the store (append-
 * only, one record per line: the same file and format as the 27 Oct stopgap), ARCHIVE_BATCH at a time, off the hot path
 * (`archiveSettled`, run by the delivery sweep). At the cap the oldest acknowledged records move first, whatever their
 * age; only a store genuinely full of OPEN records answers `ContextFullError` (code `context-full`, retry: true), never a
 * plain refusal. Nothing is ever deleted: the archive is read where a reader needs history (listUpdates with
 * `includeArchived`, a repeated publish, an acknowledge, `listByAuthor` for question recovery, `acknowledgeOwn`).
 */
export const CONTEXT_CAPACITY = 5000
export const ARCHIVE_RETENTION_MS = 24 * 60 * 60_000
export const ARCHIVE_BATCH = 500
export class ContextFullError extends Error {
  readonly code = 'context-full'
  readonly retry = true
}

export const PAGE_LIMIT = 20
export const PAGE_LIMIT_MAX = 100
export const PAGE_CHARS = 20_000
/** Newest first: later `availableAt`, then the larger id. A total order: no two records compare equal. */
const newestFirst = (a: ContextUpdate, b: ContextUpdate): number => b.availableAt - a.availableAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
/** `recipients`: every record of the recipient (the cursor may name one a filter leaves out, e.g. acknowledged since). */
function page(updates: ContextUpdate[], params: Record<string, unknown>, recipients: ContextUpdate[]): ContextUpdate[] {
  const { limit = PAGE_LIMIT, beforeId } = params
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_LIMIT_MAX) throw new Error(`limit must be a whole number from 1 to ${PAGE_LIMIT_MAX}`)
  if (params.before !== undefined) throw new Error('before is not a cursor: pass beforeId, the id of the last update returned')
  let cursor: ContextUpdate | undefined
  if (beforeId !== undefined) {
    cursor = typeof beforeId === 'string' ? recipients.find(update => update.id === beforeId) : undefined
    if (!cursor) throw new Error('beforeId must be the id of an update of this recipient')
  }
  const newest = updates.filter(update => !cursor || newestFirst(cursor, update) < 0).sort(newestFirst)
  const out: ContextUpdate[] = []
  let chars = 0
  for (const update of newest) {
    if (out.length >= limit || (out.length && chars + update.content.length > PAGE_CHARS)) break
    out.push(update)
    chars += update.content.length
  }
  return out
}

/** Context inbox. The store itself never writes to a PTY or wakes an agent.
 * recipientId and author are caller-declared attribution, NOT authenticated identities.
 * Delivered means returned by readUpdates, or (434) handed to the recipient's model by Workspace with a transcript or
 * hook receipt (`markDelivered`, from `update-delivery.ts`); not that a model has read or accepted it.
 * 434: an update an AGENT publishes through the API to a pane is also delivered to that pane like a message
 * (`update-delivery.ts`), and one still undelivered after 20 minutes is told to its publisher and the recipient's lead.
 * One store instance owns serialized writes to its file, as with MemoryStore.
 */
export class ContextDeliveryStore {
  private tail: Promise<unknown> = Promise.resolve()
  /** 509: the archive, loaded once and kept in step with every append (this instance is its only writer). */
  private archived: Map<string, ContextUpdate> | null = null
  constructor(private file: string) {}

  private get archiveFile(): string {
    return join(dirname(this.file), `${basename(this.file).replace(/\.json$/, '')}-archive.jsonl`)
  }

  /** 509: every archived record by id (the last line wins; a line that does not parse is skipped, never fatal). */
  private async archive(): Promise<Map<string, ContextUpdate>> {
    if (this.archived) return this.archived
    const map = new Map<string, ContextUpdate>()
    let raw = ''
    try { raw = await readFile(this.archiveFile, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try { const u = JSON.parse(line) as ContextUpdate; if (u && typeof u.id === 'string') map.set(u.id, u) } catch { /* a torn line */ }
    }
    this.archived = map
    return map
  }

  /**
   * 509: append, then drop from the live store ONLY what reads back from disk. r3 (review FAIL r2): an append that stopped
   * mid-record leaves a torn tail with no newline; the next record appended onto it would be read as one broken line
   * after a restart and lost. So a tail that does not end in a newline gets one first (the torn bytes stay, unreadable,
   * on their own line: nothing is deleted), and after the append the new bytes are read back: a record leaves the live
   * store only if its line parses to exactly what was written, after an fsync. A failed append, or a crash before the
   * live store is rewritten, leaves the record live; the retry finds its line already in the archive and only drops it
   * from the live store (r3, the agent: idempotent, no duplicate line). Never a loss.
   */
  private async toArchive(data: Data, records: ContextUpdate[]): Promise<number> {
    if (!records.length) return 0
    const map = await this.archive()
    // Already in the archive exactly as it is live (an earlier append landed, the live rewrite did not): not appended again.
    const readable = new Set(records.filter((r) => { const a = map.get(r.id); return !!a && JSON.stringify(a) === JSON.stringify(r) }).map((r) => r.id))
    const lines = new Map(records.filter((r) => !readable.has(r.id)).map((r) => [r.id, JSON.stringify(r)]))
    if (lines.size) {
      await mkdir(dirname(this.archiveFile), { recursive: true })
      let start = 0
      try { start = (await stat(this.archiveFile)).size } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      const torn = start > 0 && (await this.archiveBytes(start - 1)) !== '\n'
      const fh = await open(this.archiveFile, 'a', 0o600)
      try {
        await fh.write((torn ? '\n' : '') + [...lines.values()].join('\n') + '\n')
        await fh.sync() // durable before anything leaves the live store
      } finally { await fh.close() }
      for (const line of (await this.archiveBytes(start)).split('\n')) {
        try { const u = JSON.parse(line) as ContextUpdate; if (u && lines.get(u.id) === line) { readable.add(u.id); map.set(u.id, u) } } catch { /* the torn fragment, or not ours */ }
      }
    }
    data.updates = data.updates.filter((u) => !readable.has(u.id))
    return readable.size
  }

  /** 509 r3: the archive's bytes from `from` to its end, as text (what a restart would read there). */
  private async archiveBytes(from: number): Promise<string> {
    const fh = await open(this.archiveFile, 'r')
    try {
      const size = (await fh.stat()).size
      const buf = Buffer.alloc(Math.max(0, size - from))
      if (buf.length) await fh.read(buf, 0, buf.length, from)
      return buf.toString('utf8')
    } finally { await fh.close() }
  }

  /** 509: live and archived records together, deduplicated (the live copy wins). */
  private async withArchive(data: Data, keep: (u: ContextUpdate) => boolean): Promise<ContextUpdate[]> {
    const liveIds = new Set(data.updates.map((u) => u.id))
    return [...data.updates.filter(keep), ...[...(await this.archive()).values()].filter((u) => !liveIds.has(u.id) && keep(u))]
  }

  /**
   * 509, main-only (the delivery sweep runs it): move up to `batch` acknowledged records older than the retention to the
   * archive, oldest first. Serialized with every other write; returns how many moved.
   */
  archiveSettled(now: number = Date.now(), batch: number = ARCHIVE_BATCH): Promise<number> {
    const task = this.tail.then(async () => {
      const data = await this.read()
      const due = data.updates.filter((u) => u.status === 'acknowledged' && (u.acknowledgedAt ?? now) <= now - ARCHIVE_RETENTION_MS)
        .sort((a, b) => (a.acknowledgedAt ?? 0) - (b.acknowledgedAt ?? 0) || (a.id < b.id ? -1 : 1)).slice(0, batch)
      if (!due.length) return 0
      const moved = await this.toArchive(data, due)
      if (moved) await this.write(data)
      return moved
    })
    this.tail = task.catch(() => {})
    return task
  }

  private async read(): Promise<Data> {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8')) as Data
      const text = (value: unknown, limit = 500): boolean => typeof value === 'string' && !!value.trim() && value.length <= limit
      const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      const ids = new Set<string>()
      const keys = new Set<string>()
      if (!data || data.schema !== 1 || !Array.isArray(data.updates) || data.updates.some(update => {
        if (!update || ![update.id, update.recipientId, update.requestKey, update.version, update.author].every(value => text(value)) ||
          !text(update.content, 24000) || !timestamp(update.availableAt)) return true
        const key = JSON.stringify([update.recipientId, update.requestKey])
        if (ids.has(update.id) || keys.has(key)) return true
        ids.add(update.id)
        keys.add(key)
        if ((update.publishedBy !== undefined && !text(update.publishedBy)) || (update.deliveryInteractionId !== undefined && !text(update.deliveryInteractionId)) ||
          (update.undeliveredToldAt !== undefined && !timestamp(update.undeliveredToldAt)) ||
          (update.resends !== undefined && !(Number.isInteger(update.resends) && update.resends >= 0))) return true
        switch (update.status) {
          case 'available': return update.deliveredAt !== undefined || update.acknowledgedAt !== undefined
          case 'delivered': return !timestamp(update.deliveredAt) || update.deliveredAt < update.availableAt || update.acknowledgedAt !== undefined
          case 'acknowledged': return !timestamp(update.deliveredAt) || update.deliveredAt < update.availableAt ||
            !timestamp(update.acknowledgedAt) || update.acknowledgedAt < update.deliveredAt
          default: return true
        }
      })) {
        throw new Error('Invalid context delivery store')
      }
      return data
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schema: 1, updates: [] }
      throw error
    }
  }

  request(request: { action: ContextDeliveryAction; params?: Record<string, unknown> }): Promise<ContextUpdate | ContextUpdate[]> {
    // Snapshot the caller's input before it waits behind another transaction.
    const input = structuredClone(request)
    const task = this.tail.then(async () => {
      const params = input.params ?? {}
      const recipientId = required(params.recipientId, 'recipientId')
      const data = await this.read()
      let result: ContextUpdate | ContextUpdate[]
      let changed = false
      switch (input.action) {
        case 'publishUpdate': {
          const payload = {
            recipientId,
            requestKey: required(params.requestKey, 'requestKey'),
            version: required(params.version, 'version'),
            content: required(params.content, 'content', 24000),
            author: required(params.author, 'author'),
          }
          // 509: a repeated publish of an archived update is the same update (never a second one).
          const existing = data.updates.find(update => update.recipientId === recipientId && update.requestKey === payload.requestKey)
            ?? [...(await this.archive()).values()].find(update => update.recipientId === recipientId && update.requestKey === payload.requestKey)
          if (existing) {
            if (existing.version !== payload.version || existing.content !== payload.content || existing.author !== payload.author) {
              throw new Error('requestKey already exists with a different update payload')
            }
            result = existing
          } else {
            if (data.updates.length >= CONTEXT_CAPACITY) {
              // 509: room comes from the oldest acknowledged records, whatever their age; only open ones never move.
              const settled = data.updates.filter(update => update.status === 'acknowledged')
                .sort((a, b) => (a.acknowledgedAt ?? 0) - (b.acknowledgedAt ?? 0) || (a.id < b.id ? -1 : 1))
                .slice(0, Math.max(ARCHIVE_BATCH, data.updates.length - CONTEXT_CAPACITY + 1))
              changed = (await this.toArchive(data, settled)) > 0
              if (data.updates.length >= CONTEXT_CAPACITY) {
                throw new ContextFullError(`The context inbox holds ${data.updates.length} updates nobody has acknowledged yet; nothing was stored or deleted. Retry later: it frees room as recipients acknowledge their updates.`)
              }
            }
            result = { ...payload, id: randomUUID(), status: 'available', availableAt: Date.now() }
            data.updates.push(result)
            changed = true
          }
          break
        }
        case 'listUpdates': {
          // 509: `includeArchived: true` pages the archive too (acknowledged history moved out of the live store).
          const mine = params.includeArchived === true ? await this.withArchive(data, update => update.recipientId === recipientId) : data.updates.filter(update => update.recipientId === recipientId)
          result = page(mine, params, mine)
          break
        }
        case 'readUpdates':
          // 434a2: one page, newest first; only what it returns is marked delivered.
          result = page(data.updates.filter(update => update.recipientId === recipientId && update.status !== 'acknowledged'), params, data.updates.filter(update => update.recipientId === recipientId))
          for (const update of result) {
            if (update.status === 'available') {
              update.status = 'delivered'
              update.deliveredAt = Math.max(Date.now(), update.availableAt)
              changed = true
            }
          }
          break
        case 'acknowledgeUpdate': {
          const id = required(params.updateId, 'updateId')
          const version = required(params.version, 'version')
          // 509: an archived update was acknowledged already: acknowledging it again answers it as it is.
          const update = data.updates.find(item => item.id === id && item.recipientId === recipientId)
            ?? [...(await this.archive()).values()].find(item => item.id === id && item.recipientId === recipientId)
          if (!update) throw new Error('Unknown update for recipient')
          if (update.version !== version) throw new Error('Update version does not match')
          if (update.status === 'available') throw new Error('Cannot acknowledge an unread update')
          if (update.status === 'delivered') {
            update.status = 'acknowledged'
            update.acknowledgedAt = Math.max(Date.now(), update.deliveredAt!)
            changed = true
          }
          result = update
          break
        }
        default: throw new Error('Unknown context delivery action')
      }
      if (changed) await this.write(data)
      return structuredClone(result)
    })
    this.tail = task.catch(() => {})
    return task
  }

  /**
   * Main-process-only retention for a producer's own records; not a request
   * action, so no API caller can reach it. `select` sees only records whose
   * stored author is exactly `author`, and only those exact (recipientId,
   * requestKey) pairs are deleted. Serialized with every other write; a failed
   * read or write deletes nothing.
   */
  pruneUpdates(author: string, select: (owned: ContextUpdate[]) => { recipientId: string; requestKey: string }[]): Promise<number> {
    const task = this.tail.then(async () => {
      required(author, 'author')
      const data = await this.read()
      const chosen = new Set(select(structuredClone(data.updates.filter(update => update.author === author)))
        .map(update => JSON.stringify([update.recipientId, update.requestKey])))
      const kept = data.updates.filter(update => update.author !== author || !chosen.has(JSON.stringify([update.recipientId, update.requestKey])))
      const removed = data.updates.length - kept.length
      if (removed) await this.write({ ...data, updates: kept })
      return removed
    })
    this.tail = task.catch(() => {})
    return task
  }

  /**
   * 434f, main-only (not a request action, so no API caller can reach it): a producer marks its OWN records
   * acknowledged once nobody owes them anything, so they stop standing in a recipient's unread backlog (Workspace's
   * question router had left 957, every one of a closed question). Same access rule as `pruneUpdates`: `select` sees every
   * record whose stored author is exactly `author` (acknowledged ones too: r2) and returns the ids to settle; only those
   * not acknowledged yet are written.
   * Nothing is deleted or rewritten but the status and its times (delivered, if it never was, then acknowledged).
   * Serialized with every other write; a failed read or write changes nothing. Returns how many it acknowledged.
   */
  acknowledgeOwn(author: string, select: (owned: ContextUpdate[]) => string[], at: number = Date.now()): Promise<number> {
    const task = this.tail.then(async () => {
      required(author, 'author')
      const data = await this.read()
      // r2 (the agent, P2): the selector classifies from the author's WHOLE ledger, acknowledged records included (an
      // acknowledged close still says its question is closed); only chosen records not yet acknowledged are written.
      // 509: the WHOLE ledger includes the archive (an archived close still says its question is closed).
      const chosen = new Set(select(structuredClone(await this.withArchive(data, update => update.author === author))))
      let count = 0
      for (const update of data.updates) {
        if (update.author !== author || update.status === 'acknowledged' || !chosen.has(update.id)) continue
        update.deliveredAt ??= Math.max(at, update.availableAt)
        update.status = 'acknowledged'
        update.acknowledgedAt = Math.max(at, update.deliveredAt)
        count++
      }
      if (count) await this.write(data)
      return count
    })
    this.tail = task.catch(() => {})
    return task
  }

  /**
   * Main-process-only read of a producer's own records; not a request action,
   * so no API caller can reach it. Mirrors `pruneUpdates`' access rule: only
   * records whose stored author is exactly `author` are ever returned. Question
   * routing rebuilds its open episodes from this at boot.
   */
  listByAuthor(author: string): Promise<ContextUpdate[]> {
    const task = this.tail.then(async () => {
      required(author, 'author')
      const data = await this.read()
      // 509: question recovery reads every record of its author: the archive's too, so an archived close still closes.
      return structuredClone(await this.withArchive(data, update => update.author === author))
    })
    this.tail = task.catch(() => {})
    return task
  }

  /**
   * 434, main-only (not a request action, so no API caller can reach it): the delivery bookkeeping of one update.
   * `annotate` records who published it, the interaction that carried it and when its non-delivery was told.
   * `markDelivered` is what `readUpdates` does for one record, when Workspace itself handed the update to the
   * recipient's model (a transcript or hook receipt). An update that is no longer `available` is left as it is.
   * Both are serialized with every other write; an unknown id changes nothing and returns undefined.
   */
  annotate(updateId: string, note: ContextUpdateDeliveryNote): Promise<ContextUpdate | undefined> {
    return this.mutateOne(updateId, (update) => {
      let changed = false
      for (const [k, v] of Object.entries(note) as Array<[keyof ContextUpdateDeliveryNote, string | number | undefined]>) {
        if (v !== undefined && update[k] !== v) { (update as unknown as Record<string, unknown>)[k] = v; changed = true }
      }
      return changed
    })
  }
  markDelivered(updateId: string, at: number = Date.now()): Promise<ContextUpdate | undefined> {
    return this.mutateOne(updateId, (update) => {
      if (update.status !== 'available') return false
      update.status = 'delivered'
      update.deliveredAt = Math.max(at, update.availableAt)
      return true
    })
  }
  /**
   * 434 r2 (the agent, P1): take an update's ONE delivery before anything is sent, atomically on the store's write chain.
   * True only for the caller that set `token` as `deliveryInteractionId` on an `available` update that had none; every
   * concurrent publish or retry of the same update gets false and sends nothing. `settleClaim` then replaces that
   * token, and only that token, with the interaction the send recorded: a later call can never overwrite the receipt.
   */
  async claimDelivery(updateId: string, token: string, publishedBy?: string): Promise<boolean> {
    let won = false
    await this.mutateOne(updateId, (update) => {
      if (update.status !== 'available' || update.deliveryInteractionId !== undefined) return false
      update.deliveryInteractionId = token
      if (publishedBy && update.publishedBy === undefined) update.publishedBy = publishedBy
      won = true
      return true
    })
    return won
  }
  settleClaim(updateId: string, token: string, interactionId: string): Promise<ContextUpdate | undefined> {
    return this.mutateOne(updateId, (update) => {
      if (update.deliveryInteractionId !== token) return false
      update.deliveryInteractionId = interactionId
      return true
    })
  }
  /**
   * 509: take a DEAD delivery over for a resend, atomically: true only for the caller that finds `dead` still as this
   * update's `deliveryInteractionId` (a claim whose send failed, or a failed interaction) and puts `token` there,
   * counting the resend. A racing sweep, or a delivery that was settled meanwhile, gets false and sends nothing.
   */
  async claimResend(updateId: string, dead: string, token: string): Promise<boolean> {
    let won = false
    await this.mutateOne(updateId, (update) => {
      if (update.status !== 'available' || update.deliveryInteractionId !== dead) return false
      update.deliveryInteractionId = token
      update.resends = (update.resends ?? 0) + 1
      won = true
      return true
    })
    return won
  }
  /** 434 r2 (the agent, P2): mark the 20-minute notice as told BEFORE telling, atomically: true for one caller only. */
  async claimNotice(updateId: string, at: number): Promise<boolean> {
    let won = false
    await this.mutateOne(updateId, (update) => {
      if (update.status !== 'available' || update.undeliveredToldAt !== undefined) return false
      update.undeliveredToldAt = at
      won = true
      return true
    })
    return won
  }
  /** 434, main-only: every update still `available` (not yet handed to its recipient), for the delivery sweep. */
  listAvailable(): Promise<ContextUpdate[]> {
    const task = this.tail.then(async () => structuredClone((await this.read()).updates.filter(update => update.status === 'available')))
    this.tail = task.catch(() => {})
    return task
  }
  private mutateOne(updateId: string, change: (update: ContextUpdate) => boolean): Promise<ContextUpdate | undefined> {
    const task = this.tail.then(async () => {
      const data = await this.read()
      const update = data.updates.find(item => item.id === updateId)
      if (!update) return undefined
      if (change(update)) await this.write(data)
      return structuredClone(update)
    })
    this.tail = task.catch(() => {})
    return task
  }

  private async write(data: Data): Promise<void> {
    const bytes = JSON.stringify(data)
    if (Buffer.byteLength(bytes) > 32 * 1024 * 1024) throw new Error('Context delivery store reached its 32 MiB limit; no records were deleted')
    await mkdir(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${randomUUID()}.tmp`
    await writeFile(temporary, bytes, { mode: 0o600 })
    await rename(temporary, this.file)
  }
}
