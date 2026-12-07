import { PanePendingAsk } from './PanePendingAsk'
import { ModelDialog } from './ModelDialog'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ProjectGlyph, useTabProject } from '../shared/ProjectGlyph'
import { ProviderMark } from '../shared/ProviderMark'
import { InboxChip } from '../shared/InboxChip'
import { FreshStartChip } from './FreshStartChip'
import { Terminal, type IMarker, type IDecoration } from '@xterm/xterm'
import { terminalFitKey } from './terminal-fit-key'
import { isAtBottom, preserveViewport } from '../../lib/terminal-viewport'
import { pauseHiddenSelectionDraw, setTerminalOwnerVisible, revealHiddenTerminal } from '../../lib/hidden-terminal-draw'
import { canRestoreTerminalFocus, FOCUS_TERMINAL_EVENT, takeTerminalFocusRequest } from '../../lib/terminal-focus'
import { createTerminalInputDiagnostics } from '../../lib/terminal-input-diagnostics'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { ImageAddon } from '@xterm/addon-image'
import { WebglAddon } from '@xterm/addon-webgl'
import { loadTerminalPrefs } from '../../lib/terminal-prefs'
import { useTerminalStore } from '../../stores/terminalStore'
import { scheduleBootTask, type BootToken } from '../../lib/boot-scheduler'
import { markKeyInput, markOutput } from '../../lib/perf-probe'
import { assembleWrappedCandidates, type LinkHit, type LinkCandidate } from '../../lib/link-wrap'
import { acquireHiddenReplaySlot } from '../../lib/replay-gate'
import { scrubTerminalQueries } from '../../lib/terminal-queries'
import { hasVisibleText, journalBeforeSession } from '../../lib/journal-replay'
import {
  unseenLineCount,
  hasUnseenOutput,
  evaluateUnseen,
  canRecordBoundary,
  type BufferKind,
} from '../../lib/unseen'
import { findAltScreenSafeCutoff } from '../../lib/alt-screen'
import { shouldOfferJournal } from '../../lib/scrollback-reach'
import {
  classifyWheel,
  newWheelState,
  wheelLines,
} from '../../lib/wheel-scroll'
import { deliverWheel } from './wheel-delivery'
import { PaneHistoryOverlay } from '../shared/PaneHistoryOverlay'
import {
  TerminalContextMenu,
  type Action as TerminalContextAction,
} from './TerminalContextMenu'
import { swatchForColorId } from '../../../shared/tabColors'
import { FEATURES } from '../../../shared/feature-flags'
import { PaneCliMissing } from './PaneCliMissing'
import { isAgentKind } from '../../utils/splitTree'
import { hasAgentFramePaint, PAINT_CARRY_CHARS } from '../../../shared/agent-paint'
import { VIEWER_OPEN_EXTS, SOURCE_EDIT_EXTS, isRecognizedExt } from '../../../shared/safe-paths'
import { ejectPaneToNewTab } from '../../lib/eject-pane'
import { isMac, kbd } from '../../lib/platform'
import { moveAgentWhenIdle, moveAgentWithConfirm } from '../../lib/move-agent'
import '@xterm/xterm/css/xterm.css'

// WebGL renderer — focus-gated (Task #39, 2026-05-17):
// WebGL gives crisper retina text and faster paints, but stacking one
// context per pane thrashed the GPU (browsers cap ~16 contexts; even
// well under that, the compositor backpressure dropped scrollback and
// made typing laggy). The fix: attach WebGL ONLY to panes in the active
// tab; detach when the tab is backgrounded. A typical workspace then
// holds 1–4 contexts max regardless of how many tabs exist.
//
// Rules for keeping it stable:
//   1. Keep a ref to the addon (webglRef) so we can dispose on detach
//      and call clearTextureAtlas() after resizes.
//   2. clearTextureAtlas() after every cols/rows change — moved cells
//      can render with their old atlas slot otherwise (the "warbled
//      text" bug).
//   3. Recover real context loss by disposing + re-attaching on the
//      next frame. Cap retries at 3 per attach session.
//   4. On visibility=false → detach. On visibility=true (and term
//      already opened) → re-attach. Initial open() attaches inline
//      since open() only runs when visible.

/** How long the resume waits for a visible pane to report its real geometry
 *  before firing anyway. Long enough for a normal mount+fit, short enough that
 *  a pane which never fits still resumes promptly. */
const GEOMETRY_GATE_TIMEOUT_MS = 2000

/** How long we wait for a confirmed-live agent to answer the repaint nudge.
 *  On expiry the curtain STAYS UP — this gate never reveals by itself. */
const REPAINT_WAIT_MS = 2500

/** The spawn curtain lifts only once the agent's paint has SETTLED: this long
 *  with no PTY output, and xterm done parsing what it was given. A restored
 *  agent's reveal is a burst — buffer flush, fit resize, a nudge, a second
 *  resize — and uncovering between bursts showed its history scrolling past. */
const CURTAIN_SETTLE_MS = 350

/** Ceiling on how long a visible, painted agent stays covered while its output
 *  keeps coming (a chatty agent never goes quiet). Counts only while visible. */
const CURTAIN_MAX_MS = 9000

/** How often the mouse-reporting badge re-checks whether the program that
 *  enabled reporting is still alive. Costs a process walk, and an orphaned
 *  terminal stays orphaned, so this is deliberately slow. */
const ORPHAN_PROBE_MS = 5000

/**
 * Slice size for the chunked replay write.
 *
 * THE CHUNKING IS THE FIX FOR FIRST-OPEN LATENCY, not a cap on how much is
 * replayed. An earlier version did both — chunked AND truncated to 256 KB —
 * and the truncation was pure loss: it threw away history that was sitting on
 * disk, which the human only discovers much later, when they scroll back
 * looking for something and it is not there. Latency is annoying and
 * recoverable; missing history is not.
 *
 * So the full journal is replayed, 64 KB per frame. The first screenful paints
 * on the first frame and the rest streams in behind it; xterm's parser is
 * O(bytes), so an 8 MB journal costs ~130 frames of background work rather
 * than one multi-second block. Nothing waits on it — the live PTY flush is
 * sequenced after via the completion callback.
 */
const REPLAY_CHUNK_BYTES = 64 * 1024

/** The modes a full-screen app turns on and an abnormal exit leaves on: mouse
 *  tracking (1000/1002/1003), its encodings (1005/1006/1015), focus reporting
 *  (1004) and application cursor keys (DECCKM). Left set, the now-foreground
 *  shell receives mouse movement as escape sequences — which is the "moving the
 *  mouse types unicode garbage" report. Writing these only rewrites xterm's
 *  LOCAL mode state; nothing is sent to the PTY, and a legitimate TUI simply
 *  re-sets what it wants. Resetting modes that are already off is harmless, so
 *  every path errs toward resetting. */
const INPUT_MODE_RESET =
  '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1l'

/** Is xterm currently reporting mouse events to the program? Read from xterm's
 *  own mode state rather than inferred from the byte stream, so the indicator
 *  reflects reality even if we missed the sequence that set it. */
export function isMouseReportingActive(term: Pick<Terminal, 'modes'>): boolean {
  const mode = term.modes?.mouseTrackingMode
  return !!mode && mode !== 'none'
}

/** Timing for the first-open path, tagged so it's greppable in the log. */
function perfLog(paneId: string | undefined, step: string, data: Record<string, number>): void {
  const parts = Object.entries(data)
    .map(([k, v]) => `${k}=${Math.round(v)}`)
    .join(' ')
  console.debug(`[perf][pane ${paneId ?? '?'}] ${step} ${parts}`)
}

/**
 * A byte tail can begin mid-escape-sequence, which xterm then eats as garbage —
 * the same defect that garbled the truncated pre-open buffer. Start the replay
 * at the first line break instead, so the parser never gets half a sequence.
 * A payload with no newline at all is returned unchanged rather than dropped.
 */
export function safeReplayStart(journal: string): string {
  if (!journal) return ''
  const nl = journal.indexOf('\n')
  return nl >= 0 && nl < journal.length - 1 ? journal.slice(nl + 1) : journal
}

/** Write a large payload to xterm in frame-sized slices, so the first screenful
 *  paints immediately instead of after the whole journal is parsed. */
function writeChunked(
  term: Terminal,
  payload: string,
  cancelled: () => boolean,
  done: () => void,
  /** Runs when the replay is ABANDONED mid-stream (unmount) — the hook for
   *  releasing a replay-gate slot without writing completion trailers. */
  onAbort?: () => void,
): void {
  let i = 0
  const step = () => {
    if (cancelled()) {
      onAbort?.()
      return
    }
    try {
      const end = Math.min(i + REPLAY_CHUNK_BYTES, payload.length)
      term.write(payload.slice(i, end))
      i = end
    } catch {
      return done()
    }
    if (i >= payload.length) return done()
    requestAnimationFrame(step)
  }
  step()
}

interface Props {
  sessionId: string
  /** Persistent leaf paneId — used to key the scrollback journal so a
   *  pane's history survives restarts. Optional because legacy callers
   *  may not have it; without it, no replay happens. */
  paneId?: string
  /** Pane kind — drives whether we replay scrollback on open. We skip
   *  replay for kinds whose normal output uses alt-screen mode (vim-
   *  style TUIs): claude / codex restore conversation state themselves
   *  via --resume, and replaying their raw byte stream leaves xterm in
   *  a corrupted alt-screen state. Shell/SSH panes still benefit from
   *  replay because their output is main-screen and rarely uses TUI
   *  escapes. */
  paneKind?: 'shell' | 'claude' | 'codex' | 'antigravity' | 'ssh'
  /** Working directory the PTY was spawned in — used to resolve
   *  relative file:line:col links surfaced by terminal output. */
  cwd?: string
  /** Tab id this pane belongs to — needed for rename/color IPC. Optional
   *  for legacy callers; without it those actions silently no-op. */
  tabId?: string
  /** User-supplied label for this pane. Shown as a corner badge so the
   *  user can tell panes apart (especially in splits). */
  userTitle?: string | null
  /** User-supplied palette color id. Drives the corner-badge swatch + the
   *  current selection state in the context menu. */
  colorId?: string | null
  /** The Claude conversation id this pane is attached to. Lets us open the
   *  read-only in-process-subagent view for this exact session. */
  claudeSessionId?: string | null
  /** Fleet membership for this pane. `fleetRole` 'chief' gets a one-click
   *  "Tile fleet" chip; both roles get a "Remove from fleet" context item. */
  fleetId?: string | null
  fleetRole?: 'chief' | 'worker' | null
  visible: boolean
  /** True when this pane lives in a split — gates the right-click "Eject to
   *  new tab" item (a lone pane is already its own tab). */
  canEject?: boolean
  /** True when this is the tab's ACTIVE pane. In a split every pane shares the
   *  tab's `visible`, so pane-scoped window shortcuts (⌘F find, ⌘⇧↑ history)
   *  must additionally gate on this — otherwise they fire in every pane at
   *  once. Defaults to true so single-pane / legacy callers are unaffected. */
  active?: boolean
  onTitleChange?: (title: string) => void
}

// Hormesis palettes for xterm. Two variants of the same identity:
//   - DARK_THEME:  warm near-black ground, warm cream text. The default.
//   - LIGHT_THEME: warm cream ground, warm charcoal text. "Linen + ink".
//     Same amber accent, ANSI colors slightly darkened so they read on cream.
// ANSI hues keep recognizable identity (red = red, green = green) but every
// channel is biased toward the warm tint so the terminal never reads as
// cold blue/lavender like Tokyo Night.
// Overscroll-to-open-history tuning. GAP: a pause this long ends a wheel
// gesture — macOS momentum ticks arrive far closer together than a human can
// re-flick, so this cleanly separates "still coasting" from "pulled again".
// OPEN_PX: deliberate upward travel required once already at the top.
const OVERSCROLL_GESTURE_GAP_MS = 250
const OVERSCROLL_OPEN_PX = 240
/** How long the "history is in the journal" offer stays up after the pull that
 *  earned it. Long enough to read and click, short enough not to become part of
 *  the furniture. */
const JOURNAL_OFFER_MS = 8_000

const DARK_THEME = {
  background: '#0F0F0E',
  foreground: '#F8F2E8',
  cursor: '#D4A574',
  cursorAccent: '#0F0F0E',
  selectionBackground: '#3C3A35',
  black: '#181816',
  red: '#D67878',
  green: '#9DAF6B',
  yellow: '#D4A574',
  blue: '#7B95B3',
  magenta: '#C2A0B8',
  cyan: '#8FB8B3',
  white: '#C8C2B8',
  brightBlack: '#4A4842',
  brightRed: '#E08989',
  brightGreen: '#B0C480',
  brightYellow: '#E5BC85',
  brightBlue: '#95ADC8',
  brightMagenta: '#D4B5CA',
  brightCyan: '#A6CCC8',
  brightWhite: '#F8F2E8',
} as const

const LIGHT_THEME = {
  background: '#F8F2E8',          // warm cream
  foreground: '#2A2825',          // warm charcoal
  cursor: '#B58754',              // darker gold for contrast
  cursorAccent: '#F8F2E8',
  selectionBackground: '#E0D4B8',
  black: '#3A3833',
  red: '#A85050',
  green: '#6B8040',
  yellow: '#B58754',
  blue: '#5A7088',
  magenta: '#8A6080',
  cyan: '#5A8080',
  white: '#7A7468',
  brightBlack: '#5A574F',
  brightRed: '#C26060',
  brightGreen: '#7E9050',
  brightYellow: '#C29764',
  brightBlue: '#6B82A0',
  brightMagenta: '#A07896',
  brightCyan: '#6E9696',
  brightWhite: '#2A2825',
} as const

function currentThemeObj() {
  return document.documentElement.getAttribute('data-theme') === 'light'
    ? LIGHT_THEME
    : DARK_THEME
}

// Font family + size + line-height are now user-configurable via Settings
// (Appearance tab). Defaults live in src/renderer/lib/terminal-prefs.ts and
// match what we previously hardcoded — Nerd Font preferred so Powerlevel10k
// / Starship glyphs render correctly.

interface PaneApi {
  open: () => void
  refit: () => void
  isOpened: () => boolean
  attachWebgl: () => void
  detachWebgl: () => void
}

export function TerminalPane({ sessionId, paneId, paneKind, cwd, tabId, userTitle, colorId, claudeSessionId, fleetId, fleetRole, visible, canEject, active = true, onTitleChange }: Props) {
  // HW#111: the project glyph in the identity chip.
  const chipProject = useTabProject(tabId)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputDiagnosticsRef = useRef<ReturnType<typeof createTerminalInputDiagnostics> | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const lastFitKeyRef = useRef<string | null>(null)
  const searchRef = useRef<SearchAddon | null>(null)
  const [screenMissing, setScreenMissing] = useState(true)
  const webglRef = useRef<WebglAddon | null>(null)
  const linkProviderRef = useRef<{ dispose: () => void } | null>(null)
  const unsubOutputRef = useRef<(() => void) | null>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  // Mirrors `visible` for closures set up once at mount that would otherwise
  // read a stale prop: the ResizeObserver (so a window resize skips refitting
  // HIDDEN panes — otherwise every mounted pane across every tab/project refits
  // at once, making whole-window resize janky) and the WebGL onContextLoss
  // handler (so we don't re-attach WebGL on a hidden pane after Chromium's
  // per-renderer context cap evicts it). Hidden panes catch up via the
  // become-visible effect, which already refits on show.
  const visibleRef = useRef(visible)
  /** Mirror of `active` (this is the tab's activePaneId) for the same reason
   *  visibleRef exists: read inside rAF callbacks and effects bound once. */
  const activeRef = useRef(active)
  activeRef.current = active
  /** Set by the mount effect; flushes this pane's buffered background
   *  output. Called by the visible effect the instant the pane is revealed
   *  so there's no lag catching up on switch — see the hidden-write
   *  throttle in the output handler for the full rationale. */
  const flushHiddenWritesRef = useRef<(() => void) | null>(null)
  /** Token for this pane's staggered boot autocommand. If the pane is
   *  revealed while still queued, the visibility effect promotes it so the
   *  agent you just clicked resumes immediately instead of waiting its turn. */
  const bootTokenRef = useRef<BootToken | null>(null)
  /** Exposed by the mount effect; called by the visible effect when the
   *  user first reveals this pane. Defers xterm DOM attachment until then
   *  so we never parallel-open many panes during startup-restore. */
  const paneApiRef = useRef<PaneApi | null>(null)
  /** Promise resolving to `true` if the trigger call fired this session's
   *  auto-command (i.e. fresh spawn), or `false` if no command was pending
   *  (i.e. we're a renderer remount of a still-live session — the original
   *  TerminalPane already triggered it). Drives the replay path below:
   *  fresh → don't replay agent panes (claude will reprint via --resume);
   *  remount → replay the on-disk journal so visible scrollback returns. */
  const autoCommandFiredRef = useRef<Promise<boolean>>(Promise.resolve(true))

  const [modelDialogOpen, setModelDialogOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [moveTargets, setMoveTargets] = useState<Array<{ id: string; label: string }>>([])
  const [contextMenu, setContextMenu] = useState<
    { x: number; y: number; selection: string } | null
  >(null)
  // Journal-backed history viewer — read-only view of the on-disk scrollback
  // journal. Triggered by ⌘⇧↑ on the visible pane; survives renderer reloads
  // (sleep/wake), alt-screen TUIs, and any in-pane clear/reset escapes.
  const [historyOpen, setHistoryOpen] = useState(false)
  const [deferredHistory, setDeferredHistory] = useState(false)
  // Where the history overlay should land on open: 'top' when reached by
  // scrolling UP past the live buffer (user is chasing the first line),
  // 'bottom' for the ⌘⇧↑ shortcut (latest output first, like a terminal).
  const [historyAtTop, setHistoryAtTop] = useState(false)
  // Overscroll-to-open-history gesture state. A trackpad flick that merely
  // REACHES the top keeps emitting deltaY<0 momentum events after the buffer
  // clamps, so "at top && deltaY<0" alone fires on every ordinary
  // scroll-to-the-start-of-the-chat. We therefore require BOTH:
  //   1. the gesture STARTED while already at the top (a fresh, deliberate
  //      pull — a fling that began mid-buffer is momentum and is ignored), and
  //   2. OVERSCROLL_OPEN_PX of accumulated upward travel within it.
  const overscrollPxRef = useRef(0)
  const lastWheelAtRef = useRef(0)
  const gestureStartedAtTopRef = useRef(false)
  // Which device the wheel stream comes from, and the points of a trackpad
  // gesture not yet turned into a line. See lib/wheel-scroll.
  const wheelStateRef = useRef(newWheelState())
  // "Your history is in the journal" offer. A pane whose live buffer has no
  // reach — an agent holding the alt screen, which is nearly every agent pane
  // (51 of 56 real journals) — looks exactly like a scrollable terminal and
  // silently is not one. Scrolling up there moves CLAUDE's transcript, and when
  // that runs out nothing is behind it. So after a deliberate pull we say where
  // the rest actually is. See lib/scrollback-reach for the measurement; this is
  // the third fix for this symptom and the first that isn't a bigger number.
  const [journalOffer, setJournalOffer] = useState(false)
  const altPullPxRef = useRef(0)
  const lastAltWheelAtRef = useRef(0)
  const journalOfferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Ref mirror of `journalOffer`: the wheel handler is built once at mount and
   *  would otherwise read the state from that first render forever. */
  const journalOfferRef = useRef(false)
  const setJournalOfferBoth = (on: boolean) => {
    journalOfferRef.current = on
    setJournalOffer(on)
  }
  /** Show the offer, and retire it on its own — an affordance that never goes
   *  away becomes chrome the eye stops seeing. Stable identity is not needed:
   *  the wheel handler reaches this through a ref. */
  const showJournalOfferRef = useRef(() => {})
  showJournalOfferRef.current = () => {
    setJournalOfferBoth(true)
    if (journalOfferTimerRef.current) clearTimeout(journalOfferTimerRef.current)
    journalOfferTimerRef.current = setTimeout(() => setJournalOfferBoth(false), JOURNAL_OFFER_MS)
  }
  useEffect(
    () => () => {
      if (journalOfferTimerRef.current) clearTimeout(journalOfferTimerRef.current)
    },
    [],
  )

  // ── Unseen-output boundary ───────────────────────────────────────────
  // When the user switches away (OS window blur, or this pane's tab is
  // backgrounded) we drop an anchored marker on the last line they'd seen.
  // Anything the PTY prints below it arrived while they weren't looking. On
  // return we (a) snap back to the live tail if they were following it, and
  // (b) draw a divider at that boundary plus a floating "jump" button so they
  // can scroll straight to where the new output begins.
  const unseenMarkerRef = useRef<IMarker | null>(null)
  /** The buffer the marker was registered against. `registerMarker` uses
   *  whichever buffer is ACTIVE, and a boundary is only meaningful on its own
   *  buffer — see lib/unseen. */
  const unseenBufferRef = useRef<BufferKind>('normal')
  const unseenDecorationRef = useRef<IDecoration | null>(null)
  const awayRef = useRef({ active: false })
  // Flips true once the user scrolls the boundary into view. The marker then
  // fully retires the moment they reach the live tail again (caught up).
  const boundarySeenRef = useRef(false)
  const [unseenCount, setUnseenCount] = useState(0)
  // "Spawning" curtain — for agent panes (claude/codex), masks the visual
  // noise of the spawn command being typed into the shell and the agent's
  // initial alt-screen setup. Cleared the moment the agent's UI emits box-
  // drawing chars (Claude's prompt frame uses ╭ / ╰; Codex draws a similar
  // frame), or after a quiet-based fallback so a slow / failed spawn (or an
  // agent that never paints box chars) doesn't get stuck behind it.
  const [spawning, setSpawning] = useState(isAgentKind(paneKind))
  // This component attaches a view to a PTY; mounting is not evidence that
  // the provider is starting. A confirmed painted agent needs only a small
  // attachment indicator, never an opaque startup screen over its output.
  const [runningView, setRunningView] = useState(false)
  // Kept mounted briefly after `spawning` flips false so the curtain fades out
  // instead of vanishing (a hard cut flashes). A timer unmounts it post-fade.
  const [curtainMounted, setCurtainMounted] = useState(isAgentKind(paneKind))
  const spawnCurtainClearedRef = useRef(false)
  const curtainPaintSeenRef = useRef(false)
  /** term.write() calls still being parsed while the curtain is up. The
   *  curtain waits for zero so it never uncovers a half-parsed reprint. */
  const curtainParsePendingRef = useRef(0)
  /** Until when the curtain must wait for the first byte after a reset+nudge.
   *  0 = not waiting. Quiet before that byte is an empty screen, not a settled
   *  one. */
  const curtainRepaintDeadlineRef = useRef(0)
  /** The session the curtain state belongs to — see the re-arm effect. */
  const curtainSessionRef = useRef(sessionId)
  /** In-flight guard for the "is the agent already up?" probe, so repeated
   *  visibility flips don't fire a burst of IPCs. */
  const agentUpProbeRef = useRef(false)
  /** True while xterm is reporting mouse events to the program. Drives the
   *  indicator; read from term.modes, never inferred from bytes. */
  const [mouseReporting, setMouseReporting] = useState(false)
  /** True between "we asked a confirmed-live agent to redraw" and its first
   *  bytes arriving. Those bytes are the proof we reveal on. */
  const awaitingRepaintRef = useRef(false)
  /** When the resume command was actually written to the PTY. The quiet
   *  failsafe measures from here, not from mount: a queued pane is silent
   *  because nothing has started yet, which is not a stuck spawn. */
  const autoCommandSentAtRef = useRef(0)
  /** Resolves once this pane has measured itself and sent TERMINAL_RESIZE, so
   *  `claude --resume` can be held until the PTY has the width it will keep.
   *  See the gate in the boot task below. */
  const geometryReadyRef = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null)
  if (!geometryReadyRef.current) {
    let res: () => void = () => {}
    const promise = new Promise<void>((r) => {
      res = r
    })
    geometryReadyRef.current = { promise, resolve: res }
  }
  /** Last time any PTY output arrived while the curtain was up. The
   *  visible-pane failsafe reveals on QUIET (stuck spawn), not on a blind
   *  elapsed timer — see the failsafe effect for the full story. */
  const curtainLastDataRef = useRef(0)
  const curtainTimersRef = useRef<{
    settle: ReturnType<typeof setTimeout> | null
    max: ReturnType<typeof setTimeout> | null
    unmount: ReturnType<typeof setTimeout> | null
  }>({ settle: null, max: null, unmount: null })

  // Lift the spawn curtain with a fade. Idempotent; clears pending timers.
  const liftSpawnCurtain = () => {
    if (spawnCurtainClearedRef.current) return
    spawnCurtainClearedRef.current = true
    // This pane's resume has painted its prompt and gone quiet — it's done
    // eating CPU. Free its boot-pool slot so the next queued Claude resumes.
    bootTokenRef.current?.settled()
    const t = curtainTimersRef.current
    if (t.settle) clearTimeout(t.settle)
    if (t.max) clearTimeout(t.max)
    t.settle = null
    t.max = null
    // Uncover the live tail, not wherever a reprint left the viewport. Nobody
    // could have been reading behind an opaque cover.
    const term = termRef.current
    if (term && isAgentKind(paneKind) && bufferKindOf(term) === 'normal') {
      try {
        term.scrollToBottom()
      } catch {
        /* term disposed */
      }
    }
    setSpawning(false) // opacity → 0 via CSS transition
    t.unmount = setTimeout(() => setCurtainMounted(false), 220)
  }
  // Reveal only after the agent's paint has SETTLED — CURTAIN_SETTLE_MS of no
  // output and nothing left for xterm to parse — so we uncover a finished frame
  // instead of a reprint in motion. Never while hidden: a hidden pane has no
  // reveal to protect, and lifting there left nothing to cover the flush,
  // resizes and nudge its reveal replays (the visibility effect re-schedules).
  const scheduleSpawnCurtainLift = () => {
    if (spawnCurtainClearedRef.current) return
    curtainPaintSeenRef.current = true
    const t = curtainTimersRef.current
    if (!t.max && visibleRef.current) t.max = setTimeout(capSpawnCurtain, CURTAIN_MAX_MS)
    if (t.settle) clearTimeout(t.settle)
    t.settle = setTimeout(settleSpawnCurtain, CURTAIN_SETTLE_MS)
  }
  const settleSpawnCurtain = () => {
    const t = curtainTimersRef.current
    t.settle = null
    if (spawnCurtainClearedRef.current) return
    const quietFor = Date.now() - curtainLastDataRef.current
    if (quietFor < CURTAIN_SETTLE_MS) {
      t.settle = setTimeout(settleSpawnCurtain, CURTAIN_SETTLE_MS - quietFor)
      return
    }
    // The last write's parse callback settles again.
    if (curtainParsePendingRef.current > 0) return
    // Just reset() and nudged: the agent has not answered yet, so the screen is
    // blank, not finished. Wait for its repaint, bounded by REPAINT_WAIT_MS.
    const repaintWait = curtainRepaintDeadlineRef.current - Date.now()
    if (repaintWait > 0) {
      t.settle = setTimeout(settleSpawnCurtain, repaintWait)
      return
    }
    if (!visibleRef.current) {
      // Settled while hidden: the resume is done, so free its pool slot — but
      // keep the cover for the reveal.
      bootTokenRef.current?.settled()
      return
    }
    liftSpawnCurtain()
  }
  const capSpawnCurtain = () => {
    const t = curtainTimersRef.current
    t.max = null
    if (spawnCurtainClearedRef.current || !visibleRef.current) return
    liftSpawnCurtain()
  }
  /** Output is about to be provoked (a resize the agent will answer): measure
   *  quiet from now, so the curtain can't lift in the gap before the answer. */
  const holdSpawnCurtain = () => {
    if (spawnCurtainClearedRef.current) return
    curtainLastDataRef.current = Date.now()
    if (curtainPaintSeenRef.current) scheduleSpawnCurtainLift()
  }

  /**
   * Reveal a pane whose agent is demonstrably up — using PROOF, not a guess.
   *
   * History, because this pair has flip-flopped three times: lifting on any
   * prior output exposed the shell echo; lifting only on box-drawing characters
   * got stuck, because a pane actively running Claude can emit none at all
   * (verified against real journals — Claude's normal UI has no frame chars,
   * only its resume PICKER does); lifting on "main ever saw a frame char" put
   * the echo back on screen, since that flag stays true forever, including
   * after Claude exits and the pane falls back to a shell.
   *
   * The invariant has to hold in BOTH directions: never reveal before Claude
   * has drawn its own UI, never stay up once it has. So:
   *
   *   1. Ask main whether a claude/codex PROCESS is alive under this PTY.
   *      That is ground truth about "is the agent up", independent of what
   *      bytes look like and of any Claude version's drawing style.
   *   2. If it is, clear the screen (dropping the shell prompt and the echoed
   *      spawn line) and nudge the PTY size so the agent redraws.
   *   3. Reveal only when output arrives AFTER that nudge. Since a live agent
   *      owns the terminal, post-nudge bytes are its frame — provably not the
   *      echo, which preceded all of this.
   *
   * If no agent process is running we reveal NOTHING: the curtain stays and the
   * failsafe governs, so a genuinely broken spawn still surfaces eventually.
   */
  const revealIfAgentAlreadyUp = () => {
    if (spawnCurtainClearedRef.current || agentUpProbeRef.current) return
    agentUpProbeRef.current = true
    const probe = window.workspace.agentPaneState?.(sessionId)
    if (!probe) {
      agentUpProbeRef.current = false
      return
    }
    void probe
      .then((state) => {
        agentUpProbeRef.current = false
        // Answered for a session this pane no longer shows (see the re-arm effect).
        if (spawnCurtainClearedRef.current || curtainSessionRef.current !== sessionId) return
        // PTY itself is gone — terminal state, nothing is ever coming.
        if (!state?.alive) {
          liftSpawnCurtain()
          return
        }
        if (!state.agentProcessAlive) {
          // No agent process. Two very different situations:
          //  - it has not STARTED yet (resume queued, or still launching) —
          //    the screen holds the shell prompt and the echoed spawn line, so
          //    stay covered;
          //  - it started and EXITED (the human closed it) — no frame is ever
          //    coming, and leaving the curtain up is the half-hour bug. The
          //    discriminator is whether the agent ever drew anything.
          if (state.painted) liftSpawnCurtain()
          return
        }
        if (state.painted) {
          setRunningView(true)
        } else {
          try {
            termRef.current?.reset()
          } catch {
            /* term disposed mid-reveal */
          }
        }
        // Arm the post-nudge gate BEFORE nudging, so the repaint can't race in
        // and be missed.
        awaitingRepaintRef.current = true
        window.workspace.nudgeTerminalRepaint?.(sessionId)
        // If the agent somehow doesn't redraw, stay covered and let the
        // failsafe decide — never reveal on the timeout of this gate.
        setTimeout(() => {
          awaitingRepaintRef.current = false
        }, REPAINT_WAIT_MS)
      })
      .catch(() => {
        agentUpProbeRef.current = false
      })
  }

  /**
   * Turn mouse reporting (and friends) back off.
   *
   * The automatic path is alt-screen exit, but an abnormally-terminated agent
   * (crash, kill, /exit racing teardown) never emits that — so this also runs
   * when the PTY exits, and the user can always trigger it from the indicator.
   * Any detection-based reset has a miss case; the escape hatch is what makes a
   * miss recoverable instead of mysterious.
   */
  const resetInputModes = () => {
    try {
      termRef.current?.write(INPUT_MODE_RESET)
    } catch {
      /* term disposed */
    }
    setMouseReporting(false)
  }

  /** xterm's active buffer, as the pure helpers name it. */
  const bufferKindOf = (term: Terminal): BufferKind =>
    term.buffer.active.type === 'alternate' ? 'alternate' : 'normal'

  const disposeUnseen = () => {
    try {
      unseenDecorationRef.current?.dispose()
    } catch {
      /* already gone */
    }
    unseenDecorationRef.current = null
    try {
      unseenMarkerRef.current?.dispose()
    } catch {
      /* already gone */
    }
    unseenMarkerRef.current = null
    boundarySeenRef.current = false
    setUnseenCount(0)
  }

  // Called when the user leaves this (visible) pane. Anchors the boundary at
  // the current bottom of content. Guarded so repeated blur events in one
  // away-cycle don't move the boundary.
  const markUnseenBoundary = () => {
    const term = termRef.current
    if (!term || !paneApiRef.current?.isOpened()) return
    if (awayRef.current.active) return
    awayRef.current.active = true
    // A fresh away-cycle supersedes any boundary the user never dismissed.
    disposeUnseen()
    // Nothing to record on the alt screen: it has no scrollback, the app
    // repaints the whole viewport, and xterm destroys alt markers the moment
    // the app exits (BufferSet.activateNormalBuffer → _alt.clearAllMarkers).
    // A boundary there could only ever produce a button that does nothing.
    const bufferKind = bufferKindOf(term)
    if (!canRecordBoundary(bufferKind)) return
    try {
      unseenMarkerRef.current = term.registerMarker(0) ?? null
      unseenBufferRef.current = bufferKind
    } catch {
      unseenMarkerRef.current = null
    }
  }

  /** The boundary as the pure evaluator sees it. */
  const boundarySnapshot = () => {
    const marker = unseenMarkerRef.current
    if (!marker) return null
    return { line: marker.line, disposed: marker.isDisposed, buffer: unseenBufferRef.current }
  }

  /**
   * Re-decide what the indicator should be showing, and ACT on it.
   *
   * Every path that can change the answer calls this — a scroll, a buffer
   * switch, the pane regaining focus. The bug this replaces had exactly one
   * evaluation point (onScroll) which early-returned on a disposed marker, so
   * the states that most needed clearing were the ones that never cleared.
   * A state's exits belong with the state.
   */
  const refreshUnseen = () => {
    const term = termRef.current
    if (!term) return
    const buf = term.buffer.active
    const outcome = evaluateUnseen({
      boundary: boundarySnapshot(),
      activeBuffer: bufferKindOf(term),
      bottomLine: buf.baseY + buf.cursorY,
      viewportY: buf.viewportY,
      rows: term.rows,
      boundarySeen: boundarySeenRef.current,
      atBottom: isAtBottom(term),
    })
    switch (outcome.kind) {
      case 'drop':
      case 'caught-up':
        disposeUnseen()
        break
      case 'located':
        // They have found the seam: retire the chip but leave the divider, so
        // the boundary stays legible while they read down from it.
        boundarySeenRef.current = true
        setUnseenCount(0)
        break
      case 'pending':
        setUnseenCount(outcome.count)
        break
    }
  }

  // Called when the user returns to this pane. If new lines landed past the
  // boundary, draw the divider + show the jump button; otherwise discard the
  // boundary. xterm retains the current follow/history state across absence.
  const handleReturn = () => {
    const term = termRef.current
    if (!term) return
    if (!awayRef.current.active) return
    awayRef.current.active = false
    const marker = unseenMarkerRef.current
    const buf = term.buffer.active
    const bottomLine = buf.baseY + buf.cursorY
    // The boundary has to survive the time the human was away: the marker can
    // be trimmed out of scrollback, reset, or destroyed by an alt-screen app
    // exiting — and the pane may be showing a different buffer than the one it
    // was recorded on.
    const usable =
      marker && !marker.isDisposed && unseenBufferRef.current === bufferKindOf(term)
    if (usable && hasUnseenOutput(marker!.line, bottomLine)) {
      try {
        unseenDecorationRef.current?.dispose()
        const dec = term.registerDecoration({
          marker: marker!,
          width: term.cols,
          height: 1,
          x: 0,
          layer: 'top',
          // Amber tick in the scrollbar's overview ruler — the at-a-glance
          // "marker in the scroll". Literal hex because the ruler paints to a
          // canvas that can't resolve CSS custom properties.
          overviewRulerOptions: { color: '#D4A574', position: 'center' },
        })
        if (dec) {
          dec.onRender((el) => {
            el.classList.add('hw-unseen-divider')
          })
          unseenDecorationRef.current = dec
        }
      } catch {
        /* decoration unsupported / term mid-dispose */
      }
      boundarySeenRef.current = false
      setUnseenCount(unseenLineCount(marker!.line, bottomLine))
    } else {
      disposeUnseen()
    }
  }

  const jumpToUnseen = () => {
    const term = termRef.current
    if (!term) return
    const marker = unseenMarkerRef.current
    // If the boundary died while the chip was on screen (trimmed, reset, or an
    // alt-screen app taking over), the honest response to a click is to remove
    // the button — not to return silently and leave it sitting there, which is
    // exactly what "I click it and nothing happens" was.
    if (!marker || marker.isDisposed || unseenBufferRef.current !== bufferKindOf(term)) {
      disposeUnseen()
      return
    }
    // Snapshot the target line BEFORE any focus — focusing xterm's helper
    // textarea (positioned at the cursor, i.e. the bottom) makes the browser
    // auto-scroll the viewport back down, which would undo the jump. So we
    // scroll on the next frame, after focus has settled, and never the
    // reverse order. Landing a line above the boundary keeps the divider in
    // view with a little context rather than pinned to the top edge.
    const target = Math.max(0, marker.line - 1)
    term.focus()
    requestAnimationFrame(() => {
      try {
        term.scrollToLine(target)
      } catch {
        /* term mid-dispose */
      }
    })
  }

  // HMR-friendly refit rebinding. The mount effect below stores a refit
  // closure into paneApiRef.current.refit, but that effect doesn't re-run
  // on HMR — so when refit's body changes, existing panes keep calling
  // Spawn-curtain timeout fallback. The box-drawing heuristic is reliable
  // for healthy Claude starts, but a long quiet spell almost always means
  // Claude failed to launch (missing binary, auth prompt, --resume for a
  // deleted .jsonl). Better to reveal the broken state so the user can act
  // than to leave them staring at "Starting Claude…" forever.
  //
  // Two hard-learned rules (the "command garble" bug):
  //  1. Only count time while the pane is VISIBLE. At boot every pane
  //     mounts hidden and 30+ claudes cold-start at once — many take >6s
  //     to first paint. A blind mount-anchored timer burned the curtain
  //     while nobody was looking, so clicking the tab later showed the raw
  //     spawn-command echo instead of the curtain.
  //  2. Reveal on QUIET (no PTY output for 5s), not on elapsed time — a
  //     slow-but-alive boot keeps its curtain; a genuinely stuck spawn
  //     goes silent and gets revealed. A 20s hard cap guards against
  //     something that babbles forever without ever painting the UI.
  useEffect(() => {
    if (!spawning || !visible) return
    const QUIET_MS = 5000
    const HARD_CAP_MS = 20000
    const watchStart = Date.now()
    const iv = setInterval(() => {
      const now = Date.now()
      // Quiet only counts once the resume has actually been SENT. A pane whose
      // `claude --resume` is still queued behind the boot pool is silent and
      // perfectly healthy; revealing it on quiet showed the shell prompt and
      // the echoed spawn line — the exact thing the curtain exists to hide.
      const sentAt = autoCommandSentAtRef.current
      const lastSignal = Math.max(curtainLastDataRef.current, sentAt || watchStart)
      const quietElapsed = sentAt ? now - lastSignal : 0
      if (now - watchStart >= HARD_CAP_MS) {
        // Hard cap: something is genuinely wrong and the user needs to SEE it
        // (missing binary, auth prompt, a --resume for a deleted .jsonl).
        liftSpawnCurtain()
        return
      }
      if (quietElapsed >= QUIET_MS) {
        // Silent for 5s after the resume was sent. Before believing that, check
        // for a live agent: if one is up it just hasn't drawn yet, and the
        // probe's nudge will reveal its frame properly.
        revealIfAgentAlreadyUp()
      }
    }, 500)
    return () => clearInterval(iv)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spawning, visible, sessionId])

  // RE-ARM the curtain when this pane is re-bound to a new PTY. Suspension and
  // its wake respawn the leaf under a fresh sessionId, and the split tree keeps
  // this component (it is not keyed by session), so a pane suspended after its
  // curtain lifted woke with no cover at all and reprinted its conversation in
  // plain view. Declared before the mount effect so the new subscription starts
  // from a covered state.
  useEffect(() => {
    if (curtainSessionRef.current === sessionId) return
    curtainSessionRef.current = sessionId
    setScreenMissing(true)
    if (!isAgentKind(paneKind)) return
    const t = curtainTimersRef.current
    if (t.settle) clearTimeout(t.settle)
    if (t.max) clearTimeout(t.max)
    if (t.unmount) clearTimeout(t.unmount)
    t.settle = null
    t.max = null
    t.unmount = null
    spawnCurtainClearedRef.current = false
    curtainPaintSeenRef.current = false
    curtainParsePendingRef.current = 0
    curtainRepaintDeadlineRef.current = 0
    curtainLastDataRef.current = 0
    awaitingRepaintRef.current = false
    agentUpProbeRef.current = false
    autoCommandSentAtRef.current = 0
    setRunningView(false)
    setSpawning(true)
    setCurtainMounted(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // TERMINAL STATES also lift the curtain. A curtain that can only be dismissed
  // by SUCCESS always has a stuck case — and it had one: an agent the human
  // closed left `agentProcessAlive` false forever, so the reveal condition
  // could never be satisfied and the pane sat on "Starting Claude…" for half an
  // hour. "We will never see Claude's frame" is a reveal condition in its own
  // right; what should show then is the shell prompt or the pane's exited UI.
  useEffect(() => {
    const unsub = window.workspace.onTerminalExit?.((id) => {
      if (id !== sessionId) return
      liftSpawnCurtain()
      // The program that enabled mouse reporting is gone. Reset unconditionally
      // — the alt-screen handler only fires on a CLEAN exit.
      resetInputModes()
    })
    return () => {
      unsub?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Watch xterm's real mode state so the indicator reflects what the terminal
  // is actually doing. Only while visible — a hidden pane has nobody to inform,
  // and this is a cheap property read, not a byte-stream scan.
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    let lastProbeAt = 0
    let programAlive = true

    const check = async () => {
      const term = termRef.current
      if (!term) return
      const reporting = isMouseReportingActive(term)
      if (!reporting) {
        if (!cancelled) setMouseReporting(false)
        return
      }
      // Reporting is ON. That is NORMAL while a TUI is running — Claude asks
      // for it so clicks and scroll reach its own UI — so it is only worth
      // surfacing when the program that asked for it is GONE and the modes were
      // left behind. Probing costs a process walk, so it is throttled; the
      // orphaned state persists, so a few seconds of latency costs nothing.
      const now = Date.now()
      if (now - lastProbeAt >= ORPHAN_PROBE_MS) {
        lastProbeAt = now
        try {
          const state = await window.workspace.agentPaneState?.(sessionId)
          programAlive = !!state?.agentProcessAlive
        } catch {
          // Can't tell — assume the program is alive rather than accusing a
          // healthy pane of being broken.
          programAlive = true
        }
      }
      if (!cancelled) setMouseReporting(!programAlive)
    }

    void check()
    const iv = setInterval(() => void check(), 1000)
    return () => {
      cancelled = true
      clearInterval(iv)
    }
  }, [visible, sessionId])

  // Clear any pending spawn-curtain timers on unmount.
  useEffect(
    () => () => {
      const t = curtainTimersRef.current
      if (t.settle) clearTimeout(t.settle)
      if (t.max) clearTimeout(t.max)
      if (t.unmount) clearTimeout(t.unmount)
    },
    [],
  )

  // the stale closure. This unkeyed effect re-binds the refit function
  // on every render so HMR updates propagate to live panes without
  // requiring a close+reopen. The body must mirror the same logic as
  // the canonical one inside the mount effect; keep them in sync.
  useEffect(() => {
    // HMR-only. This re-binds `refit` so a hot edit to its body reaches
    // already-mounted panes. In production there is no HMR, and re-binding here
    // would overwrite the mount effect's DEBOUNCED refit with this un-debounced
    // body (the ptyResizeTimer lives in the mount effect, out of scope here) —
    // the ResizeObserver would then forward a PTY resize on every window-drag
    // tick, hammering ConPTY (which can crash the pseudoconsole and auto-close
    // the tab). Skipping in prod keeps the debounced refit authoritative.
    if (!import.meta.hot) return
    if (!paneApiRef.current) return
    paneApiRef.current.refit = () => {
      if (!paneApiRef.current?.isOpened()) return
      if (!fitRef.current || !termRef.current || !containerRef.current) return
      const { width, height } = containerRef.current.getBoundingClientRect()
      if (width < 80 || height < 40) return
      if (lastFitKeyRef.current === terminalFitKey(width, height, termRef.current, window.devicePixelRatio)) return
      try {
        const term = termRef.current
        const container = containerRef.current

        let didResize = false
        preserveViewport(term, () => {
          // Step 1: let FitAddon give us a reasonable baseline.
          fitRef.current!.fit()

          // Step 2: measure the *actual* rendered cell width from xterm's
          // rows. xterm's internal cellWidth estimate can be ~0.01–0.05px
          // shy of the browser's true advance width — over N columns that
          // accumulates to a whole-char overflow on the right.
          const sampleRow = term.element?.querySelector('.xterm-rows > div') as HTMLElement | null
          if (sampleRow && term.cols > 0) {
            const sampleWidth = sampleRow.getBoundingClientRect().width
            if (sampleWidth > 0) {
              const actualCellWidth = sampleWidth / term.cols
              const containerInner = container.clientWidth
              const available = containerInner - 8 - 0.5
              const idealCols = Math.max(20, Math.floor(available / actualCellWidth))
              if (idealCols !== term.cols) {
                term.resize(idealCols, term.rows)
                didResize = true
              }
            }
          }
        })

        // Flush the WebGL atlas after any resize. Cells that didn't
        // change content but DID move keep their stale atlas mapping
        // and render the previously-cached glyph at the new screen
        // position — the "warbled text" bug. clearTextureAtlas forces
        // re-rasterization on the next paint (a single-frame cost).
        // term.refresh() is also called as a belt-and-braces measure
        // for the rare case the atlas is fine but framebuffer cells
        // weren't redirtied.
        if (didResize) {
          try {
            webglRef.current?.clearTextureAtlas()
          } catch {
            /* addon disposed mid-call */
          }
          term.refresh(0, term.rows - 1)
        }

        if (term.rows < 5) return
        window.workspace.resizeTerminal(sessionId, term.cols, term.rows)
        lastFitKeyRef.current = terminalFitKey(width, height, term, window.devicePixelRatio)
      } catch {
        // hidden / detached during HMR
      }
    }
  })

  useEffect(() => {
    let cancelled = false
    let dataSub: { dispose: () => void } | null = null
    let titleSub: { dispose: () => void } | null = null
    let bufSub: { dispose: () => void } | null = null
    let resizeObserver: ResizeObserver | null = null
    let opened = false
    // Trailing-debounce for the PTY resize IPC. The xterm visual fit runs
    // synchronously on every ResizeObserver tick (cheap, local reflow), but
    // the PTY resize is coalesced to the END of a resize burst. A Windows
    // window-snap / drag fires the observer dozens of times in a fraction of
    // a second; forwarding every tick to node-pty hammers ConPTY with rapid
    // resizes, which can crash the pseudoconsole and kill the child process —
    // an exiting PTY then auto-closes its tab (losing a Claude conversation).
    // We only ever send the final, settled dimensions.
    let ptyResizeTimer: ReturnType<typeof setTimeout> | null = null
    /** Removes the modifier-click link listeners; set once term boots. */
    let disposeModifierLinkClicks: (() => void) | null = null

    // Ensure the Nerd Font is loaded before xterm measures glyphs.
    // Otherwise WebGL caches glyph metrics from a fallback font and Nerd Font
    // codepoints render as tofu boxes.
    const fontReady: Promise<unknown> =
      'fonts' in document
        ? Promise.all([
            (document as Document & { fonts: FontFaceSet }).fonts.load('13px "MesloLGS NF"'),
            (document as Document & { fonts: FontFaceSet }).fonts.ready,
          ]).catch(() => undefined)
        : Promise.resolve()

    fontReady.then(() => {
      if (cancelled || !containerRef.current) return

      const prefs = loadTerminalPrefs()
      const term = new Terminal({
        theme: currentThemeObj(),
        fontFamily: prefs.fontFamily,
        fontSize: prefs.fontSize,
        lineHeight: prefs.lineHeight,
        cursorBlink: true,
        cursorStyle: 'block',
        // Generous scrollback, for SHELL panes — that is the only kind this
        // number reaches. xterm grows scrollback lazily (memory tracks actual
        // content, not the cap), so a high limit is cheap.
        //
        // It does NOT govern an agent pane, and believing it did is what sent
        // two previous "can't scroll back" fixes after retention constants.
        // Claude paints its whole UI on the ALTERNATE screen, which has one
        // viewport and no scrollback at all; measured across 56 real panes the
        // largest normal buffer any of them ever held was ~20k lines, so this
        // cap has never once been the boundary. lib/scrollback-reach has the
        // numbers and a test that fails if anyone raises this expecting it to
        // help.
        scrollback: 100_000,
        // Do NOT translate the mouse wheel into arrow keys on the alternate
        // screen. That translation is an old convention so wheel-scrolling
        // works in less/vim, but Claude and Codex run full-screen on the alt
        // buffer and read Up/Down as INPUT — so scrolling back opened Claude's
        // message-history picker instead of scrolling. Wheel events now stay
        // in the terminal; use ⌘⇧↑ to replay the on-disk scrollback journal,
        // which is the real history for an alt-screen agent (the alt buffer
        // has no scrollback of its own by design).
        altClickMovesCursor: false,
        // @ts-expect-error — xterm types lag the option; it exists at runtime.
        alternateScrollMode: false,
        // No scrollSensitivity here: the wheel handler below counts the lines
        // for every device and delivers them itself (lib/wheel-scroll).
        allowProposedApi: true,
        ...(window.workspace.windowsPty && { windowsPty: window.workspace.windowsPty }),
        macOptionIsMeta: true,
        // iTerm's bypass: hold Option to select text even while the program has
        // mouse reporting on. Non-destructive — it never changes the program's
        // modes, so Claude keeps its own click/scroll handling. This is what
        // makes hiding the badge for a LIVE program safe: there is still a way
        // to select text without fighting the TUI.
        macOptionClickForcesSelection: true,
        rightClickSelectsWord: true,
      })

      const fit = new FitAddon()
      const search = new SearchAddon()
      term.loadAddon(fit)
      term.loadAddon(search)

      // The wheel. Every event is worth a number of lines, by one rule for a
      // trackpad and a mouse wheel alike (lib/wheel-scroll), and the pane sends
      // that count where xterm would have sent the event: wheel reports to an
      // app that holds the mouse (Claude paints its ENTIRE UI on the alternate
      // screen and scrolls its own transcript with them), arrow keys on a bare
      // alternate screen, the scrollback otherwise (./wheel-delivery). Besides
      // that it watches for the pulls that open or offer the journal, and
      // scrolls a shell pane's scrollback in the one case xterm would hand the
      // wheel to a program instead.
      term.attachCustomWheelEventHandler((e) => {
        const buf = term.buffer.active
        const sample = {
          deltaY: e.deltaY,
          deltaMode: e.deltaMode,
          timeStamp: e.timeStamp || Date.now(),
          altKey: e.altKey,
          wheelDeltaY: (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY,
        }
        // Chromium divides wheel deltas by the window's zoom; the rule undoes it.
        const zoom = window.workspace.zoomFactor?.() ?? 1
        const source = classifyWheel(wheelStateRef.current, sample, zoom)
        const lines = () => wheelLines(wheelStateRef.current, sample, source, zoom, term.rows)
        // An AGENT pane never hands its wheel to our own scroller. Claude owns
        // its scroll (it enables mouse tracking precisely to do that) and it is
        // the only thing here holding the conversation. Taking the wheel means
        // scrolling xterm's normal buffer instead — and for an agent pane that
        // buffer is repaint debris, not history: measured across this fleet,
        // panes in that state held ~11,000 wrapped rows containing 15 line
        // feeds, every byte of it frames dumped on alt-screen exits.
        //
        // The condition below flips to our scroller the moment the normal
        // buffer has accumulated more rows than fit, which is why scrolling in
        // a long-lived agent pane could silently stop being Claude's scroll and
        // start being ours, showing almost nothing. Deciding by pane KIND
        // instead of by transient buffer state makes that impossible rather
        // than unlikely.
        //
        // Delivering as xterm would degrades correctly either way: mouse
        // tracking on → the reports go to Claude; off → its own buffer scrolls.
        if (isAgentKind(paneKind) || buf.type !== 'normal' || buf.length <= term.rows) {
          // …but this is also the state where the pane can show the human
          // NOTHING older, whatever the retention setting says. Watch for a
          // sustained upward pull and offer the journal, which is where this
          // pane's history genuinely is. Additive only: the tick still goes to
          // the app below, so Claude's own scrolling is untouched.
          const now = e.timeStamp || Date.now()
          if (now - lastAltWheelAtRef.current > OVERSCROLL_GESTURE_GAP_MS) altPullPxRef.current = 0
          lastAltWheelAtRef.current = now
          altPullPxRef.current = e.deltaY < 0 ? altPullPxRef.current - e.deltaY : 0
          if (
            shouldOfferJournal({
              state: { bufferKind: buf.type, bufferLength: buf.length, rows: term.rows },
              gestureUpPx: altPullPxRef.current,
              hasJournal: !!paneId,
              alreadyOffered: journalOfferRef.current,
            })
          ) {
            altPullPxRef.current = 0
            showJournalOfferRef.current()
          }
          return deliverWheel(term, e, lines())
        }
        // Overscroll past the top → the earliest lines aren't in the live
        // buffer: Claude's alt-screen warmup, a remount replay cut at the last
        // smcup, or the scrollback cap can all drop the very start of the chat.
        // The full conversation still lives in the on-disk journal, so a
        // keep-scrolling-up gesture opens the journal-backed history from line
        // one — no separate shortcut to discover. Gated on paneId (the journal
        // key); ad-hoc panes with no journal just clamp at the top.
        const atTop = buf.viewportY <= 0
        // Segment the wheel stream into gestures: a pause longer than
        // GESTURE_GAP_MS means the user let go and pulled again.
        const now = e.timeStamp || Date.now()
        if (now - lastWheelAtRef.current > OVERSCROLL_GESTURE_GAP_MS) {
          gestureStartedAtTopRef.current = atTop
          overscrollPxRef.current = 0
        }
        lastWheelAtRef.current = now
        if (!atTop || e.deltaY >= 0) overscrollPxRef.current = 0
        if (e.deltaY < 0 && atTop && paneId) {
          // Momentum from a fling that began below the top: clamp, don't open.
          if (!gestureStartedAtTopRef.current) return false
          overscrollPxRef.current += -e.deltaY
          if (overscrollPxRef.current < OVERSCROLL_OPEN_PX) return false
          overscrollPxRef.current = 0
          setHistoryAtTop(true)
          setHistoryOpen(true)
          return false
        }
        // The scrollback, by the same count. Also in the one case xterm would
        // not scroll it: a program in this normal buffer holds the mouse, and
        // xterm would send it the wheel. A shell pane's scrollback is the
        // human's, so it scrolls here.
        if (term.modes.mouseTrackingMode === 'none') return deliverWheel(term, e, lines())
        const n = lines()
        if (n !== 0) term.scrollLines(n)
        return false // handled — don't let xterm forward it to the PTY
      })
      // Kitty-keyboard guard. Claude Code enables the kitty keyboard protocol
      // (CSI > … u / CSI = … u). If xterm honors it, arrow keys are emitted as
      // kitty CSI-u sequences — but Claude's interactive SELECTION MENUS only
      // parse legacy CSI arrows (ESC [ A / ESC [ B), so they silently drop the
      // kitty-encoded ones and menu navigation dies, while plain typing and
      // Ctrl-C (single bytes) still work — the exact reported symptom. Consume
      // the enable so xterm stays in legacy mode and keeps sending ESC [ A/B,
      // which the menus understand. The VT parser reassembles sequences across
      // output chunks, so this is split-safe.
      try {
        term.parser.registerCsiHandler({ prefix: '>', final: 'u' }, () => true)
        term.parser.registerCsiHandler({ prefix: '=', final: 'u' }, () => true)
      } catch (err) {
        console.warn('[terminal] kitty-keyboard guard failed to register:', err)
      }

      // Clickable file:line[:col] links. Detect:
      //   /absolute/path.ext:42[:15]
      //   ~/relative/to/home.ext:42[:15]
      //   ./rel.ext:42  or  src/rel.ext:42
      // Relative paths get joined with the pane's spawn cwd before the
      // editor is invoked. The provider has to RETURN ranges in xterm's
      // 1-based column coords, with `start`/`end` describing the visual
      // span of each match on the supplied line.
      // Match both forms in one pass:
      //   path                       → open with the system default app
      //   path:line[:col]            → open in editor at the given line
      // The `:line[:col]` part is optional. Without it, the link still
      // resolves — clicking a bare `/tmp/foo.png` does `open(1)` on it
      // (which routes to Preview / your default app), matching iTerm's
      // Cmd+Click behavior so paths in CLI output (paths to images
      // generated by a script, log files, etc.) are actionable. We
      // filter unsafe extensions BELOW (in the match loop) so a
      // .command / .app / .scpt in attacker-controlled output never
      // becomes underlined-clickable.
      // Two path shapes: a Windows absolute path (`D:\a\b.ext`, drive letter +
      // backslash/forward-slash; segments may contain spaces but not the
      // reserved `:*?"<>|` chars), OR a POSIX / relative path (`/a/b.ext`,
      // `./a.ext`, `a/b.ext`, and the Windows relative form `a\b.ext` /
      // `.\a\b.ext` — both separators, no spaces). Both end in a 1–8 char
      // extension and may carry an optional `:line:col` suffix.
      const FILE_LINK_RE =
        /(?:^|[\s(])((?:[A-Za-z]:[\\/](?:[^\\/:*?"<>|\r\n]+[\\/])*[^\\/:*?"<>|\r\n]+\.[a-zA-Z]{1,8})|(?:(?:[\\/]|~[\\/]|\.\.?[\\/])?[\w.\-/\\]*[\w.\-]+\.[a-zA-Z]{1,8}))(?::(\d+)(?::(\d+))?)?/g
      linkProviderRef.current = term.registerLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          try {
            const buf = term.buffer.active
            // xterm provideLinks is 1-based on the buffer's row index
            // counting from buffer top; getLine takes the same.
            const lineObj = buf.getLine(bufferLineNumber - 1)
            if (!lineObj) {
              callback(undefined)
              return
            }
            const text = lineObj.translateToString(true)
            const links: Parameters<typeof callback>[0] = []
            for (const m of text.matchAll(FILE_LINK_RE)) {
              if (m.index == null) continue
              const offset = m[0].startsWith(' ') || m[0].startsWith('(') ? 1 : 0
              const start = m.index + offset + 1  // xterm cols are 1-based
              const end = m.index + m[0].length
              const path = m[1]
              const lineStr = m[2]
              const line = lineStr ? Number(lineStr) : undefined
              const col = m[3] ? Number(m[3]) : undefined
              // Bare-path links: we only make a link if the extension is
              // recognised as either a viewer-safe type (image / doc / data
              // — routed via LaunchServices) or a source-code type (routed
              // to the editor). Unknown / dangerous extensions (.command,
              // .app, .scpt, .sh, etc.) get no link — the user can still
              // right-click → "Reveal in Finder" if they really need to
              // act on it. The path:line form bypasses this filter because
              // it always goes to the editor IPC (never LaunchServices).
              if (line === undefined) {
                const dot = path.lastIndexOf('.')
                const ext = dot >= 0 ? path.slice(dot).toLowerCase() : ''
                if (!isRecognizedExt(ext)) continue
              }
              links.push({
                text: m[0].slice(offset),
                range: {
                  start: { x: start, y: bufferLineNumber },
                  end: { x: end, y: bufferLineNumber },
                },
                activate: () => {
                  void openLink(path, line, col)
                },
              })
            }
            callback(links.length > 0 ? links : undefined)
          } catch {
            callback(undefined)
          }
        },
      })

      /** Resolve a link path the way every opener expects. Leave a `~/…` path
       *  intact: the main IPC handlers (read-text / open-preview /
       *  open-in-editor) all expand a leading `~/` to $HOME, and joining it
       *  with the cwd here used to turn `~/notes.md` into `<cwd>/notes.md`.
       *  Relative paths join the pane's cwd — but NOT Windows absolute paths
       *  (`D:\…`), which don't start with `/` yet are already absolute.
       *  Handles both separators: a `\`-prefixed cwd and a `.\`/`./`-prefixed
       *  relative path (Windows terminals print `src\shared\x.ts`). realpath
       *  tolerates the mixed `\`+`/` result on Windows. */
      const resolveLinkPath = (rawPath: string): string => {
        const isWindowsAbs = /^[A-Za-z]:[\\/]/.test(rawPath)
        if (cwd && !rawPath.startsWith('/') && !rawPath.startsWith('~') && !isWindowsAbs) {
          return cwd.replace(/[\\/]+$/, '') + '/' + rawPath.replace(/^\.[\\/]/, '')
        }
        return rawPath
      }

      async function openLink(
        rawPath: string,
        line: number | undefined,
        col?: number,
      ): Promise<void> {
        const resolved = resolveLinkPath(rawPath)
        try {
          // Recognised extensions (source-code + viewer-safe) open in the
          // right-side preview panel — read-only text for source, native viewer
          // for images / PDF / media. Cross-platform and themed (no external
          // editor, which on Windows fell through to Notepad). A `:line` target
          // scrolls/highlights that line in the text view. "Open in editor"
          // stays on the right-click menu for those who want it. Carry the
          // source tab/pane so the preview can associate with this terminal.
          const dot = rawPath.lastIndexOf('.')
          const ext = dot >= 0 ? rawPath.slice(dot).toLowerCase() : ''
          if (SOURCE_EDIT_EXTS.has(ext) || VIEWER_OPEN_EXTS.has(ext)) {
            window.dispatchEvent(
              new CustomEvent('workspace-open-preview', {
                detail: { path: resolved, line, tabId, paneId },
              }),
            )
          } else if (line !== undefined) {
            // Unrecognised extension but a line target (e.g. an error trace into
            // a file we don't preview) → fall back to the external editor.
            await window.workspace.openInEditor(resolved, { line, col })
          }
          // Unknown extension, no line → no-op (link detection already filters
          // unrecognised bare extensions).
        } catch {
          /* swallowed; the relevant main handler surfaces its own toast */
        }
      }

      // ── Modifier-click file links (⌘ on macOS, Ctrl elsewhere) ─────────
      // The link provider above activates on PLAIN click — which works in a
      // shell, but dies inside a full-screen agent TUI: Claude/Codex enable
      // mouse reporting, xterm forwards the click to the program, and link
      // activation never fires. That's exactly where file paths matter most
      // (Claude prints the files it edited). iTerm's answer is muscle memory
      // by now — hold the modifier to bypass the app and open the link — so
      // we do the same with a capture-phase handler on the container, which
      // runs BEFORE xterm's own listeners and works in every mouse mode.
      // Uses ⌘ on macOS (Ctrl+click there is the OS right-click gesture and
      // would fight the context menu), Ctrl elsewhere.
      // Returns the raw match WITH its bounds and WITHOUT the bare-extension
      // safety filter — the modifier-click path applies that filter per
      // CANDIDATE after wrapped-path reassembly (a fragment with no extension
      // may still be the head of a wrapped path whose joined form has one).
      const findLinkAtColumn = (text: string, col0: number): LinkHit | null => {
        for (const m of text.matchAll(FILE_LINK_RE)) {
          if (m.index == null) continue
          const offset = m[0].startsWith(' ') || m[0].startsWith('(') ? 1 : 0
          const startIdx = m.index + offset
          const endIdx = m.index + m[0].length
          if (col0 < startIdx || col0 >= endIdx) continue
          return {
            path: m[1],
            line: m[2] ? Number(m[2]) : undefined,
            col: m[3] ? Number(m[3]) : undefined,
            startIdx,
            endIdx,
          }
        }
        return null
      }

      /** The bare-path safety rule, per candidate: no line target means the
       *  path could reach LaunchServices, so unrecognised extensions
       *  (.command, .sh, …) never open from a click. */
      const candidateViable = (c: { path: string; line?: number }): boolean => {
        if (c.line !== undefined) return true
        const dot = c.path.lastIndexOf('.')
        const ext = dot >= 0 ? c.path.slice(dot).toLowerCase() : ''
        return isRecognizedExt(ext)
      }

      /** Open the longest candidate that EXISTS on disk. Existence is the
       *  arbiter between readings of a terminal-wrapped path — a false join
       *  isn't found and falls through; the bare fragment resolved against
       *  the wrong cwd isn't found either, and instead of a broken preview
       *  the human gets told the path looks wrapped. */
      const openFirstExisting = async (cands: LinkCandidate[]): Promise<void> => {
        for (const c of cands) {
          if (!candidateViable(c)) continue
          const resolved = resolveLinkPath(c.path)
          const exists = window.workspace.fileExists
            ? await window.workspace.fileExists(resolved).catch(() => false)
            : true // old preload without the probe — keep the pre-fix behavior
          if (exists) {
            await openLink(c.path, c.line, c.col)
            return
          }
        }
        const shown = cands[cands.length - 1]?.path ?? ''
        window.dispatchEvent(
          new CustomEvent('workspace-local-toast', {
            detail: {
              id: `link-${Date.now()}`,
              severity: 'info',
              title: 'File not found',
              detail: `${shown} — not on disk (a wrapped path? none of the joined readings exist).`,
              ttlMs: 5000,
            },
          }),
        )
      }
      /** True while we're eating the mouseup/click that pairs with a
       *  modifier-click we handled — otherwise the tail half of the gesture
       *  still reaches the TUI as a stray button event. */
      let swallowClickTail = false
      const onLinkMouseDown = (e: MouseEvent) => {
        const modHeld = isMac ? e.metaKey : e.ctrlKey
        if (!modHeld || e.button !== 0) return
        const el = containerRef.current
        if (!el) return
        // Pixel → cell via the container's box; same approximation the wheel
        // handler uses. Row is viewport-relative, so add viewportY to address
        // the buffer line under the pointer even when scrolled back.
        const rect = el.getBoundingClientRect()
        const cellW = el.clientWidth / term.cols
        const cellH = el.clientHeight / term.rows
        if (!Number.isFinite(cellW) || cellW <= 0 || !Number.isFinite(cellH) || cellH <= 0) return
        const col0 = Math.floor((e.clientX - rect.left) / cellW)
        const row0 = Math.floor((e.clientY - rect.top) / cellH)
        const rowAbs = term.buffer.active.viewportY + row0
        const bufLine = term.buffer.active.getLine(rowAbs)
        if (!bufLine) return
        const rowText = bufLine.translateToString(true)
        const hit = findLinkAtColumn(rowText, col0)
        // No link under the pointer → let the event through untouched, so a
        // modifier-click elsewhere still does whatever the app wants with it.
        if (!hit) return
        // The TUI hard-wraps long paths at the pane edge, so the fragment on
        // THIS row may be the middle of something longer — reassemble the
        // candidate readings from the neighbouring rows and open the longest
        // one that actually exists (see lib/link-wrap for the bug this kills).
        const cands = assembleWrappedCandidates({
          getRowText: (r) => term.buffer.active.getLine(r)?.translateToString(true) ?? null,
          rowAbs,
          rowText,
          hit,
        })
        // Swallow the gesture only when some reading could actually open —
        // a token no candidate makes viable passes through untouched.
        if (!cands.some(candidateViable)) return
        e.preventDefault()
        e.stopImmediatePropagation()
        swallowClickTail = true
        void openFirstExisting(cands)
      }
      const onLinkClickTail = (e: MouseEvent) => {
        if (!swallowClickTail) return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (e.type === 'click') swallowClickTail = false
      }
      const linkClickEl = containerRef.current
      linkClickEl.addEventListener('mousedown', onLinkMouseDown, true)
      linkClickEl.addEventListener('mouseup', onLinkClickTail, true)
      linkClickEl.addEventListener('click', onLinkClickTail, true)
      disposeModifierLinkClicks = () => {
        linkClickEl.removeEventListener('mousedown', onLinkMouseDown, true)
        linkClickEl.removeEventListener('mouseup', onLinkClickTail, true)
        linkClickEl.removeEventListener('click', onLinkClickTail, true)
      }

      termRef.current = term
      fitRef.current = fit
      searchRef.current = search

      // PTY-output buffering: until xterm is actually open()'d on a sized
      // container, calling term.write() can crash xterm's internal renderer
      // access ("Cannot read properties of undefined (reading 'dimensions')").
      // We buffer incoming PTY bytes in a local array and flush them once
      // open() runs. After flush, writes go straight to xterm.
      // Output that arrived before xterm was open()'d, held until it can be
      // written. BOUNDED — see the trim in the output handler below. A pane
      // that is never viewed still receives its whole `claude --resume`
      // transcript reprint, and an unbounded array of that (times ~50 hidden
      // panes, times multi-MB transcripts) is renderer memory the user never
      // asked for. It was almost certainly a major contributor to the
      // renderer being OOM-killed and silently reloaded.
      const preOpenBuffer: Array<{ data: string; offset?: number }> = []
      let snapshotOffset = -1
      let preOpenBytes = 0
      // Only the TAIL matters: this is what fills the visible screen on first
      // open. Anything older is already durable in the on-disk scrollback
      // journal and reachable via the ⌘⇧↑ replay, so trimming loses nothing.
      const PRE_OPEN_CAP = 256 * 1024
      /** Set if we dropped chunks — the retained tail may begin mid-escape. */
      let preOpenTruncated = false
      let droppedPreOpenEnd = -1
      let writesEnabled = false
      // Hidden-pane write throttle. term.write() PARSES the ANSI stream
      // (cursor moves, colors, the lot) on the shared renderer JS thread —
      // that cost is paid even for panes you can't see and even with WebGL
      // detached. When several background panes reprint a Claude conversation
      // on `--resume`, or a build floods a backgrounded shell, all that
      // parsing competes with the FOREGROUND pane's writes AND your
      // keystrokes → "typing goes slow while other panes open claude."
      // Fix: while a pane is hidden, coalesce its output and flush it in one
      // batched write on a slow timer instead of parsing every ~8ms message
      // live. The visible pane always writes immediately; a hidden pane is
      // flushed the instant it's revealed (flushHiddenWritesRef).
      const HIDDEN_FLUSH_MS = 150
      /** Tail of the previous chunk, so a paint marker split across two chunks
       *  is still seen (same carry main uses). */
      let paintCarry = ''
      // While the curtain is up, count writes until xterm has parsed them: the
      // curtain must not lift over a reprint that is still being drawn.
      const updateScreenPresence = () => {
        if (termRef.current !== term) return
        const b = term.buffer.active
        let hasText = false
        for (let y = 0; y < term.rows; y++) {
          if (b.getLine(b.viewportY + y)?.translateToString(true).trim()) { hasText = true; break }
        }
        setScreenMissing(!hasText)
      }
      const writeTracked = (chunk: string) => {
        if (spawnCurtainClearedRef.current) {
          term.write(chunk, updateScreenPresence)
          return
        }
        curtainParsePendingRef.current++
        term.write(chunk, () => {
          if (termRef.current !== term) return // pane re-bound; its count was reset
          updateScreenPresence()
          curtainParsePendingRef.current = Math.max(0, curtainParsePendingRef.current - 1)
          if (
            curtainParsePendingRef.current === 0 &&
            curtainPaintSeenRef.current &&
            !curtainTimersRef.current.settle
          ) {
            settleSpawnCurtain()
          }
        })
      }
      const hiddenBuf: string[] = []
      let hiddenTimer: ReturnType<typeof setTimeout> | null = null
      const flushHidden = () => {
        if (hiddenTimer) {
          clearTimeout(hiddenTimer)
          hiddenTimer = null
        }
        if (hiddenBuf.length === 0) return
        const chunk = hiddenBuf.join('')
        hiddenBuf.length = 0
        try {
          writeTracked(chunk)
        } catch {
          /* term disposed mid-flush */
        }
      }
      flushHiddenWritesRef.current = flushHidden
      // Hot-path subscribe: preload dispatches PTY bytes directly to this
      // pane's callback via a sessionId → Set<cb> registry. Avoids the
      // O(panes) filter-and-return work the fanout variant did on every
      // output byte — critical when many PTYs are streaming at once.
      unsubOutputRef.current = window.workspace.onTerminalOutputForSession(
        sessionId,
        (data, offset) => {
          if (offset !== undefined && snapshotOffset >= 0) {
            const start = offset - data.length
            if (offset <= snapshotOffset) return
            if (start < snapshotOffset) data = data.slice(snapshotOffset - start)
          }
          markOutput(sessionId) // keystroke→echo probe: the clock stops here
          // Curtain dismissal: Claude's UI renders its prompt with box-
          // drawing chars (╭ at top-left of the input box, ╰ at bottom-
          // left). Either is a strong signal we're past the spawn echo
          // and into Claude's own paint, so it's safe to reveal.
          // A shell echo / first repaint is not a completed resume. Keep the
          // pool slot until output settles, including for hidden Codex panes
          // whose curtain cannot supply a visible-readiness signal.
          if (autoCommandSentAtRef.current > 0) bootTokenRef.current?.output()
          if (!spawnCurtainClearedRef.current) {
            curtainLastDataRef.current = Date.now()
            curtainRepaintDeadlineRef.current = 0 // the repaint has started
            const painted = hasAgentFramePaint(paintCarry + data)
            paintCarry = painted ? '' : data.slice(-PAINT_CARRY_CHARS)
            if (curtainPaintSeenRef.current || painted) {
              scheduleSpawnCurtainLift()
            } else if (awaitingRepaintRef.current) {
              // We cleared the screen and asked a CONFIRMED-LIVE agent to
              // redraw; these are the first bytes since. They are its frame,
              // not the echo — the echo happened before the reset.
              awaitingRepaintRef.current = false
              curtainPaintSeenRef.current = true
              scheduleSpawnCurtainLift()
            }
          }
          if (!writesEnabled) {
            preOpenBuffer.push({ data, offset })
            preOpenBytes += data.length
            // Over cap: drop the oldest chunks and REMEMBER that we did.
            // This stream is Claude's alt-screen paint, so a tail that starts
            // mid-escape-sequence would garble the terminal — the open() path
            // reset()s first when this flag is set, giving the tail a clean
            // slate to paint onto. Everything trimmed is still durable in the
            // on-disk journal (⌘⇧↑ replays it).
            while (preOpenBytes > PRE_OPEN_CAP && preOpenBuffer.length > 1) {
              const dropped = preOpenBuffer.shift()!
              preOpenBytes -= dropped.data.length
              droppedPreOpenEnd = Math.max(droppedPreOpenEnd, dropped.offset ?? Infinity)
              preOpenTruncated = true
            }
          } else if (visibleRef.current) {
            // Foreground pane: any buffered background output flushes first
            // (preserves order), then this message writes live.
            if (hiddenBuf.length) flushHidden()
            writeTracked(data)
          } else {
            // Background pane: coalesce, flush on a slow timer.
            hiddenBuf.push(data)
            if (!hiddenTimer) hiddenTimer = setTimeout(flushHidden, HIDDEN_FLUSH_MS)
          }
        },
      )

      // Now that this pane is subscribed, ask main to fire any deferred
      // auto-command (e.g. `claude --resume <id>` from restore) so its output
      // lands in our preOpenBuffer / term instead of being broadcast before
      // any subscriber existed. The boolean return tells us whether we're a
      // fresh spawn (fired = true) or a renderer-remount of a still-live
      // session (fired = false) — the open() flush below uses that to decide
      // whether to replay the on-disk journal for agent panes.
      // Re-assert visibility now that we're definitely bound to a live session.
      // The visibility effect also reports at mount, but on the restore path it
      // can land before this pane's PTY exists in main (spawn is async), where
      // it no-ops — leaving a background pane stuck on the fast foreground
      // flush interval. Reporting again here closes that window.
      void window.workspace.setTerminalVisible?.(sessionId, visibleRef.current)

      // Fire the deferred autocommand through the BOOT SCHEDULER, a
      // concurrency-gated pool: with dozens of restored Claude panes, resuming
      // them all at once is an O(all-tabs) workload that pegs the CPU and never
      // finishes ("even after minutes they haven't all started"). The pool caps
      // how many `claude --resume` reprints run at once; the rest queue and
      // start as slots free (each pane frees its slot from liftSpawnCurtain
      // once its prompt has painted). The VISIBLE pane fires immediately; a
      // hidden pane revealed while still queued is promoted to the front by the
      // visibility effect (bootTokenRef). autoCommandFiredRef resolves once the
      // (possibly deferred) trigger returns, preserving the fired/remount
      // signal the replay + curtain logic depend on.
      autoCommandFiredRef.current = new Promise<boolean>((resolve) => {
        bootTokenRef.current = scheduleBootTask(
          () => {
            const fire = () => {
              autoCommandSentAtRef.current = Date.now()
              try {
                const triggerResult = window.workspace.triggerTerminalAutoCommand?.(sessionId)
                Promise.resolve(triggerResult)
                  .then((r) => resolve(r?.fired ?? true))
                  .catch(() => resolve(true))
              } catch {
                resolve(true)
              }
            }
            // GEOMETRY GATE. `claude --resume` lays the whole transcript out at
            // whatever width the PTY has when it runs, so a pane we can measure
            // must be measured FIRST — otherwise the transcript is painted at
            // the spawn size and re-wrapped when the real fit lands, which is
            // what corrupts scrollback alignment.
            //
            // Only visible panes can be measured (a hidden pane has no xterm).
            // Hidden panes fire straight away and use their persisted per-leaf
            // geometry — same size they had last session, so usually exact.
            // The timeout guarantees a pane whose fit never lands still
            // resumes rather than hanging forever.
            if (!visibleRef.current) {
              fire()
              return
            }
            let fired = false
            const once = () => {
              if (fired) return
              fired = true
              fire()
            }
            void geometryReadyRef.current?.promise.then(once)
            setTimeout(once, GEOMETRY_GATE_TIMEOUT_MS)
          },
          // Revive newest-used first. Mount order is DB order — arbitrary —
          // so without this the agent you worked in last night could sit
          // behind panes you have not opened in weeks. The tab's stamp is the
          // same persisted record Recent and the visit stack read.
          //
          // NOT `immediate` for a visible pane any more. The PTY's spawn size
          // is a guess; what matters is the size at the moment `claude
          // --resume` RUNS, because that is the width it lays the whole
          // transcript out at. open() below measures the real pane, sends
          // TERMINAL_RESIZE, and only then promotes this task — so the
          // transcript is laid out once, at the right width, with no re-wrap.
          // (Hidden panes never open; they stay queued and resume at their
          // persisted per-leaf geometry, which is the same size they had last
          // session.)
          {
            immediate: false,
            priority: (tabId ? useTerminalStore.getState().tabs[tabId]?.lastInteractionAt : undefined) ?? 0,
          },
        )
      })
      // `fired === false` covers TWO very different panes now:
      //  - a live-remount of an already-RUNNING claude (no spawn echo to
      //    hide — lift immediately, the pre-eager behavior), and
      //  - an EAGER boot pane whose resume fired from MAIN before this
      //    renderer existed: the journal replays the shell prompt + typed
      //    `claude --resume …` line, which is exactly the noise the curtain
      //    exists to hide. Main knows which is which: painted == the agent's
      //    UI has taken the screen. Unpainted → keep the curtain; the
      //    reveal-on-paint poll and its failsafes own the lift from there.
      autoCommandFiredRef.current
        .then(async (fired) => {
          if (fired) return
          if (!isAgentKind(paneKind)) {
            scheduleSpawnCurtainLift()
            return
          }
          try {
            const st = await window.workspace.agentPaneState?.(sessionId)
            if (st?.agentProcessAlive && st.painted) setRunningView(true)
            if (!st || st.painted) scheduleSpawnCurtainLift()
          } catch {
            // No answer → old behavior; never wedge a pane behind the curtain.
            scheduleSpawnCurtainLift()
          }
        })
        .catch(() => undefined)

      const inputDiagnostics = createTerminalInputDiagnostics(sessionId, containerRef.current, () => ({
        visible: visibleRef.current, active: activeRef.current,
      }))
      inputDiagnosticsRef.current = inputDiagnostics
      dataSub = term.onData((data) => {
        inputDiagnostics.event('data')
        markKeyInput(sessionId) // keystroke→echo probe: the clock starts here
        window.workspace.writeTerminal(sessionId, data)
      })

      // When a full-screen app leaves the alternate screen, reset the input
      // modes it may have enabled and not cleaned up (crash / kill / bug):
      // mouse tracking (1000/1002/1003 + encodings 1005/1006/1015), focus
      // reporting (1004), and application cursor keys (DECCKM, 1). Left on, the
      // now-foreground shell receives raw mouse-move / focus escape codes as
      // garbage text, and arrow keys misbehave. This only rewrites xterm's local
      // mode state — nothing is sent to the PTY — and a legit TUI that re-enters
      // the alt-screen simply re-sets the modes it wants.
      bufSub = term.buffer.onBufferChange((buf) => {
        if (buf.type === 'normal') {
          term.write(INPUT_MODE_RESET)
        }
        // A buffer swap is the single most common way an unseen boundary stops
        // being valid: leaving the alt screen DESTROYS every marker on it, and
        // entering it puts a different buffer in front of a normal-buffer
        // boundary. Re-decide here or the chip outlives the thing it points at.
        refreshUnseen()
      })

      // Answer OSC 10/11 "what's your fg/bg color?" queries. Many TUIs —
      // Claude Code, vim, delta, bat — query this to pick light- vs
      // dark-appropriate colors; xterm.js doesn't reply by default, so they
      // fall back to assuming a DARK terminal and render dark diff blocks +
      // dim context lines that are unreadable on our light theme. We reply
      // with the live theme color so they adapt. Only the `?` *query* is
      // intercepted; an actual "set color" OSC still falls through to xterm.
      const oscColorReply = (osc: number, hex: string): string => {
        const r = hex.slice(1, 3)
        const g = hex.slice(3, 5)
        const b = hex.slice(5, 7)
        // 8-bit hex doubled into the 16-bit rgb: form terminals expect.
        return `\x1b]${osc};rgb:${r}${r}/${g}${g}/${b}${b}\x07`
      }
      term.parser.registerOscHandler(11, (data) => {
        if (data !== '?') return false
        window.workspace.writeTerminal(sessionId, oscColorReply(11, currentThemeObj().background))
        return true
      })
      term.parser.registerOscHandler(10, (data) => {
        if (data !== '?') return false
        window.workspace.writeTerminal(sessionId, oscColorReply(10, currentThemeObj().foreground))
        return true
      })

      // OSC 52 — clipboard set. vim/tmux/Claude and other TUIs copy via this
      // sequence (`52;<targets>;<base64>`); xterm.js doesn't wire it to the
      // OS clipboard by default, so "yank in vim → ⌘V elsewhere" silently did
      // nothing in our panes. Decode the base64 payload to the system
      // clipboard. We ignore the read/query form (`;?`) — replying with
      // clipboard contents to any program that asks is a security footgun.
      term.parser.registerOscHandler(52, (data) => {
        const semi = data.indexOf(';')
        if (semi < 0) return false
        const payload = data.slice(semi + 1)
        if (payload === '?' || payload === '') return false
        try {
          // atob alone yields a byte-per-char binary string — non-ASCII
          // yanks (accents, box chars, emoji) pasted as mojibake. Decode
          // the bytes as UTF-8, which is what every OSC 52 emitter sends.
          const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))
          const text = new TextDecoder().decode(bytes)
          navigator.clipboard.writeText(text).catch(() => undefined)
        } catch {
          /* malformed base64 — ignore */
        }
        return true
      })

      // Shift+Enter → insert a newline rather than submit. xterm sends CR for
      // Enter regardless of Shift, so TUIs like Claude can't tell them apart
      // and you can't write multi-line input. Send LF (\n) on Shift+Enter:
      // agent input boxes treat LF as a newline while CR submits, and shells
      // treat a lone LF the same as Enter (harmless). Returning false stops
      // xterm from also sending its default CR.
      term.attachCustomKeyEventHandler((e) => {
        if (e.type !== 'keydown') return true
        if (
          e.key === 'Enter' &&
          e.shiftKey &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey
        ) {
          window.workspace.writeTerminal(sessionId, '\n')
          return false
        }
        // Plain arrow keys: emit the legacy sequence OURSELVES so Claude
        // Code's interactive selection menus (which only parse legacy
        // arrows) always receive one — even if xterm's kitty-keyboard mode
        // would otherwise encode it as CSI-u and the menu silently drops it
        // (the "down arrow does nothing on a Claude question" bug). The CSI
        // guard below tries to keep kitty off, but this makes it robust
        // regardless. DECCKM-aware: application-cursor-mode apps (readline)
        // still get SS3 (ESC O x), exactly what xterm would send in legacy
        // mode — so this is behaviour-neutral for everything except kitty.
        // Only unmodified arrows; Shift/Ctrl/Alt/Cmd+Arrow pass through.
        if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          const dir =
            e.key === 'ArrowUp' ? 'A'
            : e.key === 'ArrowDown' ? 'B'
            : e.key === 'ArrowRight' ? 'C'
            : e.key === 'ArrowLeft' ? 'D'
            : null
          if (dir) {
            const intro = term.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b['
            window.workspace.writeTerminal(sessionId, intro + dir)
            return false
          }
        }
        return true
      })

      titleSub = term.onTitleChange((title) => {
        // No filtering here: main's renameTab gates titles by OWNERSHIP (the
        // agent must have taken the screen before its pane's titles count),
        // and one authority beats two half-copies of a rule.
        onTitleChange?.(title)
      })

      // Copy-on-select — release a drag-selection copies to clipboard.
      //
      // Debounced to the END of the gesture, and sequence-guarded. xterm
      // fires selectionChange for every INTERMEDIATE selection during a
      // drag ("h", "he", "hel", …) and clipboard writeText is async with
      // no ordering guarantee — the first 1-char write could resolve last
      // and clobber the full text ("copied… but ⌘V pastes one character").
      // The same race let a stray micro-selection overwrite an OSC 52 copy.
      // One write per gesture; a stale timeout can never win.
      let copyTimer: ReturnType<typeof setTimeout> | null = null
      let copySeq = 0
      term.onSelectionChange(() => {
        if (copyTimer) clearTimeout(copyTimer)
        const seq = ++copySeq
        copyTimer = setTimeout(() => {
          if (cancelled || seq !== copySeq) return
          let selection = ''
          try {
            selection = term.getSelection()
          } catch {
            return /* term disposed mid-timeout */
          }
          if (selection && selection.trim()) {
            navigator.clipboard.writeText(selection).catch(() => undefined)
          }
        }, 150)
      })

      // Retire the boundary as the user catches up. Step 1: when the seam
      // scrolls into view they've located the new output → hide the jump
      // chip and remember it was seen. Step 2: once they then reach the live
      // tail again, the "new" is now just "current" → dispose divider + tick.
      // Previously this early-returned on a disposed marker, which meant the
      // one state that could never clear itself was the one that most needed
      // to. Now every scroll re-decides from scratch.
      term.onScroll(() => refreshUnseen())

      // We DO NOT call term.open here. Opening 9+ xterm instances in parallel
      // (e.g. on startup-restore) reproducibly throws
      // `Cannot read properties of undefined (reading 'dimensions')` from
      // xterm's internal RAF callbacks — even with the DOM renderer. The fix
      // is to defer opening until the pane is actually visible to the user:
      // the visible-effect below calls `openNow` exactly once per pane,
      // serially as the user focuses each one. PTY output is still buffered
      // into the Terminal instance via `term.write()` (xterm buffers writes
      // until open) so nothing is lost in the meantime.
      // Attach/detach helpers — see file-top comment for the rationale.
      // Both reference termRef.current at call time so they survive HMR.
      let webglRetries = 0
      const attachWebgl = () => {
        if (cancelled || !termRef.current || !opened) return
        if (webglRef.current) return
        // Under automation (Playwright sets navigator.webdriver) there's no
        // real GPU — the WebGL renderer can lose its context and crash the
        // pane, and it paints text to a canvas the DOM can't read. Fall back
        // to xterm's DOM renderer so E2E can both stay alive and assert on
        // .xterm-rows text. Real users are unaffected.
        if (typeof navigator !== 'undefined' && navigator.webdriver) return
        if (webglRetries >= 3) {
          // Loud once-per-pane: scroll/paint will run on xterm's DOM
          // renderer from here, which is materially slower. Surface this
          // so users with sluggish scroll can confirm WebGL gave up.
          console.warn(
            `[terminal:${paneId}] WebGL retries exhausted — pane is running on the DOM renderer (slower scroll/paint)`,
          )
          return
        }
        webglRetries++
        try {
          const webgl = new WebglAddon()
          webgl.onContextLoss(() => {
            console.warn(
              `[terminal:${paneId}] WebGL context lost (retry ${webglRetries}/3, visible=${visibleRef.current})`,
            )
            try {
              webgl.dispose()
            } catch {
              /* already disposed */
            }
            if (webglRef.current === webgl) webglRef.current = null
            // Only re-attach on the spot for the VISIBLE pane (GPU reset
            // mid-use). For hidden panes the loss is almost always
            // Chromium's per-renderer context cap evicting the oldest
            // context as a new pane opens elsewhere; re-attaching here
            // immediately steals a context back, evicts a different old
            // pane, and cascades until every pane has exhausted its
            // 3-retry budget and silently fallen back to the DOM
            // renderer (= sluggish scroll everywhere). Hidden panes get
            // re-attached lazily by the visibility effect next time they
            // become visible.
            if (!visibleRef.current) return
            requestAnimationFrame(() => {
              if (cancelled || webglRef.current) return
              attachWebgl()
            })
          })
          termRef.current.loadAddon(webgl)
          webglRef.current = webgl
          // Force a paint so the new atlas populates immediately rather
          // than waiting for the next PTY write.
          termRef.current.refresh(0, termRef.current.rows - 1)
          console.debug(`[terminal:${paneId}] WebGL renderer active`)
        } catch (err) {
          console.warn(`[terminal:${paneId}] WebGL attach failed:`, err)
        }
      }
      const detachWebgl = () => {
        const w = webglRef.current
        if (!w) return
        webglRef.current = null
        try {
          w.dispose()
        } catch {
          /* already disposed */
        }
        // After dispose, xterm falls back to DOM automatically. Trigger
        // a paint so the DOM renderer populates the visible viewport
        // (otherwise the last WebGL frame lingers as a stale bitmap).
        try {
          if (termRef.current) {
            termRef.current.refresh(0, termRef.current.rows - 1)
          }
        } catch {
          /* term disposed */
        }
        // Reset the retry budget — once a pane has been backgrounded
        // and re-foregrounded, give WebGL a fresh chance.
        webglRetries = 0
      }

      paneApiRef.current = {
        attachWebgl,
        detachWebgl,
        open() {
          if (opened || cancelled || !containerRef.current) return
          const { width, height } = containerRef.current.getBoundingClientRect()
          if (width < 4 || height < 4) return
          opened = true
          const tAttach = performance.now()
          try {
            term.open(containerRef.current)
          } catch (err) {
            console.warn('[terminal] term.open failed:', err)
            opened = false
            return
          }
          // 418: once opened, a terminal that is not on screen must not draw (xterm pauses its row refresh for a hidden
          // terminal but not the selection redraw every scroll asks for, which on the hidden pane's DOM renderer rebuilds
          // every row). Parsing and the buffer are untouched; the reveal draws the owed rows before its first frame
          // (the layout effect on `visible` below).
          pauseHiddenSelectionDraw(term, () => !visibleRef.current)
          setTerminalOwnerVisible(term, visibleRef.current)
          // Initialize the image decoder only when this pane is first opened.
          // Hidden fleet panes buffer raw bytes until then; they need no WASM
          // decoder or image storage yet.
          try {
            term.loadAddon(new ImageAddon({ storageLimit: 128 }))
          } catch (err) {
            console.warn('[terminal] image addon failed to load:', err)
          }
          // open() only runs when the pane became visible, so attach WebGL
          // inline. The visibility effect handles subsequent flips.
          attachWebgl()
          perfLog(paneId, 'attach', { ms: performance.now() - tAttach })
          requestAnimationFrame(() => {
            if (cancelled || !termRef.current) return
            try {
              // WebGL renderer (loaded above) is pixel-precise — trust
              // FitAddon's count directly. The DOM-fallback measurement
              // correction lives in the HMR-rebind refit() and runs on
              // every refit, so any subsequent fit gets corrected then.
              const tFit = performance.now()
              fit.fit()
              // The agent answers this resize with a repaint; quiet counts from
              // here, not from the reveal two frames ago.
              if (isAgentKind(paneKind)) holdSpawnCurtain()
              window.workspace.resizeTerminal(sessionId, term.cols, term.rows)
              perfLog(paneId, 'fit', { ms: performance.now() - tFit, cols: term.cols, rows: term.rows })
              // The PTY now has this pane's TRUE geometry — release the
              // autocommand. This ordering (spawn → measure → resize →
              // resume) is what stops `claude --resume` painting a 20MB
              // transcript at one width and re-wrapping it at another, which
              // is invisible until you scroll back and read carefully.
              geometryReadyRef.current?.resolve()
              bootTokenRef.current?.promote()
            } catch (err) {
              console.warn('[terminal] initial fit failed:', err)
              // Never strand the resume behind a failed measurement.
              geometryReadyRef.current?.resolve()
              bootTokenRef.current?.promote()
            }
            // Renderer is initialized now — safe to write. Order matters:
            //   1. Replay persisted scrollback from the journal (history
            //      from previous app sessions for this paneId)
            //   2. Flush any output the live PTY emitted while we were
            //      waiting for the user to reveal this pane
            // xterm follows the tail unless the user scrolls up during replay.
            const flushLive = () => {
              writesEnabled = true
              if (preOpenBuffer.length > 0) {
                try {
                  if (preOpenTruncated) {
                    // DROP the buffer. Trimming the oldest chunks leaves a tail
                    // that can begin mid-escape-sequence, and no amount of
                    // reset() makes that parse: reset clears prior state, but
                    // the first partial sequence is still consumed as garbage —
                    // stray spaces and broken alignment in the scrollback.
                    // There is no way to resynchronise a stream from an unknown
                    // offset, so we don't try.
                    //
                    // Nothing is lost: every byte here was already appended to
                    // the on-disk journal by main, and the replay above feeds
                    // that complete stream (from a known start) for shell panes.
                    // Agent panes get a repaint nudge instead — Claude redraws
                    // its whole UI on a size change, which is both correct and
                    // cheaper than replaying a 20MB transcript.
                    term.reset()
                    if (isAgentKind(paneKind)) {
                      // The screen is now blank until the agent redraws: never
                      // uncover it before that repaint begins (bounded).
                      holdSpawnCurtain()
                      curtainRepaintDeadlineRef.current = Date.now() + REPAINT_WAIT_MS
                      window.workspace.nudgeTerminalRepaint?.(sessionId)
                    }
                  } else {
                    for (const chunk of preOpenBuffer) {
                      const drop = chunk.offset === undefined ? 0 : Math.max(0, snapshotOffset - (chunk.offset - chunk.data.length))
                      const tail = chunk.data.slice(drop)
                      if (tail) writeTracked(tail)
                    }
                  }
                } catch (err) {
                  console.warn('[terminal] flush of pre-open buffer failed:', err)
                }
                preOpenBuffer.length = 0
                preOpenBytes = 0
              }
              // Do not override a user who started reading during chunked replay.
              // Second SIGWINCH for claude/codex panes only.
              //
              // History: PTYs spawn 80×24, then `claude --resume` paints
              // its UI at that size. When the user reveals the pane we
              // resize once, but Claude's first redraw can race with our
              // buffer drain — they end up needing to press Enter to
              // unstick. Firing a second resize 350ms later fixes it.
              //
              // For SHELL / SSH panes this second resize is actively
              // harmful: many users run powerlevel10k / starship with
              // async prompts that pause on SIGWINCH. The duplicate
              // signal arriving mid-init causes the prompt to render
              // blank until the user presses Enter. So we gate the
              // second resize on agent kinds only.
              if (isAgentKind(paneKind)) {
                setTimeout(() => {
                  if (cancelled || !termRef.current) return
                  try {
                    holdSpawnCurtain()
                    window.workspace.resizeTerminal(
                      sessionId,
                      termRef.current.cols,
                      termRef.current.rows,
                    )
                  } catch {
                    /* pane already disposed */
                  }
                }, 350)
              }
            }
            // Replay strategy:
            //  - Shell / SSH / unknown: full journal replay (normal-buffer
            //    bytes only — safe to feed into xterm verbatim). Marker shows
            //    "restored from previous session" + "live session" footer.
            //  - Claude / Codex: their journal contains alt-screen sequences
            //    that corrupt xterm if fed naively. Only replay on a LIVE
            //    REMOUNT (renderer process recycled after sleep, etc.) — the
            //    autocommand was already fired previously so the trigger
            //    returns `fired=false`. We slice the journal at the last
            //    smcup so only the pre-alt-screen normal-buffer content
            //    (i.e. the conversation) gets written. On a FRESH spawn the
            //    autocommand just fired and claude --resume will reprint
            //    itself; skip the replay to avoid double rendering.
            if (!paneId) {
              flushLive()
            } else {
              autoCommandFiredRef.current
                .then(async (fired) => {
                  if (cancelled || !termRef.current) return
                  // A fresh agent redraws its own conversation. Reading and
                  // scrubbing a multi-MB journal only to discard it blocks live
                  // output and adds an unnecessary IPC copy on the resume path.
                  if (fired && isAgentKind(paneKind)) {
                    flushLive()
                    return
                  }
                  if (!fired && isAgentKind(paneKind)) {
                    try {
                      const live = await window.workspace.agentPaneState?.(sessionId)
                      if (cancelled || !termRef.current) return
                      if (live?.resumePending) {
                        // A suspended pane being woken (or a resume that has not
                        // painted yet) reports fired=false, but its `--resume`
                        // is about to reprint the conversation. Replaying the
                        // journal first showed the history twice.
                        flushLive()
                        return
                      }
                      if (live?.agentProcessAlive && live.painted) {
                        // A running agent can repaint immediately. Replaying its
                        // entire journal first makes selecting a background tab
                        // wait for historical ANSI parsing. Keep history on disk
                        // and expose it explicitly without blocking live output.
                        setRunningView(true)
                        setDeferredHistory(true)
                        // Main's paint predates this renderer. Restore its bounded
                        // current viewport instead of waiting for idle output.
                        let timeout: ReturnType<typeof setTimeout> | undefined
                        if (window.workspace.terminalSnapshot) try {
                          const snapshot = await Promise.race([
                            window.workspace.terminalSnapshot(sessionId),
                            new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 500) }),
                          ])
                          if (cancelled || termRef.current !== term) return
                          if (snapshot?.data) {
                            snapshotOffset = snapshot.offset ?? 0
                            // A frame repairs only losses at or before its stream offset.
                            // Later gaps still require a full repaint; never parse that tail.
                            preOpenTruncated = droppedPreOpenEnd > snapshotOffset
                            if (!preOpenTruncated) term.write(snapshot.data, () => {
                              if (cancelled || termRef.current !== term) return
                              setScreenMissing(false)
                              liftSpawnCurtain()
                            })
                          }
                        } catch { /* Retain the repaint path and pending-ask strip. */ }
                        finally { if (timeout) clearTimeout(timeout) }
                        flushLive()
                        if (snapshotOffset < 0) {
                          holdSpawnCurtain()
                          window.workspace.nudgeTerminalRepaint?.(sessionId)
                          scheduleSpawnCurtainLift()
                        }
                        return
                      }
                    } catch { /* State unavailable: retain the journal fallback. */ }
                  }
                  // Hidden panes take a replay-gate slot so a 45-pane boot
                  // streams a couple of journals at a time instead of all 45
                  // per frame (the boot-window typing sludge). The visible
                  // pane — the one the human is waiting on — never queues.
                  let releaseReplaySlot: (() => void) | null = null
                  if (!visibleRef.current) {
                    releaseReplaySlot = await acquireHiddenReplaySlot()
                    if (cancelled || !termRef.current) {
                      releaseReplaySlot()
                      return
                    }
                  }
                  let replay = ''
                  let isLiveRemount = false
                  /** False when nothing of the replay shows (a new Windows shell's journal opens with ConPTY's control
                   *  bytes): a pane with no history must not claim it was restored. */
                  let dividers = true
                  const tRead = performance.now()
                  try {
                    // The WHOLE journal. It used to be capped at 256 KB here to
                    // cut first-open latency, but the responsiveness came from
                    // writing it in frame-sized slices (below) — the cap only
                    // discarded history that was already on disk. Measured on
                    // this workspace: the median pane had 789 KB of scrollable
                    // normal-buffer content, so the cap was silently binning
                    // roughly two thirds of it.
                    const { data } = await window.workspace.readScrollback(paneId)
                    // Scrub QUERY sequences (DA/DSR/color probes) recorded by
                    // the old session — replaying them makes xterm answer into
                    // the CURRENT pty, and on a woken bare shell the answer
                    // glues onto the deferred resume command and breaks it.
                    if (isAgentKind(paneKind)) {
                      const journal = scrubTerminalQueries(safeReplayStart(data ?? ''))
                      if (!fired) {
                        isLiveRemount = true
                        replay = journal.slice(0, findAltScreenSafeCutoff(journal))
                      }
                    } else {
                      // The journal mirrors THIS session too; its live bytes are written by flushLive below (dropped
                      // there when truncated, and then the journal is the only complete copy). See journal-replay.ts.
                      const before = journalBeforeSession(data ?? '', preOpenTruncated ? '' : preOpenBuffer.map((c) => c.data).join(''))
                      replay = scrubTerminalQueries(safeReplayStart(before))
                      dividers = hasVisibleText(replay)
                    }
                  } catch {
                    /* fall through with empty replay */
                  }
                  const readMs = performance.now() - tRead
                  if (cancelled || !termRef.current) {
                    releaseReplaySlot?.()
                    return
                  }
                  const tWrite = performance.now()
                  if (replay.length > 0) {
                    try {
                      const header = isLiveRemount
                        ? '\x1b[2m── pane restored from on-disk journal ──\x1b[0m\r\n'
                        : '\x1b[2m── restored from previous session ──\x1b[0m\r\n'
                      if (dividers) term.write(header)
                      // Chunked across frames: one 2 MB write blocked the whole
                      // renderer; 64 KB slices let the first screenful paint and
                      // keep the UI responsive while the rest streams in.
                      writeChunked(
                        term,
                        replay,
                        () => cancelled,
                        () => {
                          releaseReplaySlot?.()
                          if (!isLiveRemount && dividers) {
                            try {
                              term.write('\r\n\x1b[2m── live session ──\x1b[0m\r\n')
                            } catch { /* disposed */ }
                          }
                          perfLog(paneId, 'replay', {
                            bytes: replay.length,
                            readMs,
                            writeMs: performance.now() - tWrite,
                          })
                          flushLive()
                        },
                        // Abandoned mid-stream (unmount): free the slot, write
                        // nothing.
                        () => releaseReplaySlot?.(),
                      )
                      return
                    } catch (err) {
                      console.warn('[terminal] scrollback replay failed:', err)
                    }
                  }
                  releaseReplaySlot?.()
                  perfLog(paneId, 'replay', { bytes: replay.length, readMs, writeMs: 0 })
                  flushLive()
                })
                .catch(() => flushLive())
            }
          })
        },
        refit() {
          if (!opened || !fitRef.current || !termRef.current || !containerRef.current) return
          // Guard against tiny container dimensions during layout transitions.
          // fit.fit() can compute cols=2/rows=1 if the container is mid-collapse,
          // and zsh receives SIGWINCH for that ridiculous size — the user then
          // sees text wrapping at 15 chars even after layout settles.
          const { width, height } = containerRef.current.getBoundingClientRect()
          if (width < 80 || height < 40) return
          if (lastFitKeyRef.current === terminalFitKey(width, height, termRef.current, window.devicePixelRatio)) return
          try {
            const beforeCols = termRef.current.cols
            const beforeRows = termRef.current.rows
            preserveViewport(termRef.current, () => fitRef.current!.fit())
            // Only flush the atlas + force a repaint when cols/rows
            // actually changed. ResizeObserver fires on every pixel of
            // a panel drag; without this gate we were clearing the
            // atlas 60×/sec and the renderer ground to a halt.
            const didResize =
              termRef.current.cols !== beforeCols ||
              termRef.current.rows !== beforeRows
            if (didResize) {
              try {
                webglRef.current?.clearTextureAtlas()
              } catch {
                /* addon disposed mid-call */
              }
              termRef.current.refresh(0, termRef.current.rows - 1)
            }
            const rows = termRef.current.rows
            if (rows < 5) return
            lastFitKeyRef.current = terminalFitKey(width, height, termRef.current, window.devicePixelRatio)
            if (didResize) {
              // Coalesce to the trailing edge of a resize burst — see the
              // ptyResizeTimer declaration above. Capture the latest dims now;
              // the timer forwards only the final size to the PTY.
              const cols = termRef.current.cols
              if (ptyResizeTimer) clearTimeout(ptyResizeTimer)
              ptyResizeTimer = setTimeout(() => {
                ptyResizeTimer = null
                try {
                  window.workspace.resizeTerminal(sessionId, cols, rows)
                } catch {
                  /* pane disposed between schedule and flush */
                }
              }, 80)
            }
          } catch {
            // Element may be hidden / detached briefly during HMR
          }
        },
        isOpened: () => opened,
      }

      resizeObserver = new ResizeObserver(() => {
        // Only refit if we've already opened (i.e. the user has shown this
        // pane at least once). Don't try to open on resize alone.
        //
        // AND only if this pane is currently visible. On a window resize the
        // container of EVERY mounted pane (all tabs, all projects — they stay
        // mounted at visibility:hidden) changes size, firing every observer at
        // once → a storm of fit()+PTY-resize IPCs that makes the whole window
        // resize lag. Hidden panes don't need it now: the become-visible effect
        // refits them when the user next switches to that tab.
        if (!visibleRef.current) return
        paneApiRef.current?.refit()
      })
      resizeObserver.observe(containerRef.current)
      resizeObserverRef.current = resizeObserver
    })

    return () => {
      cancelled = true
      dataSub?.dispose()
      inputDiagnosticsRef.current?.dispose()
      inputDiagnosticsRef.current = null
      titleSub?.dispose()
      bufSub?.dispose()
      try {
        linkProviderRef.current?.dispose()
      } catch {
        /* link provider already gone */
      }
      linkProviderRef.current = null
      disposeModifierLinkClicks?.()
      resizeObserver?.disconnect()
      if (ptyResizeTimer) clearTimeout(ptyResizeTimer)
      unsubOutputRef.current?.()
      // A hidden-write flush timer may still be pending; the unsub above
      // stops new data and flushHidden's term.write is try/caught, so at
      // most one harmless caught write can fire. Drop the ref.
      flushHiddenWritesRef.current = null
      disposeUnseen()
      try {
        webglRef.current?.dispose()
      } catch {
        /* already disposed */
      }
      webglRef.current = null
      termRef.current?.dispose()
      termRef.current = null
      fitRef.current = null
      lastFitKeyRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId])

  // Theme switching: live xterm instances need their `options.theme`
  // swapped + the WebGL atlas flushed so cached glyph colors don't
  // bleed in from the prior palette. Listens to the workspace's theme
  // event broadcast from `src/renderer/lib/theme.ts`.
  useEffect(() => {
    const handler = () => {
      const term = termRef.current
      if (!term) return
      try {
        term.options.theme = currentThemeObj()
        webglRef.current?.clearTextureAtlas()
        term.refresh(0, term.rows - 1)
      } catch {
        /* term mid-dispose */
      }
    }
    window.addEventListener('workspace-theme-changed', handler)
    return () => window.removeEventListener('workspace-theme-changed', handler)
  }, [])

  // 221 B: Home's Open asks for the keyboard in this pane (its dock).
  useEffect(() => {
    if (!paneId) return
    const handler = (e: Event) => {
      if ((e as CustomEvent<{ paneId?: string }>).detail?.paneId !== paneId || !visibleRef.current) return
      const container = containerRef.current
      if (!container || !termRef.current || !canRestoreTerminalFocus(container, 'reveal')) return // not yet: the request is re-offered
      termRef.current.focus()
      takeTerminalFocusRequest(paneId)
    }
    window.addEventListener(FOCUS_TERMINAL_EVENT, handler)
    return () => window.removeEventListener(FOCUS_TERMINAL_EVENT, handler)
  }, [paneId])

  // Terminal font / size / line-height live updates. The atlas + fit
  // both depend on glyph metrics, so we clear the atlas and re-fit
  // after every change.
  useEffect(() => {
    const handler = (e: Event) => {
      const term = termRef.current
      if (!term) return
      const detail = (e as CustomEvent<{ fontFamily: string; fontSize: number; lineHeight: number }>).detail
      try {
        term.options.fontFamily = detail.fontFamily
        term.options.fontSize = detail.fontSize
        term.options.lineHeight = detail.lineHeight
        webglRef.current?.clearTextureAtlas()
        paneApiRef.current?.refit()
        term.refresh(0, term.rows - 1)
      } catch {
        /* term mid-dispose */
      }
    }
    window.addEventListener('workspace-terminal-prefs-changed', handler)
    return () => window.removeEventListener('workspace-terminal-prefs-changed', handler)
  }, [])

  // Keep the ResizeObserver's view of visibility current (both true AND false —
  // the become-visible effect below returns early when hidden, so it can't
  // track the false transition). Gates resize refits to visible panes only.
  useEffect(() => {
    visibleRef.current = visible
  }, [visible])

  // 418: a hidden terminal does not draw, so on reveal its rows are owed. Draw them here, in the commit that makes the
  // pane visible and before the browser paints it, so the first frame shows the current screen (a layout effect, not
  // the passive one below, which may run after that paint).
  useLayoutEffect(() => {
    visibleRef.current = visible
    if (!termRef.current) return
    if (visible) revealHiddenTerminal(termRef.current, () => paneApiRef.current?.attachWebgl())
    else setTerminalOwnerVisible(termRef.current, false)
  }, [visible])

  // Focus-gated WebGL: when this pane's tab becomes visible, attach the
  // WebGL renderer; when it's backgrounded, detach so the GPU context is
  // freed for whichever tab the user switched to. Pane switch within the
  // same tab keeps both panes attached (no flicker). The initial open()
  // path attaches inline, so this effect is only for subsequent flips.
  useEffect(() => {
    visibleRef.current = visible
    // Tell main whether to batch this session's output aggressively. Hidden
    // panes have no latency requirement, and un-batched background output from
    // dozens of panes is what stalls the renderer's event loop (and your
    // typing). Fire-and-forget; a dead session is a no-op in main.
    void window.workspace.setTerminalVisible?.(sessionId, visible)
    inputDiagnosticsRef.current?.event(visible ? 'show' : 'hide')
    // ── Curtain reveal — BEFORE the paneApi guard below. ────────────────
    // This deliberately does not depend on the xterm existing. The panes that
    // get stuck are precisely the ones never opened: hidden since boot, no
    // xterm, and (until the mount effect's async setup finishes) no paneApi
    // either. Returning early on `!api` meant the reveal never ran for them —
    // the one case it was written for.
    if (visible && !spawnCurtainClearedRef.current) {
      // If Claude already PAINTED while this pane was hidden, its UI is right
      // there — drop the curtain now instead of making the user watch
      // "Starting Claude…" wait out the 5s-quiet failsafe, which only starts
      // ticking once a pane becomes visible and has nothing left to trigger on
      // when the agent finished long ago.
      //
      // Gate on paint, NOT on "any output". The autoCommand is typed into a
      // shell, so the shell echoes the whole `claude --resume … --append-
      // system-prompt "…"` line; hiding that echo is precisely what the
      // curtain is for. Lifting on first bytes uncovered it (see the
      // "command garble" note above — same trap, second time).
      if (curtainPaintSeenRef.current) scheduleSpawnCurtainLift()
      // …and if WE never saw the paint, ask main, which did. A pane that
      // subscribed after its agent had already painted has nothing left to
      // observe: no more box-drawing chars are coming, so the local heuristic
      // can never fire and the curtain sat there until a 5s-quiet / 20s-cap
      // failsafe — which a chatty agent keeps resetting. Main watches every
      // byte from spawn and its state survives a renderer reload, so it can
      // answer "is this agent up and drawn?" positively.
      else revealIfAgentAlreadyUp()
    }
    const api = paneApiRef.current
    if (!api) return
    if (visible) {
      // Clicked a pane whose boot autocommand is still queued behind the
      // stagger? Run it now so the agent you're looking at resumes at once.
      bootTokenRef.current?.promote()
      // Catch up on any output buffered while this pane was in the
      // background, immediately, so revealing it has no lag.
      flushHiddenWritesRef.current?.()
      if (api.isOpened()) api.attachWebgl()
    } else {
      api.detachWebgl()
    }
  }, [visible])

  // Open the pane lazily the first time it becomes visible, then refit /
  // refocus on every subsequent show. `paneApiRef.current.open()` is the
  // deferred xterm-attach the mount effect set up — it does nothing if the
  // pane is already opened, so this is safe to fire on every visibility flip.
  //
  // We fire TWO refits: one immediate (next RAF) and one at +200ms. The
  // immediate one catches the common case; the delayed one catches layouts
  // that take a few frames to settle (react-resizable-panels animating).
  // Without the delayed refit, a refit can land mid-transition with a tiny
  // container width and the PTY ends up wrapping at ~15 cols on the next
  // visit ("compressed text" bug).
  useEffect(() => {
    if (!visible) return
    const frame = requestAnimationFrame(() => {
      const api = paneApiRef.current
      if (!api) return
      if (!api.isOpened()) {
        api.open()
      } else {
        api.refit()
      }
      // Only the tab's ACTIVE pane takes the keyboard. Every pane in a split
      // shares `visible`, so focusing on visibility alone meant whichever pane
      // mounted last won — on launch that is DB order, not the pane you were
      // typing in, so restoring a split put the cursor somewhere you did not
      // leave it and you had to click before you could type.
      // Only rendered controls own focus: a retained hidden editor must not
      // strand this reveal, and a visible modal must keep its keyboard.
      if (activeRef.current && containerRef.current && canRestoreTerminalFocus(containerRef.current, 'reveal')) {
        termRef.current?.focus()
      }
    })
    const settleTimer = setTimeout(() => {
      paneApiRef.current?.refit()
    }, 200)
    return () => { cancelAnimationFrame(frame); clearTimeout(settleTimer) }
  }, [visible, sessionId])

  // Tab/project switch boundary tracking. Leaving this pane (visible→false)
  // anchors the unseen boundary; returning (false→visible) resolves it. The
  // return is deferred a frame so the open/refit effect above lands first
  // before resolving the unseen-output indicator.
  const prevVisibleRef = useRef(visible)
  useEffect(() => {
    const wasVisible = prevVisibleRef.current
    prevVisibleRef.current = visible
    if (wasVisible && !visible) {
      markUnseenBoundary()
    } else if (!wasVisible && visible) {
      requestAnimationFrame(() => handleReturn())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  // OS-window switch boundary tracking. Only the foreground pane listens, so
  // background tabs don't all react to a window blur. Mirrors the tab-switch
  // path: blur anchors the boundary, focus resolves it.
  useEffect(() => {
    if (!visible) return
    const onBlur = () => {
      inputDiagnosticsRef.current?.event('wb')
      markUnseenBoundary()
    }
    let focusFrame = 0
    const onFocus = () => {
      inputDiagnosticsRef.current?.event('wf')
      cancelAnimationFrame(focusFrame)
      focusFrame = requestAnimationFrame(() => {
        if (!visibleRef.current || !activeRef.current || document.visibilityState === 'hidden') return
        const container = containerRef.current
        if (container && canRestoreTerminalFocus(container, 'return')) termRef.current?.focus()
      })
      handleReturn()
      // handleReturn only runs a full resolve when it was an away-cycle it
      // started. Focusing while already parked at the tail is the plainest
      // possible evidence the output has been seen, so re-decide regardless.
      refreshUnseen()
    }
    const onVisible = () => {
      inputDiagnosticsRef.current?.event(document.visibilityState === 'visible' ? 'vf' : 'vh')
      if (document.visibilityState === 'visible') onFocus()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      cancelAnimationFrame(focusFrame)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  // Cmd/Ctrl-F opens the in-pane search; Esc closes it. Only the tab's ACTIVE
  // pane opens find — in a split every pane shares `visible`, so gating on
  // visibility alone would open a find box in every pane at once. (Esc still
  // closes an already-open box even if the pane lost active, so a click-away
  // mid-search doesn't strand it.)
  useEffect(() => {
    if (!visible) return
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'f' && !e.shiftKey) {
        if (!active) return
        e.preventDefault()
        setSearchOpen(true)
      } else if (e.key === 'Escape' && searchOpen) {
        if (!active) return
        const focused = document.activeElement as HTMLElement | null
        if (focused?.closest('[role="dialog"]')) return
        e.preventDefault()
        setSearchOpen(false)
        searchRef.current?.clearDecorations()
        termRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [visible, active, searchOpen])

  // ⌘⇧↑ opens the journal-backed history viewer for this pane. Gated on
  // visibility AND active-pane so only the focused pane in a split responds
  // (they all share `visible`). Requires paneId (the journal key) —
  // non-persistent ad-hoc sessions have no journal.
  useEffect(() => {
    if (!visible || !active || !paneId) return
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'ArrowUp') {
        e.preventDefault()
        // They took the offer up (or never needed it) — retire it rather than
        // leaving it sitting behind the overlay.
        setJournalOfferBoth(false)
        setHistoryAtTop(false)
        setHistoryOpen(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [visible, active, paneId])

  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText()
      if (text) window.workspace.writeTerminal(sessionId, text)
    } catch {
      // Clipboard read may fail in some contexts
    }
  }

  function handleContextMenu(e: React.MouseEvent) {
    // Show an iTerm-style menu. Selection is captured here so the menu
    // sees what xterm currently has selected — clicking elsewhere
    // wouldn't necessarily preserve it.
    e.preventDefault()
    const term = termRef.current
    const selected = term?.getSelection() ?? ''
    setContextMenu({ x: e.clientX, y: e.clientY, selection: selected })
    // Accounts this agent could move to (S4 slice 2), fetched per open so the
    // list is current; the menu renders without it until it arrives.
    setMoveTargets([])
    // Moving an agent to another account ships in every build (FEATURES.accounts, 302).
    if (FEATURES.accounts && paneKind === 'claude' && claudeSessionId && paneId) {
      window.workspace.accounts.forPane(paneId)
        // Each target carries its quota (158 incident: "Move to account" named directories, not how much was left).
        // Targets are accounts (one per sign-in; a second directory of the pane's own account is not a move).
        .then((r) => setMoveTargets(r.movable && r.current ? r.snapshot.profiles.filter((p) => p.id !== r.current && (r.targets ? r.targets.includes(p.id) : !(r.sameAccountIds ?? []).includes(p.id))).map((p) => ({ id: p.id, label: p.label, quota: r.quota?.[p.id] })) : []))
        .catch(() => undefined)
    }
  }

  async function runContextAction(action: TerminalContextAction) {
    const term = termRef.current
    switch (action.kind) {
      case 'copy': {
        const text = term?.getSelection() ?? ''
        if (text) await navigator.clipboard.writeText(text).catch(() => undefined)
        break
      }
      case 'paste':
        await pasteFromClipboard()
        break
      case 'selectAll':
        term?.selectAll()
        break
      case 'clear':
        term?.clear()
        break
      case 'reset':
        term?.reset()
        break
      case 'find':
        setSearchOpen(true)
        break
      case 'openUrl':
        await window.workspace.openExternalUrl(action.url).catch(() => undefined)
        break
      case 'revealPath':
        // Tilde expansion happens main-side in the SHELL_REVEAL_IN_FINDER
        // handler; we pass the path as-is.
        await window.workspace.revealInFinder(action.path).catch(() => undefined)
        break
      case 'quickLook':
        // macOS Quick Look (qlmanage -p) main-side; falls back to openPath
        // off macOS. Tilde expansion handled there too.
        await window.workspace.quickLook(action.path).catch(() => undefined)
        break
      case 'openPreview': {
        // Right-click counterpart to the left-click file link: open the path
        // in the workspace preview pane. Resolve a relative selection against
        // the pane cwd first (mirroring openLink); absolute / `~` / Windows
        // drive paths pass through and are tilde-expanded main-side by the
        // preview handler.
        let resolved = action.path
        const isWindowsAbs = /^[A-Za-z]:[\\/]/.test(resolved)
        if (cwd && !resolved.startsWith('/') && !resolved.startsWith('~') && !isWindowsAbs) {
          resolved = cwd.replace(/[\\/]+$/, '') + '/' + resolved.replace(/^\.[\\/]/, '')
        }
        window.dispatchEvent(
          new CustomEvent('workspace-open-preview', {
            detail: { path: resolved, tabId, paneId },
          }),
        )
        break
      }
      case 'openInEditor':
        // Explicit "open in a GUI editor" escape hatch — the right-click
        // counterpart to the left-click preview. Tilde expansion main-side.
        await window.workspace.openInEditor(action.path, { line: 1 }).catch(() => undefined)
        break
      case 'searchGoogle':
        await window.workspace
          .openExternalUrl(`https://www.google.com/search?q=${encodeURIComponent(action.text)}`)
          .catch(() => undefined)
        break
      case 'searchStackOverflow':
        await window.workspace
          .openExternalUrl(`https://stackoverflow.com/search?q=${encodeURIComponent(action.text)}`)
          .catch(() => undefined)
        break
      case 'searchGitHub':
        await window.workspace
          .openExternalUrl(`https://github.com/search?q=${encodeURIComponent(action.text)}&type=code`)
          .catch(() => undefined)
        break
      case 'searchMdn':
        await window.workspace
          .openExternalUrl(`https://developer.mozilla.org/en-US/search?q=${encodeURIComponent(action.text)}`)
          .catch(() => undefined)
        break
      case 'renamePane': {
        if (!tabId || !paneId) break
        // window.prompt is good enough for v1. A floating in-pane editor
        // would be nicer but is a bigger UX project; renaming is
        // infrequent so the modal interruption isn't a real cost.
        const next = window.prompt('Pane title', userTitle ?? '')
        if (next === null) break // cancelled
        const trimmed = next.trim()
        await window.workspace.tabs
          .renamePane(tabId, paneId, trimmed === '' ? null : trimmed)
          .catch(() => undefined)
        break
      }
      case 'setPaneColor': {
        if (!tabId || !paneId) break
        await window.workspace.tabs
          .setPaneColor(tabId, paneId, action.colorId)
          .catch(() => undefined)
        break
      }
      case 'restartPane': {
        if (!tabId || !paneId) break
        await window.workspace.tabs.restartPane(tabId, paneId).catch(() => undefined)
        break
      }
      case 'ejectToNewTab': {
        if (!tabId || !paneId) break
        await ejectPaneToNewTab(tabId, paneId)
        break
      }
      case 'tileFleet': {
        if (!fleetId) break
        await window.workspace.tabs.tileFleet(fleetId).catch(() => undefined)
        break
      }
      case 'removeFromFleet': {
        if (!tabId || !paneId) break
        await window.workspace.tabs.setFleet(tabId, paneId, null).catch(() => undefined)
        break
      }
      case 'restoreTranscript': {
        if (!tabId || !paneId) break
        window.dispatchEvent(new CustomEvent('workspace-local-toast', { detail: { id: 'transcript-restore', severity: 'info', ttlMs: 5000, title: 'Restoring transcript…' } }))
        try {
          const result = await window.workspace.transcriptArchive.restore(tabId, paneId)
          window.dispatchEvent(new CustomEvent('workspace-local-toast', { detail: { id: 'transcript-restore', severity: 'info', ttlMs: 5000, title: result.restored ? `Restored ${result.restored} transcript files` : 'Transcript is already available' } }))
        } catch (e) {
          window.dispatchEvent(new CustomEvent('workspace-local-toast', { detail: { id: 'transcript-restore', ttlMs: 10000, title: 'Couldn’t restore transcript', detail: String(e), severity: 'error' } }))
        }
        break
      }
      case 'changeModel': {
        if (paneId) setModelDialogOpen(true)
        break
      }
      case 'moveToAccount': {
        if (!paneId) break
        if (action.when === 'idle') await moveAgentWhenIdle(paneId, action.accountId, action.label)
        else await moveAgentWithConfirm(paneId, action.accountId, action.label)
        break
      }
      case 'viewSubagents': {
        if (!tabId || !paneId || !claudeSessionId) break
        await window.workspace.tabs
          .openViewBeside({
            tabId,
            paneId,
            viewKind: 'subagents',
            viewState: { sessionId: claudeSessionId, cwd: cwd ?? undefined },
          })
          .catch(() => undefined)
        break
      }
    }
  }

  function runSearch(query: string, direction: 'next' | 'prev') {
    if (!query || !searchRef.current) return
    const opts = { caseSensitive: false, decorations: { matchBackground: '#bb9af7', activeMatchBackground: '#7aa2f7', matchOverviewRuler: '#bb9af7', activeMatchColorOverviewRuler: '#7aa2f7' } }
    if (direction === 'next') searchRef.current.findNext(query, opts)
    else searchRef.current.findPrevious(query, opts)
  }

  return (
    <div
      className="w-full h-full relative overflow-hidden"
      style={{ backgroundColor: 'rgb(var(--bg))' }}
      onContextMenu={handleContextMenu}
    >
      {visible && screenMissing && paneId && isAgentKind(paneKind) && <PanePendingAsk paneId={paneId} sessionId={sessionId} />}
      {/* Symmetric 6px breathing room around xterm. Industry-standard
          buffer for terminal chrome (Warp, iTerm tend toward 4–8px).
          xterm's own `scrollbar-gutter: stable` reserves the scrollbar
          column inside its viewport so we don't need extra right
          padding for that. WebGL renderer (loaded after open()) is
          pixel-precise, so cell-width subpixel issues are gone on
          GPU-rendered panes; a measurement-based fallback in the
          HMR-rebind refit handles the rare DOM-fallback case. */}
      {(paneKind === 'claude' || paneKind === 'codex' || paneKind === 'antigravity') && <PaneCliMissing sessionId={sessionId} />}
      <div className="absolute inset-0 p-1.5">
        <div
          ref={containerRef}
          className="w-full h-full"
          onClick={() => termRef.current?.focus()}
        />
      </div>

      {/* Mouse-reporting indicator + escape hatch.
          When a full-screen program turns on mouse tracking and exits without
          turning it off, the shell receives mouse movement as escape sequences
          and the command line fills with unicode garbage — with nothing on
          screen to explain it. iTerm surfaces this state rather than trying to
          detect every exit path perfectly, and that is the right shape: the
          automatic reset (alt-screen exit, PTY exit) is still the primary path,
          but any detection has a miss case, and a miss now degrades to "there
          is a small badge, click it" instead of an unexplainable mess.
          State is read from xterm's own modes, not guessed from bytes. */}
      {mouseReporting && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            resetInputModes()
            termRef.current?.focus()
          }}
          className="absolute top-1.5 right-1.5 z-20 flex items-center gap-1 px-1.5 py-0.5 rounded border border-[rgb(var(--warn))]/40 bg-[rgb(var(--bg-elev))]/90 text-[10px] text-[rgb(var(--warn))] hover:bg-[rgb(var(--bg-panel))] transition-colors"
          title="The program that turned on mouse reporting has exited, but the terminal is still reporting — which is why mouse movement types escape sequences into your shell. Click to turn it off. (While a program is running this badge stays hidden: reporting is its own, and Option-drag selects text without disturbing it.)"
          aria-label="Mouse reporting left on by an exited program — click to turn it off"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="7" y="3" width="10" height="18" rx="5" />
            <path d="M12 7v4" />
          </svg>
          mouse left on
        </button>
      )}

      {/* "The rest of the history is in the journal."
          Shown after a sustained upward pull in a pane whose live buffer has no
          reach — which for an agent pane means ALWAYS, because Claude paints on
          the alternate screen and the alternate screen has no scrollback. That
          is the real answer to "I can't scroll back far" (issue #95, third
          report); the two previous fixes raised retention numbers that were
          never the boundary. See lib/scrollback-reach for the measurement.
          Appears only on the gesture that asks for it, and retires itself. */}
      {(journalOffer || deferredHistory) && paneId && !historyOpen && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            setJournalOfferBoth(false)
            setHistoryAtTop(true)
            setHistoryOpen(true)
          }}
          className="absolute bottom-1.5 right-1.5 z-20 flex items-center gap-1 px-2 py-0.5 rounded border border-[rgb(var(--accent))]/40 bg-[rgb(var(--bg-elev))]/95 text-[10px] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-panel))] transition-colors"
          title={`This pane can't scroll back any further: the agent paints full-screen, and a full-screen view has no scrollback of its own. The complete history is kept on disk — open it here, or press ${kbd('⌘⇧↑')}.`}
          aria-label="Open this pane's full history from the on-disk journal"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M12 8v4l3 2" />
            <circle cx="12" cy="12" r="9" />
          </svg>
          older history
          <span className="text-[rgb(var(--fg-faint))]">{kbd('⌘⇧↑')}</span>
        </button>
      )}

      {/* Spawn curtain — covers the xterm during `claude --resume`'s
          initial typing + Claude's alt-screen warmup. Goes away on the
          first sight of Claude's prompt box-drawing chars or after a
          timeout fallback. The same bg color as xterm so the dismissal
          doesn't flash. */}
      {curtainMounted && (
        <div
          data-testid="terminal-view-loading"
          // Always the FULL cover: a restored agent's reveal repaints in bursts,
          // and a corner badge left all of it on show.
          className="absolute inset-0 z-30 flex items-center justify-center transition-opacity duration-200"
          // Purely a VISUAL veil over Claude's boot repaint — it must NEVER eat
          // input. Blocking pointer events while "spawning" meant a click meant
          // to focus the pane (and any keypress after it) was swallowed during
          // the boot window, so typing never reached Claude. Keep it
          // click-through always; the xterm underneath stays focusable + typeable
          // even while the veil is up (worst case: harmless input during boot).
          style={{ backgroundColor: 'rgb(var(--bg))', opacity: spawning ? 1 : 0, pointerEvents: 'none' }}
        >
          <div className="flex items-center gap-2 text-[11px] text-[rgb(var(--fg-muted))]">
            {/* Hidden panes retain their curtain until reveal; only a visible curtain needs animation. */}
            <span aria-hidden className={`inline-block w-1.5 h-1.5 rounded-full bg-[rgb(var(--accent))]${visible ? ' animate-pulse' : ''}`} />
            {runningView ? 'Restoring terminal view…' : 'Opening terminal view…'}
          </div>
        </div>
      )}

      {/* Per-pane identity badge — only shown when the user has renamed
          this pane or assigned it a color. Sits top-left, pointer-events
          off so it never steals clicks from xterm. Keeps the chrome
          quiet for the common case of unrenamed panes. 275 r3 (audit 286
          #17): never in Home's dock, whose header already names the pane
          (`[data-docked] .terminal-pane-identity`, index.css). */}
      {(userTitle || colorId) && (
        <div
          className="terminal-pane-identity absolute top-1.5 left-2 z-10 pointer-events-none flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-medium bg-[rgb(var(--bg-elev))]/85 backdrop-blur-sm border border-[rgb(var(--border))]/60 text-[rgb(var(--fg-muted))] shadow-sm max-w-[40%]"
        >
          {colorId && (
            <span
              aria-hidden
              className="w-2 h-2 rounded-full flex-shrink-0"
              style={{ backgroundColor: swatchForColorId(colorId) }}
            />
          )}
          {userTitle && <ProjectGlyph project={chipProject} />}
          {userTitle && isAgentKind(paneKind) && <ProviderMark provider={paneKind} />}
          {userTitle && <span className="truncate">{userTitle}</span>}
        </div>
      )}

      {/* Fleet marker — bottom-left. The chief gets a one-click "Tile fleet"
          chip (clicking gathers its workers into one side-by-side split);
          workers get a quiet non-interactive tag so you can tell the fleet
          apart at a glance. Only shown for panes that are part of a fleet. */}
      {FEATURES.fleet && fleetRole === 'chief' && fleetId && (
        <button
          onClick={() => void window.workspace.tabs.tileFleet(fleetId).catch(() => undefined)}
          className="absolute bottom-1.5 left-2 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-[rgb(var(--bg-elev))]/85 backdrop-blur-sm border border-[rgb(var(--accent))]/35 text-[rgb(var(--accent))] shadow-sm hover:bg-[rgb(var(--accent))]/12 transition"
          title="Tile this agent and the subagents it spawned into one split"
        >
          <span aria-hidden>⚑</span>
          Tile fleet
        </button>
      )}
      {FEATURES.fleet && fleetRole === 'worker' && (
        <div
          className="absolute bottom-1.5 left-2 z-10 pointer-events-none flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-medium bg-[rgb(var(--bg-elev))]/80 backdrop-blur-sm border border-[rgb(var(--border))]/60 text-[rgb(var(--fg-faint))] shadow-sm"
        >
          <span aria-hidden>↳</span>
          subagent
        </div>
      )}

      {/* WS-027: an agent's message waiting because you were typing here. */}
      <InboxChip sessionIds={[sessionId]} variant="pane" paneId={paneId} />
      {/* 725: a long-running agent due a new conversation. */}
      <FreshStartChip paneId={paneId} />

      {/* Jump-to-unseen affordance — shown on return when output arrived while
          the user was away and they haven't yet scrolled the boundary into
          view. A quiet chip in the corner; clears once the seam is seen. */}
      {unseenCount > 0 && (
        <button
          onClick={jumpToUnseen}
          className="absolute bottom-2 right-4 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[rgb(var(--bg-elev))]/85 backdrop-blur-sm border border-[rgb(var(--accent))]/35 text-[rgb(var(--accent))] shadow-sm hover:bg-[rgb(var(--accent))]/12 transition"
          title="Scroll to where new output began"
        >
          <span aria-hidden>↑</span>
          {unseenCount} new
        </button>
      )}

      {searchOpen && (
        <div className="absolute top-1.5 right-2 z-10 flex items-center gap-1 bg-[#15151f] border border-[#2a2a3a] rounded-md shadow-lg px-2 py-1">
          <input
            autoFocus
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value)
              runSearch(e.target.value, 'next')
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                runSearch(searchQuery, e.shiftKey ? 'prev' : 'next')
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setSearchOpen(false)
                searchRef.current?.clearDecorations()
                termRef.current?.focus()
              }
            }}
            placeholder="Find in scrollback…"
            className="bg-transparent text-xs text-gray-100 placeholder-gray-600 focus:outline-none w-44"
          />
          <button
            onClick={() => runSearch(searchQuery, 'prev')}
            className="w-5 h-5 flex items-center justify-center rounded text-gray-500 hover:text-gray-200 hover:bg-[#1a1a26]"
            title="Previous match (Shift+Enter)"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M2 5L4 3L6 5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            onClick={() => runSearch(searchQuery, 'next')}
            className="w-5 h-5 flex items-center justify-center rounded text-gray-500 hover:text-gray-200 hover:bg-[#1a1a26]"
            title="Next match (Enter)"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M2 3L4 5L6 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            onClick={() => {
              setSearchOpen(false)
              searchRef.current?.clearDecorations()
              termRef.current?.focus()
            }}
            className="w-5 h-5 flex items-center justify-center rounded text-gray-500 hover:text-gray-200 hover:bg-[#1a1a26]"
            title="Close (Esc)"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
              <path d="M1 1L7 7M7 1L1 7" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      )}
      {modelDialogOpen && paneId && <ModelDialog paneId={paneId} onClose={() => setModelDialogOpen(false)} />}
      {contextMenu && (
        <TerminalContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          selection={contextMenu.selection}
          currentColorId={colorId ?? null}
          canEject={canEject}
          fleetRole={fleetRole ?? null}
          canViewSubagents={paneKind === 'claude' && !!claudeSessionId}
          moveTargets={moveTargets}
          allowPaneId={paneKind === 'claude' && paneId ? paneId : undefined}
          onAction={(a) => {
            void runContextAction(a)
          }}
          onClose={() => setContextMenu(null)}
        />
      )}

      {historyOpen && paneId && (
        <PaneHistoryOverlay
          paneId={paneId}
          initialScroll={historyAtTop ? 'top' : 'bottom'}
          // A claude pane's history lives in its transcript, not its journal —
          // the journal records an alt-screen TUI repainting one frame. Passing
          // the id switches the overlay's source; without one (shell/ssh, or a
          // claude whose id hasn't resolved yet) it stays on the journal, which
          // is the right record for line-oriented output.
          conversationId={paneKind === 'claude' ? claudeSessionId : null}
          cwd={cwd}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  )
}
