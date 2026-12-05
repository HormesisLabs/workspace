import { useCallback, useEffect, useRef, useState } from 'react'
import { registerView, type ViewPaneProps } from './registry'

/**
 * Browser view — a minimal in-app web browser backed by Electron's <webview>.
 * Lives in the right-side panel (opened from the panel's empty-state launcher),
 * but works in any pane. Chrome is a single toolbar: back / forward / reload +
 * an address bar that doubles as a Google search box.
 *
 * The guest page runs in its own process inside a persistent partition
 * (`persist:hw-browser`), so cookies / logins survive across panes and
 * restarts. The <webview> tag is gated on `webviewTag: true` in the main
 * window's webPreferences — without it this renders an inert element.
 *
 * State shape: `{ url?: string }`. The last-navigated URL is persisted on the
 * leaf (via updateViewState) so the pane reopens to the same page after a
 * restart. We seed the webview's `src` from it once and thereafter drive
 * navigation through the element's own methods, mirroring back what the guest
 * actually loaded via the `did-navigate` events.
 */

interface State {
  url?: string
}

// Electron's <webview> isn't part of React's JSX types. Declare just the
// attributes + element methods we touch — keeps the file self-contained
// without pulling Electron's renderer typings into the build.
interface WebviewTag extends HTMLElement {
  src: string
  loadURL(url: string): Promise<void>
  getURL(): string
  goBack(): void
  goForward(): void
  reload(): void
  stop(): void
  canGoBack(): boolean
  canGoForward(): boolean
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string
          partition?: string
          allowpopups?: string
        },
        HTMLElement
      >
    }
  }
}

/** Turn whatever the user typed into a navigable URL. A bare host (`x.com`,
 *  `localhost:3000`) gets `https://`; anything that doesn't look like a host
 *  becomes a Google search. An explicit scheme is passed through untouched. */
function toUrl(input: string): string {
  const s = input.trim()
  if (!s) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s
  if (!/\s/.test(s) && (/\.[a-z]{2,}(\/|$|:)/i.test(s) || /^localhost(:\d+)?(\/|$)/i.test(s))) {
    return `https://${s}`
  }
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`
}

function BrowserView({ paneId, tabId, state }: ViewPaneProps) {
  const s = (state as State | undefined) ?? {}
  const initialUrl = useRef(s.url ?? '')
  // `address` is what the bar shows (and what the user edits); `src` is what the
  // <webview> is told to load. They diverge while typing and re-sync on navigate.
  const [address, setAddress] = useState(s.url ?? '')
  const [src, setSrc] = useState(s.url ?? '')
  const [canBack, setCanBack] = useState(false)
  const [canForward, setCanForward] = useState(false)
  const [loading, setLoading] = useState(false)
  const webviewRef = useRef<WebviewTag | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const persistUrl = useCallback(
    (url: string) => {
      void window.workspace.tabs.updateViewState(tabId, paneId, { url }).catch(() => undefined)
    },
    [tabId, paneId],
  )

  // Wire up the guest's navigation events: keep the address bar + nav buttons in
  // sync with what actually loaded, persist the URL, and reflect the page title
  // onto the pane so the tab reads like the site instead of "Browser".
  useEffect(() => {
    const wv = webviewRef.current
    if (!wv) return
    const syncNav = () => {
      try {
        const u = wv.getURL()
        if (u && u !== 'about:blank') {
          setAddress(u)
          persistUrl(u)
        }
        setCanBack(wv.canGoBack())
        setCanForward(wv.canGoForward())
      } catch {
        // getURL/canGoBack throw before the guest attaches — ignore.
      }
    }
    const onTitle = (e: Event) => {
      const title = (e as unknown as { title?: string }).title
      if (title) {
        void window.workspace.tabs.setPaneTitle(tabId, paneId, title).catch(() => undefined)
      }
    }
    const onStart = () => setLoading(true)
    const onStop = () => {
      setLoading(false)
      syncNav()
    }
    wv.addEventListener('did-navigate', syncNav)
    wv.addEventListener('did-navigate-in-page', syncNav)
    wv.addEventListener('page-title-updated', onTitle)
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    return () => {
      wv.removeEventListener('did-navigate', syncNav)
      wv.removeEventListener('did-navigate-in-page', syncNav)
      wv.removeEventListener('page-title-updated', onTitle)
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
    }
    // Re-bind when the element first appears (src goes from '' → a URL).
  }, [src, tabId, paneId, persistUrl])

  // Graceful teardown on unmount. When this pane closes, React yanks the
  // <webview> out of the DOM. Destroying a guest that's mid-playback (e.g. a
  // YouTube video) can crash the shared render process — and main's
  // `render-process-gone` auto-recovery responds by reloading the ENTIRE
  // window, so closing this one pane blinks the whole workspace. Stopping any
  // in-flight load and navigating to about:blank first releases the guest's
  // media/GPU work, so Electron can dispose the element quietly. We still let
  // React destroy it (that frees the guest process) — it just dies clean.
  // Empty deps → this cleanup runs only on true unmount, not on nav re-binds.
  useEffect(() => {
    return () => {
      const wv = webviewRef.current
      if (!wv) return
      try {
        wv.stop()
        void wv.loadURL('about:blank').catch(() => undefined)
      } catch {
        // Guest may already be detached / not yet attached — nothing to tear down.
      }
    }
  }, [])

  function navigate(raw: string) {
    const url = toUrl(raw)
    if (!url) return
    setAddress(url)
    const wv = webviewRef.current
    if (wv && src) {
      // Element already mounted — drive it directly so we don't churn `src`.
      void wv.loadURL(url).catch(() => undefined)
    } else {
      // First navigation: mount the webview pointed at this URL.
      setSrc(url)
    }
    persistUrl(url)
  }

  const toolbarBtn =
    'px-1.5 py-0.5 text-[12px] rounded text-[rgb(var(--fg-faint))] enabled:hover:text-[rgb(var(--fg))] ' +
    'enabled:hover:bg-[rgb(var(--bg-elev))] disabled:opacity-30 transition-colors'

  return (
    <div className="w-full h-full flex flex-col" style={{ backgroundColor: 'rgb(var(--bg))' }}>
      <div className="flex items-center gap-0.5 px-1.5 py-1 border-b border-[rgb(var(--border))]/40">
        <button
          onClick={() => webviewRef.current?.goBack()}
          disabled={!canBack}
          className={toolbarBtn}
          title="Back"
        >
          ‹
        </button>
        <button
          onClick={() => webviewRef.current?.goForward()}
          disabled={!canForward}
          className={toolbarBtn}
          title="Forward"
        >
          ›
        </button>
        <button
          onClick={() => (loading ? webviewRef.current?.stop() : webviewRef.current?.reload())}
          disabled={!src}
          className={toolbarBtn}
          title={loading ? 'Stop' : 'Reload'}
        >
          {loading ? '✕' : '⟳'}
        </button>
        <input
          ref={inputRef}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') navigate(address)
          }}
          onFocus={(e) => e.currentTarget.select()}
          placeholder="Search Google or type a URL"
          spellCheck={false}
          className="flex-1 min-w-0 bg-[rgb(var(--bg-elev))] rounded px-2 py-1 text-[11px] font-mono text-[rgb(var(--fg))] placeholder-[rgb(var(--fg-faint))] focus:outline-none focus:ring-1 focus:ring-[rgb(var(--accent))]/40"
        />
      </div>
      <div className="flex-1 min-h-0 relative">
        {src ? (
          <webview
            ref={webviewRef as unknown as React.Ref<HTMLElement>}
            src={initialUrl.current || src}
            partition="persist:hw-browser"
            allowpopups={true}
            className="absolute inset-0 w-full h-full"
            style={{ display: 'inline-flex' }}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[rgb(var(--fg-faint))]">
            <div className="text-[12px]">Type an address or a search above.</div>
            <button
              onClick={() => inputRef.current?.focus()}
              className="text-[11px] px-3 py-1 rounded border border-[rgb(var(--border))]/60 hover:text-[rgb(var(--fg))] hover:bg-[rgb(var(--bg-elev))] transition-colors"
            >
              Focus address bar
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

registerView({
  kind: 'browser',
  displayName: 'Browser',
  component: BrowserView,
  initialState: () => ({}),
})
