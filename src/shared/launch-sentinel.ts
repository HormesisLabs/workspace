/** 439 s1 r5: every agent launch line main types on macOS/Linux starts (after its leading space) with this no-op
 *  (`true` exists in every POSIX shell and fish). The zsh shim's history hook matches it exactly, so what follows (a
 *  printf, VAR=value assignments with quoted paths that may hold spaces, the agent's argv) is never parsed; the hook
 *  (main/services/shell-integration.ts) spells it out literally. The title filter (TerminalGrid) skips titles that start
 *  with it. Its own module: many tests mock shared/claude wholesale, and the launch must not depend on their factories. */
export const LAUNCH_SENTINEL = 'true hormesis-launch; '
