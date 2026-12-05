/** One bounded queue across overlapping sweeps, deduplicated while a key runs. */
export class WorkLimit {
  private active = 0
  private turnStarted = performance.now()
  private yielding = false
  private queue: Array<() => void> = []
  private pending = new Map<string, Promise<unknown>>()
  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('positive work limit required')
  }

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.pending.get(key)
    if (previous) return previous as Promise<T>
    if (!this.active && !this.queue.length && !this.yielding) this.turnStarted = performance.now()
    const result = new Promise<T>((resolve, reject) => {
      this.queue.push(() => {
        this.active++
        void Promise.resolve().then(work).then(resolve, reject).finally(() => {
          this.active--
          this.pump()
        })
      })
    })
    this.pending.set(key, result)
    const clear = () => { if (this.pending.get(key) === result) this.pending.delete(key) }
    void result.then(clear, clear)
    this.pump()
    return result
  }

  private pump(): void {
    if (this.yielding) return
    if (this.queue.length && performance.now() - this.turnStarted >= 8) {
      this.yielding = true
      setImmediate(() => {
        this.turnStarted = performance.now()
        this.yielding = false
        this.pump()
      })
      return
    }
    while (this.active < this.limit && this.queue.length) this.queue.shift()!()
  }
}
