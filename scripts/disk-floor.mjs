/**
 * 311: builds refuse below 15 GB free (LANE-RULES "Disk retention", 26 Sep: builds need >= 15 GB — until now a rule only
 * people followed; nothing in the build checked it). A DMG build writes a packed app, an asar and the image (several GB)
 * and fails half-way on a full disk, leaving dist-pack half-written and the founder at 0 bytes free.
 *
 * Pure: `statfs` is injected. Override for a deliberate low-disk build: HW_BUILD_ALLOW_LOW_DISK=1.
 */
import { statfsSync } from 'node:fs'

export const BUILD_DISK_FLOOR_GB = 15

/** @returns {{ ok: boolean, freeGB: number | null, message: string }} */
export function checkDiskFloor({ path, minGB = BUILD_DISK_FLOOR_GB, statfs = statfsSync, env = process.env, what = 'build' } = {}) {
  let freeGB = null
  try {
    const s = statfs(path)
    freeGB = (Number(s.bavail) * Number(s.bsize)) / 1024 ** 3
  } catch (err) {
    // 528 (the agent's brief, FINDINGS P1): storage that cannot be read refuses, as a full one does. A checkout on an
    // unplugged or failing drive is not a place to pack a release. The override still builds, saying it did not check.
    const why = `could not read free space at ${path} (${err?.message ?? err})`
    if (env.HW_BUILD_ALLOW_LOW_DISK === '1') return { ok: true, freeGB: null, message: `disk floor: ${why}; not checked — continuing because HW_BUILD_ALLOW_LOW_DISK=1` }
    return { ok: false, freeGB: null, message: `Refusing to start the ${what}: ${why}. Check the drive is connected and readable. To build anyway: HW_BUILD_ALLOW_LOW_DISK=1.` }
  }
  const shown = Math.floor(freeGB * 10) / 10
  if (freeGB >= minGB) return { ok: true, freeGB, message: `disk floor: ${shown} GB free (>= ${minGB} GB)` }
  if (env.HW_BUILD_ALLOW_LOW_DISK === '1') return { ok: true, freeGB, message: `disk floor: ${shown} GB free, below ${minGB} GB — continuing because HW_BUILD_ALLOW_LOW_DISK=1` }
  return {
    ok: false, freeGB,
    message: `Refusing to start the ${what}: ${shown} GB free on the disk, and a ${what} needs at least ${minGB} GB ` +
      `(a DMG build that runs out of space fails half-way). Free space first: Workspace → Health → "free — the biggest lane copies" → Clean, ` +
      `or remove old copies in /private/tmp. To build anyway: HW_BUILD_ALLOW_LOW_DISK=1.`,
  }
}

/** For the build scripts: print and exit 1 when below the floor. */
export function enforceDiskFloor(opts) {
  const r = checkDiskFloor(opts)
  if (!r.ok) { console.error(`\n${r.message}\n`); process.exit(1) }
  console.log(r.message)
  return r
}
