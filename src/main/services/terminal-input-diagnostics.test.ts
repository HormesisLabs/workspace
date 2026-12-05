import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { mainInputDiagnostics, observeTerminalWrite } from './terminal-input-diagnostics'
// 335 r6: the handler slice also calls pty-manager's `isTerminalReport` (terminal replies stamp no interaction).
import { isTerminalReport } from './pty-manager'
const sessionId = '00000000-0000-4000-8000-000000000001'
afterEach(() => mainInputDiagnostics.drain('main'))

it('the actual IPC handler distinguishes receipt, success, missing session and throwing write, without retrying or leaking bytes', () => {
  const source = readFileSync('src/main/ipc/handlers.ts', 'utf8')
  const start = source.indexOf('  const lastTypedBySession =')
  const end = source.indexOf('\n  ipcMain.', source.indexOf('ipcMain.on(IPC.TERMINAL_WRITE', start) + 1)
  const code = transformSync(source.slice(start, end), { loader: 'ts', target: 'es2022' }).code
  let handler!: (event: unknown, payload: { id: string; data: string }) => void
  const ipcMain = { on: vi.fn((_channel, fn) => { handler = fn }) }
  const manager = { getSession: vi.fn<() => { spawnedAt: number } | undefined>(() => ({ spawnedAt: 42 })), write: vi.fn(), humanKeys: vi.fn(), create: vi.fn() }
  const interaction = vi.fn()
  const nativeFocus = vi.fn(() => true)
  new Function('ipcMain', 'IPC', 'ptyManager', 'observeTerminalWrite', 'BrowserWindow', 'tabStore', 'isTerminalReport', 'takeHumanKeyInput', code)(ipcMain, { TERMINAL_WRITE: 'terminal:write' }, manager, observeTerminalWrite, { fromWebContents: () => ({ isFocused: nativeFocus }) }, { markInteractionBySession: interaction }, isTerminalReport, () => manager.humanKeys)
  const event = { sender: { isFocused: () => true } }
  const secret = 'secret prompt credential'
  handler(event, { id: sessionId, data: secret })
  manager.humanKeys.mockImplementation(() => { throw Object.assign(new Error(secret), { code: 'EIO' }) })
  expect(() => handler(event, { id: sessionId, data: secret })).not.toThrow()
  manager.getSession.mockReturnValue(undefined)
  handler(event, { id: sessionId, data: secret })
  expect(manager.humanKeys, '672b r8: the human\'s keys come in through humanKeys').toHaveBeenCalledTimes(2)
  expect(manager.humanKeys).toHaveBeenNthCalledWith(1, sessionId, secret)
  expect(manager.create).not.toHaveBeenCalled()
  const lines = mainInputDiagnostics.drain('main')
  const records = lines.map(line => JSON.parse(line.slice(line.indexOf('{'))))
  expect(records.find(row => row.g === 42 && row.c)?.c).toEqual({ received: 2, ok: 1, error: 1 })
  expect(records.find(row => row.g === 0 && row.c)?.c).toEqual({ received: 1, missing: 1 })
  expect(lines.join('\n')).not.toContain(secret)
  expect(lines.join('\n')).toContain('"err":"EIO"')
})
