import { PINS_KEY, useHomeConstraints } from './constraints-store'

/**
 * 645 r2 (review): the panes the human pinned on Home, told to main so the Archived tier never hides them (it may still
 * put them to sleep). Two pins exist, both in this renderer's localStorage only: "Keep visible" on an agent
 * (`home-pinned-agents`, a list of pane ids, HomeActivityMap `useStoredList`) and the Inspector's pin or lock on an agent
 * card (`pane:<id>` in the constraints store, `PINS_KEY`). Until the first report main's tier hides nothing new.
 */
export const KEEP_VISIBLE_KEY = 'home-pinned-agents'

/** The pinned pane ids: the "Keep visible" list plus every `pane:<id>` pin or lock. Pure. */
export function mapPinnedPaneIds(keepVisible: unknown, constraintKeys: Iterable<string>): string[] {
  const out = new Set<string>()
  if (Array.isArray(keepVisible)) for (const id of keepVisible) if (typeof id === 'string' && id) out.add(id)
  for (const k of constraintKeys) if (k.startsWith('pane:') && k.length > 5) out.add(k.slice(5))
  return [...out]
}

function readKeepVisible(): unknown {
  try { return JSON.parse(localStorage.getItem(KEEP_VISIBLE_KEY) ?? '[]') } catch { return [] }
}

/** 674: the pins now, newline-joined and sorted: Home's fold and the sidebar's Asleep row never fold a pinned pane. */
export function mapPinnedKeyNow(): string {
  const { pinned, locked } = useHomeConstraints.getState()
  return mapPinnedPaneIds(readKeepVisible(), [...pinned, ...locked]).sort().join('\n')
}

let last = ''
/** Send the current pins to main when they changed (the first call always sends, so main learns "none" too). */
export function reportMapPins(): void {
  const { pinned, locked } = useHomeConstraints.getState()
  const ids = mapPinnedPaneIds(readKeepVisible(), [...pinned, ...locked]).sort()
  const key = ids.join('\n')
  if (last && key === last.slice(1)) return
  last = `#${key}`
  void window.workspace?.tabs?.reportMapPins?.(ids)?.catch?.(() => { last = '' })
}

/** At app start: report once, then on every constraint change. `PINS_KEY` is read by the store at import. */
export function startMapPinsReport(): () => void {
  void PINS_KEY
  reportMapPins()
  return useHomeConstraints.subscribe(() => reportMapPins())
}
