import { modelRole, validModel } from '../../shared/agent-model'
import { getRoleModelsSync } from './settings'
import { modelIsLimited } from './limited-models'

export function paneModelFor(body: { kind?: string; model?: unknown; autoCommand?: unknown; role?: string; group?: string; lead?: boolean | string }): { model?: string; error?: never } | { error: string; model?: never } {
  if (body.model !== undefined && (body.kind !== 'claude' || !validModel(body.model) || body.autoCommand)) return { error: 'model requires a Claude pane, a valid model name, and no custom autoCommand' }
  let model = body.kind === 'claude' && !body.autoCommand ? (body.model as string | undefined) ?? getRoleModelsSync()[modelRole(body.role ?? body.group, !!body.lead)] : undefined
  if (model && body.model === undefined && modelRole(body.role ?? body.group, !!body.lead) === 'lead' && /fable/i.test(model) && modelIsLimited(model)) model = 'opus'
  if (model && !validModel(model)) return { error: 'The saved role model is invalid; correct it in Settings' }
  return { model }
}
