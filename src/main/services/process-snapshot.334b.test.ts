import { describe, expect, it, vi } from 'vitest'
import { ProcessSnapshotReader, parseProcessSnapshot, type SnapshotRow } from './process-snapshot'

const rows: SnapshotRow[] = [{ pid: 20, ppid: 1, pgid: 20, tpgid: 20, comm: 'claude', command: 'claude', cpu: 0, rss: 100, elapsed: '01:00' }]

describe('shared process snapshot', () => {
  it('shares one in-flight read, caches the result, retries once, and fails closed', async () => {
    let now = 1000
    let finish!: (rows: SnapshotRow[]) => void
    const read = vi.fn(() => new Promise<SnapshotRow[]>(resolve => { finish = resolve }))
    const reader = new ProcessSnapshotReader(read, () => now)
    const first = reader.get(), second = reader.get()
    expect(read).toHaveBeenCalledTimes(1)
    finish(rows)
    expect(await first).toBe(await second)
    await reader.get()
    expect(read).toHaveBeenCalledTimes(1)
    now += 1000
    read.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(rows)
    expect((await reader.get()).rows).toBe(rows)
    expect(read).toHaveBeenCalledTimes(3)
    now += 1000
    read.mockRejectedValue(new Error('timeout'))
    await expect(reader.get()).rejects.toThrow('timeout')
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('only human Sleep may use a snapshot younger than 60 s after failure', async () => {
    let now = 1000
    const read = vi.fn(async () => rows)
    const reader = new ProcessSnapshotReader(read, () => now)
    const good = await reader.get()
    now += 59_999
    read.mockRejectedValue(new Error('unreadable'))
    expect(await reader.get({ humanSleep: true })).toBe(good)
    await expect(reader.get()).rejects.toThrow('unreadable')
    await expect(reader.get({ humanSleep: true, fresh: true })).rejects.toThrow('unreadable')
    now++
    await expect(reader.get({ humanSleep: true })).rejects.toThrow('unreadable')
  })

  it('a fresh boundary waits for an older read, then shares one newer read without overlap', async () => {
    let now = 1000, active = 0, peak = 0
    const finish: Array<() => void> = []
    const read = vi.fn(() => new Promise<SnapshotRow[]>(resolve => {
      peak = Math.max(peak, ++active)
      finish.push(() => { active--; resolve(rows) })
    }))
    const reader = new ProcessSnapshotReader(read, () => now)
    const ordinary = reader.get()
    now++
    const a = reader.get({ fresh: true }), b = reader.get({ fresh: true })
    expect(read).toHaveBeenCalledTimes(1)
    finish[0]()
    await ordinary
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(2)
    finish[1]()
    expect(await a).toBe(await b)
    expect(peak).toBe(1)
  })

  it('parses foreground/resource columns without splitting a spaced comm or command', () => {
    const line = (pid: number, comm: string) => `${pid} 1 ${pid} -1 2.4 1234 01:22 ${comm}`
    expect(parseProcessSnapshot([line(20, 'Google Chrome Helper'), line(21, 'claude')].join('\n'),
      '21 claude --resume x\n20 /Applications/Google Chrome.app/Helper')).toEqual([
      { pid: 20, ppid: 1, pgid: 20, tpgid: -1, cpu: 2.4, rss: 1234, elapsed: '01:22', comm: 'Google Chrome Helper', command: '/Applications/Google Chrome.app/Helper' },
      { pid: 21, ppid: 1, pgid: 21, tpgid: -1, cpu: 2.4, rss: 1234, elapsed: '01:22', comm: 'claude', command: 'claude --resume x' },
    ])
    expect(() => parseProcessSnapshot('', '')).toThrow()
    expect(() => parseProcessSnapshot('partial output', '')).toThrow()
    expect(parseProcessSnapshot(line(20, '/long/path/to/claude'), '')[0].comm).toBe('/long/path/to/claude')
  })
})
