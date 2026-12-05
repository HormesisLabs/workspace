/**
 * Domain store tests — the ordering primitive behind #92.
 *
 * What matters here is `ensureDomain`: it must resolve only once the list can
 * answer for that domain, must cost nothing for the common cases (global tab,
 * already-known domain), and must be BOUNDED for a domain that will never
 * arrive (a tab whose project was deleted) so it can't refetch forever.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { useDomainStore } from './domainStore'
import type { Domain } from '../../shared/types'

function mkDomain(id: string, name = id): Domain {
  return {
    id,
    parentId: null,
    name,
    icon: null,
    description: null,
    projectPath: `/Users/test/${name}`,
    isActive: true,
    pressure: 0,
    momentum: 0,
    healthStatus: 'healthy',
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
    defaultSshHost: null,
    defaultTmuxSession: null,
  } as Domain
}

function mockListDomains(impl: () => Promise<Domain[]>) {
  const listDomains = vi.fn(impl)
  window.workspace = { listDomains } as unknown as Window['workspace']
  return listDomains
}

beforeEach(() => {
  useDomainStore.setState({ domains: [], unknownDomainIds: new Set() })
})

describe('domainStore', () => {
  describe('refresh', () => {
    it('sets and returns the list from main', async () => {
      mockListDomains(async () => [mkDomain('d1')])
      const data = await useDomainStore.getState().refresh()
      expect(data.map((d) => d.id)).toEqual(['d1'])
      expect(useDomainStore.getState().domains.map((d) => d.id)).toEqual(['d1'])
    })

    it('keeps the previous list when the IPC fails', async () => {
      useDomainStore.setState({ domains: [mkDomain('d1')] })
      mockListDomains(async () => {
        throw new Error('main not ready')
      })
      const data = await useDomainStore.getState().refresh()
      expect(data.map((d) => d.id)).toEqual(['d1'])
      expect(useDomainStore.getState().domains.map((d) => d.id)).toEqual(['d1'])
    })
  })

  describe('ensureDomain', () => {
    it('is a no-op for a global (null) domain — no round-trip', async () => {
      const listDomains = mockListDomains(async () => [])
      await useDomainStore.getState().ensureDomain(null)
      await useDomainStore.getState().ensureDomain(undefined)
      expect(listDomains).not.toHaveBeenCalled()
    })

    it('is a no-op when the domain is already known', async () => {
      useDomainStore.setState({ domains: [mkDomain('d1')] })
      const listDomains = mockListDomains(async () => [])
      await useDomainStore.getState().ensureDomain('d1')
      expect(listDomains).not.toHaveBeenCalled()
    })

    it('refetches once for an unknown domain and resolves with it present', async () => {
      const listDomains = mockListDomains(async () => [mkDomain('d1'), mkDomain('d-new')])
      await useDomainStore.getState().ensureDomain('d-new')
      expect(listDomains).toHaveBeenCalledTimes(1)
      expect(useDomainStore.getState().getDomain('d-new')?.id).toBe('d-new')
    })

    it('gives up after one fetch for a domain that never appears', async () => {
      const listDomains = mockListDomains(async () => [mkDomain('d1')])

      // Ten broadcasts referencing a deleted project's id — one fetch total.
      for (let i = 0; i < 10; i++) {
        await useDomainStore.getState().ensureDomain('d-gone')
      }

      expect(listDomains).toHaveBeenCalledTimes(1)
      expect(useDomainStore.getState().unknownDomainIds.has('d-gone')).toBe(true)
    })

    it('still resolves an id it once gave up on, if it later shows up', async () => {
      mockListDomains(async () => [])
      await useDomainStore.getState().ensureDomain('d-late')
      expect(useDomainStore.getState().unknownDomainIds.has('d-late')).toBe(true)

      // A later DOMAINS_UPDATED brings it in — the give-up set only suppresses
      // refetching, it must never hide a domain we now have.
      mockListDomains(async () => [mkDomain('d-late')])
      await useDomainStore.getState().refresh()
      await useDomainStore.getState().ensureDomain('d-late')
      expect(useDomainStore.getState().getDomain('d-late')?.id).toBe('d-late')
    })
  })
})
