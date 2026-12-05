import { existsSync, readFileSync, renameSync, rmSync } from 'fs'
import { dirname } from 'path'
import { assertPrimaryForGlobalWrite } from './instance'
import { exclusiveTemp, finalModeFor, writeTarget } from './settings-atomic-write'

const WRITE_TRIES = 3

function readOrEmpty(file: string): string {
  try { return readFileSync(file, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw err
  }
}

/**
 * 577: the one way Workspace writes `~/.codex/config.toml`. All of it is synchronous, so Workspace's own writers (the
 * installer, the remover, folder trust) cannot interleave: anything that waits, such as a backup, comes before this call.
 * Codex and editors take no lock on this file, so there is none to share: temp beside the real file, read again, rename
 * only if nobody wrote meanwhile, else start over from what they wrote. What is left is the gap between that read and the
 * rename. `afterRead` is the test's way in between the read and the write.
 */
export function rewriteCodexConfig<T>(file: string, edit: (raw: string) => { out: string | null; outcome: T }, afterRead?: () => void): T | 'busy' | 'unreadable' {
  assertPrimaryForGlobalWrite('Write Codex\'s config.toml', process.env, 'codex')
  if (!existsSync(file) && !existsSync(dirname(file))) return 'unreadable'
  const target = writeTarget(file) // G2b r4 (Reviewer r3 1): a link stays a link, its disk connected or not
  for (let tries = 0; tries < WRITE_TRIES; tries++) {
    const raw = readOrEmpty(target)
    const { out, outcome } = edit(raw)
    if (out === null) return outcome
    afterRead?.()
    const tmp = exclusiveTemp(target, out, finalModeFor(target, out)) // G2b r2: the PM's temp-file rule
    try {
      if (readOrEmpty(target) === raw) {
        renameSync(tmp, target)
        return outcome
      }
      rmSync(tmp, { force: true })
    } catch (err) {
      rmSync(tmp, { force: true })
      throw err
    }
  }
  return 'busy'
}
