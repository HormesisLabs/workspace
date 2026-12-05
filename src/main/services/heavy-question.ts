import type { HeavyKind } from '../../shared/heavy-slots'

/** Recognize only a complete resource-admission question. Mixed asks, commands,
 * denials, and project approval questions stay on their original route. */
export function heavyQuestionKind(text: string): HeavyKind | null {
  const match = /^(?:may|can) I (?:take|acquire|use) (?:a|the) HEAVY (?:slot|ticket) for (vitest|tests?|typecheck|build|browser)(?: now)?\?$/i.exec(text.trim())
    ?? /^(?:may|can) I run (vitest|tests?|typecheck|build|browser) (?:in|with) (?:a|the) HEAVY slot(?: now)?\?$/i.exec(text.trim())
  if (!match) return null
  const kind = match[1].toLowerCase()
  return kind === 'test' || kind === 'tests' ? 'test' : kind === 'typecheck' ? 'tsc' : kind as HeavyKind
}
