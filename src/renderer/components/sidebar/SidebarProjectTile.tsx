import type { Domain } from '../../../shared/types'
import { ProjectGlyph } from '../shared/ProjectGlyph'
export { tileColor } from '../shared/ProjectGlyph'

/**
 * The project's identity tile in the tree (mock board 1): the detected icon when there is one, else a rounded
 * letter tile in the project's colour. A fixed 16 px box, so names line up across rows. The same ProjectGlyph
 * the terminal title, pane header and name chip use (HW#111), at the tree's fixed size.
 */
export function SidebarProjectTile({ project, className = '' }: { project: Pick<Domain, 'name' | 'iconDataUrl' | 'colorId'>; className?: string }) {
  return <ProjectGlyph project={project} className={`sidebar-project-tile ${className}`} title="" />
}
