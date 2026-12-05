import { expect, it } from 'vitest'
import { GRAPH_TEMPLATES, graphFromTemplate } from '../../../shared/graph-templates'
import { parseGraph, applyParams } from './schema'

it.each(GRAPH_TEMPLATES)('$name is executable and keeps issue text literal', template => {
  const task = 'Fix #41: `echo $HOME` and {{untrusted}}\nAcceptance: preserve user files.'
  const parsed = parseGraph(graphFromTemplate(template.id, { task }))
  expect(parsed.errors).toEqual([])
  const bound = applyParams(parsed.graph!, template.id === 'investigate-learn' || template.id === 'memory-maintenance' ? { spaceId: 'space', roleId: 'role' } : {})
  expect(bound.errors).toEqual([])
  expect(bound.graph!.nodes.work.brief).toContain(task)
  expect(bound.graph!.nodes.review.verifies).toBe('work')
  expect(bound.graph!.nodes.work.gate).toBeUndefined()
})

it('rejects unknown templates and requires a task for an empty template', () => {
  expect(() => graphFromTemplate('missing')).toThrow(/Unknown/)
  const parsed = parseGraph(graphFromTemplate('code-review'))
  expect(applyParams(parsed.graph!).errors.join()).toContain('missing required param')
})

it('allows maintenance to repair expired essential context without briefing from it', () => {
  const maintenance = graphFromTemplate('memory-maintenance')
  expect(maintenance.nodes.work).not.toHaveProperty('contextRole')
  expect(graphFromTemplate('investigate-learn').nodes.work).toHaveProperty('contextRole', '{{roleId}}')
})
