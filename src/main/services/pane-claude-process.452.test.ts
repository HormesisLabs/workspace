import { describe, it, expect, vi, beforeEach } from 'vitest'

// 452 (21 Oct 17:09): the Mac's time zone changed while Workspace ran. Electron's main process keeps the zone it started
// in; a `ps` child uses the system's current one. `lstart` was printed in the new zone and parsed in the old one, so every
// live read was an hour off, and every identity proof (437 r8–r16) failed: no wake, no hook handover, for 15 h.
// Here the "system" zone differs from this process's zone by many hours: the `ps` child prints lstart in the system zone
// unless the reader names a zone itself (an explicit TZ in its env), the way the real `ps` does.
const node = Intl.DateTimeFormat().resolvedOptions().timeZone
const SYSTEM_ZONE = /Kiritimati/.test(node) ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati' // UTC−11 / UTC+14
const TRUE_START = Date.UTC(2026, 9, 20, 12, 28, 23) // Tue Oct 20 12:28:23 2026 UTC

function lstart(at: number, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', year: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date(at)).map((x) => [x.type, x.value]))
  return `${p.weekday} ${p.month} ${String(p.day).padStart(2, ' ')} ${p.hour}:${p.minute}:${p.second} ${p.year}`
}

const ps = vi.hoisted(() => ({ zoneSeen: [] as Array<string | undefined> }))
vi.mock('child_process', () => {
  const execFile = (_exe: unknown, args: string[], opts: { env?: Record<string, string | undefined> }, cb: (e: Error | null, out: string, err: string) => void) => {
    const explicit = opts.env?.TZ !== undefined && opts.env.TZ !== process.env.TZ ? opts.env.TZ : undefined
    ps.zoneSeen.push(explicit)
    const pid = Number(args[args.indexOf('-p') + 1])
    const rows: Record<number, string> = {
      54665: `54665 54657 ${lstart(TRUE_START, explicit ?? SYSTEM_ZONE)}     claude --resume cb730a1d`,
      54657: `54657 53954 ${lstart(TRUE_START - 1_000, explicit ?? SYSTEM_ZONE)}     /bin/zsh -f`,
    }
    cb(null, `${rows[pid] ?? ''}\n`, '')
  }
  return { execFile, default: { execFile } }
})
import { readProcessTable, parsePidRows, ownerChain, sameIdentity, paneClaudeVerdict } from './pane-claude-process'

describe('452: identity reads do not depend on the time zone', () => {
  beforeEach(() => { ps.zoneSeen.length = 0 })

  it('lstart is read as UTC, whatever zone this process is in', () => {
    const t = parsePidRows(`54665 54657 ${lstart(TRUE_START, 'UTC')}     claude --resume x\n`)
    expect(t.get(54665)?.startedAt).toBe(TRUE_START)
  })

  it('the live read names its own zone and gives the true start time after a zone change', async () => {
    const live = await readProcessTable({ pids: [54665, 54657] })
    expect(ps.zoneSeen.every((z) => z === 'UTC')).toBe(true)
    expect(live.get(54665)?.startedAt).toBe(TRUE_START)
    expect(live.get(54657)?.startedAt).toBe(TRUE_START - 1_000)
  })

  it('the 17:09 shape: the census and the live read agree, so the pane\'s own Claude is proved', async () => {
    // 578 r2: the shared census reads `lstart` under TZ=UTC too: the true start.
    const census = new Map([
      [54665, { pid: 54665, ppid: 54657, args: 'claude --resume cb730a1d', startedAt: TRUE_START }],
      [54657, { pid: 54657, ppid: 53954, args: '/bin/zsh -f', startedAt: TRUE_START - 1_000 }],
    ])
    const nominated = ownerChain(census, 54657, 54665)
    const live = await readProcessTable({ pids: nominated.map((c) => c.pid) })
    expect(sameIdentity(nominated, live)).toBe(true)
    expect(paneClaudeVerdict(live, 54657, 54665)).toBe('own')
    // A proven owner's re-read stays equal too.
    const chain = ownerChain(live, 54657, 54665)
    expect(sameIdentity(chain, await readProcessTable({ pids: chain.map((c) => c.pid) }))).toBe(true)
  })
})
