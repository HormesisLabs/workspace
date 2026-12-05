import { statfs } from 'fs/promises'
import { execFile, type ChildProcess } from 'child_process'
import { DiskKeeper, COPY_IDLE_MS, KEEPER_FLOOR, KEEPER_TICK_MS, eligibleKeeperCopy } from './disk-keeper'
import { scratchGc } from './scratch-gc/host'
import { getLogger } from './logger'
import { getScratchGcPrefsSync } from './settings'
import { FEATURES } from '../../shared/feature-flags'

const logger = getLogger('disk-keeper')
let thinning: ChildProcess | undefined
const free = async (): Promise<number> => {
  const s = await statfs('/private/tmp')
  return Number(s.bavail) * Number(s.bsize)
}
const keeper = new DiskKeeper({
  now: Date.now,
  free,
  thin: (bytes) => new Promise<void>((resolve, reject) => {
    if (!timer) { resolve(); return }
    // No shell, sudo or inherited arguments; bounded even when tmutil stalls.
    thinning = execFile('/usr/bin/tmutil', ['thinlocalsnapshots', '/', String(bytes), '4'], { timeout: 120_000, maxBuffer: 64 * 1024 }, (error) => {
      thinning = undefined
      error ? reject(error) : resolve()
    })
  }),
  // G1 A1: public builds thin only after the human turned on automatic cleanup (off on a fresh install).
  thinAllowed: () => FEATURES.founderTools || getScratchGcPrefsSync().auto,
  cleanup: async () => {
    if (!timer) return
    // 611 is not in this base. Never call the human-only worker-tree cleanup as an automatic substitute.
    const svc = scratchGc()
    const report = await svc.scan()
    if (!report.autoEnabled || report.errors.length) return
    const paths = report.candidates.filter(c => eligibleKeeperCopy(c, Date.now())).map(c => c.path)
    for (const path of paths) {
      if (!timer) return
      const before = await free()
      if (!timer || before >= KEEPER_FLOOR) return
      let after: number | null = null
      try {
        // No confirm: every existing policy, rescue, owner, open-file and removal reservation still applies.
        await svc.apply({ paths: [path], reason: 'disk-keeper', trigger: 'disk-keeper', minimumIdleMs: COPY_IDLE_MS })
      } finally {
        after = await free().catch(() => null)
        logger.info(JSON.stringify({ action: 'copy', path, before, after, freed: after === null ? null : Math.max(0, after - before) }))
      }
    }
  },
  log: (entry) => logger.info(JSON.stringify(entry)),
})
let timer: ReturnType<typeof setInterval> | null = null
export const diskKeeperSnapshot = () => keeper.snapshot()
export function startDiskKeeper(): void {
  if (timer || process.platform !== 'darwin') return
  const tick = () => { void keeper.tick().catch(error => logger.warn(`Disk check failed: ${error}`)) }
  timer = setInterval(tick, KEEPER_TICK_MS)
  timer.unref?.()
  tick()
}
export function stopDiskKeeper(): void {
  if (timer) clearInterval(timer)
  timer = null
  thinning?.kill()
  thinning = undefined
}
