import { describe, expect, it } from 'vitest'
import { RELEASE_STALE_SAMPLES, acquire, createState, isIdleShell, reconcile, spawnKind, type HeavySlotsState, type SampledProcess } from './heavy-slots'
import { attachOwners } from './host-governor'

/**
 * 451 r3 (review FAIL r2, the agent (2)): a spawn's release ticket must hold while its command runs, and r2 read
 * "a command runs" as "the pane has a process below its shell". A command started with `exec` REPLACES the shell at
 * its registered PID: no parent in the pane, no child, and the barrier dropped after four samples while the build ran.
 * Now the pane's root process counts as running when it is not an idle shell (exec, or `sh -c`), and a process below
 * it counts when it is in the terminal's foreground group (`pgid === tpgid`; with no job information, any child, as
 * before). The second half also keeps an idle prompt's background helper (powerlevel10k's gitstatusd, a child of
 * every login zsh in the 21 Oct sample) from holding a finished release's barrier forever.
 */
const GB = 1024 ** 3
const host = { availableMem: 20 * GB, freeDisk: 100 * GB, swapUsed: 0, swapTotal: 0 }
const owner = { paneId: 'p', tabId: 't', title: 'release' }
const sample = (s: HeavySlotsState, procs: SampledProcess[], now: number) => reconcile(s, { procs, host, now })

function behindRelease(command: string): HeavySlotsState {
  let s = sample(createState({ budget: 3 }), [], 0).state
  s = acquire(s, { kind: spawnKind(command, true)!, owner: { role: 'pm', paneId: 'p' }, endsWithPane: true }, 1).state
  expect(s.granted.map((t) => t.kind)).toEqual(['release'])
  return acquire(s, { kind: 'vitest', owner: { role: 'waiting' } }, 2).state
}
const state = (s: HeavySlotsState) => ({ grants: s.granted.map((t) => t.kind), queued: s.queue.map((t) => t.kind) })

describe('451 r3 · a command that exec-replaced the pane shell keeps the release barrier', () => {
  it('the reviewer\'s probe: PID 10 is the registered shell, now tsc; vitest stays queued while it runs, starts when it ends', () => {
    const command = 'exec node node_modules/typescript/bin/tsc --watch'
    const tsc = attachOwners([{ pid: 10, ppid: 999, cls: 'tsc' as const, command: command.slice(5), rss: GB }], new Map([[10, owner]]))
    let s = behindRelease(command)
    for (let i = 0; i < 10; i++) s = sample(s, tsc, (i + 1) * 30_000).state
    expect(state(s)).toEqual({ grants: ['release'], queued: ['vitest'] })
    // The command ends: the pane's PTY goes with it (exec left no shell to come back to).
    for (let i = 0; i < RELEASE_STALE_SAMPLES; i++) s = sample(s, [], (20 + i) * 30_000).state
    expect(state(s)).toEqual({ grants: ['vitest'], queued: [] })
  })

  it('a shell running `-c` is a command, not a prompt', () => {
    let s = behindRelease('npm run dist:founder')
    const sh: SampledProcess[] = [{ pid: 10, ppid: 999, cls: 'other', command: '/bin/sh -c npm run dist:founder', owner }]
    for (let i = 0; i < 6; i++) s = sample(s, sh, (i + 1) * 30_000).state
    expect(state(s)).toEqual({ grants: ['release'], queued: ['vitest'] })
  })
})

describe('451 r3 · an idle prompt is idle, whatever it keeps in the background', () => {
  // A login zsh at its prompt: it owns the terminal (tpgid = its pgid); gitstatusd runs in a background group.
  const zsh: SampledProcess = { pid: 10, ppid: 999, cls: 'other', command: '-zsh', owner, pgid: 10, tpgid: 10 }
  const gitstatusd: SampledProcess = { pid: 11, ppid: 10, cls: 'other', command: 'gitstatusd-darwin-arm64 -G v1.5.4 -s', owner, pgid: 11, tpgid: 10 }

  it('an idle shell with gitstatusd in the background: the finished build\'s barrier ends and the queue starts', () => {
    let s = behindRelease('npm run dist:founder')
    for (let i = 0; i < RELEASE_STALE_SAMPLES; i++) s = sample(s, [zsh, gitstatusd], (i + 1) * 30_000).state
    expect(state(s)).toEqual({ grants: ['vitest'], queued: [] })
  })

  it('a foreground job (the terminal handed to its group) holds it, however deep its tree', () => {
    const npm: SampledProcess = { pid: 20, ppid: 10, cls: 'node', command: 'npm run dist:founder', owner, pgid: 20, tpgid: 20 }
    const builder: SampledProcess = { pid: 21, ppid: 20, cls: 'node', command: 'node electron-builder', owner, pgid: 20, tpgid: 20 }
    let s = behindRelease('npm run dist:founder')
    for (let i = 0; i < 8; i++) s = sample(s, [{ ...zsh, tpgid: 20 }, { ...gitstatusd, tpgid: 20 }, npm, builder], (i + 1) * 30_000).state
    expect(state(s)).toEqual({ grants: ['release'], queued: ['vitest'] })
  })

  it('without job control (pgid shared with the shell) a child in the shell\'s foreground group still counts', () => {
    const child: SampledProcess = { pid: 20, ppid: 10, cls: 'node', command: 'npm run dist:founder', owner, pgid: 10, tpgid: 10 }
    let s = behindRelease('npm run dist:founder')
    for (let i = 0; i < 6; i++) s = sample(s, [zsh, child], (i + 1) * 30_000).state
    expect(state(s)).toEqual({ grants: ['release'], queued: ['vitest'] })
  })

  it('what counts as an idle shell', () => {
    for (const c of ['-zsh', 'zsh -l', '/bin/zsh -f -i', 'bash --login', '/bin/sh', 'fish', 'login -fpl user']) expect(isIdleShell(c), c).toBe(true)
    for (const c of ['zsh -c source true', '/bin/sh -c npm test', 'node tsc --watch', 'npm run dist:founder', '/Applications/X.app/Contents/MacOS/X']) expect(isIdleShell(c), c).toBe(false)
    // 642: a shell running a script is a run (14 Nov: heavy.bind refused BirdBite's `bash` e2e root as an idle shell).
    for (const c of ['bash e2e_run.sh', 'zsh apply_w2_894.sh --from 2', '/bin/zsh -lc true', 'bash -ic make']) expect(isIdleShell(c), c).toBe(false)
  })
})
