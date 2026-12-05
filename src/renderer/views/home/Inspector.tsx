import { HomeIcon, IconRow } from '../../components/icons/HomeIcon'
import { InspectorField } from './InspectorField'
import { inspectorEdit } from './inspector-model'
import { ProjectIdentity } from '../../components/shared/ProjectIdentity'
import { ProviderMark } from '../../components/shared/ProviderMark'
import { useProviderOf } from '../../lib/provider-of'
import { DependencyBadges } from './Badges'
import { KIND_WORD, type InspectorSubject } from './inspector-model'
import type { Domain } from '../../../shared/types'
import type { FitMode } from '../home-layout'
import './inspector.css'

/**
 * The inspector (mock board 1, GUIDELINES §2.6): the selected object's
 * position & size, layout, constraints and state, in a panel at the map's
 * top-right. Read-only where the map has no command yet (position, size);
 * toggles call back into the layout (fit mode, collapse) or the constraints
 * store (pinned, locked), never the map's rects directly.
 */

export function HomeInspector({ subject, project, now, onClose, onFitMode, onToggleCollapsed, onTogglePinned, onToggleLocked, onOpenAll, onMove, onResize }: {
  subject: InspectorSubject | undefined
  project?: Domain
  now: number
  onClose: () => void
  onFitMode?: (key: string, mode: FitMode) => void
  onToggleCollapsed?: (key: string) => void
  onTogglePinned?: (subject: InspectorSubject) => void
  onToggleLocked?: (subject: InspectorSubject) => void
  onOpenAll?: () => void
  /** L8: an x / y edit moves the selection by the delta (one committed move); a w / h edit resizes the container. */
  onMove?: (subject: InspectorSubject, dx: number, dy: number) => void
  onResize?: (subject: InspectorSubject, w: number, h: number) => void
}) {
  const provider = useProviderOf()(subject?.paneId)
  if (!subject) {
    return <aside className="home-inspector" aria-label="Inspector" data-empty>
      <header><strong>Inspector</strong><button className="home-inspector-close" aria-label="Close inspector" onClick={onClose}>×</button></header>
      <section><p className="home-inspector-empty">Select something on the map.</p></section>
    </aside>
  }
  const container = subject.kind === 'project' || subject.kind === 'group'
  const drawn = subject.members.reduce((n, i) => n + i.n, 0)
  return <aside className="home-inspector" aria-label={`Inspector · ${subject.title}`} data-kind={subject.kind}>
    <header>
      <ProjectIdentity project={project} fallbackName={subject.title} showName={false} size="xs" />
      <span className="home-inspector-title">{subject.paneId && provider && <ProviderMark provider={provider} className="pm-gap" />}{subject.title}</span>
      <span className="home-inspector-kind">{KIND_WORD[subject.kind]}</span>
      <button className="home-inspector-close" aria-label="Close inspector" onClick={onClose}>×</button>
    </header>
    <section aria-label="Position and size">
      <div className="home-inspector-lab">Position &amp; size</div>
      <div className="home-inspector-fields">
        {(['x', 'y', 'w', 'h'] as const).map(k => <InspectorField key={k} name={k} value={subject.rect[k]} disabled={subject.locked || ((k === 'w' || k === 'h') && (!container || !!subject.mixed))}
          onCommit={value => { const e = inspectorEdit(subject, k, value); if (e.kind === 'move') onMove?.(subject, e.dx, e.dy); else if (e.kind === 'resize') onResize?.(subject, e.w, e.h) }} />)}
      </div>
      {subject.minSize && <div className="home-inspector-min"><HomeIcon id="fit" size={12} tone="faint" />Smallest {subject.minSize.w} × {subject.minSize.h} · shows every card</div>}
    </section>
    {container && <section aria-label="Layout">
      <div className="home-inspector-lab">Layout</div>
      <div className="home-inspector-seg" role="group" aria-label="Size rule" data-locked={subject.locked || undefined} title={subject.locked ? `${subject.title} is locked: nothing can move or resize it. Unlock below.` : undefined}>
        <button aria-pressed={subject.fitMode === 'fit-content'} disabled={subject.locked} onClick={() => onFitMode?.(subject.key, 'fit-content')} title={subject.locked ? `Locked: unlock ${subject.title} to change its size rule` : 'The container grows and shrinks around its cards'}>Fit to content</button>
        <button aria-pressed={subject.fitMode === 'content-to-container'} disabled={subject.locked} onClick={() => onFitMode?.(subject.key, 'content-to-container')} title={subject.locked ? `Locked: unlock ${subject.title} to change its size rule` : 'The container keeps its size; cards compress inside it'}>Fixed size</button>
      </div>
      {subject.kind === 'group' && <label className="home-inspector-tg"><span>Collapsed</span><button role="switch" aria-checked={!!subject.collapsed} className="home-inspector-sw" onClick={() => onToggleCollapsed?.(subject.key)} aria-label="Collapsed" /></label>}
      <div className="home-inspector-tg"><span>Members</span><span className="home-inspector-members"><IconRow items={subject.members} subject={subject.title} size={12} /><span className="home-inspector-faint">{drawn ? 'all drawn · 100%' : 'none'}</span></span></div>
    </section>}
    <section aria-label="Constraints">
      <div className="home-inspector-lab">Constraints</div>
      <label className="home-inspector-tg"><HomeIcon id="scope" size={12} tone="muted" /><span className="home-inspector-tg-text">Pinned<small>Arrange leaves it here</small></span><button role="switch" aria-checked={subject.pinned} className="home-inspector-sw" onClick={() => onTogglePinned?.(subject)} aria-label="Pinned" /></label>
      <label className="home-inspector-tg"><svg className="hi" data-tone="muted" width={12} height={12} viewBox="0 0 24 24" strokeWidth={2} aria-hidden><rect x={4} y={11} width={16} height={10} rx={2} /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg><span className="home-inspector-tg-text">Locked<small>Nothing can move or resize it</small></span><button role="switch" aria-checked={subject.locked} className="home-inspector-sw" onClick={() => onToggleLocked?.(subject)} aria-label="Locked" /></label>
    </section>
    <section aria-label="State">
      <div className="home-inspector-lab">State</div>
      <div className="home-inspector-state">
        <IconRow items={subject.members} subject={subject.title} size={12} />
        <DependencyBadges human={subject.human} waits={subject.waits} scope={subject.title} now={now} onOpenAll={onOpenAll} />
      </div>
    </section>
  </aside>
}
