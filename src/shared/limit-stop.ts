/** Provider error evidence only; never infer exhaustion from ordinary prose or quota gauges. */
export interface LimitStop { kind: 'model' | 'usage'; model?: string; at: number }
export const LIMIT_STOP_ACTION = 'limit-stop:recover:'
export function limitStopOf(text: string, at: number | null): LimitStop | undefined {
  if (at === null || /not your usage limit/i.test(text)) return undefined
  const model = /^You['’]ve reached your (Fable|Opus|Sonnet|Haiku) limit(?:[. ·\n]|$)/i.exec(text.trim())
  if (model) return { kind: 'model', model: model[1], at }
  if (/^(?:You(?:['’]ve| have) (?:hit|reached) your (?:(?:usage|rate|weekly|session) )?limit\b|You['’]re out of usage credits\b|(?:API Error:\s*)?(?:usage|rate)[ _-]limit(?: exceeded| reached|:|$)|API Error:\s*429\b)/i.test(text.trim())) return { kind: 'usage', at }
  return undefined
}
