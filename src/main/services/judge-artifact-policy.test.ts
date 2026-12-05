import { describe, expect, it } from 'vitest'
import { checkArtifactPath, fileUrlPath, gitTopLevel } from './judge-artifact-policy'

/** R3: what a judge card may snapshot. Pure checks over resolved paths. */
const base = { home: '/Users/f', userData: '/Users/f/Library/Application Support/hormesis-workspace', roots: ['/Users/f/Work/BirdBite'], isFile: true, userExec: false }
const check = (real: string, over: Partial<Parameters<typeof checkArtifactPath>[0]> = {}) => checkArtifactPath({ given: real, real, ...base, ...over })

describe('checkArtifactPath', () => {
  it('admits a screenshot inside the project', () => {
    expect(check('/Users/f/Work/BirdBite/tmp/judge/v1/after.png')).toEqual({ ok: true })
  })
  it('refuses anything outside the roots, naming them', () => {
    const r = check('/Users/f/Desktop/after.png')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain('/Users/f/Work/BirdBite')
  })
  it('a symlink target outside the roots is what gets checked (real ≠ given)', () => {
    const r = checkArtifactPath({ ...base, given: '/Users/f/Work/BirdBite/cute.png', real: '/Users/f/.ssh/id_rsa' })
    expect(!r.ok && r.error).toMatch(/credential folder/)
  })
  it.each([
    '/Users/f/Work/BirdBite/.env', '/Users/f/Work/BirdBite/.env.production', '/Users/f/Work/BirdBite/.npmrc',
    '/Users/f/Work/BirdBite/deploy/id_ed25519', '/Users/f/Work/BirdBite/certs/server.pem', '/Users/f/Work/BirdBite/creds/credentials.json',
    '/Users/f/Work/BirdBite/.git-credentials', '/Users/f/Work/BirdBite/login.keychain-db',
  ])('refuses %s inside the repo', (p) => {
    expect(check(p).ok).toBe(false)
  })
  it.each(['/Users/f/.ssh/x', '/Users/f/.aws/credentials', '/Users/f/.claude/settings.json', '/Users/f/.claude-work/.credentials.json', '/Users/f/.codex/auth.json', '/Users/f/Library/Keychains/login.keychain-db'])('refuses the credential folder %s even if a root covered it', (p) => {
    expect(check(p, { roots: ['/Users/f'] }).ok).toBe(false)
  })
  it('refuses the app\'s own data folder, executables and non-files', () => {
    expect(check('/Users/f/Library/Application Support/hormesis-workspace/judge-cards.json', { roots: ['/Users/f'] }).ok).toBe(false)
    expect(check('/Users/f/Work/BirdBite/run.sh', { userExec: true }).ok).toBe(false)
    expect(check('/Users/f/Work/BirdBite/tmp', { isFile: false }).ok).toBe(false)
  })
  it('refuses a Library database even inside a root', () => {
    expect(check('/Users/f/Library/Messages/chat.db', { roots: ['/Users/f/Library'] }).ok).toBe(false)
  })
  it('with no roots, nothing is admitted', () => {
    expect(check('/Users/f/Work/BirdBite/a.png', { roots: [] }).ok).toBe(false)
  })
})

describe('helpers', () => {
  it('fileUrlPath decodes file: urls only', () => {
    expect(fileUrlPath('file:///Users/f/a%20b.png')).toBe('/Users/f/a b.png')
    expect(fileUrlPath('http://localhost/x')).toBeNull()
  })
  it('gitTopLevel walks up to the first .git', () => {
    const exists = (p: string) => p === '/Users/f/Work/BirdBite/.git'
    expect(gitTopLevel('/Users/f/Work/BirdBite/src/app', exists)).toBe('/Users/f/Work/BirdBite')
    expect(gitTopLevel('/Users/f/Desktop', exists)).toBeNull()
  })
})
