/**
 * F1b: the org's measures, from every project's F1 (P-V7). Pure.
 *
 * The org figures are one aggregate over all the projects' ledgers (money is
 * USD in every ledger, so the union is safe), after each project has split
 * off its own support runs (F1c). Summing per-project medians or rates would
 * be wrong; this never does.
 *
 * Currency: the projects' shared currency and rate when they all agree, else
 * USD. The org baseline is derived, never guessed:
 *   - needs a person: the sum of the projects' "runs of of", only when every
 *     project with runs states one;
 *   - cost / minutes per result: the projects' stated figures weighted by
 *     their approved results ("what these same results cost today"), only when
 *     every project with an approved result states it (and, for cost, can
 *     convert it to USD).
 * Every project with runs must state its baseline under the same label, or
 * the org has no baseline at all.
 */

import type { RunLedger } from './run-ledger'
import { aggregateMeasures } from './measures'
import type { MeasuresBaseline, OrgMeasuresView, OrgProjectMeasures, ProjectMeasuresView } from '../../../shared/run-cost'

export interface OrgPart {
  domainId: string | null
  name: string
  root: string
  ledgers: RunLedger[]
  support: RunLedger[]
  currency: string
  usdPerUnit: number | null
  baseline: MeasuresBaseline | null
}

function orgCurrency(projects: OrgProjectMeasures[]): { currency: string; usdPerUnit: number | null } {
  const first = projects[0]?.measures
  if (first && first.usdPerUnit !== null && projects.every((p) => p.measures.currency === first.currency && p.measures.usdPerUnit === first.usdPerUnit)) {
    return { currency: first.currency, usdPerUnit: first.usdPerUnit }
  }
  return { currency: 'USD', usdPerUnit: 1 }
}

export function orgBaseline(projects: OrgProjectMeasures[], orgUsdPerUnit: number | null): MeasuresBaseline | null {
  const withRuns = projects.filter((p) => p.measures.runs > 0)
  const first = withRuns[0]?.measures.baseline
  if (!first || !withRuns.every((p) => p.measures.baseline?.label === first.label)) return null
  const baselines = withRuns.map((p) => ({ m: p.measures, b: p.measures.baseline! }))
  const out: MeasuresBaseline = { label: first.label }

  if (baselines.every(({ b }) => b.needsPerson)) {
    out.needsPerson = baselines.reduce((s, { b }) => ({ runs: s.runs + b.needsPerson!.runs, of: s.of + b.needsPerson!.of }), { runs: 0, of: 0 })
  }
  const approved = baselines.filter(({ m }) => m.approvedResults > 0)
  const results = approved.reduce((n, { m }) => n + m.approvedResults, 0)
  if (results > 0 && orgUsdPerUnit && approved.every(({ m, b }) => b.costPerResult !== undefined && m.usdPerUnit !== null)) {
    const usd = approved.reduce((s, { m, b }) => s + b.costPerResult! * m.usdPerUnit! * m.approvedResults, 0)
    out.costPerResult = usd / results / orgUsdPerUnit
  }
  if (results > 0 && approved.every(({ b }) => b.minutesPerResult !== undefined)) {
    out.minutesPerResult = approved.reduce((s, { m, b }) => s + b.minutesPerResult! * m.approvedResults, 0) / results
  }
  const sources = new Set(baselines.map(({ b }) => b.source))
  if (sources.size === 1 && first.source !== undefined) out.source = first.source
  return out.needsPerson || out.costPerResult !== undefined || out.minutesPerResult !== undefined ? out : null
}

export function aggregateOrg(parts: OrgPart[]): OrgMeasuresView {
  const projects: OrgProjectMeasures[] = parts
    .filter((p) => p.ledgers.length + p.support.length > 0)
    .map((p) => ({
      domainId: p.domainId, name: p.name, root: p.root,
      measures: { ...aggregateMeasures(p.ledgers, p.support), currency: p.currency, usdPerUnit: p.usdPerUnit, baseline: p.baseline },
    }))
  const all = aggregateMeasures(parts.flatMap((p) => p.ledgers), parts.flatMap((p) => p.support))
  const cur = orgCurrency(projects)
  const org: ProjectMeasuresView & { projects: number } = {
    ...all, ...cur,
    baseline: orgBaseline(projects, cur.usdPerUnit),
    projects: projects.length,
  }
  return { org, projects }
}
