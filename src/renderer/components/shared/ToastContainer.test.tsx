import { render, screen, waitFor, act, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastContainer } from './ToastContainer'
import { StatusBar, STATUS_BAR_HEIGHT_PX } from './StatusBar'
import { useTerminalStore } from '../../stores/terminalStore'
import { delegatedAudit, notificationCenter } from '../../stores/notificationCenter'
import type { Domain } from '../../../shared/types'

/**
 * Covers the "name the tab a toast came from" behavior:
 *  - renderer-local toast() with NO source is auto-stamped with the active
 *    tab's name + owning project's name, and that label renders on the card.
 *  - a non-sticky local toast fired from the tab you're looking at is NOT
 *    suppressed (suppression is scoped to sticky "Claude needs you" toasts).
 */

const DOMAIN: Domain = {
  id: 'dom-1',
  parentId: null,
  name: 'BirdBite',
  icon: '📦',
  description: null,
  projectPath: '/x',
  isActive: true,
  pressure: 0,
  momentum: 0,
  healthStatus: 'unknown' as Domain['healthStatus'],
  healthData: null,
  lastSignalAt: null,
  lastCommitAt: null,
  railwayProjectId: null,
  railwayServiceId: null,
  railwayEnvironmentId: null,
  colorId: null,
  iconDataUrl: null,
  defaultPaneKind: null,
  muteToasts: false,
} as Domain

function seedTab(tabId: string, domainId: string, title: string) {
  useTerminalStore.setState({
    tabs: {
      [tabId]: {
        id: tabId,
        domainId,
        cwd: '/x',
        title,
        tree: { type: 'leaf', id: 'p1', sessionId: 's1' } as never,
        activePaneId: 'p1',
      },
    },
    tabsByDomain: { [domainId]: [tabId] },
    activeTabByDomain: { [domainId]: tabId },
  })
}

function fireLocalToast(payload: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent('workspace-local-toast', {
        detail: { id: 'x1', createdAt: Date.now(), severity: 'info', ...payload },
      }),
    )
  })
}

beforeEach(() => {
  // The notification center is a module singleton — reset it so a backlog from
  // one test can't leak into the next.
  notificationCenter.reset()
  // The local-toast handler reads notification prefs + subscribes to onToast.
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    onToast: vi.fn(() => () => {}),
    settings: {
      get: vi.fn(async () => ({
        notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true },
      })),
    },
    toastAction: vi.fn(async () => {}),
  }
})

describe('ToastContainer — tab-name on renderer-local toasts', () => {
  it('stamps the active tab + project name onto a source-less local toast', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)

    fireLocalToast({ title: 'Copied to clipboard', ttlMs: 5000 })

    // Title shows, and the provenance row names the project and the tab. The
    // separator is its own element now (it used to be baked into the tab
    // string, which is where the doubled "· ·" came from), so assert the two
    // names rather than a combined string.
    expect(await screen.findByText('Copied to clipboard')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('BirdBite')).toBeInTheDocument())
    expect(screen.getByText('deploy script')).toBeInTheDocument()
  })

  it('does not suppress a non-sticky local toast fired from the visible tab', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    // Window focused + currentTabId === the tab it will be stamped with:
    // the OLD suppression would have dropped this. It must still show.
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)

    fireLocalToast({ title: 'Saved', ttlMs: 4000 })

    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('leaves an explicit source untouched (no auto-stamp override)', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)

    // Caller already named a different tab — we must not overwrite it.
    fireLocalToast({
      title: 'From elsewhere',
      ttlMs: 5000,
      source: { tabId: 'other', tabName: 'other pane' },
    })

    expect(await screen.findByText('From elsewhere')).toBeInTheDocument()
    expect(screen.getByText('other pane')).toBeInTheDocument()
    expect(screen.queryByText(/deploy script/)).not.toBeInTheDocument()
  })
})

/**
 * The bell moved OUT of the floating stack and into the bottom status bar —
 * the whole point of the bar being that it never covers Claude's composer.
 * These two components now talk through the notification center, so cover the
 * seam: the bar counts what the container recorded, and expanding from the bar
 * re-opens the container's card stack.
 */
describe('ToastContainer ↔ StatusBar', () => {
  it('a sticky toast is counted by the bar (275 r3: no responder, so on the backlog opener, never as text), and renders once', async () => {
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
      ...(window as unknown as { workspace: Record<string, unknown> }).workspace,
      agentStateCounts: vi.fn(async () => ({ running: 0, blocked: 0, idle: 0 })),
    }
    seedTab('tab-42', 'dom-1', 'deploy script')
    render(
      <>
        <ToastContainer currentTabId={null} activeDomain={DOMAIN} />
        <StatusBar />
      </>,
    )

    fireLocalToast({ title: 'Claude needs you', ttlMs: 0, source: { tabId: 'tab-7' } })

    // Counted the moment it arrives — no waiting for the flash to fold. 275 r3: a local sticky toast names no human
    // responder, so it is not a Needs-you item (no chip); the bar's backlog opener counts it (a bell and "1", no text).
    const opener = await screen.findByRole('button', { name: 'Show 1 other notifications' })
    expect(opener.textContent).toBe('1')
    expect(document.querySelector('[data-needs-you-chip]')).toBeNull()
    // The bar carries no item text (275), so the only card is the toast stack's, and it renders once while flashing.
    expect(within(screen.getByLabelText('Workspace status')).queryByText('Claude needs you')).toBeNull()
    const stack = () => document.querySelector('.fixed') as HTMLElement
    await waitFor(() => expect(within(stack()).getAllByText('Claude needs you')).toHaveLength(1))
  })

  it('anchors the card stack above the status bar, never over it', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({ title: 'Copied to clipboard', ttlMs: 5000 })
    await screen.findByText('Copied to clipboard')
    const stack = container.querySelector('.fixed') as HTMLElement
    expect(stack.style.bottom).toBe(`${STATUS_BAR_HEIGHT_PX + 12}px`)
  })
})

describe('toast readability', () => {
  it('wraps and clamps by line count instead of cutting the message off', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    const long =
      'Restore failed for three panes because the recorded conversation ids no longer exist on disk; they were started with --continue instead and their history is in the journal.'
    fireLocalToast({ title: 'Restore failed', detail: long, ttlMs: 5000 })
    const detail = await screen.findByText(long)

    // The whole message is in the DOM (not sliced), wrapped, and clamped by
    // LINES — an ellipsis only past the cap.
    expect(detail.textContent).toBe(long)
    expect(detail.className).toContain('break-words')
    expect(detail.className).toMatch(/line-clamp-\d/)

    // The card is wider than the old 320px and can't exceed the viewport.
    const card = container.querySelector('.pointer-events-auto') as HTMLElement
    expect(card.className).toContain('w-[min(400px,calc(100vw-2rem))]')
  })

  it('still grows upward from above the status bar, never over the composer', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({ title: 'Tall one', detail: 'x '.repeat(200), ttlMs: 5000 })
    await screen.findByText('Tall one')
    const stack = container.querySelector('.fixed') as HTMLElement
    // Bottom-anchored: extra height extends the stack UP, away from the
    // terminal's bottom-right where Claude's composer lives.
    expect(stack.style.bottom).toBe(`${STATUS_BAR_HEIGHT_PX + 12}px`)
    expect(stack.className).toContain('flex-col')
  })
})

/**
 * The card's SHAPE. The human's report was "weird lines" plus a card that read
 * source-first: a SEVERITY word row, a bold project row, and the actual message
 * last and smallest. These lock in the corrected arrangement.
 */
describe('toast card layout', () => {
  beforeEach(() => {
    notificationCenter.reset()
    useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  })

  it('draws NO internal rules — the card border is the only boundary', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({
      title: 'Update ready',
      detail: 'Restart to install.',
      ttlMs: 5000,
      actions: [{ label: 'Restart now', action: 'restart', accent: true }],
    })
    await screen.findByText('Update ready')
    const card = container.querySelector('.pointer-events-auto') as HTMLElement
    // Every descendant: no top/bottom hairline anywhere inside. A rule at the
    // card's edge is what read as damage ("a line across the top").
    for (const el of Array.from(card.querySelectorAll('*'))) {
      expect((el as HTMLElement).className.toString()).not.toMatch(/\bborder-[tb]\b/)
    }
    // ...including the actions row, which used to carry one.
    const action = screen.getByText('Restart now')
    expect(action.className).not.toMatch(/\bborder\b/)
  })

  it('leads with the MESSAGE and demotes provenance below it', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({ title: 'Claude done', ttlMs: 5000 })
    const title = await screen.findByText('Claude done')
    const project = screen.getByText('BirdBite')

    // The message is the headline: heavier and larger than the source line...
    expect(title.className).toContain('font-semibold')
    expect(title.className).toContain('text-[13px]')
    expect(project.className).not.toContain('font-semibold')
    // ...and it comes FIRST in the document, not last.
    expect(title.compareDocumentPosition(project) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('never prints the severity as a word for info', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({ title: 'Claude done', ttlMs: 5000 })
    await screen.findByText('Claude done')
    // The dot's colour carries severity. "INFO" spent a whole row saying what
    // the dot already said, at higher emphasis than the message itself.
    expect(screen.queryByText('Info')).toBeNull()
    expect(screen.queryByText(/^INFO$/i)).toBeNull()
  })

  it('renders exactly one separator between project and tab', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({ title: 'Claude done', ttlMs: 5000 })
    await screen.findByText('Claude done')
    const card = container.querySelector('.pointer-events-auto') as HTMLElement
    // "BirdBite · · deploy script" was the bug: one separator from the layout
    // and another baked into the string.
    expect(card.textContent).not.toContain('· ·')
    expect((card.textContent?.match(/·/g) ?? []).length).toBe(1)
  })

  it('omits the body row entirely when there is nothing to add', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    // detail echoes the title — TASK AE: that is not a body, it is a repeat.
    fireLocalToast({ title: 'Claude needs you', detail: 'Claude needs you.', ttlMs: 5000 })
    await screen.findByText('Claude needs you')
    const card = container.querySelector('.pointer-events-auto') as HTMLElement
    // No reserved-but-empty row: a blank div with margin is the other classic
    // source of a stray line.
    expect(card.querySelector('.line-clamp-3')).toBeNull()
    expect(card.textContent).not.toContain('Claude needs you.')
  })
})

/**
 * ALIGNMENT. The card's rows used to each find their own left origin — dot,
 * then icon, then text — so nothing lined up and the card read as unfinished.
 * Every row is now [16px gutter][text]; the gutter is drawn into or left empty
 * but never collapses.
 */
describe('toast card alignment', () => {
  beforeEach(() => {
    notificationCenter.reset()
    useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  })

  it('gives every row the same reserved leading slot', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    const { container } = render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({
      title: 'Restore failed',
      detail: 'Three panes could not be restored; their ids are gone from disk.',
      ttlMs: 5000,
    })
    await screen.findByText('Restore failed')
    const card = container.querySelector('.pointer-events-auto') as HTMLElement
    const body = card.querySelector('.line-clamp-3') as HTMLElement
    const message = card.querySelector('.font-semibold') as HTMLElement
    const project = screen.getByText('BirdBite')

    // Each of the three text blocks is preceded by a w-4 gutter inside its row.
    for (const text of [message, project.closest('.flex') as HTMLElement, body]) {
      const row = text.parentElement as HTMLElement
      const gutter = row.firstElementChild as HTMLElement
      expect(gutter.className).toContain('w-4')
      expect(gutter.className).toContain('flex-shrink-0')
    }
    // The detail row's gutter is EMPTY — it holds the column open rather than
    // letting the text slide left when there's no icon to draw.
    const bodyGutter = (body.parentElement as HTMLElement).firstElementChild as HTMLElement
    expect(bodyGutter.textContent).toBe('')
    expect(bodyGutter.className).toContain('w-4')
  })

  it('keeps the age and the dismiss button on one centred line', async () => {
    seedTab('tab-42', 'dom-1', 'deploy script')
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireLocalToast({ title: 'Claude done', ttlMs: 5000 })
    await screen.findByText('Claude done')
    const close = screen.getByLabelText('Dismiss toast')
    const cluster = close.parentElement as HTMLElement
    // Same parent, centred: separately positioned, the age floated below the ×
    // and the two read as debris rather than a pair.
    expect(cluster.className).toContain('items-center')
    expect(cluster.textContent).toMatch(/now|s ago/)
  })
})

/**
 * Dismissing a BANNER is not the same act as clearing a notification.
 *
 * The × on a flashing card used to call the same resolver the notification
 * center panel uses, so swatting away a "Claude needs you" from another tab
 * discarded it outright — the bell forgot that tab ever wanted you, and you had
 * no way back to it. Every notification surface worth copying separates "not
 * now, get off my screen" from "I'm done with this", and only the second is
 * destructive.
 */
describe('a banner you wave away is not a notification you dealt with', () => {
  beforeEach(() => {
    notificationCenter.reset()
    seedTab('tab-other', 'dom-1', 'BirdBite agent')
  })

  /** A sticky ("Claude needs you") toast from a tab we are NOT looking at. */
  function fireStickyFromOtherTab() {
    fireLocalToast({
      id: 'needs-you-1',
      ttlMs: 0, // sticky — enters the bell backlog
      title: 'Claude needs you',
      source: { tabId: 'tab-other', domainId: 'dom-1', tabName: 'BirdBite agent' },
    })
  }

  it('keeps it in the bell when the × is clicked from another tab', async () => {
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireStickyFromOtherTab()
    await screen.findByText('Claude needs you')
    expect(notificationCenter.getState().pending).toHaveLength(1)

    act(() => {
      screen.getByLabelText('Dismiss toast').click()
    })

    // Card gone from the screen…
    await waitFor(() => expect(screen.queryByText('Claude needs you')).toBeNull())
    // …notification still outstanding. This is the whole fix.
    expect(notificationCenter.getState().pending).toHaveLength(1)
    expect(notificationCenter.getState().pending[0].source?.tabId).toBe('tab-other')
  })

  it('still clears for good from the notification center panel', async () => {
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireStickyFromOtherTab()
    await screen.findByText('Claude needs you')
    act(() => {
      screen.getByLabelText('Dismiss toast').click()
    })
    await waitFor(() => expect(screen.queryByText('Claude needs you')).toBeNull())

    // Expand the center — the backlog entry renders there, and ITS × is the
    // deliberate "clear this" made in the place that exists to show you what is
    // outstanding.
    act(() => notificationCenter.setExpanded(true))
    await screen.findByText('Claude needs you')
    act(() => {
      screen.getByLabelText('Dismiss toast').click()
    })
    await waitFor(() => expect(notificationCenter.getState().pending).toHaveLength(0))
  })

  it('resolves for good when the card is clicked through to its tab', async () => {
    // Clicking the toast navigates you to the source tab — you dealt with it.
    render(<ToastContainer currentTabId="tab-42" activeDomain={DOMAIN} />)
    fireStickyFromOtherTab()
    const card = await screen.findByText('Claude needs you')
    const navigate = vi.fn()
    window.addEventListener('workspace-navigate', navigate)
    act(() => {
      card.click()
    })
    window.removeEventListener('workspace-navigate', navigate)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect((navigate.mock.calls[0][0] as CustomEvent).detail).toEqual({
      tabId: 'tab-other', domainId: 'dom-1', tabName: 'BirdBite agent', origin: 'notification',
    })
    await waitFor(() => expect(notificationCenter.getState().pending).toHaveLength(0))
  })
})

/**
 * A pane's state CHANGES, and the notification has to change with it.
 *
 * "Claude needs you" becomes "Claude asked you something" when the turn ends on
 * a question. Both are sticky and share a source tab, so the plain
 * one-sticky-per-source dedup threw the NEW one away and left the stale card
 * standing — the bell then described a state the pane had already left.
 * Identical repeats must still collapse, which is what the dedup is for.
 * (The surviving half of an earlier contributor’s f643e79; main already had its other three.)
 */
describe('a changed sticky supersedes the stale one', () => {
  beforeEach(() => {
    notificationCenter.reset()
    seedTab('tab-src', 'dom-1', 'BirdBite agent')
  })

  const sticky = (id: string, title: string) => ({
    id,
    ttlMs: 0,
    title,
    source: { tabId: 'tab-src', domainId: 'dom-1', tabName: 'BirdBite agent' },
  })

  it('replaces the card when the title changes', async () => {
    render(<ToastContainer currentTabId="tab-elsewhere" activeDomain={DOMAIN} />)
    fireLocalToast(sticky('n1', 'Claude needs you'))
    await screen.findByText('Claude needs you')

    fireLocalToast(sticky('n2', 'Claude asked you something'))
    await screen.findByText('Claude asked you something')

    // The stale one is gone from the screen AND from the bell — one card, one
    // truth about what that pane wants.
    await waitFor(() => expect(screen.queryByText('Claude needs you')).toBeNull())
    const pending = notificationCenter.getState().pending
    expect(pending).toHaveLength(1)
    expect(pending[0].title).toBe('Claude asked you something')
  })

  it('still collapses an identical repeat to one card', async () => {
    render(<ToastContainer currentTabId="tab-elsewhere" activeDomain={DOMAIN} />)
    fireLocalToast(sticky('r1', 'Claude needs you'))
    await screen.findByText('Claude needs you')
    fireLocalToast(sticky('r2', 'Claude needs you'))
    await waitFor(() => expect(notificationCenter.getState().pending).toHaveLength(1))
    expect(notificationCenter.getState().pending[0].id).toBe('r1')
  })
})


// REVERSED on 20 Sep, deliberately. This used to assert that a request with no
// resolvable recipient was shown to the human as a card and counted on the
// bell — fail open, so nothing could be lost. In practice that is how an
// agent's question to its own lead reached the founder ("I'm getting messages
// that shouldn't be for me"), and the founder cannot act on a request nobody
// can say is his. It is still kept, in the delegated audit view, and named
// there as having no resolved recipient — which is the fault worth seeing.
it('does NOT show an unresolved request to the human; it goes to the audit view, named as unresolved', async () => {
  render(<ToastContainer currentTabId={null} />)
  await act(async () => {})
  fireLocalToast({ title: 'Unresolved request · responder unknown', severity: 'warn', ttlMs: 0, quiet: false, waitingFor: 'unknown', intendedResponder: { kind: 'unknown' }, attentionKey: 'direct-question' })
  await act(async () => {})
  expect(screen.queryByText('Unresolved request · responder unknown')).not.toBeInTheDocument()
  expect(notificationCenter.getState().pending).toHaveLength(0)
  expect(notificationCenter.getState().latest).toBeNull()
  expect(notificationCenter.getState().waiting).toHaveLength(1)
  expect(delegatedAudit(notificationCenter.getState())).toMatchObject({ unresolved: 1 })
})


it('matching main completion removes only that request card/backlog, retaining history and unrelated requests',async()=>{
  seedTab('visible','dom-1','Inspect')
  render(<ToastContainer currentTabId="visible" activeDomain={DOMAIN} />)
  const receive=vi.mocked(window.workspace.onToast).mock.calls.at(-1)![0] as (n:any)=>void
  const base={severity:'warn',ttlMs:0,quiet:false,waitingFor:'unknown',intendedResponder:{kind:'unknown'},createdAt:Date.now()}
  act(()=>receive({...base,id:'request-a',title:'Request A',attentionKey:'a',source:{tabId:'origin-a'}}))
  act(()=>receive({...base,id:'request-b',title:'Request B',attentionKey:'b',source:{tabId:'origin-a'}}))
  // Both are unresolved requests, so they are tracked, not shown (see above).
  expect(notificationCenter.getState().waiting?.map(n=>n.id)).toEqual(['request-a','request-b'])
  act(()=>receive({id:'resolution',severity:'info',title:'',quiet:true,resolvedAttentionKey:'a'}))
  // Resolution is still per-request: it retires A and leaves B entirely alone.
  expect(notificationCenter.getState().waiting?.map(n=>n.id)).toEqual(['request-b'])
  expect(notificationCenter.getState().history?.find(n=>n.id==='request-a')).toMatchObject({pending:false,resolvedAt:expect.any(Number)})
})


it.each(['Explicit escalation','Authored question'])('%s remains visible and pending when only native permission resolution arrives',async(title)=>{
 render(<ToastContainer currentTabId="elsewhere" />)
 const receive=vi.mocked(window.workspace.onToast).mock.calls.at(-1)![0] as (n:any)=>void
 const base={severity:'warn',ttlMs:0,quiet:false,waitingFor:'unknown',intendedResponder:{kind:'unknown'},source:{tabId:'worker'},createdAt:Date.now()}
 const legacyKey=JSON.stringify(['codex-native-permission','pane:worker-pane','worker'])
 act(()=>receive({...base,id:'protected-human',title,attentionKey:'pane:worker-pane', ...(title==='Explicit escalation'?{waitingFor:undefined,intendedResponder:{kind:'human',basis:'explicit-escalation',reason:'Human decision'}}:{})}))
 // A native permission is addressed to the human by construction (nobody else
 // can answer one), so it has no waitingFor and shows.
 act(()=>receive({...base,id:'native-permission',title:'Native permission',attentionKey:legacyKey,waitingFor:undefined,intendedResponder:{kind:'human',basis:'native-permission',reason:'Native request'}}))
 // An ESCALATION is addressed to the human and shows; an authored question with
 // no resolvable recipient is tracked instead (see the reversal noted above).
 const human = title==='Explicit escalation'
 if(human) expect(screen.getByText(title)).toBeVisible()
 else expect(screen.queryByText(title)).not.toBeInTheDocument()
 expect(screen.getByText('Native permission')).toBeVisible()
 act(()=>receive({id:'native-resolution',severity:'info',title:'',quiet:true,resolvedAttentionKey:legacyKey}))
 // Either way, resolving the NATIVE permission must not take it with it.
 if(human) expect(screen.getByText(title)).toBeVisible()
 expect(screen.queryByText('Native permission')).not.toBeInTheDocument()
 expect(notificationCenter.getState().pending.some(n=>n.id==='protected-human')).toBe(human)
 if(!human) expect(notificationCenter.getState().waiting?.some(n=>n.id==='protected-human')).toBe(true)
 expect(notificationCenter.getState().history?.find(n=>n.id==='protected-human')?.resolvedAt).toBeUndefined()
})


it('updates a repeated prompt in one card and pending record without another history entry',()=>{
 render(<ToastContainer currentTabId="elsewhere" />)
 const receive=vi.mocked(window.workspace.onToast).mock.calls.at(-1)![0] as (n:any)=>void
 const base={id:'first',severity:'warn',title:'Lior · Workspace · Permission needed',detail:'First request',ttlMs:0,quiet:false,attentionKey:'same-prompt',source:{tabId:'worker'},createdAt:Date.now()}
 act(()=>receive(base))
 const historyCount=notificationCenter.getState().history?.length
 act(()=>receive({...base,id:'repeat',detail:'Updated requested action',quiet:true,updateOnly:true}))
 expect(screen.getByText('Updated requested action')).toBeVisible()
 expect(notificationCenter.getState().pending).toHaveLength(1)
 expect(notificationCenter.getState().pending[0].detail).toBe('Updated requested action')
 expect(notificationCenter.getState().history).toHaveLength(historyCount!)
})
