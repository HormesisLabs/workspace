import { FEATURES } from '../../../shared/feature-flags'

/** r2 (Quill Z., F2): the variables that make git pick ANOTHER repository, index or object store than the one in `cwd`.
 *  Inherited from the app's environment they would read repo B's HEAD and add the worker's branch to B while the record
 *  says A. Every git call here runs without them. */
export const GIT_REPO_SELECTION_ENV = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_QUARANTINE_PATH', 'GIT_SHALLOW_FILE',
] as const

/** G1 A3 r2: a public build's own git calls (worktree add, merge check, integration tree, merge, refs) never run the
 *  repository's hooks: a checkout's configured post-checkout, post-merge or reference-transaction hook is project code
 *  nobody chose to run. Prepended to every git call of `gitRun` and the lanes' ship-proof runner. Founder build: none. */
export function gitHookArgs(): string[] {
  return FEATURES.founderTools ? [] : ['-c', 'core.hooksPath=/dev/null']
}

export function gitEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const k of GIT_REPO_SELECTION_ENV) delete out[k]
  return out
}
