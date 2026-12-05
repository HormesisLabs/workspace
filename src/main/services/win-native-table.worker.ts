// The Windows process table's native reader (perf plan B1): a worker_thread of main, built as its own electron-vite entry
// (dist/main/win-native-table-worker.js). Main posts { id }; the worker answers { id, rows, cmdlineMisses } or
// { id, error, fatal }. `fatal` means koffi itself did not load (no binary for this arch, a broken package): main stops
// asking for this app run. koffi is required here, lazily, so a load failure is an answer and not a dead worker.
import { createRequire } from 'node:module'
import { parentPort } from 'worker_threads'
import { bindKoffi, createNtSnapshotter } from './win-native-table-ntqsi'

export interface NativeTableRequest { id: number }
export type NativeTableReply =
  | { id: number; rows: import('./win-process-table').WinProcess[]; cmdlineMisses: number }
  | { id: number; error: string; fatal: boolean }

let snapshotter: ReturnType<typeof createNtSnapshotter> | null = null
let loadError: string | null = null

function load(): ReturnType<typeof createNtSnapshotter> | null {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    loadError = 'native table requires x64 Windows'
    return null
  }
  if (snapshotter || loadError) return snapshotter
  try {
    snapshotter = createNtSnapshotter(bindKoffi(createRequire(import.meta.url)('koffi')))
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err)
  }
  return snapshotter
}

parentPort?.on('message', ({ id }: NativeTableRequest) => {
  const s = load()
  let reply: NativeTableReply
  if (!s) reply = { id, error: `koffi did not load: ${loadError}`, fatal: true }
  else {
    try {
      reply = { id, ...s.snapshot() }
    } catch (err) {
      reply = { id, error: err instanceof Error ? err.message : String(err), fatal: false }
    }
  }
  parentPort?.postMessage(reply)
})
