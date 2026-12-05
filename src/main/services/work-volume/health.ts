import { statfs } from 'fs/promises'
import { app } from 'electron'
import { getWorkVolumeProjectsSync } from '../settings'
import { ssdFacts } from './disk'
import { chooseWorkRoot, SSD_VOLUME } from './core'
export interface VolumeHealth { path: string; freeBytes: number | null; issue: string | null }
/** Keep checking the SSD after opting back to internal: existing trees stay on their original drive. */
export async function workVolumeHealth(): Promise<VolumeHealth[]> {
  const path = app.getPath('userData')
  const result: VolumeHealth[] = []
  try {
    const fs = await statfs(path)
    result.push({ path, freeBytes: Number(fs.bavail) * Number(fs.bsize), issue: null })
  } catch { result.push({ path, freeBytes: null, issue: 'Free space unavailable' }) }
  if (getWorkVolumeProjectsSync().length) {
    const facts = await ssdFacts()
    result.push({ path: SSD_VOLUME, freeBytes: facts.freeBytes, issue: chooseWorkRoot('ssd', path, facts).warning ?? null })
  }
  return result
}
