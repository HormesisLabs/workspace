/**
 * P-V1: main's half of `workspace.layout.frame`. The camera and the map's contents live in the renderer, so main
 * forwards a validated request to every window and waits for the map to answer. The first answer wins; a window with
 * no Home map mounted does not listen, so "nobody answered" means the map is not showing: 409, not a silent ok.
 *
 * This is a request/ACK, not fire-and-forget (compare `/api/overlay`): the recorder that drives the camera has to know
 * the subject exists and how long the move takes, or every beat after a typo is a still frame of the wrong place.
 */
import { BrowserWindow, type IpcMain } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import { parseFrameRequest, type FrameRequest, type FrameResult } from '../../shared/map-frame'

export const FRAME_ACK_MS = 1500
const NOT_SHOWING: FrameResult = { ok: false, status: 409, error: 'the Home map is not showing; open Home first (workspace.layout.activateTab)' }

export interface FrameBroker {
  request(request: FrameRequest): Promise<FrameResult>
  /** The map's answer for `requestId`. Unknown or already-answered ids are ignored (a second window, a late reply). */
  resolve(requestId: string, result: FrameResult): void
  pending(): number
}

export function createFrameBroker(opts: { send: (payload: { requestId: string; request: FrameRequest }) => number; timeoutMs?: number; id?: () => string }): FrameBroker {
  const waiting = new Map<string, (r: FrameResult) => void>()
  let n = 0
  const nextId = opts.id ?? (() => `frame-${Date.now().toString(36)}-${(++n).toString(36)}`)
  return {
    request(request) {
      const requestId = nextId()
      return new Promise<FrameResult>((done) => {
        const timer = setTimeout(() => { waiting.delete(requestId); done(NOT_SHOWING) }, opts.timeoutMs ?? FRAME_ACK_MS)
        waiting.set(requestId, (r) => { clearTimeout(timer); waiting.delete(requestId); done(r) })
        // No window at all: answer now rather than wait out the timeout.
        if (opts.send({ requestId, request }) === 0) waiting.get(requestId)?.(NOT_SHOWING)
      })
    },
    resolve(requestId, result) { waiting.get(requestId)?.(result) },
    pending: () => waiting.size,
  }
}

let broker: FrameBroker | undefined
export function mapFrameBroker(): FrameBroker {
  if (!broker) {
    broker = createFrameBroker({
      send: (payload) => {
        const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
        for (const win of wins) win.webContents.send(IPC.MAP_FRAME, payload)
        return wins.length
      },
    })
  }
  return broker
}

/** The renderer's ack channel, and the preload's direct entry (`window.workspace.layout.frame`). */
export function registerMapFrameHandlers(ipc: IpcMain, get: () => FrameBroker = mapFrameBroker): void {
  ipc.on(IPC.MAP_FRAME_RESULT, (_e, payload: { requestId?: unknown; result?: FrameResult }) => {
    if (typeof payload?.requestId === 'string' && payload.result) get().resolve(payload.requestId, payload.result)
  })
  ipc.handle(IPC.MAP_FRAME_REQUEST, async (_e, body: unknown): Promise<FrameResult | { ok: false; status: 400; error: string }> => {
    const parsed = parseFrameRequest(body)
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
    return get().request(parsed.request)
  })
}
