/**
 * QA-19: the scratch-gc worker's entry point — its own process, its own event loop. The main process forks it with
 * `utilityProcess.fork` (built as `dist/main/scratch-gc-worker.js`, a second electron-vite main entry); tests fork it with
 * Node's `child_process.fork`. It serves `OPS` (ops.ts): the listing, du, lsof, proofs, gates and removal — the work that
 * froze the main thread for up to seconds when it ran there.
 */
import { killChildren } from './children'
import { OPS } from './ops'
import { serve, type Endpoint } from './worker-protocol'

type ParentPort = { on(ev: 'message', cb: (e: { data: unknown }) => void): void; postMessage(msg: unknown): void }
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort

const endpoint: Pick<Endpoint, 'post' | 'onMessage'> = parentPort
  // Electron utilityProcess
  ? { post: (m) => parentPort.postMessage(m), onMessage: (cb) => parentPort.on('message', (e) => cb(e.data)) }
  // Node child_process.fork (tests)
  : { post: (m) => { process.send?.(m) }, onMessage: (cb) => { process.on('message', cb) } }

/** 373: the worker never leaves a command behind (a `du` over the scratch root outlived quit by 10 s and more). The
 *  client's stop message at quit ends them first; SIGTERM (what utilityProcess.kill sends) ends them and then lets the
 *  signal kill the worker as before. Never process.exit() here: in Electron's utility process that left the quitting app
 *  hanging for 10–50 s in 7 of 10 rig quits (lane 373 bisect). `disconnect` is the Node-fork parent going away (tests). */
process.on('SIGTERM', () => {
  killChildren()
  process.removeAllListeners('SIGTERM')
  process.kill(process.pid, 'SIGTERM')
})
if (!parentPort) process.on('disconnect', () => { killChildren(); process.exit(0) })

serve(endpoint, OPS as unknown as Record<string, (...args: never[]) => unknown>, { onStop: () => { killChildren() } })
