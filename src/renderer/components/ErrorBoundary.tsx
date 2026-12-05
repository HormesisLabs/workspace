import { Component, type ErrorInfo, type ReactNode } from 'react'
import { bugReportMailto } from '../../shared/bug-report'

interface Props {
  children: ReactNode
}
interface State {
  error: Error | null
}

/**
 * Root error boundary. A render/lifecycle crash anywhere below — a missing
 * import (ReferenceError), an undefined access, an infinite setState loop —
 * would otherwise unmount the whole React tree and leave a BLACK WINDOW with
 * no way back. This catches it and shows a recoverable error card instead.
 *
 * It also self-heals in dev: when Vite pushes an HMR update (e.g. an agent adds
 * the import it forgot), the boundary resets so the now-fixed tree re-renders
 * with no manual reload. A "Reload app" button is the always-works fallback.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Console is piped to electron-log (main.log), so the stack persists on disk.
    console.error('[ErrorBoundary] caught a render crash:', error, info.componentStack)
  }

  componentDidMount(): void {
    // Dev self-heal — no-op in production (import.meta.hot is undefined there).
    if (import.meta.hot) import.meta.hot.on('vite:afterUpdate', this.reset)
  }

  componentWillUnmount(): void {
    if (import.meta.hot) import.meta.hot.off?.('vite:afterUpdate', this.reset)
  }

  reset = (): void => {
    if (this.state.error) this.setState({ error: null })
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children

    // Hardcoded safe colors so the card shows even if theming/CSS is half-broken.
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          background: '#0F0F0E',
          color: '#E8E4DD',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
          zIndex: 999999,
        }}
      >
        <div style={{ width: 'min(640px, 92vw)', maxHeight: '82vh', display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 12, letterSpacing: '0.18em', textTransform: 'uppercase', color: '#C77B49', marginBottom: 8 }}>
            Something broke in the UI
          </div>
          <div style={{ fontSize: 13, color: '#B7B0A6', marginBottom: 12 }}>
            A component crashed while rendering — the app was caught before it went blank. Your
            work and open panes are safe (they live in the database). Try again, or reload.
          </div>
          <div
            style={{
              fontFamily: 'Consolas, ui-monospace, monospace',
              fontSize: 12,
              color: '#E8A17C',
              background: '#1A1917',
              border: '1px solid #33302B',
              borderRadius: 8,
              padding: '10px 12px',
              marginBottom: 14,
              overflow: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {String(error.message || error)}
            {error.stack ? '\n\n' + error.stack : ''}
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              onClick={this.reset}
              style={{
                fontSize: 13,
                padding: '7px 16px',
                borderRadius: 8,
                border: '1px solid rgba(199,123,73,0.4)',
                background: 'rgba(199,123,73,0.12)',
                color: '#E8A17C',
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
            <button
              onClick={() => window.location.reload()}
              style={{
                fontSize: 13,
                padding: '7px 16px',
                borderRadius: 8,
                border: '1px solid #33302B',
                background: 'transparent',
                color: '#E8E4DD',
                cursor: 'pointer',
              }}
            >
              Reload app
            </button>
            {/* 401: a draft in the user's own mail program. The error text above is NOT put in the link (it can carry
                a path or a project name); the user may paste it. Opened by main's window-open handler (mailto only). */}
            <a
              href={bugReportMailto(null)}
              target="_blank"
              rel="noreferrer"
              style={{
                fontSize: 13,
                padding: '7px 16px',
                borderRadius: 8,
                border: '1px solid #33302B',
                color: '#E8E4DD',
                textDecoration: 'none',
                marginLeft: 'auto',
              }}
            >
              Report a bug
            </a>
          </div>
        </div>
      </div>
    )
  }
}
