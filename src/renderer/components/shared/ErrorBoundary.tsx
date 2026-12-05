import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** What we're guarding — appears in the fallback for context. */
  label?: string
  /** Optional custom fallback factory. Receives the captured error and a
   *  reset callback that re-mounts the children. */
  fallback?: (error: Error, reset: () => void) => ReactNode
  children: ReactNode
}

interface State {
  error: Error | null
}

/**
 * Bound a render tree so its failures don't take down the whole app.
 *
 * Workspaces have many parallel terminal panes; one of them crashing inside
 * xterm/WebGL used to throw the whole renderer into a white screen. Wrapping
 * each pane in this boundary means a bad pane only loses that pane, and the
 * user can hit "Retry" to remount it cleanly.
 *
 * We also log to console + electron-log (via the renderer→main bridge) so
 * the failure is observable in production.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `[ErrorBoundary${this.props.label ? ` · ${this.props.label}` : ''}]`,
      error,
      info.componentStack,
    )
  }

  reset = (): void => {
    this.setState({ error: null })
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    if (this.props.fallback) return this.props.fallback(error, this.reset)

    return (
      <div className="absolute inset-0 flex items-center justify-center p-4 bg-[rgb(var(--bg))]">
        <div className="max-w-md text-center">
          <div className="text-[10px] uppercase tracking-[0.2em] font-semibold text-[rgb(var(--alert))] mb-2">
            {this.props.label ?? 'Component'} crashed
          </div>
          <div className="text-xs text-[rgb(var(--fg-muted))] font-mono break-words mb-3">
            {error.message || String(error)}
          </div>
          <button
            onClick={this.reset}
            className="text-xs px-3 py-1.5 rounded-md border border-[rgb(var(--accent))]/40 text-[rgb(var(--accent))] hover:bg-[rgb(var(--accent))]/10 transition-colors"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }
}
