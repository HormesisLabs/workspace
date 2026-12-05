import { describe, expect, it } from 'vitest'
import { paneBoundJobs } from './pane-bound'

/** 191: what stops with a pane — process-bound jobs started and never reported finished. */
const use = (id: string, name: string, input: Record<string, unknown>) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } })
const note = (id: string) => JSON.stringify({ type: 'user', message: { content: `<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>` } })

describe('paneBoundJobs', () => {
  it('open background shells, Monitors, crons, wake-ups and background subagents; finished and foreground ones are not listed', () => {
    const lines = [
      use('t1', 'Bash', { command: 'npm run dev', run_in_background: true }),
      use('t2', 'Bash', { command: 'npm test', run_in_background: true }), note('t2'),
      use('t3', 'Bash', { command: 'ls' }),
      use('t4', 'Monitor', { description: 'CI watch' }),
      use('t5', 'CronCreate', { cron: '*/5 * * * *' }),
      use('t6', 'ScheduleWakeup', {}),
      use('t7', 'Agent', { description: 'research', run_in_background: true }),
      use('t8', 'Bash', { command: 'npm run dev', run_in_background: true }),
      'not json',
    ]
    expect(paneBoundJobs(lines)).toEqual(['2× background shell (npm run dev)', 'Monitor (CI watch)', 'cron (*/5 * * * *)', 'scheduled wake-up', 'background subagent (research)'])
  })
  it('a notification inside a text block or a tool result also closes the job; nothing open → empty', () => {
    const inText = JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '<task-notification><tool-use-id>t1</tool-use-id></task-notification>' }] } })
    expect(paneBoundJobs([use('t1', 'Monitor', {}), inText])).toEqual([])
  })
  it('at most 8 lines, the rest counted', () => {
    const lines = Array.from({ length: 12 }, (_, i) => use(`m${i}`, 'Monitor', { description: `w${i}` }))
    const out = paneBoundJobs(lines)
    expect(out).toHaveLength(9); expect(out.at(-1)).toBe('+4 more')
  })
})
