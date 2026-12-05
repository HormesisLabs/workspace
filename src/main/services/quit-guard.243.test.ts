import { describe, it, expect } from 'vitest'
import { teardownQuestion, agentShortName, finiteWorkRemaining, type BusyAgent, type RunningRun } from './quit-guard'

/**
 * 243 · the founder: "this quit menu needs to be improved". The dialog was two paragraphs of mechanism prose, a raw
 * list of graph ids with their step ids, tab titles instead of agent names, and "Wait for runs to finish" offered for
 * scheduled runs that never finish. His judge note on the three-line version: "a nice list in the quit prompt instead".
 * Now: a question for a title; one short bulleted list per kind (agents by name, runs by graph name, never step ids);
 * one line on what reopening does; a third button only when there is finite work to wait for, named for it.
 */

const working = (id: string, name?: string): BusyAgent => ({ sessionId: id, state: 'working', name })
const blocked = (id: string, name?: string): BusyAgent => ({ sessionId: id, state: 'blocked', name })
const oneShot = (graph: string): RunningRun => ({ runId: `r_${graph}`, graph, nodes: ['implement'], scheduled: false })
const scheduled = (graph: string): RunningRun => ({ runId: `r_${graph}`, graph, nodes: ['watch'], scheduled: true })

// The founder's screenshot, as state: two agents mid-reply and five scheduled runs.
const FOUNDER_RUNS = ['debug-capture-queue', 'prod-daily-report', 'prod-queue-watch', 'marketing-campaign-checkins', 'founder-hourly-brief'].map(scheduled)

describe('243 · the quit question', () => {
  it("the founder's case: a question, a list per kind, no step ids, no wait button for scheduled runs", () => {
    const q = teardownQuestion([working('a', 'Orchestrator'), working('b', 'Lena T.')], FOUNDER_RUNS, { intent: 'quit' })
    expect(q.message).toBe('Quit Hormesis Workspace?')
    expect(q.detail).toBe([
      '2 agents mid-reply',
      '•  Orchestrator',
      '•  Lena T.',
      '',
      '5 scheduled runs, paused until you reopen',
      '•  debug-capture-queue',
      '•  prod-daily-report',
      '•  prod-queue-watch',
      '•  marketing-campaign-checkins',
      '•  founder-hourly-brief',
      '',
      'Everything resumes when you reopen.',
    ].join('\n'))
    expect(q.detail).not.toMatch(/\(watch\)|\(report\)|\(capture/)
    // Agents mid-reply are finite work, so the third button waits for them, and says so.
    expect(q.buttons).toEqual(['Quit', 'Quit when replies finish', 'Cancel'])
  })

  it('Quit is the default (Return), Cancel the escape', () => {
    const q = teardownQuestion([working('a', 'Ada')], [], { intent: 'quit' })
    expect(q.buttons[q.defaultId]).toBe('Quit')
    expect(q.buttons[q.proceedId]).toBe('Quit')
    expect(q.buttons[q.cancelId]).toBe('Cancel')
  })

  it('recurring runs alone: no "when done" button (they never finish), just Quit and Cancel', () => {
    const q = teardownQuestion([], FOUNDER_RUNS.slice(0, 1), { intent: 'quit' })
    expect(q.buttons).toEqual(['Quit', 'Cancel'])
    expect(q.waitId).toBe(-1)
    expect(q.detail).toBe('1 scheduled run, paused until you reopen\n•  debug-capture-queue\n\nEverything resumes when you reopen.')
  })

  it('one-shot runs are finite: their own list, and a "when runs finish" button', () => {
    const q = teardownQuestion([], [oneShot('release')], { intent: 'quit' })
    expect(q.detail.split('\n').slice(0, 2)).toEqual(['1 run mid-step', '•  release'])
    expect(q.buttons).toEqual(['Quit', 'Quit when runs finish', 'Cancel'])
    expect(q.buttons[q.waitId]).toBe('Quit when runs finish')
  })

  it('replies and one-shot runs together: the button names both; each kind keeps its own list', () => {
    const q = teardownQuestion([working('a', 'Ada')], [oneShot('release'), scheduled('hourly')], { intent: 'quit' })
    expect(q.buttons[q.waitId]).toBe('Quit when replies and runs finish')
    expect(q.detail).toBe([
      '1 agent mid-reply', '•  Ada', '',
      '1 run mid-step', '•  release', '',
      '1 scheduled run, paused until you reopen', '•  hourly', '',
      'Everything resumes when you reopen.',
    ].join('\n'))
  })

  it('a long list stops at five, then "and N more"', () => {
    const q = teardownQuestion(['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((n, i) => working(`s${i}`, n)), [], { intent: 'quit' })
    expect(q.detail.split('\n').slice(0, 7)).toEqual(['7 agents mid-reply', '•  A', '•  B', '•  C', '•  D', '•  E', '•  and 2 more'])
  })

  it('an agent waiting on you is not finite work, and its heading says its question is dropped', () => {
    const q = teardownQuestion([blocked('s1', 'Mila E.')], [], { intent: 'quit' })
    expect(q.detail.split('\n').slice(0, 2)).toEqual(['1 agent waiting on you (its question is dropped)', '•  Mila E.'])
    expect(q.buttons).toEqual(['Quit', 'Cancel'])
  })

  it('working and waiting agents are separate lists', () => {
    const q = teardownQuestion([working('a', 'Ada'), blocked('b', 'Ben'), blocked('c', 'Cy')], [], { intent: 'quit' })
    expect(q.detail).toContain('1 agent mid-reply\n•  Ada\n\n2 agents waiting on you (their questions are dropped)\n•  Ben\n•  Cy')
  })

  it('an unnamed pane is still named', () => {
    expect(teardownQuestion([working('a')], [], { intent: 'quit' }).detail).toContain('•  Untitled pane')
  })

  it('restart (install) words the title and every button from the intent', () => {
    const q = teardownQuestion([working('a', 'Ada')], [], { intent: 'restart' })
    expect(q.message).toBe('Restart Hormesis Workspace?')
    expect(q.buttons).toEqual(['Restart', 'Restart when replies finish', 'Cancel'])
  })

  it('auto-continue off: the closing line says cut-off work waits for Continue (scheduled runs still resume)', () => {
    const last = (d: string) => d.split('\n').at(-1)
    expect(last(teardownQuestion([working('a', 'Ada')], [], { intent: 'quit', autoContinue: false }).detail))
      .toBe('Cut-off work waits for Continue when you reopen.')
    expect(last(teardownQuestion([working('a', 'Ada')], [scheduled('h')], { intent: 'quit', autoContinue: false }).detail))
      .toBe('Scheduled runs resume when you reopen; the rest waits for Continue.')
    expect(last(teardownQuestion([], [scheduled('h')], { intent: 'quit', autoContinue: false }).detail))
      .toBe('Everything resumes when you reopen.')
  })
})

describe('243 · names, not titles', () => {
  it("an identity name drops its role suffix; a human's own title is kept as is", () => {
    expect(agentShortName({ displayName: 'Martin C. — Agent', identityName: 'Martin C. — Agent' })).toBe('Martin C.')
    expect(agentShortName({ displayName: 'BIG LEAD', identityName: 'Lena T. — Agent' })).toBe('BIG LEAD')
    expect(agentShortName({ displayName: 'Orchestrator · builds + fixes' })).toBe('Orchestrator · builds + fixes')
    expect(agentShortName({ displayName: '  ' })).toBeUndefined()
  })
})

describe('243 · "when done" waits only for finite work', () => {
  it('scheduled runs never hold the deferred quit; replies and one-shot runs do', () => {
    expect(finiteWorkRemaining([], FOUNDER_RUNS)).toBe('')
    expect(finiteWorkRemaining([working('a'), working('b')], FOUNDER_RUNS)).toBe('2 replies')
    expect(finiteWorkRemaining([working('a')], [oneShot('x')])).toBe('1 reply and 1 run')
    expect(finiteWorkRemaining([blocked('a')], [])).toBe('')
  })
})
