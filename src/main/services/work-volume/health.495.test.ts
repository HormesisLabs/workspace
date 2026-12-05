import { beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({ projects: ['billy'], facts: { mounted: true, safe: true, writable: true, freeBytes: 80e9 } }))
vi.mock('electron', () => ({ app: { getPath: () => '/internal' } }))
vi.mock('../settings', () => ({ getWorkVolumeProjectsSync: () => f.projects }))
vi.mock('./disk', () => ({ ssdFacts: async () => f.facts }))
vi.mock('fs/promises', () => { const api = { statfs: async () => ({ bavail: 20e9, bsize: 1 }) }; return { ...api, default: api } })
import { workVolumeHealth } from './health'
beforeEach(() => { f.projects = ['billy']; f.facts = { mounted: true, safe: true, writable: true, freeBytes: 80e9 } })
it('495 Health reports independent internal and selected SSD free-space values', async () => {
  expect(await workVolumeHealth()).toEqual([{ path: '/internal', freeBytes: 20e9, issue: null }, { path: '/Volumes/HormesisSSD0', freeBytes: 80e9, issue: null }])
})
it('495 Health exposes readonly fallback even when the SSD has plenty of free space', async () => {
  f.facts.writable = false
  expect((await workVolumeHealth())[1].issue).toContain('not writable')
})
it('495 default internal projects do not report an unused missing SSD', async () => {
  f.projects = []; f.facts.mounted = false
  expect(await workVolumeHealth()).toHaveLength(1)
})
