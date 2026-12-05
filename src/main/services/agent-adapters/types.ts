/**
 * Agent adapter interface — abstracts what's specific to each CLI agent
 * (Claude Code, OpenAI Codex, Aider, Gemini, etc.) so the rest of the
 * workspace can iterate adapters instead of hardcoding `claude`.
 *
 * Adapters are registered in agent-adapters/index.ts. The workspace
 * iterates them for:
 *   - Process discovery (agents pill: "what's running anywhere on the
 *     machine?")
 *   - PTY spawn (autoCommand when a user picks "New <agent> pane")
 *   - Session enumeration (the session browser ⌘⇧R)
 *   - Conversation tail (read-only viewer)
 *
 * Adapters MUST implement: name, binary, matchProcess, spawnCommand.
 * Everything else is optional — return null / [] if the agent doesn't
 * support that feature.
 */

export interface AgentSession {
  sessionId: string
  cwd: string
  lastActiveAt: string  // ISO timestamp
  preview: string       // first user message or summary, truncated
  messageCount: number
  filePath: string
  /** ISO timestamp of when the session was first created. Claude sources this
   *  from the file birthtime; Codex from the session_meta timestamp. Optional
   *  because not every adapter can recover it — the session browser falls back
   *  to lastActiveAt when absent. */
  createdAt?: string
  /** Which adapter produced this session — 'claude' | 'codex' | ... Stamped by
   *  the session-list IPC handler when it merges every adapter's sessions into
   *  one list, so the browser can badge each row by agent. */
  agent?: string
}

export interface ActiveAgentProcess {
  /** Adapter name — 'claude' | 'codex' | 'aider' | ... */
  agent: string
  pid: number
  ppid: number | null
  /** Resolved working directory (best-effort via lsof; null if unavailable). */
  cwd: string | null
  /** Full command line from ps. */
  command: string
  /** The conversation/session id this process is currently attached to,
   *  if the adapter can resolve it. Null when not applicable. */
  sessionId?: string | null
  /** True when this process descends from the current HW main process —
   *  i.e. HW spawned it (directly or via a PTY shell). This is the
   *  authoritative "is this one of mine?" signal for the agents pill;
   *  prior versions tried to dedup by sessionId, which broke after
   *  claude v2.1.152 stopped holding `.jsonl` files open. Computed
   *  per call via the ps tree; not platform-portable to Windows (see
   *  listActiveAgentProcessesWindows for that path). */
  workspaceOwned?: boolean
  /** Wall-clock ms when this process's conversation was last written to
   *  (session `.jsonl` mtime). Drives most-recently-active ordering in the
   *  agents pill. Null when the session file can't be resolved/stat'd. */
  lastActivityMs?: number | null
}

export interface AgentAdapter {
  /** Stable identifier — used in IPC payloads, badges, log messages. */
  name: string

  /** Display name shown in UI. Defaults to `name`'s titlecase. */
  displayName?: string

  /** Binary expected in PATH. Used for detection + autoCommand. */
  binary: string

  /** Does a given `ps` line look like this agent? Run AFTER stripping
   *  noise (grep, electron, the workspace itself). Should be tight
   *  enough that 'codex-server-helper' doesn't match the codex CLI. */
  matchProcess(command: string): boolean

  /** Command line to type into a fresh PTY. If `resumeSessionId` is set
   *  and the agent supports resume, return e.g. `claude --resume <id>`;
   *  otherwise return the bare invocation. */
  spawnCommand(opts: { cwd: string; resumeSessionId?: string | null }): string

  /** Best-effort: given a process pid + cwd, return the conversation
   *  id the process is currently in. Return null if unsupported or
   *  unresolvable. Called per-process during discovery — must be fast
   *  (single lsof scan is fine). */
  resolveSessionForPid?(pid: number, cwd: string | null): Promise<string | null>

  /** List on-disk past sessions. Used by the session browser. Empty
   *  array if the agent has no resumable session model or we can't
   *  read its storage. */
  listSessions?(opts?: { limit?: number }): Promise<AgentSession[]>

  /** Read the persisted conversation for a session id. Returns the
   *  raw bytes (typically JSONL) that the conversation viewer renders.
   *  Null if unsupported. */
  readConversation?(sessionId: string): Promise<string | null>

  /** Resolve the on-disk file path for a session id, given an optional
   *  cwd hint. Used by the conversation viewer to display the path. */
  resolveConversationPath?(sessionId: string, cwd?: string): Promise<string | null>
}

/** Helper used by the new-tab UI to pick which agents to offer. An
 *  adapter is "available" iff its binary exists in PATH. */
export interface AdapterAvailability {
  name: string
  displayName: string
  available: boolean
  binaryPath: string | null
}
