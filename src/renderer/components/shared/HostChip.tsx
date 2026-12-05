import { useEffect, useRef, useState } from 'react'
import { hostChipView } from '../../../shared/host-bar'
import { useWorkspaceHealth } from '../../stores/workspaceHealth'
import { HEALTH_PANEL_ATTR, HealthPanel } from './HealthPill'
import './HostChip.css'

/**
 * The status bar's Host chip (201, founder: "host health should also be in the bottom").
 *
 * The MACHINE, not the harness: load against cores, memory (the kernel's pressure level colours it; the number is
 * swap in use), disk free (statfs, the number `df` prints as Avail). Each reading carries its own level, the chip's
 * border the worst of them. The data is the governor's 30 s sample, pushed with the Health report — it was already
 * reaching the renderer and nothing drew it. Hover: every number in words and the top consumers. Click: the Health
 * panel, where the host finding and the janitor's "free space" live. "Host" is the machine; "Workspace" (the pill
 * beside it) is the harness.
 */

const GLYPH = {
  load: <><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 1.5v2.5M15 1.5v2.5M9 20v2.5M15 20v2.5M1.5 9h2.5M1.5 15h2.5M20 9h2.5M20 15h2.5" /></>,
  mem: <><path d="M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.8V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.1a2 2 0 0 0 0-3.8Z" /><path d="M6 19v-3M10 19v-3M14 19v-3M18 19v-3M8 11V9M12 11V9M16 11V9" /></>,
  disk: <><path d="M22 12H2" /><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" /><path d="M6 16h.01M10 16h.01" /></>,
}

/** 213: the machine — a server with two bays. Distinct by shape from the Workspace pill's pulse (`HealthPill`). */
export const HOST_MARK = <><rect x="3" y="3.5" width="18" height="7" rx="1.5" /><rect x="3" y="13.5" width="18" height="7" rx="1.5" /><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6" /></>

export function HostChip() {
  const report = useWorkspaceHealth()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (!t || btnRef.current?.contains(t) || t.closest(`[${HEALTH_PANEL_ATTR}]`)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  // Before the governor's first sample there is nothing true to say: no chip, never a row of zeros.
  if (!report.host) return null
  const v = hostChipView(report.host)
  const part = (key: 'load' | 'mem' | 'disk', label: string) => (
    <span className="host-chip-part" data-level={v[key].level}>
      <svg className="host-chip-glyph" viewBox="0 0 24 24" aria-hidden>{GLYPH[key]}</svg>
      <span data-part={key} aria-label={label}>{v[key].text}</span>
    </span>
  )
  return (
    <>
      <button ref={btnRef} type="button" className="host-chip" data-tone={v.tone} aria-label={v.title} title={v.title} aria-expanded={open}
        onClick={() => { setAnchor(btnRef.current?.getBoundingClientRect() ?? null); setOpen((o) => !o) }}>
        {/* 206/213: the collapsed chip when the bar is short of room (statusbar-fit.ts): the MACHINE glyph in the chip's
            level — never a bare dot, which read as a twin of the Workspace pill's beside it (founder, 54.png). */}
        <svg className="host-chip-mark" data-host-mark viewBox="0 0 24 24" aria-hidden>{HOST_MARK}</svg>
        <span className="host-chip-name">Host</span>
        {part('load', 'load per cores')}
        {part('mem', 'swap in use')}
        {part('disk', 'disk free')}
      </button>
      {open && <HealthPanel anchor={anchor} onClose={() => setOpen(false)} />}
    </>
  )
}
