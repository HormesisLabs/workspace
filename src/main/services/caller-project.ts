/**
 * Which project does a project-scoped API call belong to?
 *
 * An agent cannot know its own project id, so every such call used to require it
 * to GUESS one — and a wrong guess surfaces as a raw "FOREIGN KEY constraint
 * failed". The practical result was that agents stopped filing tasks and daily
 * entries at all, and both features looked abandoned when really their feed was
 * broken.
 *
 * The identity is already on the wire (HORMESIS_PANE_ID → x-hormesis-source-pane
 * → the pane's tab → its project). This module owns the PRIORITY RULE for using
 * it. The lookups are injected so the rule is testable on its own — it is the
 * part that has to be right, and it is the part with no natural place to fail
 * loudly.
 */

export type ProjectSource = 'explicit' | 'pane' | 'cwd'

export type ProjectResolution =
  | { ok: true; projectId: string; via: ProjectSource }
  | { ok: false; error: string }

export interface ProjectResolutionInput {
  /** projectId the caller passed, if any. */
  explicit?: string | null
  /** Project of the pane that made the call (from the pane header). */
  paneProjectId?: string | null
  /** Project matched from the caller's working directory. */
  cwdProjectId?: string | null
  /** Does this project id exist? Guards inserts that would otherwise fail with
   *  a foreign-key error the caller cannot act on. */
  projectExists: (id: string) => boolean
}

/**
 * Priority, in this order and for these reasons:
 *   1. EXPLICIT — an agent may legitimately file into another project, so a
 *      caller that names one always wins.
 *   2. PANE — the default that makes "add a task" work with nothing to guess.
 *   3. CWD — shell hooks, CI scripts and curl have no pane but do have a
 *      working directory.
 *
 * Never guesses: with nothing to go on it returns an actionable error rather
 * than filing into whichever project happened to be first.
 */
export function resolveProject(input: ProjectResolutionInput): ProjectResolution {
  const { explicit, paneProjectId, cwdProjectId, projectExists } = input

  if (typeof explicit === 'string' && explicit.length > 0) {
    if (!projectExists(explicit)) {
      return {
        ok: false,
        error: `project '${explicit}' not found. Omit projectId to file into this pane's own project, or call workspace.listProjects for valid ids.`,
      }
    }
    return { ok: true, projectId: explicit, via: 'explicit' }
  }

  if (paneProjectId && projectExists(paneProjectId)) {
    return { ok: true, projectId: paneProjectId, via: 'pane' }
  }

  if (cwdProjectId && projectExists(cwdProjectId)) {
    return { ok: true, projectId: cwdProjectId, via: 'cwd' }
  }

  return {
    ok: false,
    error:
      'could not determine a project: this call has no projectId, no workspace pane to inherit from, and its working directory is not inside a known project. Pass projectId explicitly.',
  }
}
