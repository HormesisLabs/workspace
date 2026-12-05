import { describe, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ handlers: new Map<string, Function>(), frame: {}, sender: {} as any, db: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (c: string, fn: Function) => h.handlers.set(c, fn) }, BrowserWindow: { fromWebContents: (s: any) => s === h.sender ? { webContents: h.sender } : null } }))
vi.mock('./database', () => ({ getSqlite: h.db }))
vi.mock('./tab-store', () => ({ tabStore: {} }))
vi.mock('./pty-manager', () => ({ ptyManager: {} }))
vi.mock('./lead-ownership', () => ({ isLeadPane: () => true }))
vi.mock('./secrets/redactor', () => ({ redactSecrets: (s: string) => s }))
import { founderFrame, registerFounderBroadcastIpc } from './founder-broadcast-host'
import { FOUNDER_BROADCAST_IPC } from '../../shared/founder-broadcast'

describe('531 founder IPC boundary', () => {
  it('rejects every mutation from a subframe, foreign window, or missing identity before opening the outbox', () => {
    h.sender.mainFrame = h.frame; registerFounderBroadcastIpc()
    for (const event of [{}, { sender: h.sender }, { sender: h.sender, senderFrame: {} }, { sender: { mainFrame: h.frame }, senderFrame: h.frame }]) {
      for (const c of Object.values(FOUNDER_BROADCAST_IPC)) expect(h.handlers.get(c)!(event, { founder: true, source: 'The user' })).toMatchObject({ ok: false })
    }
    expect(h.db).not.toHaveBeenCalled()
    expect(founderFrame({ sender: h.sender, senderFrame: h.frame } as any)).toBe(true)
    h.db.mockImplementationOnce(() => { throw new Error('Storage interrupted') })
    expect(h.handlers.get(FOUNDER_BROADCAST_IPC.send)!({ sender: h.sender, senderFrame: h.frame }, {}))
      .toMatchObject({ ok: false, retrySame: true })
  })
})
