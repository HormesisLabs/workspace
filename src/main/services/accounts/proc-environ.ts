import { readFile } from 'fs/promises'
import { readClaudeProcessEnvs, type ClaudeProcessEnv, type EnvironReader, type WinClaudeEnvOptions } from './process-env'

/**
 * The host side of Linux claude-process discovery. process-env.ts opens no file itself (no-credential-access guard), so
 * the `/proc/<pid>/environ` reader lives here and the live callers (discover-host, account-truth-host) go through
 * `readLiveClaudeProcessEnvs`. The text is handed straight to parseEnvironBlock, which keeps two variables.
 */
export const readProcEnviron: EnvironReader = (pid) => readFile(`/proc/${pid}/environ`)

/** readClaudeProcessEnvs with the real readers: the `/proc` one on Linux (ignored elsewhere) and `win` on Windows. */
export function readLiveClaudeProcessEnvs(win: WinClaudeEnvOptions | null = null, platform: NodeJS.Platform = process.platform): Promise<ClaudeProcessEnv[]> {
  return readClaudeProcessEnvs(undefined, win, platform, platform === 'linux' ? readProcEnviron : null)
}
