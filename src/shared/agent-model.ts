/** Claude model choices are explicit CLI arguments, never shell fragments. */
export const MODEL_ROLES = ['lead', 'worker', 'reviewer', 'monitor'] as const
export type ModelRole = typeof MODEL_ROLES[number]
export type RoleModels = Record<ModelRole, string>
export const DEFAULT_ROLE_MODELS: RoleModels = { lead: 'opus', worker: '', reviewer: '', monitor: '' }
export const validModel = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value)
export function modelRole(role?: string, lead?: boolean): ModelRole {
  if (lead || /\blead\b/i.test(role ?? '')) return 'lead'
  if (/review|check|verif/i.test(role ?? '')) return 'reviewer'
  return /monitor/i.test(role ?? '') ? 'monitor' : 'worker'
}
export function withClaudeModel(command: string, model?: string): string {
  if (!model) return command
  if (!validModel(model)) throw new Error('Model must be a CLI model name (letters, digits, dots, slashes, colons or hyphens)')
  return `${command} --model ${model}`
}

/** 505 follow-up (T-65DHC7, founder: "could be even sonnet for permissions"): the approvals helper's model is a setting,
 *  Sonnet by default, Opus as the option (and the one-time fallback when a Sonnet helper cannot run). Never Fable. */
export const HELPER_MODELS = ['sonnet', 'opus'] as const
export type HelperModel = typeof HELPER_MODELS[number]
export const DEFAULT_HELPER_MODEL: HelperModel = 'sonnet'
/** The current model ids (claude-api skill, cached 2026-10-06), passed to `claude --model`. */
export const HELPER_MODEL_IDS: Record<HelperModel, string> = { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' }
export const isHelperModelChoice = (v: unknown): v is HelperModel => v === 'sonnet' || v === 'opus'

/** 576: the model a Claude launch command names, the last `--model` winning as it does in the CLI; null when none. */
export function commandModel(command?: string | null): string | null {
  return [...(command ?? '').matchAll(/(?:^|\s)--model[=\s]+["']?([A-Za-z0-9][A-Za-z0-9._:/[\]-]*)/g)].pop()?.[1] ?? null
}

/** CLI aliases and provider ids (including context-window suffixes) name the same family. */
export function claudeModelFamily(model?: string | null): string | null {
  return /^(?:claude-)?(opus|sonnet|haiku|fable)(?=$|[-[\s])/i.exec(model?.trim() ?? '')?.[1].toLowerCase() ?? null
}
