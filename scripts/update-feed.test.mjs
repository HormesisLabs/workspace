import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as release from './public-release.mjs'

test('public feed defaults to mandatory HTTPS generic, never implicitly GitHub', () => {
  assert.equal(typeof release.releaseFeed, 'function')
  assert.throws(() => release.releaseFeed({ HORMESIS_RELEASE_OWNER: 'org', HORMESIS_RELEASE_REPO: 'app' }), /HORMESIS_UPDATE_URL/)
  for (const url of ['http://localhost:8000/', 'file:///tmp/feed', 'https://user:password@example.com/', 'https://example.com/?token=x', 'https://example.com/#x']) {
    assert.throws(() => release.releaseFeed({ HORMESIS_UPDATE_URL: url }))
  }
  const feed = release.releaseFeed({ HORMESIS_UPDATE_URL: 'https://hormesislabs.com/workspace/updates' })
  assert.deepEqual(feed, { provider: 'generic', url: 'https://hormesislabs.com/workspace/updates/' })
  const args = release.builderArgs({ version: '1.0.1', arch: 'arm64', feed, outDir: 'out' })
  assert.ok(args.includes('-c.publish.provider=generic'))
  assert.ok(args.includes('-c.publish.url=https://hormesislabs.com/workspace/updates/'))
  assert.ok(args.includes('-c.mac.notarize=true'))
  assert.ok(args.includes('-c.dmg.sign=true'))
  assert.ok(!args.some(a => a.includes('publish.owner')))
  assert.equal(release.latestDownloadUrl(feed, 'arm64'), 'https://hormesislabs.com/workspace/updates/Hormesis-Workspace-arm64.dmg')
})

test('GitHub is an explicit option; unknown providers fail closed', () => {
  assert.equal(typeof release.releaseFeed, 'function')
  assert.deepEqual(release.releaseFeed({ HORMESIS_UPDATE_PROVIDER: 'github', HORMESIS_RELEASE_OWNER: 'org', HORMESIS_RELEASE_REPO: 'app' }), { provider: 'github', owner: 'org', repo: 'app' })
  assert.throws(() => release.releaseFeed({ HORMESIS_UPDATE_PROVIDER: 's3' }), /provider/)
})
