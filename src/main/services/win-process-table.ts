import type { WinTableReadOptions } from './win-process-table-engine'
export type { WinProcess } from './win-process-table-engine'

/** Defer the native worker and Electron logger until a Windows caller actually requests a table. */
export async function readWinProcessTable(opts?: WinTableReadOptions) {
  if (process.platform !== 'win32') return null
  const engine = await import('./win-process-table-engine')
  return engine.readWinProcessTable(opts)
}

/** Legacy CIM query and parser for consumers of the four-field 549 format. */
export const WIN32_PROCESS_QUERY =
  'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'

export interface Win32ProcessRow {
  pid: number
  ppid: number
  /** Image name as Windows reports it (`claude.exe`, `cmd.exe`). */
  name: string
  /** Full command line; empty when Windows withholds it (another user's process). */
  command: string
}

export function parseWin32Processes(raw: string): Win32ProcessRow[] {
  const obj = JSON.parse(raw) as unknown
  const list = (Array.isArray(obj) ? obj : [obj]) as Array<{ ProcessId?: unknown; ParentProcessId?: unknown; Name?: unknown; CommandLine?: unknown }>
  const rows: Win32ProcessRow[] = []
  for (const r of list) {
    if (typeof r?.ProcessId !== 'number') continue
    rows.push({
      pid: r.ProcessId,
      ppid: typeof r.ParentProcessId === 'number' ? r.ParentProcessId : 0,
      name: typeof r.Name === 'string' ? r.Name : '',
      command: typeof r.CommandLine === 'string' ? r.CommandLine : '',
    })
  }
  if (!rows.length) throw new Error('Win32_Process returned no rows')
  return rows
}

export async function readWin32Processes(opts?: WinTableReadOptions): Promise<Win32ProcessRow[]> {
  const table = await readWinProcessTable(opts)
  if (!table) throw new Error('Windows process table unavailable')
  return table.rows.map(({ pid, ppid, name, commandLine }) => ({ pid, ppid, name, command: commandLine ?? '' }))
}

/** The file name of a command line's argv[0] (quoted or not, either separator). */
function argv0Name(command: string): string {
  const m = command.match(/^\s*(?:"([^"]+)"|(\S+))/)
  return (m?.[1] ?? m?.[2] ?? '').split(/[/\\]/).pop() ?? ''
}

/** The Claude desktop app is a claude.exe too (installed under AnthropicClaude\ or WindowsApps\), and so is each of
 *  its Electron children (`--type=renderer`, `--type=gpu-process`). None of them is Claude Code. */
const CLAUDE_DESKTOP = /[/\\](?:AnthropicClaude|WindowsApps)[/\\]|\s--type=/i

/** Claude Code on Windows: a claude.exe that is not the desktop app, or Node running Claude Code's cli.js (an npm
 *  install). `name` is the image name when the CIM table gave one, else argv[0]'s file name. */
export function isWin32ClaudeCode(row: Pick<Win32ProcessRow, 'name' | 'command'>): boolean {
  if (/[/\\]@anthropic-ai[/\\]claude-code[/\\]/i.test(row.command)) return true
  return /^claude\.exe$/i.test(row.name || argv0Name(row.command)) && !CLAUDE_DESKTOP.test(row.command)
}

/**
 * The agent a Windows process is, as the ps-based walk's `comm` would name it: `claude` for Claude Code
 * (isWin32ClaudeCode), `codex` for codex.exe or Node running @openai/codex, otherwise the image name without `.exe`.
 * 549 r2: a claude.exe that is NOT Claude Code (the desktop app, its Electron children) is `claude-desktop`, never the
 * bare image name, which would read as `claude` again to the walk's matcher.
 */
export function win32AgentComm(row: Pick<Win32ProcessRow, 'name' | 'command'>): string {
  if (isWin32ClaudeCode(row)) return 'claude'
  const image = row.name || argv0Name(row.command)
  if (/^claude\.exe$/i.test(image)) return 'claude-desktop'
  if (/^codex\.exe$/i.test(image) || /[/\\]@openai[/\\]codex[/\\]/i.test(row.command)) return 'codex'
  return row.name.replace(/\.exe$/i, '')
}

/** For callers that hold only a command line (agent-adapters' matchers). */
export function win32ClaudeCodeCommand(command: string): boolean {
  return isWin32ClaudeCode({ name: '', command })
}
