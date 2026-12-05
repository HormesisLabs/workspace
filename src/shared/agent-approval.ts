export type ApprovalMode = 'manual' | 'auto' | 'never'
export type ApprovalAgent = 'claude' | 'codex'
const flags: Record<ApprovalAgent, Record<ApprovalMode, string>> = {
  claude: { manual: '', auto: '--permission-mode auto', never: '--permission-mode dontAsk' },
  codex: { manual: '', auto: '--approve-for-me', never: '--ask-for-approval never --sandbox workspace-write' },
}
/** Only generated bare launches/resumes inherit defaults; explicit commands retain intent. */
export function applyAgentApproval(command: string | undefined, kind: string, mode: ApprovalMode): string | undefined {
  if (!command || !(kind in flags)) return command
  const pattern = kind === 'claude' ? /^claude(?: --resume [0-9a-f-]{36})?$/i : /^codex(?: resume [0-9a-f-]{36})?$/i
  const suffix = flags[kind as ApprovalAgent][mode]
  return suffix && pattern.test(command.trim()) ? `${command.trim()} ${suffix}` : command
}
