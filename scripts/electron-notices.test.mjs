// P1 (public 1.0.6, PM 3 Dec): the Mac app ships Chromium's and Electron's licence notices. electron-builder packs
// Electron.app only; LICENSES.chromium.html and Electron's LICENSE sit beside it in the Electron dist, so the mac
// `extraResources` copies them into Contents/Resources (THIRD_PARTY_LICENSES.txt and NOTICE point there).
// Judged by electron-builder's OWN config loading and extraResources matchers, which ADD the platform list to the
// top-level one (app-builder-lib fileMatcher.getFileMatchers), so the Workspace link folder must still be there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const req = createRequire(join(ROOT, 'package.json'))
// electron-builder logs "loaded configuration" to stdout, which corrupts node --test's channel to this file's process
// ("Unable to deserialize cloned data"): send its log to stderr.
req('builder-util/out/log.js').setPrinter((message) => process.stderr.write(`${message}\n`))
const NOTICES = [['node_modules/electron/dist/LICENSES.chromium.html', 'LICENSES.chromium.html'], ['node_modules/electron/dist/LICENSE', 'LICENSE.electron.txt']]

async function extraResources(platform) {
  const { getConfig } = req('app-builder-lib/out/util/config/config.js')
  const { getFileMatchers } = req('app-builder-lib/out/fileMatcher.js')
  const config = await getConfig(ROOT, join(ROOT, 'electron-builder.yml'), { mac: { target: 'dmg' } })
  const matchers = getFileMatchers(config, 'extraResources', '/dest/Resources', {
    customBuildOptions: config[platform] ?? {}, defaultSrc: ROOT, globalOutDir: join(ROOT, 'dist-pack'), macroExpander: (s) => s,
  }) ?? []
  return matchers.map((m) => [m.from, m.to])
}

test('mac: LICENSES.chromium.html and Electron\'s LICENSE (as LICENSE.electron.txt) go to Contents/Resources, beside link', async () => {
  const got = await extraResources('mac')
  for (const [from, to] of NOTICES) assert.ok(got.some(([f, t]) => f === join(ROOT, from) && t === join('/dest/Resources', to)), `mac extraResources lacks ${from} → ${to}: ${JSON.stringify(got)}`)
  assert.ok(got.some(([f, t]) => f === join(ROOT, 'resources/link') && t === '/dest/Resources/link'), 'the top-level link folder must stay')
})

test('win and linux: no copy (their Electron dist already ships both notices next to the executable)', async () => {
  for (const platform of ['win', 'linux']) {
    const got = await extraResources(platform)
    assert.ok(!got.some(([f]) => f.includes('node_modules/electron/dist')), `${platform}: ${JSON.stringify(got)}`)
  }
})

test('the notice texts say where the Mac app keeps them', () => {
  assert.match(readFileSync(join(ROOT, 'NOTICE'), 'utf8'), /Contents\/Resources\/LICENSES\.chromium\.html/)
  assert.match(readFileSync(join(ROOT, 'THIRD_PARTY_LICENSES.txt'), 'utf8'), /LICENSES\.chromium\.html inside the app/)
})

test('the Electron dist holds both files when its binary is installed', { skip: !existsSync(join(ROOT, 'node_modules/electron/dist')) && 'Electron binary not installed (node node_modules/electron/install.js)' }, () => {
  for (const [from] of NOTICES) assert.ok(existsSync(join(ROOT, from)), from)
})
