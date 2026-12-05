import { describe, it, expect, vi } from 'vitest'

// Electron import is only for the `registerHwFileProtocol` side, not the
// pure `validateHwFilePath` we're actually testing. Stub it so the module
// imports cleanly under vitest's Node environment.
vi.mock('electron', () => ({
  protocol: { handle: () => undefined },
  net: { fetch: () => Promise.resolve(new Response('stub')) },
}))
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))

import { validateHwFilePath } from './hw-file-protocol'

/** Build a stat-like object covering only the fields the validator reads. */
function stat({ isFile = true, mode = 0o644 }: { isFile?: boolean; mode?: number } = {}) {
  return {
    isFile: () => isFile,
    isDirectory: () => !isFile,
    mode,
    // Filler so the type check is happy; validator never reads them.
    size: 1024,
    mtimeMs: 0,
    atimeMs: 0,
    ctimeMs: 0,
    birthtimeMs: 0,
  } as unknown as import('fs').Stats
}

describe('validateHwFilePath', () => {
  // The validator is the security boundary of the `hw-file://` protocol
  // AND the SHELL_READ_TEXT_FILE IPC. Locking each rejection branch
  // because reordering or weakening any one of them reopens an
  // arbitrary-execution vector.

  it('rejects relative paths (must be absolute after URL parse)', async () => {
    const r = await validateHwFilePath('relative/path.png', {
      realpath: async (p) => p,
      stat: async () => stat(),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe(400)
      expect(r.error).toMatch(/absolute/)
    }
  })

  it('rejects when realpath fails (not found / permission)', async () => {
    const r = await validateHwFilePath('/does/not/exist.png', {
      realpath: async () => {
        throw new Error('ENOENT')
      },
      stat: async () => stat(),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(404)
  })

  it('rejects directories — only regular files allowed', async () => {
    const r = await validateHwFilePath('/Users/foo', {
      realpath: async (p) => p,
      stat: async () => stat({ isFile: false }),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe(400)
      expect(r.error).toMatch(/regular file/)
    }
  })

  it('rejects user-executable bit (catches chmod+x scripts)', async () => {
    // 0o100 = user execute. Even a `.png` extension can't override this —
    // a malicious local script with `chmod +x script.png` would otherwise
    // round-trip through realpath unchanged.
    const r = await validateHwFilePath('/tmp/evil.png', {
      realpath: async (p) => p,
      stat: async () => stat({ mode: 0o755 }),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe(403)
      expect(r.error).toMatch(/executable/)
    }
  })

  it('realpath runs BEFORE extension check (symlink smuggling guard)', async () => {
    // Simulates `safe.png → /tmp/x.command`. The protocol sees `safe.png`
    // in the URL, but realpath unwraps it to `.command`, which is NOT in
    // the allowlist → reject. If the extension check ran on the raw URL
    // path instead, this would slip through to LaunchServices.
    const r = await validateHwFilePath('/Users/foo/safe.png', {
      realpath: async () => '/tmp/x.command',
      stat: async () => stat(),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe(403)
      expect(r.error).toMatch(/not allowed/)
    }
  })

  it('rejects disallowed extensions (script / app / bundle / unknown)', async () => {
    const targets = ['/x.sh', '/x.command', '/x.app/Contents/Info.plist', '/x.scpt', '/x.workflow', '/x.bat']
    for (const path of targets) {
      const r = await validateHwFilePath(path, {
        realpath: async (p) => p,
        stat: async () => stat(),
      })
      expect(r.ok, `should reject ${path}`).toBe(false)
      if (!r.ok) expect(r.status).toBe(403)
    }
  })

  it('rejects unknown extensions (closed-set allowlist, not block-list)', async () => {
    const r = await validateHwFilePath('/x.totally-not-a-real-ext', {
      realpath: async (p) => p,
      stat: async () => stat(),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(403)
  })

  it('accepts allowlisted image / pdf / video / audio / text', async () => {
    const targets = [
      '/x.png',
      '/x.jpg',
      '/x.svg',
      '/x.pdf',
      '/x.mp4',
      '/x.mp3',
      '/x.txt',
      '/x.md',
      '/x.json',
      '/x.log',
    ]
    for (const path of targets) {
      const r = await validateHwFilePath(path, {
        realpath: async (p) => p,
        stat: async () => stat(),
      })
      expect(r.ok, `should accept ${path}`).toBe(true)
      if (r.ok) {
        expect(r.resolved).toBe(path)
        expect(r.ext).toBe(path.slice(path.lastIndexOf('.')))
      }
    }
  })

  it('accepts a Windows drive path (raw backslash form)', async () => {
    const r = await validateHwFilePath('D:\\Proiect PW\\img.png', {
      realpath: async (p) => p,
      stat: async () => stat(),
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.ext).toBe('.png')
  })

  it('accepts a Windows drive path with a leading slash (URL-pathname form)', async () => {
    // hw-file:// URLs carry the path as `/D:/a/b.png`; the validator strips the
    // leading slash so realpath gets a valid Windows path.
    const r = await validateHwFilePath('/D:/a/b.png', {
      realpath: async (p) => p,
      stat: async () => stat(),
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.resolved).toBe('D:/a/b.png')
  })

  it('rejects a relative Windows-style path (no drive letter)', async () => {
    const r = await validateHwFilePath('sub\\dir\\x.png', {
      realpath: async (p) => p,
      stat: async () => stat(),
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe(400)
  })

  it('passes the realpath-resolved path through to the caller', async () => {
    // Caller needs the resolved path so file reads / streams use it
    // rather than the original (possibly symlinked) URL path.
    const r = await validateHwFilePath('/Users/foo/link.png', {
      realpath: async () => '/Users/foo/actual.png',
      stat: async () => stat(),
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.resolved).toBe('/Users/foo/actual.png')
  })
})
