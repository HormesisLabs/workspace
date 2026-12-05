import { create } from 'zustand'
import { ASLEEP_GROUPS_KEY, ASLEEP_ON_MAP_KEY, readAsleepGroups, readAsleepOnMap, toggleAsleepGroup, type AsleepOverride } from './fold-rule'

/**
 * 319 (founder pick 4 Oct, option B): where the map draws asleep agents. `onMap` is the global setting (Settings →
 * Workspace, off by default: sleepers live in their project's drawer); `groups` holds a group's own toggle, which
 * overrides it either way. One store, so the Settings toggle and a group chip change the map in the same frame.
 * localStorage like the fold window; unreadable storage means the defaults, never a crash.
 */
export interface AsleepPrefs {
  onMap: boolean
  groups: Record<string, AsleepOverride>
  setOnMap: (on: boolean) => void
  toggleGroups: (keys: readonly string[]) => void
}

function read<T>(fn: () => T, fallback: T): T { try { return fn() } catch { return fallback } }
function write(key: string, value: string | null): void {
  try { if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* private mode / quota */ }
}

export const useAsleepPrefs = create<AsleepPrefs>((set, get) => ({
  onMap: read(() => readAsleepOnMap(localStorage.getItem(ASLEEP_ON_MAP_KEY)), false),
  groups: read(() => readAsleepGroups(localStorage.getItem(ASLEEP_GROUPS_KEY)), {}),
  // A new global choice starts clean: the per-group overrides were exceptions to the old one.
  setOnMap: (on) => { write(ASLEEP_ON_MAP_KEY, on ? '1' : null); write(ASLEEP_GROUPS_KEY, null); set({ onMap: on, groups: {} }) },
  toggleGroups: (keys) => {
    const groups = toggleAsleepGroup(get().onMap, get().groups, keys)
    write(ASLEEP_GROUPS_KEY, Object.keys(groups).length ? JSON.stringify(groups) : null)
    set({ groups })
  },
}))
