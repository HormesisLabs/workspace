import { describe, it, expect, vi } from 'vitest'
import { resolveProject } from './caller-project'

/**
 * The rule that decides where an agent's task/daily entry lands.
 *
 * Before this, project-scoped calls demanded a projectId the agent had no way
 * to know, so a guess produced "FOREIGN KEY constraint failed" and agents
 * stopped filing anything at all — which is why tasks and daily looked
 * abandoned. The identity was on the wire the whole time.
 */

const KNOWN = new Set(['proj-pane', 'proj-explicit', 'proj-cwd'])
const projectExists = (id: string) => KNOWN.has(id)

describe('resolveProject', () => {
  it('uses the calling PANE when the caller passed nothing', () => {
    // The whole point: "add a task" with nothing to guess.
    expect(resolveProject({ paneProjectId: 'proj-pane', projectExists })).toEqual({
      ok: true,
      projectId: 'proj-pane',
      via: 'pane',
    })
  })

  it('lets an EXPLICIT projectId win over the pane', () => {
    // An agent may legitimately file into another project.
    expect(
      resolveProject({
        explicit: 'proj-explicit',
        paneProjectId: 'proj-pane',
        projectExists,
      }),
    ).toEqual({ ok: true, projectId: 'proj-explicit', via: 'explicit' })
  })

  it('falls back to cwd for callers with no pane (shell hook, CI, curl)', () => {
    expect(resolveProject({ cwdProjectId: 'proj-cwd', projectExists })).toEqual({
      ok: true,
      projectId: 'proj-cwd',
      via: 'cwd',
    })
  })

  it('prefers the pane over cwd when both are available', () => {
    // The pane is exact; cwd is a heuristic that misfires for nested repos and
    // for agents working outside their project root.
    expect(
      resolveProject({ paneProjectId: 'proj-pane', cwdProjectId: 'proj-cwd', projectExists }),
    ).toMatchObject({ projectId: 'proj-pane', via: 'pane' })
  })

  it('ERRORS clearly on an unknown explicit id instead of a foreign-key crash', () => {
    const out = resolveProject({ explicit: 'nope', paneProjectId: 'proj-pane', projectExists })
    expect(out.ok).toBe(false)
    if (out.ok) throw new Error('unreachable')
    expect(out.error).toContain("'nope' not found")
    expect(out.error).toMatch(/omit projectId/i) // tells the caller what to do
  })

  it('ERRORS rather than guessing when nothing resolves', () => {
    const out = resolveProject({ projectExists })
    expect(out.ok).toBe(false)
    if (out.ok) throw new Error('unreachable')
    expect(out.error).toMatch(/could not determine a project/i)
  })

  it('never files into a project that does not exist', () => {
    // A stale pane→project mapping must not become a bad insert.
    const exists = vi.fn(() => false)
    const out = resolveProject({ paneProjectId: 'ghost', projectExists: exists })
    expect(out.ok).toBe(false)
    expect(exists).toHaveBeenCalledWith('ghost')
  })

  it('ignores an empty-string projectId rather than treating it as explicit', () => {
    expect(resolveProject({ explicit: '', paneProjectId: 'proj-pane', projectExists })).toMatchObject(
      { projectId: 'proj-pane', via: 'pane' },
    )
  })
})
