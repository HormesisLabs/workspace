import type { LimitStop } from '../../shared/limit-stop'
const limited = new Map<string, string>()
export function noteLimitedModel(paneId: string, stop?: LimitStop): void {
  if (stop?.kind === 'model' && stop.model) limited.set(paneId, stop.model.toLowerCase())
  else limited.delete(paneId)
}
export function modelIsLimited(model: string): boolean {
  return [...limited.values()].some(name => model.toLowerCase().split(/[-_/:.]/).includes(name))
}
