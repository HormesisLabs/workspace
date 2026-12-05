import { existsSync, lstatSync, realpathSync, statSync } from 'fs'
import { externalVolumeOf } from '../../../shared/work-volume'
import { isSsdWorkPath, safeWorkPath } from './disk'

export class WorkDriveChanged extends Error {
  constructor() { super('Work drive disconnected or its mount, device or path changed during creation') }
}
export interface DriveIdentity { volume: string; dev: number; ino: number }
export interface DirectoryIdentity { dev: number; ino: number }
/** Snapshot the mount, not a directory made after the last mount check. */
export function captureWorkDrive(root: string): DriveIdentity | null {
  if (!isSsdWorkPath(root)) return null
  try {
    if (!safeWorkPath(root)) throw new WorkDriveChanged()
    const volume = externalVolumeOf(root) ?? root
    const st = statSync(volume)
    return { volume, dev: st.dev, ino: st.ino }
  } catch { throw new WorkDriveChanged() }
}
export function assertWorkDrive(drive: DriveIdentity | null, path: string, made?: DirectoryIdentity): void {
  if (!drive) return
  try {
    const mount = statSync(drive.volume)
    if (!safeWorkPath(path) || mount.dev !== drive.dev || mount.ino !== drive.ino) throw new WorkDriveChanged()
    if (existsSync(path)) {
      const st = lstatSync(path)
      if (!st.isDirectory() || st.dev !== drive.dev || realpathSync(path) !== path ||
        (made && (st.dev !== made.dev || st.ino !== made.ino))) throw new WorkDriveChanged()
    } else if (made) throw new WorkDriveChanged()
  } catch { throw new WorkDriveChanged() }
}

/** Missing/replaced directories after mkdir/add are a failed drive transaction too. */
export function createdWorkDirectory(drive: DriveIdentity | null, path: string): DirectoryIdentity {
  try {
    const made = lstatSync(path)
    assertWorkDrive(drive, path, made)
    return { dev: made.dev, ino: made.ino }
  } catch (error) { if (drive) throw new WorkDriveChanged(); throw error }
}
