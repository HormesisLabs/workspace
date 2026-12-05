import type { LaneTier } from '../../../shared/lanes'

/** Start budget, not a deadline for an already running review. */
export const reviewerStartBudget = (tier: LaneTier): number => tier >= 2 ? 60_000 : 30_000

/** Paths are evidence for a suggestion; the lead's explicit tier always wins. */
export function suggestedReviewTier(paths: string[]): LaneTier {
  if (!paths.length) return 1
  const code = paths.map(p => p.replace(/\\/g, '/')).filter(p => !/(^|\/)(docs|plans|findings|tests|__tests__)\/|\.(md|test\.[cm]?[jt]sx?|spec\.[cm]?[jt]sx?)$/i.test(p))
  if (!code.length) return 0
  if (code.some(p => /migration|public[-/]?(release|build)|scripts\/(release|publish)|\.github\/workflows\/(release|publish)/i.test(p))) return 3
  if (code.some(p => /concurr|secur|secret|auth|account|licens|payment|billing|customer|delivery|attention|needs-you|queue-input|draft-inbox|hook-wake|pty-manager|(?:^|\/)lanes\//i.test(p))) return 2
  return code.every(p => /^(scripts|tools)\//.test(p)) ? 0 : 1
}

export async function withinStartBudget<T>(work: Promise<T>, ms: number, expired: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([work, new Promise<T>(resolve => { timer = setTimeout(() => resolve(expired), ms) })]) }
  finally { if (timer) clearTimeout(timer) }
}
