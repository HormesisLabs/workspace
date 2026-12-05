import { open } from 'node:fs/promises'
import { codexActionKey } from './codex-approval-evidence'
import { resolveCodexRolloutPath } from './codex-discovery'

export interface CompletedCodexCommand { id: string; turn: string; actionKey: string; at: number }
/** Native exec lifecycle records only. Never inspect JS inside functions.exec or match output prose. */
export function completedCodexCommands(text: string, session: string): CompletedCodexCommand[] {
  const rows = text.split('\n').flatMap(line => { try { return [JSON.parse(line)] } catch { return [] } })
  if (rows[0]?.type !== 'session_meta' || rows[0].payload?.id !== session) return []
  const calls = new Map<string, { turn: string; actionKey: string }>()
  let turn = ''
  const out: CompletedCodexCommand[] = []
  for (const r of rows.slice(1)) {
    if (!r || typeof r !== 'object') continue
    const p = r.payload
    if (!p) continue
    if (r.type === 'turn_context' && typeof p.turn_id === 'string') turn = p.turn_id
    if (r.type !== 'event_msg') continue
    if (p.type === 'task_started' && typeof p.turn_id === 'string') turn = p.turn_id
    if (p.type === 'exec_command_begin' && typeof p.call_id === 'string') {
      const key = codexActionKey('exec_command', { command: p.command, cwd: p.cwd }, p.cwd)
      if (key && turn) calls.set(p.call_id, { turn, actionKey: key })
    }
    if (p.type === 'exec_command_end' && typeof p.call_id === 'string') {
      const call = calls.get(p.call_id)
      const at = Date.parse(r.timestamp)
      if (call && call.turn === turn && Number.isFinite(at)) out.push({ id: p.call_id, ...call, at })
      calls.delete(p.call_id)
    }
  }
  return out
}
export async function readCompletedCodexCommands(session: string): Promise<CompletedCodexCommand[]> {
  const path = resolveCodexRolloutPath(undefined, session)
  if (!path) return []
  let file
  try {
    file = await open(path, 'r')
    const stat = await file.stat()
    if (stat.size > 8 * 1024 * 1024) return []
    return completedCodexCommands(await file.readFile('utf8'), session)
  } catch { return [] }
  finally { await file?.close() }
}
