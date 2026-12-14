import { statSync } from 'fs'
import { dirname } from 'path'

/** The arguments of a clone copy of a tree, unconditionally. macOS keeps APFS `cp -c`; GNU cp has no `-c`, so Linux
 * asks for `--reflink=auto`: a reflink on btrfs and XFS, a plain copy anywhere else. */
export function cloneArgs(from: string, to: string, platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'linux' ? ['--reflink=auto', '-R', from, to] : ['-c', '-R', from, to]
}

/** APFS cloning is only available within one device. Cross-device copies never move the source.
 * Linux needs no device check: `--reflink=auto` falls back to a plain copy by itself. */
export function copyArgs(
  from: string,
  to: string,
  device: (p: string) => number = (p) => statSync(p).dev,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === 'linux') return cloneArgs(from, to, platform)
  return device(from) === device(dirname(to)) ? cloneArgs(from, to, platform) : ['-R', from, to]
}
