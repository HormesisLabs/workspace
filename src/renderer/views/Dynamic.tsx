import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { registerView, type ViewPaneProps } from './registry'
import { validateUISpec, type UINode } from '../../shared/uiSpec'
import { swatchForColorId } from '../../shared/tabColors'
import { typeSubmitIntoTerminal } from '../lib/type-submit'
import { useToolShelfStore } from '../stores/toolShelfStore'
import { specItems, type SpecItemPlace } from '../../shared/ui-spec-items'
import { COMPONENT_ITEM_EVENT, COMPONENT_SELECT_EVENT, emitPaneLink, onPaneLink, type ComponentItemDetail, type ComponentSelectDetail } from '../lib/pane-link-events'

/** 222c: the component's items (shared/ui-spec-items) by the container they live in, the selected one, and a click. */
interface ItemsCtx { byContainer: Map<UINode, SpecItemPlace[]>; selected: number; pick: (index: number) => void }
const Items = createContext<ItemsCtx | null>(null)

/**
 * Dynamic — renders an agent-authored UI spec (JSON tree) into themed
 * components. This is the "AI writes components on the fly" surface: the
 * agent sends a spec via createViewPane('dynamic', {spec}) or updates it
 * live with updateViewState, and it renders here — no rebuild, no eval,
 * fully themed, safe.
 *
 * Buttons / row clicks / checklist toggles dispatch their `action` string
 * back to the workspace via a CustomEvent, which the host routes to the
 * agent (the bidirectional loop — human or agent can drive the same pane).
 *
 * State shape: { spec: UISpec, name?: string }. The spec persists on the
 * leaf, so an AI-authored tool survives restart — the basis for the
 * accumulating "Tools shelf" that is the actual moat.
 */

interface State {
  spec?: unknown
  name?: string
  /** PTY session of the agent that authored this component, bound at
   *  creation so button/row/checklist actions route back to it. */
  agentSession?: string
}

/**
 * Route a component action back to the authoring agent. We type a compact,
 * parseable line into the agent's PTY — the agent gets it as a user turn
 * and reacts (it authored the component, so it knows what the action means).
 * This is the bidirectional loop: the human clicks, the agent responds, and
 * it can re-render the same pane via renderComponent. Falls back to a toast
 * if no agent is bound (e.g. the pane was reopened from the shelf).
 */
function dispatchAction(
  agentSession: string | undefined,
  name: string | undefined,
  action: string,
  params?: Record<string, unknown>,
) {
  const payload = `[ui-action] component=${JSON.stringify(name ?? '')} action=${JSON.stringify(action)} params=${JSON.stringify(params ?? {})}`
  // No bound agent (or delivery failed) — let the user know the click was
  // seen but nothing's listening (so a reopened shelf tool doesn't feel
  // silently broken).
  const toastNobodyListening = (): void => {
    window.dispatchEvent(
      new CustomEvent('workspace-local-toast', {
        detail: {
          id: `ui-${Date.now()}`,
          severity: 'info',
          title: 'No agent attached to this component',
          detail: 'Ask an agent to take it over to make its buttons live.',
          ttlMs: 3500,
        },
      }),
    )
  }
  if (agentSession) {
    // Discrete Enter (not payload + '\n') — a glued newline is swallowed
    // by claude's paste detection and the action never submits. Rejects if
    // the pane's agent is gone / never became ready (input not delivered).
    typeSubmitIntoTerminal(agentSession, payload).catch(toastNobodyListening)
    return
  }
  toastNobodyListening()
}

function DynamicView({ paneId, tabId: _tabId, state }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const spec = useMemo(() => validateUISpec(s.spec), [s.spec])
  const agentSession = s.agentSession
  // 222c: items a gallery image can select, and that select it (a click on one reports it; the stage links the two).
  const places = useMemo(() => (spec ? specItems(spec.root) : []), [spec])
  const [selected, setSelected] = useState(-1)
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => onPaneLink<ComponentSelectDetail>(COMPONENT_SELECT_EVENT, paneId, ({ index }) => {
    setSelected(index)
    if (index < 0) return
    requestAnimationFrame(() => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-spec-item="${index}"]`)
      const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
      el?.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' })
    })
  }), [paneId])
  const items = useMemo<ItemsCtx | null>(() => {
    if (places.length === 0) return null
    const byContainer = new Map<UINode, SpecItemPlace[]>()
    for (const p of places) byContainer.set(p.container, [...(byContainer.get(p.container) ?? []), p])
    return { byContainer, selected, pick: (index) => { setSelected(index); emitPaneLink<ComponentItemDetail>(COMPONENT_ITEM_EVENT, { paneId, index }) } }
  }, [places, selected, paneId])

  // Accumulate named components on the Tools shelf so they're reopenable after
  // the pane closes. Only named specs are shelved (an anonymous one-off isn't a
  // reusable tool); the store re-validates and dedupes by name.
  useEffect(() => {
    if (spec?.name) useToolShelfStore.getState().remember(s.spec, agentSession)
  }, [spec, s.spec, agentSession])

  if (!spec) {
    return (
      <div
        className="w-full h-full flex items-center justify-center text-[10px] text-[rgb(var(--fg-faint))]"
        style={{ backgroundColor: 'rgb(var(--bg))' }}
      >
        Empty component — waiting for the agent to author a UI spec.
      </div>
    )
  }

  return (
    <div
      ref={scroller}
      className="w-full h-full overflow-auto text-[rgb(var(--fg))]"
      style={{ backgroundColor: 'rgb(var(--bg))' }}
    >
      {(spec.name || s.name) && (
        <div className="px-3 py-2 border-b border-[rgb(var(--border))]/40 text-[10px] uppercase tracking-[0.2em] text-[rgb(var(--fg-faint))]">
          {spec.name || s.name}
        </div>
      )}
      <div className="p-3">
        <Items.Provider value={items}>
          <Node node={spec.root} agentSession={agentSession} name={spec.name || s.name} />
        </Items.Provider>
      </div>
    </div>
  )
}

function Node({
  node,
  agentSession,
  name,
}: {
  node: UINode
  agentSession: string | undefined
  name: string | undefined
}) {
  const fire = (action: string, params?: Record<string, unknown>) =>
    dispatchAction(agentSession, name, action, params)
  const items = useContext(Items)

  switch (node.type) {
    case 'stack':
    case 'row': {
      const layout = node.type === 'stack' ? 'flex flex-col' : 'flex items-center flex-wrap'
      const style = {
        gap: node.gap ?? 8,
        ...(node.type === 'row' ? { justifyContent: node.align === 'between' ? 'space-between' : node.align === 'center' ? 'center' : 'flex-start' } : {}),
      }
      const places = items?.byContainer.get(node) ?? []
      const child = (c: UINode, i: number) => <Node key={i} node={c} agentSession={agentSession} name={name} />
      // An item that is the whole container (`item: "<key>"`) marks the container itself.
      const whole = places.find(p => p.whole)
      if (whole) return <SpecItem place={whole} className={layout} style={style}>{node.children.map(child)}</SpecItem>
      if (places.length === 0) return <div className={layout} style={style}>{node.children.map(child)}</div>
      // Runs between dividers: each item's siblings are wrapped, so it highlights and scrolls as one.
      const out: ReactNode[] = []
      for (let i = 0; i < node.children.length;) {
        const p = places.find(q => q.start === i)
        if (p) { out.push(<SpecItem key={`item-${p.index}`} place={p} className={layout} style={style}>{node.children.slice(p.start, p.end).map((c, j) => child(c, p.start + j))}</SpecItem>); i = p.end }
        else { out.push(child(node.children[i], i)); i++ }
      }
      return <div className={layout} style={style}>{out}</div>
    }
    case 'heading': {
      const cls = node.level === 1 ? 'text-base font-semibold' : node.level === 3 ? 'text-[11px] font-medium uppercase tracking-wide text-[rgb(var(--fg-muted))]' : 'text-[13px] font-semibold'
      return <div className={cls}>{node.text}</div>
    }
    case 'text':
      return (
        <div
          className={`text-[11px] leading-snug ${node.mono ? 'font-mono' : ''} ${node.muted ? 'text-[rgb(var(--fg-muted))]' : 'text-[rgb(var(--fg))]'}`}
        >
          {node.text}
        </div>
      )
    case 'metric':
      return (
        <div className="px-3 py-2 rounded border border-[rgb(var(--border))]/50 bg-[rgb(var(--bg-elev))]/30 min-w-[90px]">
          <div className="text-[9px] uppercase tracking-wide text-[rgb(var(--fg-faint))]">{node.label}</div>
          <div className="text-[16px] font-semibold tabular-nums mt-0.5">{node.value}</div>
          {node.delta && (
            <div className={`text-[10px] ${node.deltaUp ? 'text-[rgb(var(--ok,34_197_94))]' : 'text-[rgb(var(--fg-muted))]'}`}>
              {node.deltaUp ? '▲' : '▼'} {node.delta}
            </div>
          )}
        </div>
      )
    case 'badge':
      return (
        <span
          className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border"
          style={{
            borderColor: node.color ? `${swatchForColorId(node.color)}66` : 'rgb(var(--border))',
            color: node.color ? swatchForColorId(node.color) : 'rgb(var(--fg-muted))',
          }}
        >
          {node.text}
        </span>
      )
    case 'divider':
      return <div className="h-px bg-[rgb(var(--border))]/50 my-1" />
    case 'spacer':
      return <div style={{ height: node.size ?? 8 }} />
    case 'keyValue':
      return (
        <div className="flex flex-col gap-0.5">
          {node.pairs.map((p, i) => (
            <div key={i} className="flex items-baseline gap-2 text-[11px]">
              <span className="text-[rgb(var(--fg-muted))] min-w-[80px]">{p.key}</span>
              <span className="tabular-nums">{p.value}</span>
            </div>
          ))}
        </div>
      )
    case 'list':
      return node.ordered ? (
        <ol className="list-decimal list-inside text-[11px] space-y-0.5">
          {node.items.map((it, i) => <li key={i}>{it}</li>)}
        </ol>
      ) : (
        <ul className="list-disc list-inside text-[11px] space-y-0.5">
          {node.items.map((it, i) => <li key={i}>{it}</li>)}
        </ul>
      )
    case 'checklist':
      return (
        <div className="flex flex-col gap-0.5">
          {node.items.map((it, i) => (
            <button
              key={i}
              onClick={() => node.toggleAction && fire(node.toggleAction, { index: i, checked: !it.checked })}
              disabled={!node.toggleAction}
              className={`flex items-center gap-1.5 text-[11px] text-left ${node.toggleAction ? 'hover:text-[rgb(var(--accent))]' : 'cursor-default'}`}
            >
              <span className={`w-3 h-3 rounded-sm border flex items-center justify-center text-[8px] ${it.checked ? 'bg-[rgb(var(--accent))]/20 border-[rgb(var(--accent))]' : 'border-[rgb(var(--border))]'}`}>
                {it.checked ? '✓' : ''}
              </span>
              <span className={it.checked ? 'line-through text-[rgb(var(--fg-muted))]' : ''}>{it.text}</span>
            </button>
          ))}
        </div>
      )
    case 'progress':
      return (
        <div className="flex flex-col gap-0.5">
          {node.label && <div className="text-[10px] text-[rgb(var(--fg-muted))]">{node.label}</div>}
          <div className="h-1.5 rounded-full bg-[rgb(var(--border))]/40 overflow-hidden">
            <div className="h-full bg-[rgb(var(--accent))]" style={{ width: `${node.value * 100}%` }} />
          </div>
        </div>
      )
    case 'table':
      return (
        <div className="overflow-auto">
          <table className="w-full text-[11px] border-collapse">
            <thead>
              <tr className="text-[rgb(var(--fg-muted))]">
                {node.columns.map((c, i) => (
                  <th key={i} className="text-left font-medium px-2 py-1 border-b border-[rgb(var(--border))]/50">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((r, ri) => (
                <tr
                  key={ri}
                  onClick={() => node.rowAction && fire(node.rowAction, { row: ri })}
                  className={`border-b border-[rgb(var(--border))]/20 ${node.rowAction ? 'cursor-pointer hover:bg-[rgb(var(--bg-elev))]/40' : ''}`}
                >
                  {r.map((cell, ci) => (
                    <td key={ci} className="px-2 py-1 align-top">{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'button':
      return (
        <button
          onClick={() => fire(node.action, node.params)}
          className={`text-[11px] px-2.5 py-1 rounded border transition-colors ${
            node.accent
              ? 'border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10'
              : 'border-[rgb(var(--border))] text-[rgb(var(--fg-muted))] hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))]/50'
          }`}
        >
          {node.label}
        </button>
      )
    case 'link':
      return (
        <button
          onClick={() => {
            if (node.url) void window.workspace.openExternalUrl(node.url).catch(() => undefined)
            else if (node.path)
              window.dispatchEvent(new CustomEvent('workspace-open-preview', { detail: { path: node.path } }))
          }}
          className="text-[11px] text-[rgb(var(--accent))] hover:underline"
        >
          {node.text}
        </button>
      )
    default:
      return <div className="text-[10px] text-[rgb(var(--fg-faint))]">unsupported node</div>
  }
}

/** One item of the component (222c): a click selects it and shows its image beside it; the selected one is outlined. */
function SpecItem({ place, className, style, children }: { place: SpecItemPlace; className: string; style: CSSProperties; children: ReactNode }) {
  const items = useContext(Items)!
  const on = items.selected === place.index
  return (
    <div
      data-spec-item={place.index}
      data-selected={on || undefined}
      aria-current={on || undefined}
      title={place.item.refs[0] ? `Show ${place.item.refs[0]}` : undefined}
      onClick={() => items.pick(place.index)}
      className={`${className} dyn-spec-item`}
      style={style}
    >
      {children}
    </div>
  )
}

registerView({
  kind: 'dynamic',
  displayName: 'Component',
  component: DynamicView,
  initialState: () => ({}),
})
