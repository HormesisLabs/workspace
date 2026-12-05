/**
 * Founder signing helpers (docs/RELEASE-CHECKLIST.md "Founder builds — signing").
 *
 * Pure functions shared by scripts/founder-build.mjs and the release smokes.
 * Nothing here touches the keychain: the caller passes `security find-identity`
 * output in, and only identity NAMES ever come out. Certificates, hashes and
 * passphrases are never read, printed or stored.
 */

export const BUNDLE_ID = 'com.hormesislabs.workspace'
const DEVELOPER_ID = 'Developer ID Application:'

/**
 * Pick the identity a founder build signs with.
 *   --unsigned         → ad-hoc, on purpose
 *   CSC_NAME set       → that identity, verbatim (the founder's answer)
 *   exactly one "Developer ID Application:" in the keychain listing → that one
 *   none               → ad-hoc, with the reason
 *   several            → refuse: the founder has to name one via CSC_NAME
 */
export function resolveSigningIdentity({ listing = '', env = {}, unsigned = false } = {}) {
  if (unsigned) return { identity: null, reason: '--unsigned' }
  const named = (env.CSC_NAME ?? '').trim()
  if (named) return { identity: named, reason: 'CSC_NAME' }
  const names = [...listing.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((n) => n.startsWith(DEVELOPER_ID))
  const unique = [...new Set(names)]
  if (unique.length === 1) return { identity: unique[0], reason: 'keychain: one Developer ID Application identity' }
  if (unique.length === 0) return { identity: null, reason: 'keychain: no Developer ID Application identity' }
  throw new Error(`several Developer ID Application identities in the keychain; set CSC_NAME to one of: ${unique.join(' | ')}`)
}

/** What electron-builder's CSC_NAME wants: the identity without its "Developer ID Application:" prefix. */
export function cscNameFor(identity) {
  return identity.replace(/^Developer ID Application:\s*/, '').trim()
}

/** Parse `codesign -dv --verbose=2` (stderr) into the facts the smoke and Health care about. */
export function parseCodesignInfo(text) {
  const get = (key) => text.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim() ?? null
  const identifier = get('Identifier')
  const teamRaw = get('TeamIdentifier')
  const teamId = teamRaw && teamRaw !== 'not set' ? teamRaw : null
  const adhoc = /^Signature=adhoc$/m.test(text)
  // Flags live on the CodeDirectory line: `flags=0x10000(runtime)`; `Flags=` is not a separate key.
  const flags = text.match(/\bflags=0x[0-9a-f]+\(([^)]*)\)/i)?.[1] ?? ''
  const authorities = [...text.matchAll(/^Authority=(.*)$/gm)].map((m) => m[1].trim())
  return {
    identifier,
    teamId,
    adhoc,
    signed: !adhoc && teamId !== null,
    hardenedRuntime: /\bruntime\b/.test(flags),
    authority: authorities[0] ?? null,
    cdhash: get('CDHash'),
  }
}

/** The designated requirement from `codesign -d -r-`: stable across builds ⇔ TCC grants survive. */
export function parseDesignatedRequirement(text) {
  // `codesign -d -r-` prints `designated => …`, sometimes with a leading `# `.
  return text.match(/^(?:#\s*)?designated => (.*)$/m)?.[1]?.trim() ?? null
}

/** One human line for notes, Health and the build log. */
export function describeSigning(info) {
  if (!info) return 'signature unknown'
  if (info.signed) return `signed: ${info.authority ?? 'Developer ID'} · team ${info.teamId} · identifier ${info.identifier}${info.hardenedRuntime ? ' · hardened runtime' : ''}`
  return `unsigned (ad-hoc, identifier ${info.identifier ?? '?'}): macOS will re-ask for permissions after install`
}
