import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { OrgMeasures, ORG_MEASURES_REFRESH_MS } from './Measures'
import type { OrgMeasuresView, ProjectMeasuresView } from '../../shared/run-cost'

/** F1b (P-V7): the org's measures above each project's, counting into place, re-read while visible. */

const reduceMotion = (reduce: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} }))
beforeEach(() => reduceMotion(true))
afterEach(() => vi.unstubAllGlobals())

const measures = (o: Partial<ProjectMeasuresView>): ProjectMeasuresView => ({
  runs: 1, approvedResults: 1, totalUsd: 1, codexApiEquivalentUsd: 0, costPerApprovedResultUsd: 1, medianTimeToApprovalMs: 60_000,
  reworkRate: 0, needsPerson: { runs: 0, of: 1 }, weeks: [], peopleCostUnknown: false, unpricedTurns: 0, supportRuns: 0, supportUsd: 0,
  currency: 'USD', usdPerUnit: 1, baseline: null, ...o,
})
const view = (orgNeeds: number): OrgMeasuresView => ({
  org: { ...measures({ runs: 7, approvedResults: 7, needsPerson: { runs: orgNeeds, of: 7 }, supportRuns: 1, supportUsd: 0.5, baseline: { label: 'today', needsPerson: { runs: 7, of: 7 }, source: 'demo figures' } }), projects: 3 },
  projects: [
    { domainId: 'd1', name: 'Risk & Compliance', root: '/org/risk', measures: measures({ runs: 3, needsPerson: { runs: 1, of: 3 } }) },
    { domainId: 'd2', name: 'Sales', root: '/org/sales', measures: measures({ runs: 4, needsPerson: { runs: 1, of: 4 } }) },
    { domainId: 'd3', name: 'Oversight', root: '/org/oversight', measures: measures({ runs: 0, supportRuns: 1 }) },
  ],
})

it('shows the org strip against its baseline, then one strip per project with runs, marking the focused project', async () => {
  const scrolled: string[] = []
  const original = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { scrolled.push(this.querySelector('h3')?.textContent ?? '') }
  onTestFinished(() => { HTMLElement.prototype.scrollIntoView = original })
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, orgMeasures: vi.fn(async () => view(2)) } })
  render(<OrgMeasures focusRoot="/org/risk" />)
  const org = await screen.findByLabelText('Org measures')
  expect(within(org).getByText('2 of 7')).toBeTruthy()
  expect(within(org).getByText('today: 7 of 7')).toBeTruthy()
  expect(within(org).getByText(/^3 projects · 7 approved of 7 runs/)).toBeTruthy()
  expect(within(org).getByText(/includes 1 support run/)).toBeTruthy()
  expect(within(screen.getByLabelText('Risk & Compliance measures')).getByText('1 of 3')).toBeTruthy()
  expect(within(screen.getByLabelText('Sales measures')).getByText('1 of 4')).toBeTruthy()
  expect(screen.queryByLabelText('Oversight measures')).toBeNull() // support only: in the org spend, no strip of its own
  expect(screen.getByText('Risk & Compliance').closest('li')!.hasAttribute('data-focused')).toBe(true)
  expect(screen.getByText('Sales').closest('li')!.hasAttribute('data-focused')).toBe(false)
  expect(scrolled).toEqual(['Risk & Compliance']) // the cut goes from the org to Risk & Compliance
})

it('counts the org numbers up on first show, and moves them when a re-read changes them', async () => {
  reduceMotion(false)
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setInterval', 'clearInterval'] })
  const read = vi.fn(async () => view(6))
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, orgMeasures: read } })
  render(<OrgMeasures />)
  await act(async () => {})
  const org = () => screen.getByLabelText('Org measures')
  expect(within(org()).getByText('0 of 7')).toBeTruthy()
  await act(async () => { vi.advanceTimersByTime(1500) })
  expect(within(org()).getByText('6 of 7')).toBeTruthy()
  read.mockImplementation(async () => view(2))
  await act(async () => { vi.advanceTimersByTime(ORG_MEASURES_REFRESH_MS - 1500) })
  await act(async () => {})
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => { vi.advanceTimersByTime(300) })
  const mid = Number(org().querySelectorAll('.measures-value')[3].textContent!.split(' ')[0])
  expect(mid).toBeGreaterThan(2)
  expect(mid).toBeLessThan(6)
  await act(async () => { vi.advanceTimersByTime(1500) })
  expect(within(org()).getByText('2 of 7')).toBeTruthy()
})

it('does not read while its tab is hidden', async () => {
  const read = vi.fn(async () => view(2))
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, orgMeasures: read } })
  render(<OrgMeasures visible={false} />)
  await act(async () => {})
  expect(read).not.toHaveBeenCalled()
})

it('says when there are no runs, rather than showing zeros', async () => {
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, orgMeasures: vi.fn(async () => ({ org: { ...measures({ runs: 0, approvedResults: 0 }), projects: 0 }, projects: [] })) } })
  render(<OrgMeasures days={7} />)
  expect(await screen.findByText('No graph runs in the last 7 days.')).toBeTruthy()
  expect(screen.queryByLabelText('Org measures')).toBeNull()
})

it('counts up again when the view is opened again (a rehearsal re-opens it)', async () => {
  reduceMotion(false)
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setInterval', 'clearInterval'] })
  Object.assign(window.workspace, { graph: { ...(window.workspace as any).graph, orgMeasures: vi.fn(async () => view(2)) } })
  const first = render(<OrgMeasures />)
  await act(async () => {})
  await act(async () => { vi.advanceTimersByTime(1500) })
  expect(within(screen.getByLabelText('Org measures')).getByText('2 of 7')).toBeTruthy()
  first.unmount()
  render(<OrgMeasures />)
  await act(async () => {})
  expect(within(screen.getByLabelText('Org measures')).getByText('0 of 7')).toBeTruthy()
})
