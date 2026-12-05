import { leaves, type LeafNode } from '../../shared/splitTree'
import type { TerminalTab } from '../stores/terminalStore'

/**
 * hr-live-2 §9 (revised): a sidebar row is named for what it is, never a duplicate of its project.
 *
 *   one order for every row (founder: a user rename always wins):
 *   user title (human-set rename) → agent identity name → running command (`npm run dev`, `vite`, `ssh host`)
 *   → `Terminal · <folder>` when the folder differs from the project root → `Terminal`
 *   (an agent or view with none of these keeps its tab title)
 *
 * Never the raw prompt (`alexmorgan@Morgans-MBP:~/Work/…`), and a derived name never repeats the project name — but a
 * name the human typed is shown as typed. The foreground
 * command is what the shell reports as the pane's OSC title while a command runs; at a prompt that title is the
 * prompt string (or the cwd), which is exactly what is filtered out here.
 */
export interface SidebarLabelContext { projectPath?: string | null; projectName?: string | null }

export function sidebarTabLabel(tab: Pick<TerminalTab, 'title' | 'tree' | 'cwd' | 'userRenamed' | 'graphRun'>, ctx: SidebarLabelContext = {}): string {
  if (tab.graphRun) return tab.graphRun.nodeId.replace(/[_-]/g, ' ')
  const lv = leaves(tab.tree)
  const first = lv[0]
  // 1. A human rename wins over everything, identity included.
  const userTitle = humanTitle(tab, lv)
  if (userTitle) return userTitle
  if (!first || !lv.every(isTerminalPane)) return agentOrViewName(tab, first, ctx)
  const notProject = (s: string | undefined | null) => !!s && !sameName(s, ctx.projectName)
  if (first.paneKind === 'ssh' && first.sshTarget) return `ssh ${first.sshTarget}`
  const command = foregroundCommand(first.title ?? tab.title, first.cwd ?? tab.cwd)
  if (command && notProject(command)) return command
  const cwd = first.cwd ?? tab.cwd
  const folder = basename(cwd)
  if (folder && !samePath(cwd, ctx.projectPath) && notProject(folder)) return `Terminal · ${folder}`
  return 'Terminal'
}

/** The name a human set: a pane's user title, or the tab's own title once the human renamed it. */
function humanTitle(tab: Pick<TerminalTab, 'title' | 'userRenamed'>, lv: LeafNode[]): string | undefined {
  return lv.map(l => l.userTitle?.trim()).find(Boolean) ?? (tab.userRenamed ? tab.title?.trim() || undefined : undefined)
}

/** 2. An agent (or view) without a rename: its identity name, else its tab title (not the project name when avoidable). */
function agentOrViewName(tab: Pick<TerminalTab, 'title' | 'userRenamed'>, first: LeafNode | undefined, ctx: SidebarLabelContext): string {
  const candidates = [first?.agentIdentity?.name, tab.title].map(s => s?.trim())
  return candidates.find(s => !!s && !sameName(s, ctx.projectName)) ?? candidates.find(Boolean) ?? 'untitled'
}

const isTerminalPane = (l: LeafNode) => l.paneKind === undefined || l.paneKind === 'shell' || l.paneKind === 'ssh'

const SHELLS = /^-?(zsh|bash|fish|sh|dash|ksh|tcsh|login|nu|pwsh)$/i
/** The OSC title when it names a running command; undefined when it is a prompt, a path, or a bare shell. */
export function foregroundCommand(title: string | undefined | null, cwd?: string | null): string | undefined {
  const t = title?.trim()
  if (!t) return undefined
  if (/^[^\s@/]+@[^\s:]+(:|\s|$)/.test(t)) return undefined // user@host:~/path — a prompt
  if (/^[~/]/.test(t) || /^[A-Za-z]:\\/.test(t)) return undefined // a path (the cwd)
  if (SHELLS.test(t)) return undefined
  if (cwd && (t === cwd || t === basename(cwd))) return undefined
  return t
}

/** Last path segment, tolerant of a trailing slash; empty for a root or empty path. */
export function basename(path: string | undefined | null): string {
  if (!path) return ''
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

const samePath = (a?: string | null, b?: string | null) => !!a && !!b && a.replace(/[\\/]+$/, '') === b.replace(/[\\/]+$/, '')
const sameName = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
