import { open } from 'node:fs/promises'
import { ActivityParser } from './parser'

export const READ_BUDGET = 256 * 1024
export const RECORD_LIMIT = 256 * 1024
/** Byte retention avoids decoding incomplete UTF-8 codepoints. One bounded read per poll. */
export class ActivityTail {
  private offset = 0
  private identity = ''
  private mtime = 0
  private pending: Buffer = Buffer.alloc(0)
  private anchor: Buffer = Buffer.alloc(0)
  private head: Buffer = Buffer.alloc(0)
  private skipping = false
  historyLimited = false
  constructor(readonly parser: ActivityParser) {}
  async poll(path: string): Promise<void> {
    const file = await open(path, 'r')
    try {
      const st = await file.stat()
      const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`
      const read = async (position: number, length: number): Promise<Buffer> => {
        const b = Buffer.alloc(length)
        const { bytesRead } = await file.read(b, 0, length, position)
        return b.subarray(0, bytesRead)
      }
      const head = await read(0, Math.min(128, st.size))
      let reset = !this.identity || identity !== this.identity || st.size < this.offset
      if (!reset && this.offset > 0) {
        const anchor = await read(this.offset - this.anchor.length, this.anchor.length)
        reset = !anchor.equals(this.anchor) || !head.subarray(0, this.head.length).equals(this.head) ||
          (st.size === this.offset && st.mtimeMs !== this.mtime)
      }
      if (reset) {
        this.parser.reset(); this.pending = Buffer.alloc(0)
        this.offset = Math.max(0, st.size - READ_BUDGET)
        this.skipping = this.offset > 0; this.historyLimited = this.skipping
      }
      this.identity = identity; this.mtime = st.mtimeMs; this.head = head
      const chunk = await read(this.offset, Math.min(READ_BUDGET, Math.max(0, st.size - this.offset)))
      this.offset += chunk.length
      let data: Buffer = Buffer.concat([this.pending, chunk])
      this.pending = Buffer.alloc(0)
      let start = 0
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        if (!this.skipping && end - start <= RECORD_LIMIT) this.parser.ingest(data.subarray(start, end).toString('utf8'))
        else { this.historyLimited = true; this.parser.throughput.gap() }
        this.skipping = false; start = end + 1
      }
      data = data.subarray(start)
      if (data.length > RECORD_LIMIT) { this.skipping = true; this.historyLimited = true; this.parser.throughput.gap() }
      else if (!this.skipping) this.pending = Buffer.from(data)
      this.anchor = await read(Math.max(0, this.offset - 128), Math.min(128, this.offset))
    } finally { await file.close() }
  }
}
