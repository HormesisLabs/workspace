import { fork, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { PoolOptions, PoolRunnerInitializer, PoolWorker, WorkerRequest } from 'vitest/node'

// Explicit opt-in: ordinary tests (including guards) retain Vitest's Node pool.
export const sqliteTests = [
  'src/main/services/founder-broadcast-store.531.test.ts',
  'src/main/services/agent-interactions*.test.ts',
  'src/main/services/delegation-close-host.test.ts',
  'src/main/services/delegation-close-host.414.test.ts',
  'src/main/services/finished-turn.429.test.ts',
  'src/main/services/secrets/wiring.test.ts',
  'src/main/services/interaction-{auto-reply,lifecycle,notices}.499.test.ts',
  'src/main/services/agent-auto-reply-state.500.test.ts',
  'src/main/services/agent-auto-reply.500.test.ts',
  'src/main/services/draft-inbox-auto-reply.500.test.ts',
  'src/main/services/agent-auto-reply-host.500.test.ts',
  // release348 release gate: 711's handoff test opens better-sqlite3 directly, which in a release tree is built for Electron.
  'src/main/services/stalled-reclaim-handoff.711.test.ts',
  'src/main/services/database.drizzle-real.663.test.ts',
]

export function sqliteRuntime(require: (name: string) => any = createRequire(import.meta.url), exists = existsSync): { executable?: string; skipReason?: string } {
  try {
    const Database = require('better-sqlite3')
    new Database(':memory:').close()
    return { executable: process.execPath }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_DLOPEN_FAILED') throw error
    try {
      const executable = require('electron') as string
      if (exists(executable)) return { executable }
    } catch { /* The reason below is visible even when only Node tests are selected. */ }
    return { skipReason: 'SQLite tests cannot run: better-sqlite3 requires the Electron ABI, but the Electron binary is missing. Run npm install to restore Electron, then rerun these tests.' }
  }
}

class SqliteWorker implements PoolWorker {
  readonly name = 'forks'
  readonly cacheFs = true
  private child!: ChildProcess
  constructor(private options: PoolOptions, private executable: string) {}
  on(event: string, callback: (arg: any) => void): void { this.child.on(event, callback) }
  off(event: string, callback: (arg: any) => void): void { this.child.off(event, callback) }
  send(message: WorkerRequest): void { this.child.send(message) }
  deserialize(data: unknown): unknown { return data }
  async start(): Promise<void> {
    this.child = fork(resolve(this.options.distPath, 'workers/forks.js'), [], {
      execPath: this.executable, execArgv: this.options.execArgv,
      env: { ...this.options.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'pipe', serialization: 'advanced',
    })
    this.child.stdout?.pipe(this.options.project.vitest.logger.outputStream)
    this.child.stderr?.pipe(this.options.project.vitest.logger.errorStream)
  }
  async stop(): Promise<void> {
    if (this.child.exitCode === null && this.child.signalCode === null) {
      const exited = new Promise<void>(resolve => this.child.once('exit', () => resolve()))
      const timer = setTimeout(() => this.child.kill('SIGKILL'), 500)
      this.child.kill()
      await exited
      clearTimeout(timer)
    }
    this.child.stdout?.unpipe()
    this.child.stderr?.unpipe()
  }
}

export function sqlitePool(executable?: string, unavailableReason?: string): PoolRunnerInitializer {
  // Keep native files in discovery even without a runtime: selecting them must fail,
  // while an explicit Node-only selection can still run in its ordinary pool.
  return { name: 'sqlite', createPoolWorker: options => {
    if (!executable) throw new Error(unavailableReason ?? 'No compatible SQLite test runtime')
    return new SqliteWorker(options, executable)
  } }
}
