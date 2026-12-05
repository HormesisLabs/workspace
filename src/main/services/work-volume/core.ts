import { join } from 'path'
import { FEATURES } from '../../../shared/feature-flags'
export const SSD_VOLUME = '/Volumes/HormesisSSD0'
export const SSD_ROOT = join(SSD_VOLUME, 'hormesis-worktrees')
/** B-8: SSD_ROOT is the founder's own drive. A public build has no such root, so nothing may list or probe it. */
export const founderWorkRoots = (): string[] => (FEATURES.founderTools ? [SSD_ROOT] : [])
export type WorkVolume = 'internal' | 'ssd'
export interface VolumeFacts { mounted: boolean; writable: boolean; freeBytes: number | null; safe: boolean }
export function chooseWorkRoot(choice: WorkVolume, internal: string, facts: VolumeFacts): { root: string; warning?: string } {
  if (choice === 'internal') return { root: internal }
  const reason = !facts.mounted ? 'drive not connected' : !facts.safe ? 'drive path is not safe'
    : !facts.writable ? 'drive is not writable'
    : facts.freeBytes === null || !Number.isFinite(facts.freeBytes) ? 'free space could not be checked'
    : facts.freeBytes < 10e9 ? 'less than 10 GB free' : null
  return reason ? { root: internal, warning: 'HormesisSSD0: ' + reason + '. New work uses internal storage; existing trees stay where they are.' } : { root: SSD_ROOT }
}
