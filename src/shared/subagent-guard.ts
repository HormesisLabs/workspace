/** 366: the built-in subagent tools Workspace refuses inside its panes (`Task` was the name before `Agent`), the
 *  PreToolUse matcher that catches them (a regex over the tool name), and what the model is told instead. Shared by the
 *  hook installer, the hook script and the main-process guard (main/services/subagent-guard.ts). */
export const SUBAGENT_TOOLS = ['Agent', 'Task'] as const
export const SUBAGENT_HOOK_MATCHER = SUBAGENT_TOOLS.join('|')
export const SUBAGENT_DENY_REASON =
  'Inside Hormesis Workspace, delegate to a visible pane: workspace.openClaudePane (or reuse one with workspace.agents.find), ' +
  'then workspace.agents.queueInput. Built-in subagents are invisible to the human.'
