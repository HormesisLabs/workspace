import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { bootTheme } from './lib/theme'
import { installDocVisibility } from './lib/doc-visibility'
import './index.css'

// Apply data-theme on <html> BEFORE React paints, so cold-start lands on
// the user's preferred palette without a brief warm-dark flash.
bootTheme()
// 553 cut 4: a hidden window (visibilityState 'hidden', never blur) pauses every CSS animation.
installDocVisibility()

// ErrorBoundary sits OUTSIDE StrictMode so its componentDidMount (which wires
// the HMR self-heal listener) isn't double-invoked by StrictMode in dev.
createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <StrictMode>
      <App />
    </StrictMode>
  </ErrorBoundary>,
)
