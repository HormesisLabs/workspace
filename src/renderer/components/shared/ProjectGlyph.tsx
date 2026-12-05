import { useState } from 'react'
import type { Domain } from '../../../shared/types'
import { swatchForColorId } from '../../../shared/tabColors'
import { useDomainStore } from '../../stores/domainStore'
import { useTerminalStore } from '../../stores/terminalStore'
import './project-glyph.css'

/**
 * A project's glyph beside a name (HW#111; the sidebar tree's tile). One component, sized from the text it
 * sits with: 1.1 × the cap height (.8 em, the HW#109 header rule), centred on the line box by the flex row
 * it is placed in, so it scales with the font — the dock title, the pane header and the name chip all use it.
 *
 * The detected icon when there is one; else a rounded letter tile in the project's colour (the sidebar's
 * tile); a project-less pane gets a neutral dot. Never part of editable text.
 */
type GlyphProject = Pick<Domain, 'name' | 'iconDataUrl' | 'colorId'>

/** A stable pastel for projects with no colour set, from the name. */
export function tileColor(name: string, colorId?: string | null): string {
  if (colorId) return swatchForColorId(colorId)
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `hsl(${h % 360} 30% 62%)`
}

export function projectLetter(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? '?'
}

export function ProjectGlyph({ project, className = '', title }: { project?: GlyphProject | null; className?: string; title?: string }) {
  const [broken, setBroken] = useState<string | null>(null)
  if (!project) return <span aria-hidden className={`project-glyph ${className}`} data-kind="none" title={title} />
  const image = project.iconDataUrl && broken !== project.iconDataUrl ? project.iconDataUrl : null
  if (image) return <span aria-hidden className={`project-glyph ${className}`} data-kind="image" title={title ?? project.name}><img src={image} alt="" onError={() => setBroken(image)} /></span>
  return <span aria-hidden className={`project-glyph ${className}`} data-kind="letter" title={title ?? project.name} style={{ background: tileColor(project.name, project.colorId) }}><b>{projectLetter(project.name)}</b></span>
}

/** The project a tab belongs to (undefined when the tab has none). */
export function useTabProject(tabId: string | null | undefined): GlyphProject | undefined {
  const domainId = useTerminalStore(s => (tabId ? s.tabs[tabId]?.domainId ?? null : null))
  return useDomainStore(s => (domainId ? s.domains.find(d => d.id === domainId) : undefined))
}
