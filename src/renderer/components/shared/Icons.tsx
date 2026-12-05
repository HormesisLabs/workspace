import type { SVGProps } from 'react'

type IconSize = 'xs' | 'sm' | 'md' | 'lg'

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: IconSize
}

const SIZE: Record<IconSize, string> = {
  xs: 'w-3 h-3',
  sm: 'w-3.5 h-3.5',
  md: 'w-4 h-4',
  lg: 'w-5 h-5',
}

/**
 * Base wrapper for stroke-style icons. Modeled after BirdBite's `Icons.tsx`:
 * 24×24 viewBox, currentColor stroke, rounded line caps + joins, no fill.
 * Every workspace icon should funnel through this so they share visual weight.
 *
 * Never inline raw `<svg>` paths in feature code — add a new named export here.
 * Never use emojis as functional icons — see DESIGN_PRINCIPLES.md §7.
 */
function Icon({ size = 'sm', className = '', children, ...props }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      className={`${SIZE[size]} ${className}`}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {children}
    </svg>
  )
}

// ── Project / structure ──────────────────────────────────────────────────

/** Default project icon — a folder. Used in the sidebar and quick-switcher. */
export function ProjectIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Icon>
  )
}

/** A subtler alternative — a small rounded square outline. */
export function SquareIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
    </Icon>
  )
}

/** Branch / git node — used for git-aware project rows. */
export function BranchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6" cy="6" r="2" />
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="12" r="2" />
      <path d="M6 8v8M8 6h4a4 4 0 0 1 4 4v0" />
    </Icon>
  )
}

// ── Navigation ───────────────────────────────────────────────────────────

export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m9 6 6 6-6 6" />
    </Icon>
  )
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  )
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m15 6-6 6 6 6" />
    </Icon>
  )
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Icon>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  )
}

// ── Actions ──────────────────────────────────────────────────────────────

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Icon>
  )
}

export function SettingsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06A2 2 0 1 1 4.27 16.96l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </Icon>
  )
}

// ── Sidebar action icons ────────────────────────────────────────────────

/** Calendar icon for Daily action row. */
export function CalendarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M3 10h18M8 2v4M16 2v4" />
    </Icon>
  )
}

/** Circle-exclamation icon for Issues action row. */
export function IssuesIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4.5M12 16v.5" />
    </Icon>
  )
}

/** Clock icon for Claude sessions. */
export function HistoryIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </Icon>
  )
}

/**
 * Sort order — descending bars. Marks the control that opens a list's
 * ordering + view menu (the sidebar section headers).
 *
 * Bars rather than the more common arrow-with-lines: the menu it opens sets
 * WHICH ordering, not a direction, and an arrow glyph promises a
 * reverse-this-now toggle the menu does not offer.
 */
export function SortIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 7h14" />
      <path d="M5 12h9" />
      <path d="M5 17h5" />
    </Icon>
  )
}

/** Folder icon for project switcher flyout in collapsed rail. */
export function FolderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9L9.07 3.4A2 2 0 0 0 7.41 2.5H4a2 2 0 0 0-2 2v13.5A2 2 0 0 0 4 20Z" />
    </Icon>
  )
}

/** Sidebar toggle — two-panel layout icon (like Claude's sidebar toggle). */
export function SidebarToggleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
    </Icon>
  )
}

// ── Sidebar ─────────────────────────────────────────────────────────────

/** Panel-collapse icon — a sidebar docking into the left edge. */
export function PanelLeftCloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
      <path d="m16 15-3-3 3-3" />
    </Icon>
  )
}

/** Panel-expand icon — a sidebar opening from the left edge. */
export function PanelLeftOpenIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
      <path d="m14 9 3 3-3 3" />
    </Icon>
  )
}

// ── Status / kind ────────────────────────────────────────────────────────

export function ShellIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m4 7 6 5-6 5M12 17h8" />
    </Icon>
  )
}

export function TerminalIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M13 15h4" />
    </Icon>
  )
}

// ── Tab-group preset glyphs ──────────────────────────────────────────────
// One stroke glyph per preset in shared/group-presets. These replace the
// first cut's emoji (which violated §7 and were the only full-colour pixels
// in a muted sidebar): same 1.6-stroke language as every other icon, tinted
// via currentColor exactly like the folder they stand in for — the group's
// COLOUR keeps encoding identity, the GLYPH encodes the category.

/** Lead — the crown: the orchestrating agent. */
export function CrownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 18h16M4 18 3 8l5.5 3.5L12 5l3.5 6.5L21 8l-1 10" />
    </Icon>
  )
}

/** Frontend — a browser layout: chrome bar + sidebar + canvas. */
export function LayoutIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M9.5 9v11" />
    </Icon>
  )
}

/** 359 N1: open in the full view — two arrows out to opposite corners (the dock's agent as its own full tab). */
export function FullViewIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
    </Icon>
  )
}

/** Backend — stacked server racks. */
export function ServerIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4" y="4.5" width="16" height="6" rx="1.5" />
      <rect x="4" y="13.5" width="16" height="6" rx="1.5" />
      <path d="M7.5 7.5h.01M7.5 16.5h.01" />
    </Icon>
  )
}

/** Testing — the flask. */
export function FlaskIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.5 3h5M10.5 3v5.2l-5.1 8.9A2.4 2.4 0 0 0 7.5 20.5h9a2.4 2.4 0 0 0 2.1-3.4l-5.1-8.9V3M8 14.5h8" />
    </Icon>
  )
}

/** Infra — building blocks, one being placed. */
export function BlocksIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="13" width="7" height="7" rx="1" />
      <rect x="13.5" y="13" width="7" height="7" rx="1" />
      <rect x="8.5" y="3.5" width="7" height="7" rx="1" />
    </Icon>
  )
}

/** Research — the magnifier. */
export function MagnifierIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5.5 5.5" />
    </Icon>
  )
}

/** Marketing — the megaphone. */
export function MegaphoneIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 10.5v3a1.5 1.5 0 0 0 1.5 1.5H7l5 4.5v-15L7 9H4.5A1.5 1.5 0 0 0 3 10.5ZM16 9.5a4.5 4.5 0 0 1 0 5" />
    </Icon>
  )
}

/** Design — the pencil. */
export function PencilIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m4 20 .9-3.6L16.2 5.1a2.05 2.05 0 0 1 2.9 2.9L7.8 19.3 4 20ZM14.5 6.8l2.9 2.9" />
    </Icon>
  )
}

/** Docs — the bound notebook. */
export function BookIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2V5ZM19 16.5H7a2 2 0 0 0-2 2M9 7h6" />
    </Icon>
  )
}

/** Ops — the pulse line: monitoring, incidents. (Also the most hormetic
 *  glyph in the set — load, response, adaptation.) */
export function PulseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 12.5h4l2.5-6.5 4.5 12 2.5-5.5H21" />
    </Icon>
  )
}

const GROUP_PRESET_GLYPHS: Record<string, (props: IconProps) => React.JSX.Element> = {
  lead: CrownIcon,
  frontend: LayoutIcon,
  backend: ServerIcon,
  testing: FlaskIcon,
  infra: BlocksIcon,
  research: MagnifierIcon,
  marketing: MegaphoneIcon,
  design: PencilIcon,
  docs: BookIcon,
  ops: PulseIcon,
}

export function hasGroupPresetGlyph(name: string | null | undefined): boolean {
  return !!name && !!GROUP_PRESET_GLYPHS[name.trim().toLowerCase()]
}

/** The glyph for a preset group name (case-insensitive), or null for custom
 *  groups — callers fall back to the colour-tinted folder. */
export function GroupPresetIcon({ name, ...props }: IconProps & { name: string }) {
  const Glyph = GROUP_PRESET_GLYPHS[name.trim().toLowerCase()]
  return Glyph ? <Glyph {...props} /> : null
}

/** Generic group glyph (three stacked layers), the fallback for custom group names. */
export function LayersIcon(props: IconProps) {
  return <Icon {...props}>
    <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" />
    <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" />
    <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />
  </Icon>
}

/** The one group glyph, shared by the sidebar tree and the Home map (152 §3): the preset glyph for
 *  Lead / Frontend / Backend / Testing / Infra / Research / Marketing / Design / Docs / Ops, and the
 *  generic layers glyph for any other name. `Leads` and `@leadership` are the Lead group. */
export function groupIcon(name: string | null | undefined): (props: IconProps) => React.JSX.Element {
  const key = (name ?? '').trim().toLowerCase().replace(/^@/, '')
  return GROUP_PRESET_GLYPHS[key === 'leads' || key === 'leadership' ? 'lead' : key] ?? LayersIcon
}
export function GroupIcon({ name, ...props }: IconProps & { name: string | null | undefined }) {
  const Glyph = groupIcon(name)
  return <Glyph {...props} />
}

/** Workspace logo (caduceus-style spiral) lives in `Sigil.tsx` —
 *  re-exported here so feature code can import everything from one place. */
export { Sigil } from './Sigil'

/** Agent workflow: one node branching into two visible workers. */
export function AgentGraphIcon(props: IconProps) {
  return <Icon {...props}>
    <rect x="2" y="9" width="5" height="6" rx="1" />
    <rect x="17" y="2" width="5" height="6" rx="1" />
    <rect x="17" y="16" width="5" height="6" rx="1" />
    <path d="M7 12h5M12 5v14M12 5h5M12 19h5" />
  </Icon>
}

/** Judge card (J1) — a gavel: a taste decision waiting on the human. Drawn on
 *  the Lucide grid so it sits with the rest of the set. */
export function JudgeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m14 13-7.5 7.5a2.1 2.1 0 0 1-3-3L11 10" />
      <path d="m16 16 6-6" />
      <path d="m8 8 6-6" />
      <path d="m9 7 8 8" />
      <path d="m21 11-8-8" />
    </Icon>
  )
}

/** Raised hand — `waits-human` (Home §18.2): a pending human action. Rides in
 *  the alert pill on cards and rows. */
export function HandIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M18 11V6a2 2 0 0 0-4 0v1" />
      <path d="M14 10V4a2 2 0 0 0-4 0v2" />
      <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
      <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
    </Icon>
  )
}

// ── Agent surfaces (§18.2 `surface` + viewer kinds) ─────────────────────

/** A window with an arrow: something an agent exposes to open from its card. */
export function SurfaceIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18" />
      <path d="M10 17l3-3-3-3" />
    </Icon>
  )
}
/** Document viewer kind (Lucide file-text). */
export function FileTextIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M14 3v5h5" /><path d="M9 13h6" /><path d="M9 17h6" />
    </Icon>
  )
}
/** Media viewer kind (Lucide image). */
export function ImageIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="9" r="1.5" />
      <path d="m21 16-5-5-8 8" />
    </Icon>
  )
}
/** 563: play a video (judge card). */
export function PlayIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" />
    </Icon>
  )
}
/** 563: pause a video (judge card). */
export function PauseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="6" y="4.5" width="4" height="15" rx="1" fill="currentColor" />
      <rect x="14" y="4.5" width="4" height="15" rx="1" fill="currentColor" />
    </Icon>
  )
}
/** 563: this side's sound is on (judge video pair). */
export function SpeakerIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4z" />
      <path d="M15.5 9a4.5 4.5 0 0 1 0 6" />
      <path d="M18.5 6.5a8 8 0 0 1 0 11" />
    </Icon>
  )
}
/** 563: this side is muted (judge video pair). */
export function SpeakerOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 9.5h3.5L12 5v14l-4.5-4.5H4z" />
      <path d="m16 9.5 5 5" />
      <path d="m21 9.5-5 5" />
    </Icon>
  )
}
/** Table viewer kind. */
export function TableIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18" /><path d="M3 15h18" /><path d="M10 4v16" />
    </Icon>
  )
}
/** Live view kind (Lucide activity). */
export function ActivityIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M22 12h-4l-3 8-4-16-3 8H2" />
    </Icon>
  )
}

/** Global workspace destination, visually distinct from individual graphs. */
export function HomeIcon(props: IconProps) {
  return <Icon strokeWidth={1.9} {...props}><path d="M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z" /></Icon>
}

// ── Pane archive ─────────────────────────────────────────────────────────

/** An archive box — a pane that holds no process but keeps its conversation.
 *  Shown in a tab row's dot slot and on the archived-pane placeholder. */
export function ArchiveIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {label && <title>{label}</title>}
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4" />
    </Icon>
  )
}

/** Interrupted (GUIDELINES §18.2): a circle broken by a diagonal gap, in the
 *  error hue — the agent-state family's "its turn was cut off by a restart".
 *  Shown as a trailing badge on the tab row, on the Home tile and in the
 *  status bar's Interrupted chip. */
export function InterruptedIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {label && <title>{label}</title>}
      {/* Two arcs of one circle, the gap running top-left to bottom-right. */}
      <path d="M8.5 5.2A7.5 7.5 0 0 1 18.8 15.5" />
      <path d="M15.5 18.8A7.5 7.5 0 0 1 5.2 8.5" />
    </Icon>
  )
}

/** Account move (GUIDELINES §18.1, Lucide `arrow-left-right`): a session
 *  changing subscription account. On the Home tile's pending-move chip and in
 *  the Activity inspector; accent while queued, faint once it is running. */
export function AccountMoveIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {label && <title>{label}</title>}
      <path d="M8 3 4 7l4 4" />
      <path d="M4 7h16" />
      <path d="m16 21 4-4-4-4" />
      <path d="M20 17H4" />
    </Icon>
  )
}

/** A subscription account (Lucide `circle-user-round`): the badge next to an
 *  account's name on cards and chips, so the name reads as an account. */
export function AccountIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {label && <title>{label}</title>}
      <path d="M18 20a6 6 0 0 0-12 0" />
      <circle cx="12" cy="10" r="4" />
      <circle cx="12" cy="12" r="10" />
    </Icon>
  )
}

/** A pushpin — an explicit keep-alive: the archive GC leaves this pane alone. */
export function KeepAliveIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {/* <title> is the SVG's own tooltip — the reason it is kept, on hover. */}
      {label && <title>{label}</title>}
      <path d="M9 4h6l-1 6 3 3H7l3-3-1-6ZM12 13v7" />
    </Icon>
  )
}

// ── Accounts ─────────────────────────────────────────────────────────────

/** A gauge with no needle, struck through: an account's usage could not be read (510 r3, founder: "communicated more
 *  shortly or through icons"). The sentence and what to do are its label and the chip's hover. */
export function UsageUnreadIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {label && <title>{label}</title>}
      <path d="M4 17a8 8 0 0 1 16 0" />
      <path d="M5 5l14 14" />
    </Icon>
  )
}

const keyGlyph = () => <><circle cx="8" cy="15" r="4" /><path d="M11 12l8-8M16 7l2 2M14 9l2 2" /></>

/** A key: the account's folder is not signed in (510 r3). */
export function SignInKeyIcon({ label, ...props }: IconProps & { label?: string }) {
  return (
    <Icon role={label ? 'img' : undefined} aria-label={label} {...props}>
      {label && <title>{label}</title>}
      {keyGlyph()}
    </Icon>
  )
}

/** A key: the shared keys, on the sidebar's Keys row and rail button (N6, 359). Was the layers glyph, which is also the
 *  generic group's (groupIcon) and said nothing about keys. */
export function KeyIcon(props: IconProps) {
  return <Icon {...props}>{keyGlyph()}</Icon>
}
