import { statSync } from 'fs'
import { dirname } from 'path'
/** APFS cloning is only available within one device. Cross-device copies never move the source. */
export function copyArgs(from: string, to: string, device: (p: string) => number = (p) => statSync(p).dev): string[] {
  return device(from) === device(dirname(to)) ? ['-c', '-R', from, to] : ['-R', from, to]
}
