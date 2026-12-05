import { describe, it, expect, afterEach } from 'vitest'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdtempSync, rmSync } from 'fs'
import {
  listSshHosts,
  saveSshHost,
  deleteSshHost,
  __setSshHostsPathForTest,
} from './ssh-hosts'

const dirs: string[] = []
function freshUserData(): () => string {
  const d = mkdtempSync(join(tmpdir(), 'hw-ssh-'))
  dirs.push(d)
  __setSshHostsPathForTest(join(d, 'ssh-hosts.json'))
  return () => d
}

afterEach(() => {
  __setSshHostsPathForTest(null)
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('ssh-hosts store', () => {
  it('saves, lists, and labels-default-to-target', () => {
    const ud = freshUserData()
    const h = saveSshHost(ud, { host: { label: '', target: 'me@box', tmux: true }, now: '2026-06-06T00:00:00Z' })
    expect(h.id).toBeTruthy()
    expect(h.label).toBe('me@box') // empty label falls back to target
    const list = listSshHosts(ud)
    expect(list).toHaveLength(1)
    expect(list[0].target).toBe('me@box')
    expect(list[0].tmux).toBe(true)
  })

  it('upserts by id (preserves createdAt, updates updatedAt)', () => {
    const ud = freshUserData()
    const a = saveSshHost(ud, { host: { label: 'box', target: 'me@box' }, now: '2026-06-06T00:00:00Z' })
    const b = saveSshHost(ud, {
      id: a.id,
      host: { label: 'box renamed', target: 'me@box' },
      now: '2026-06-06T01:00:00Z',
    })
    expect(b.id).toBe(a.id)
    expect(b.label).toBe('box renamed')
    expect(b.createdAt).toBe(a.createdAt)
    expect(b.updatedAt).not.toBe(a.updatedAt)
    expect(listSshHosts(ud)).toHaveLength(1) // upsert, not insert
  })

  it('deletes', () => {
    const ud = freshUserData()
    const h = saveSshHost(ud, { host: { label: 'x', target: 'a@b' }, now: '2026-06-06T00:00:00Z' })
    expect(deleteSshHost(ud, h.id)).toBe(true)
    expect(deleteSshHost(ud, h.id)).toBe(false)
    expect(listSshHosts(ud)).toHaveLength(0)
  })

  it('survives a missing/corrupt file', () => {
    const ud = freshUserData()
    expect(listSshHosts(ud)).toEqual([]) // no file yet
  })
})
