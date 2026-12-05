/** Coalesce lead attention, not permission authority. Owners retain their rows
 * and deadlines; a failed digest never decides or escalates a request. */
export interface DigestItem {
  id: string
  lead: string
  text: string
  current(): boolean
  failed(error: unknown): void
}

/** Characters per digest message; a single longer item is still sent whole, alone. */
export const DIGEST_PART_CHARS = 24_000

export class ApprovalDigest {
  private groups = new Map<string, { items: Map<string, DigestItem>; timer: ReturnType<typeof setTimeout> }>()
  constructor(private send: (lead: string, text: string, current: () => boolean) => Promise<unknown>, private delayMs = 60_000) {}

  add(item: DigestItem): boolean {
    const group = this.groups.get(item.lead)
    if (group) {
      if (group.items.size >= 256 && !group.items.has(item.id)) return false
      group.items.set(item.id, item)
      return true
    }
    if (this.groups.size >= 128) return false
    const timer = setTimeout(() => this.flush(item.lead), this.delayMs)
    timer.unref?.()
    this.groups.set(item.lead, { items: new Map([[item.id, item]]), timer })
    return true
  }

  private live(item: DigestItem): boolean {
    try { return item.current() } catch { return true } // Uncertain requests stay visible.
  }

  private flush(lead: string): void {
    const group = this.groups.get(lead)
    if (!group) return
    this.groups.delete(lead)
    const items = [...group.items.values()].filter(item => this.live(item))
    if (!items.length) return
    // Bound each message, never the content (review 505 F3): every item goes out WHOLE, in as many parts as it takes.
    // Helper decisions have no approval row behind them, so a dropped one would be lost.
    const parts: DigestItem[][] = []
    let size = 0
    for (const item of items) {
      const last = parts[parts.length - 1]
      if (last && size + item.text.length + 2 <= DIGEST_PART_CHARS) { last.push(item); size += item.text.length + 2 }
      else { parts.push([item]); size = item.text.length }
    }
    parts.forEach((part, i) => {
      const fail = (error: unknown) => { for (const item of part) { try { item.failed(error) } catch { /* independent recipients */ } } }
      const head = `[approval digest] ${items.length} unresolved request(s)${parts.length > 1 ? `, part ${i + 1} of ${parts.length}` : ''}.`
      try {
        void this.send(lead, `${head}\n${part.map(item => item.text).join('\n\n')}`, () => part.some(item => this.live(item))).catch(fail)
      } catch (error) { fail(error) }
    })
  }

  dispose(): void {
    for (const group of this.groups.values()) clearTimeout(group.timer)
    this.groups.clear()
  }
}
