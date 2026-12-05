import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveSigningIdentity, parseCodesignInfo, parseDesignatedRequirement, describeSigning, cscNameFor, BUNDLE_ID } from './founder-signing.mjs'

const LISTING_ONE = `  1) 0000000000000000000000000000000000000001 "Developer ID Application: Jane Doe (TEAMID0001)"
  2) 0000000000000000000000000000000000000002 "Apple Development: Jane Doe (DEV0000001)"
     2 valid identities found
`
const LISTING_TWO = LISTING_ONE + `  3) 0000000000000000000000000000000000000003 "Developer ID Application: Acme Corp (TEAMID0002)"\n`

test('resolveSigningIdentity: --unsigned wins over everything', () => {
  assert.deepEqual(resolveSigningIdentity({ listing: LISTING_ONE, env: { CSC_NAME: 'x' }, unsigned: true }), { identity: null, reason: '--unsigned' })
})
test('resolveSigningIdentity: CSC_NAME is used verbatim', () => {
  assert.deepEqual(resolveSigningIdentity({ listing: LISTING_TWO, env: { CSC_NAME: ' Developer ID Application: Acme Corp (TEAMID0002) ' } }),
    { identity: 'Developer ID Application: Acme Corp (TEAMID0002)', reason: 'CSC_NAME' })
})
test('resolveSigningIdentity: exactly one Developer ID Application identity is picked; Apple Development is ignored', () => {
  assert.equal(resolveSigningIdentity({ listing: LISTING_ONE }).identity, 'Developer ID Application: Jane Doe (TEAMID0001)')
})
test('resolveSigningIdentity: none → ad-hoc with the reason; several → refuse naming them', () => {
  assert.deepEqual(resolveSigningIdentity({ listing: '     0 valid identities found\n' }), { identity: null, reason: 'keychain: no Developer ID Application identity' })
  assert.throws(() => resolveSigningIdentity({ listing: LISTING_TWO }), /several Developer ID Application identities.*Jane Doe.*Acme Corp/)
})
test('resolveSigningIdentity never returns a hash', () => {
  const r = resolveSigningIdentity({ listing: LISTING_ONE })
  assert.doesNotMatch(JSON.stringify(r), /[0-9a-f]{40}/i)
})

const ADHOC = `Executable=/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace
Identifier=Electron
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=770 flags=0x2(adhoc) hashes=13+7 location=embedded
Signature=adhoc
Info.plist entries=25
TeamIdentifier=not set
Sealed Resources=none
`
const SIGNED = `Executable=/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace
Identifier=com.hormesislabs.workspace
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=30+7 location=embedded
Signature size=9012
Authority=Developer ID Application: Jane Doe (TEAMID0001)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
Timestamp=18 Sep 2026 at 07:10:00
Info.plist entries=25
TeamIdentifier=TEAMID0001
Runtime Version=14.0.0
Sealed Resources version=2 rules=13 files=100
`
test('parseCodesignInfo: the ad-hoc Electron seal', () => {
  const i = parseCodesignInfo(ADHOC)
  assert.equal(i.identifier, 'Electron'); assert.equal(i.teamId, null); assert.equal(i.adhoc, true); assert.equal(i.signed, false); assert.equal(i.hardenedRuntime, false)
  assert.match(describeSigning(i), /^unsigned \(ad-hoc, identifier Electron\): macOS will re-ask/)
})
test('parseCodesignInfo: a Developer ID signature with hardened runtime', () => {
  const i = parseCodesignInfo(SIGNED)
  assert.equal(i.identifier, BUNDLE_ID); assert.equal(i.teamId, 'TEAMID0001'); assert.equal(i.signed, true); assert.equal(i.hardenedRuntime, true)
  assert.equal(i.authority, 'Developer ID Application: Jane Doe (TEAMID0001)')
  assert.match(describeSigning(i), /^signed: Developer ID Application: Jane Doe \(TEAMID0001\) · team TEAMID0001 · identifier com\.hormesislabs\.workspace · hardened runtime$/)
})
test('parseDesignatedRequirement', () => {
  assert.equal(parseDesignatedRequirement('# designated => cdhash H"1c2f"\n'), 'cdhash H"1c2f"')
  assert.equal(parseDesignatedRequirement('designated => identifier "com.hormesislabs.workspace" and anchor apple generic and certificate leaf[subject.OU] = TEAMID0001\n'),
    'identifier "com.hormesislabs.workspace" and anchor apple generic and certificate leaf[subject.OU] = TEAMID0001')
  assert.equal(parseDesignatedRequirement(''), null)
})
test('cscNameFor strips the prefix electron-builder refuses', () => {
  assert.equal(cscNameFor('Developer ID Application: Jane Doe (TEAMID0001)'), 'Jane Doe (TEAMID0001)')
  assert.equal(cscNameFor('Jane Doe (TEAMID0001)'), 'Jane Doe (TEAMID0001)')
})
