import { useState } from 'react'
import type { Domain } from '../../../shared/types'
import { swatchTripleForColorId } from '../../../shared/tabColors'
import './project-identity.css'

type Identity = Pick<Domain, 'name' | 'icon' | 'iconDataUrl' | 'colorId'>

/** Up to two initials: the first letter of each word, where a word also starts at a camel-case capital
 *  ("HormesisWorkspace" → HW, "Pine Research" → PR, "DomOrbit" → DO, "api" → A). Only letters start one, never a digit or punctuation. */
export function projectInitials(name: string): string {
  const base = name.split(/[\\/]/).filter(Boolean).pop() ?? name
  const words = base.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{L}+/gu) ?? []
  const initials = words.map(w => [...w][0]).join('').slice(0, 2)
  return (initials || [...base.trim()][0] || '?').toUpperCase()
}

/** The generated fallback: the initials on a rounded tile that fills its slot like an image. The initials are drawn by CSS
 *  (`::after { content: attr(data-initials) }`, project-identity.css), never as DOM text, so the identity's text stays
 *  exactly its name for everything that reads it (tooltips, lists, tests, screen readers). */
export function ProjectMonogram({ name, colorId }: { name: string; colorId?: string | null }) {
  const colour = swatchTripleForColorId(colorId ?? undefined)
  return <span className="project-monogram" data-initials={projectInitials(name)} data-coloured={colour ? '' : undefined} style={colour ? { ['--monogram-rgb' as string]: colour } : undefined} aria-hidden />
}

/**
 * A project's identity as the sidebar shows it: its configured icon in a fixed
 * slot, then its name. The icon supplements the name and never replaces it.
 *
 * Fallbacks, in order: the detected image; the configured emoji; a monogram
 * tile (the name's initials) on the project's colour, neutral when it has none
 * (201: every project has an icon, never a stray glyph or nothing). A broken
 * image falls through instead of leaving an empty box. The slot is the same
 * size in every case so names line up across rows.
 */
export function ProjectIdentity({ project, fallbackName, displayName, size = 'sm', showName = true, className = '' }: {
  project?: Identity | null
  /** Shown when the project is unknown (for example a run whose project was removed). */
  fallbackName?: string
  /** A shortened form of the name to draw (the full name stays in the tooltip). */
  displayName?: string
  size?: 'xs' | 'sm'
  showName?: boolean
  className?: string
}) {
  const [broken, setBroken] = useState<string | null>(null)
  const name = project?.name ?? fallbackName ?? 'Unknown project'
  const box = size === 'xs' ? 'w-3.5 h-3.5' : 'w-4 h-4'
  const image = project?.iconDataUrl && broken !== project.iconDataUrl ? project.iconDataUrl : null
  const emoji = !image && project?.icon && [...project.icon].length <= 4 ? project.icon : null
  return (
    <span className={`project-identity inline-flex items-center gap-1.5 min-w-0 ${className}`} data-size={size}>
      <span aria-hidden data-icon-kind={image ? 'image' : emoji ? 'emoji' : 'monogram'} className={`project-identity-icon inline-flex items-center justify-center flex-shrink-0 ${box}`}>
        {image ? (
          <img src={image} alt="" className={`${box} rounded-[3px] object-contain`} onError={() => setBroken(image)} />
        ) : emoji ? (
          <span className={`leading-none ${size === 'xs' ? 'text-[10px]' : 'text-[12px]'}`}>{emoji}</span>
        ) : (
          <ProjectMonogram name={name} colorId={project?.colorId} />
        )}
      </span>
      {showName && <span className="project-identity-name truncate min-w-0" title={name}>{displayName ?? name}</span>}
    </span>
  )
}
