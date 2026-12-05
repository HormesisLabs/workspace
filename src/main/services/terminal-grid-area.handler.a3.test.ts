/** A3 r2 (358, Codex review #3): main's `terminal:grid-area` receiver keeps a report only while the fleet is switched on.
 *  The real receiver statement is sliced out of src/main/ipc/handlers.ts (as terminal-report-interaction.335 does) and
 *  run against the real measurement store, with the flag off and on. */
import { afterEach, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { __resetGridArea, lastGridArea, noteGridArea } from './terminal-grid-area'

const AREA = { widthPx: 900, heightPx: 700, cellWidthPx: 7.8, cellHeightPx: 18 }
afterEach(() => __resetGridArea())

function receiver(fleet: boolean): (e: unknown, area: unknown) => void {
  const source = readFileSync('src/main/ipc/handlers.ts', 'utf8')
  const begin = source.indexOf('  ipcMain.on(IPC.TERMINAL_GRID_AREA')
  expect(begin, 'the receiver is in handlers.ts').toBeGreaterThan(0)
  const end = source.indexOf('\n', begin)
  const code = transformSync(source.slice(begin, end), { loader: 'ts', target: 'es2022' }).code
  let handler: ((e: unknown, area: unknown) => void) | undefined
  new Function('ipcMain', 'IPC', 'FEATURES', 'noteGridArea', code)(
    { on: (_channel: string, fn: typeof handler) => { handler = fn } }, { TERMINAL_GRID_AREA: 'terminal:grid-area' }, { fleet }, noteGridArea)
  expect(handler).toBeTypeOf('function')
  return handler!
}

it('fleet off: a valid report changes nothing', () => {
  receiver(false)({}, AREA)
  expect(lastGridArea()).toBeNull()
})

it('fleet on: the same report is kept (control)', () => {
  receiver(true)({}, AREA)
  expect(lastGridArea()).toEqual(AREA)
})
