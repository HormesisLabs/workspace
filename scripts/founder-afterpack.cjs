/**
 * electron-builder `afterPack` hook for founder builds (scripts/founder-build.mjs).
 *
 * When the build has no Developer ID identity, electron-builder leaves the
 * packed app with Electron's own seal: `Identifier=Electron`, ad-hoc, and a
 * resource seal that no longer matches (the executable was renamed and
 * Info.plist rewritten). macOS TCC keys permissions to that identity, so every
 * install re-asks. This hook re-signs the bundle ad-hoc with the real bundle
 * identifier and the hardened-runtime entitlements, so the identifier is
 * `com.hormesislabs.workspace` in every build. Permissions still re-ask on an
 * ad-hoc build (TCC keys ad-hoc code to its per-build cdhash); only a Developer
 * ID signature fixes that, and then electron-builder signs after this hook and
 * this hook does nothing.
 *
 * Never used for public builds: those always carry a Developer ID identity.
 */
const { execFileSync } = require('node:child_process')
const { join, resolve } = require('node:path')

const BUNDLE_ID = 'com.hormesislabs.workspace'

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  if (process.env.HORMESIS_FOUNDER_ADHOC !== '1') return // a real identity is set: electron-builder signs next
  const appName = `${context.packager.appInfo.productFilename}.app`
  const app = join(context.appOutDir, appName)
  const entitlements = resolve(__dirname, '..', 'resources', 'entitlements.mac.plist')
  // --deep so the helpers and the Electron framework get a consistent ad-hoc seal too.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', BUNDLE_ID, '--options', 'runtime', '--entitlements', entitlements, '--timestamp=none', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=1', app], { stdio: 'inherit' })
  console.log(`  • ad-hoc signed with identifier ${BUNDLE_ID} (no Developer ID identity; permissions will re-ask after install)`)
}
