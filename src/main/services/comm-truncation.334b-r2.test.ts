import { hermeticEnv } from "../../shared/hermetic-env"
import { execFileSync } from 'child_process'
import { expect, it } from 'vitest'
import { readRuntimeProcesses } from './agent-runtime-capability'

// Verifier 334b, measured on the real host process table: release269 read `ps -axo pid,ppid,comm` (comm LAST, so
// macOS prints it untruncated); the shared snapshot puts comm before command, where macOS cuts it to 16 bytes.
// loadedExecutionHost matches /(?:^|\/)codex-code-mode-host$/ against that comm.
it.skipIf(process.platform === 'win32')('runtime processes keep each full comm as ps prints it when comm is the last column', async () => {
  const reference = () => {
    const full = new Map<number, string>()
    for (const line of execFileSync('ps', ['-axo', 'pid=,comm='], { env: hermeticEnv(process.env), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line)
      if (m) full.set(Number(m[1]), m[2].trim())
    }
    return full
  }
  const full = reference()
  const rows = await readRuntimeProcesses()
  const after = reference()
  // Live processes can exec or become zombies between reads: compare only
  // names that stayed identical on both sides of the shared snapshot.
  const long = rows.filter(p => (full.get(p.pid) ?? '').length > 16 && full.get(p.pid) === after.get(p.pid))
  // A cut name is what macOS prints for a non-last comm column: a prefix of the full name, at most 16 bytes. Any other
  // difference is a live process retitling itself between reads (release331 build, 7 Nov: local postgres backends flip
  // "idle" ↔ "idle in transaction" ↔ "TRUNCATE TABLE" faster than three ps reads; red on de232493 as well).
  const isCut = (shown: string, name: string) => shown !== name && Buffer.byteLength(shown) <= 16 && name.startsWith(shown)
  const cut = long.filter(p => isCut(p.command, full.get(p.pid)!))
  console.info('[v334b] processes with comm > 16 bytes', long.length, 'truncated', cut.length, cut.slice(0, 3).map(p => [p.command, full.get(p.pid)]))
  expect(long.length).toBeGreaterThan(0)
  expect(cut.length, JSON.stringify(cut.slice(0, 3).map(p => [p.command, full.get(p.pid)]))).toBe(0)
})
