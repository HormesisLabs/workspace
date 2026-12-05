// 516 D (27 Oct, founder via BirdBite's lead): a Marketing, Research, Docs, Ops or Design worker an agent spawns gets no
// worktree by default. Their work is notes in the project's tmp/, its .claude and its skills, which a tree lacks (435 S2
// r3 ruled out copying any project-named path into a tree), and a note written in a tree is one nobody else reads.
// Code groups keep the S8 default; an explicit `isolate: true` still isolates anyone.
import { describe, expect, it } from 'vitest'
import { isolationWanted, type IsolationRequest } from './plan'
import { SHARED_WHY } from '../../../shared/pane-isolation'

const req = (o: Partial<IsolationRequest> = {}): IsolationRequest =>
  ({ kind: 'claude', lead: false, sideRole: false, resume: false, spawnedByAgent: true, ...o })

describe('516 D: non-code workers share the project folder by default', () => {
  it.each(['Marketing', 'Research', 'Docs', 'Ops', 'Design', 'marketing', 'OPS'])('a %s worker: shared', (group) => {
    expect(isolationWanted(req({ group }))).toEqual({ want: false, reason: 'non-code-group' })
  })

  it('also when the project switched isolation on', () => {
    expect(isolationWanted(req({ group: 'Research', project: 'worktree' }))).toEqual({ want: false, reason: 'non-code-group' })
  })

  it('an explicit isolate: true still isolates one', () => {
    expect(isolationWanted(req({ group: 'Docs', isolate: true }))).toEqual({ want: true })
  })

  it.each(['Backend', 'Frontend', 'Testing', 'Infra', null, undefined])('a %s worker: isolated by default, as before', (group) => {
    expect(isolationWanted(req({ group }))).toEqual({ want: true, byDefault: true })
  })

  it('the words say why', () => {
    expect(SHARED_WHY['non-code-group']).toBe("shared: a non-code worker reads and writes the project's notes, which a worktree lacks")
  })
})
