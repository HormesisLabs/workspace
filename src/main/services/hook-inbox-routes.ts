import type { Express, RequestHandler } from 'express'
import type { HookCaller, PollInfo, WakeReply } from './hook-wake'

/**
 * 277: the two hook calls behind agent messages that are never typed (hook-toast.js):
 *   POST /api/agent-inbox/poll   `poll` (Stop / SessionStart / idle_prompt, async + asyncRewake): long-poll →
 *                                { release: true, context } (the script prints it to stderr and exits 2: Claude wakes)
 *                                | { release: false, again?: true }
 *   POST /api/agent-turn-start   `prompt` (UserPromptSubmit): a turn starts → { ok, systemMessage? } (the script prints
 *                                only that one-line notice, never context). It carries the prompt text (at most 32,000
 *                                characters), kept in memory only when it is the human's (human-prompts.ts).
 * Both are keyed by the pane id the hook's process carries (HORMESIS_PANE_ID), and say who ran the hook (Claude's
 * session id and CLAUDE_PID): a hook from another Claude session never counts for the pane (r2 F1, see HookWake.own).
 */
export interface HookInboxHost {
  poll(paneId: string, info: PollInfo, reply: (r: WakeReply) => void): () => void
  /** `prompt`: the turn's prompt text as the hook reported it (verified founder relay: pty-manager records it only when
   *  its own key evidence says the human submitted it). */
  turnStart(paneId: string, caller: HookCaller, prompt?: string): { systemMessage?: string } | null
}

const str = (v: unknown, max = 4096): string | undefined => (typeof v === 'string' && v && v.length <= max ? v : undefined)
const pid = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 1 ? v : undefined)
/** Who ran a hook, from a request body's untrusted fields (also used by the tool-done and Stop routes). */
export const hookCaller = (sessionId: unknown, claudePid: unknown): HookCaller => ({ sessionId: str(sessionId, 128), claudePid: pid(claudePid) })
const caller = (b: Record<string, unknown>): HookCaller => hookCaller(b.sessionId, b.claudePid)
/** 327: report the fate of a hook reply that carries a handover — fully written to the hook, or the connection closed
 *  first (the hook was killed or cancelled: it never got the messages). */
export function reportHookReply(res: { once?: (event: string, fn: () => void) => unknown; writableFinished?: boolean }, handoverId: string, sent: (handoverId: string, written: boolean) => void): void {
  if (typeof res.once !== 'function') return
  let reported = false
  const report = (written: boolean) => { if (!reported) { reported = true; sent(handoverId, written) } }
  res.once('finish', () => report(true))
  res.once('close', () => report(res.writableFinished === true))
}

export function installHookInboxApi(app: Express, auth: RequestHandler, h: HookInboxHost): void {
  app.post('/api/agent-inbox/poll', auth, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const paneId = str(b.paneId, 512)
    if (!paneId) return void res.status(400).json({ error: 'paneId (string) required' })
    const info: PollInfo = { ...caller(b), event: str(b.event, 64), source: str(b.source, 64), notificationType: str(b.notificationType, 64), transcriptPath: str(b.transcriptPath) }
    const cancel = h.poll(paneId, info, (r) => { if (!res.writableEnded && !res.destroyed) res.json(r) })
    // The hook process died (Claude exited, or killed it): this poll can never wake anyone.
    res.on('close', cancel)
  })

  app.post('/api/agent-turn-start', auth, (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const paneId = str(b.paneId, 512)
    if (!paneId) return void res.status(400).json({ error: 'paneId (string) required' })
    res.json({ ok: true, ...(h.turnStart(paneId, caller(b), str(b.prompt, 40_000)) ?? {}) })
  })
}
