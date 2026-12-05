import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Domain } from '../../shared/types'
import type { OrgKeysSnapshot } from '../../shared/secrets'
import { useDomainStore } from '../stores/domainStore'
import { OrgView } from './Org'

/**
 * 439 slice 1: the Org page's Keys tab. Every key name, last 4, project and agent here is made up. The page only reads
 * the snapshot main sends and sends names and project ids back; it never holds a value.
 */
const domain = (id: string, name: string, colorId: string): Domain => ({ id, name, colorId } as unknown as Domain)
const SNAP: OrgKeysSnapshot & { ok: true; orgName: string } = {
  ok: true,
  orgName: 'Hormesis Labs',
  locked: null,
  keys: [{
    name: 'ELEVENLABS_API_KEY', last4: 'x9Qa', purpose: 'ElevenLabs TTS for voiceovers', share: { projects: ['p1', 'p2', 'p3', 'p4'] },
    destinations: ['exec'], createdAt: '2026-10-17T08:00:00.000Z', rotatedAt: null, promotedFrom: { projectId: 'p1' }, lastUsedAt: '2026-10-17T09:00:00.000Z',
    grants: [
      { projectId: 'p1', state: 'allowed', destinations: ['exec'], lastUsedAt: '2026-10-17T09:00:00.000Z', requestedBy: 'Nora' },
      { projectId: 'p2', state: 'pending', destinations: ['exec'], lastUsedAt: null, requestedBy: 'Zoe' },
      { projectId: 'p3', state: 'denied', destinations: ['exec'], lastUsedAt: null, requestedBy: 'Omar' },
    ],
  }],
  projectKeys: [
    { projectId: 'p2', name: 'STRIPE_TEST_KEY', purpose: 'checkout tests', destinations: ['exec'], lastUsedAt: null },
    { projectId: 'p3', name: 'MINE_ONLY', purpose: 'one agent', destinations: ['exec'], lastUsedAt: null, blocked: 'MINE_ONLY may be used only by the agent that asked for it, so it cannot be shared.' },
  ],
  shares: [],
}

let org: { keys: ReturnType<typeof vi.fn>; usage: ReturnType<typeof vi.fn>; promote: ReturnType<typeof vi.fn>; share: ReturnType<typeof vi.fn>; rotate: ReturnType<typeof vi.fn>; revoke: ReturnType<typeof vi.fn>; undoShare: ReturnType<typeof vi.fn>; founderOnly: ReturnType<typeof vi.fn> }
beforeEach(() => {
  org = {
    keys: vi.fn(async () => SNAP),
    usage: vi.fn(async () => ({ ok: true, lines: [{ at: '2026-10-17T09:00:00.000Z', event: 'use', projectId: 'p1', agent: 'Nora', detail: 'exec exit=0: tts --voice calm' }] })),
    promote: vi.fn(async () => ({ ok: true })),
    share: vi.fn(async () => ({ ok: true })),
    rotate: vi.fn(async () => ({ ok: true })),
    revoke: vi.fn(async () => ({ ok: true, queued: false })),
    undoShare: vi.fn(async () => ({ ok: true })),
    founderOnly: vi.fn(async () => ({ ok: true })),
  }
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { ...(window as unknown as { workspace?: Record<string, unknown> }).workspace, org }
  useDomainStore.getState().setDomains([domain('p1', 'Roboshop', 'blue'), domain('p2', 'BirdBite', 'green'), domain('p3', 'Atlas', 'red'), domain('p4', 'Muse', 'purple')])
})

async function mount() {
  render(<OrgView paneId="pane-org" tabId="tab-org" state={{}} visible />)
  await act(async () => { await Promise.resolve() })
  return screen.getByRole('heading', { name: 'Shared keys' }).closest('section') as HTMLElement
}

describe('439 Org page: Keys tab', () => {
  it('shows each shared key with its last 4 and who uses it: allowed solid, asked dashed, declined struck, shared-not-asked quiet', async () => {
    const shared = await mount()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Hormesis Labs')
    const row = within(shared).getByText('ELEVENLABS_API_KEY').closest('li') as HTMLElement
    expect(row).toHaveTextContent('•••• x9Qa')
    expect(row).toHaveTextContent('ElevenLabs TTS for voiceovers')
    const chips = within(row).getByLabelText('Used by')
    const state = (name: string) => within(chips).getByText(name).closest('.org-chip')?.getAttribute('data-state')
    expect(state('Roboshop')).toBe('allowed')
    expect(state('BirdBite')).toBe('pending')
    expect(state('Atlas')).toBe('denied')
    expect(state('Muse')).toBe('shared')
    expect(row).toHaveTextContent('never rotated')
  })

  it('Share with… sends the chosen projects or all projects; Rotate… asks main (the masked dialog opens there)', async () => {
    const shared = await mount()
    fireEvent.click(within(shared).getByRole('button', { name: 'Share with…' }))
    fireEvent.click(within(shared).getByRole('checkbox', { name: /All projects/ }))
    await act(async () => { fireEvent.click(within(shared).getByRole('button', { name: 'Save' })) })
    expect(org.share).toHaveBeenCalledWith({ name: 'ELEVENLABS_API_KEY', share: 'all' })
    await act(async () => { fireEvent.click(within(shared).getByRole('button', { name: 'Rotate…' })) })
    expect(org.rotate).toHaveBeenCalledWith({ name: 'ELEVENLABS_API_KEY' })
  })

  it('Revoke asks once in the row (no browser dialog), then revokes for every project', async () => {
    const shared = await mount()
    fireEvent.click(within(shared).getByRole('button', { name: 'Revoke' }))
    const confirm = within(shared).getByRole('alertdialog')
    expect(confirm).toHaveTextContent('Revoke ELEVENLABS_API_KEY for every project?')
    expect(org.revoke).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke for all projects' })) })
    expect(org.revoke).toHaveBeenCalledWith({ name: 'ELEVENLABS_API_KEY' })
  })

  it('Usage lists who used it, where and what ran', async () => {
    const shared = await mount()
    await act(async () => { fireEvent.click(within(shared).getByRole('button', { name: 'Usage' })) })
    expect(org.usage).toHaveBeenCalledWith({ name: 'ELEVENLABS_API_KEY' })
    expect(within(shared).getByText('exec exit=0: tts --voice calm')).toBeInTheDocument()
    expect(within(shared).getByText('Nora')).toBeInTheDocument()
  })

  it('a project key is shared from its row (its own project always included); a blocked one says why and cannot be', async () => {
    await mount()
    const section = screen.getByRole('heading', { name: 'Project keys' }).closest('section') as HTMLElement
    const stripe = within(section).getByText('STRIPE_TEST_KEY').closest('li') as HTMLElement
    fireEvent.click(within(stripe).getByRole('button', { name: 'Share with other projects' }))
    const own = within(stripe).getAllByRole('checkbox').find((c) => c.closest('label')?.textContent?.includes('BirdBite')) as HTMLInputElement
    expect(own).toBeChecked()
    expect(own).toBeDisabled()
    fireEvent.click(within(stripe).getAllByRole('checkbox').find((c) => c.closest('label')?.textContent?.includes('Muse')) as HTMLElement)
    await act(async () => { fireEvent.click(within(stripe).getByRole('button', { name: 'Share' })) })
    expect(org.promote).toHaveBeenCalledWith({ projectId: 'p2', name: 'STRIPE_TEST_KEY', share: { projects: ['p2', 'p4'] } })
    const mine = within(section).getByText('MINE_ONLY').closest('li') as HTMLElement
    expect(within(mine).getByRole('button', { name: 'Share with other projects' })).toBeDisabled()
    expect(mine).toHaveTextContent('cannot be shared')
  })

  it('an error from main is shown, not swallowed', async () => {
    org.share.mockResolvedValueOnce({ ok: false, error: 'No shared key named ELEVENLABS_API_KEY.' })
    const shared = await mount()
    fireEvent.click(within(shared).getByRole('button', { name: 'Share with…' }))
    await act(async () => { fireEvent.click(within(shared).getByRole('button', { name: 'Save' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('No shared key named ELEVENLABS_API_KEY.')
  })

  it('an empty org explains how a key becomes shared', async () => {
    org.keys.mockResolvedValueOnce({ ...SNAP, keys: [], projectKeys: [] })
    const shared = await mount()
    expect(shared).toHaveTextContent('No shared keys yet. Share a project key below')
  })

  it('the page never shows a secret input', async () => {
    await mount()
    expect(document.querySelector('input[type="password"]')).toBeNull()
  })
})

// 439 s2: leads share keys themselves; the founder sees each share with Undo, and can mark a key founder only.
describe('439 s2 Org page: shares by agents, founder only', () => {
  const SHARED = { ...SNAP, shares: [
    { id: 's-1', name: 'ELEVENLABS_API_KEY', projectId: 'p1', toProjects: ['p2'], by: 'Uma D.', at: '2026-10-18T09:00:00.000Z' },
    { id: 's-0', name: 'ELEVENLABS_API_KEY', projectId: 'p1', toProjects: ['p4'], by: 'Uma D.', at: '2026-10-18T08:00:00.000Z', undoneAt: '2026-10-18T08:30:00.000Z' },
  ] }

  it('lists "Uma D. shared ELEVENLABS_API_KEY with BirdBite" and its Undo calls main; an undone share has no Undo', async () => {
    org.keys.mockResolvedValue(SHARED)
    await mount()
    const section = screen.getByRole('heading', { name: 'Shared by agents' }).closest('section') as HTMLElement
    const rows = within(section).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Uma D. shared ELEVENLABS_API_KEY withBirdBite')
    await act(async () => { fireEvent.click(within(rows[0]).getByRole('button', { name: 'Undo' })) })
    expect(org.undoShare).toHaveBeenCalledWith({ id: 's-1' })
    expect(rows[1]).toHaveTextContent('undone')
    expect(within(rows[1]).queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('an Undo main can no longer run is disabled and says why', async () => {
    org.keys.mockResolvedValue({ ...SHARED, shares: [{ ...SHARED.shares[0], undoBlocked: 'ELEVENLABS_API_KEY has since been shared with all projects: change who it reaches on the Keys tab.' }] })
    await mount()
    const section = screen.getByRole('heading', { name: 'Shared by agents' }).closest('section') as HTMLElement
    const undo = within(section).getByRole('button', { name: 'Undo' })
    expect(undo).toBeDisabled()
    expect(undo).toHaveAttribute('title', expect.stringContaining('all projects'))
  })

  it('"Founder only" on a shared key and on a project key goes to main with the right project', async () => {
    const shared = await mount()
    await act(async () => { fireEvent.click(within(shared).getByRole('checkbox', { name: 'Founder only' })) })
    expect(org.founderOnly).toHaveBeenCalledWith({ projectId: '#org', name: 'ELEVENLABS_API_KEY', on: true })
    const section = screen.getByRole('heading', { name: 'Project keys' }).closest('section') as HTMLElement
    const stripe = within(section).getByText('STRIPE_TEST_KEY').closest('li') as HTMLElement
    await act(async () => { fireEvent.click(within(stripe).getByRole('checkbox', { name: 'Founder only' })) })
    expect(org.founderOnly).toHaveBeenCalledWith({ projectId: 'p2', name: 'STRIPE_TEST_KEY', on: true })
  })

  it('no share history: no section', async () => {
    await mount()
    expect(screen.queryByRole('heading', { name: 'Shared by agents' })).toBeNull()
  })
})
