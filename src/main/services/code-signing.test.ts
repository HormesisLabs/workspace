import { describe, expect, it } from 'vitest'
import { parseCodesignInfo, bundlePathOf } from './code-signing'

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
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=30+7 location=embedded
Signature size=9012
Authority=Developer ID Application: Jane Doe (TEAMID0001)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
TeamIdentifier=TEAMID0001
Runtime Version=14.0.0
`

describe('code-signing: what the running app is signed as', () => {
  it('reads the ad-hoc Electron seal as unsigned', () => {
    const s = parseCodesignInfo(ADHOC, 1)
    expect(s).toMatchObject({ signed: false, adhoc: true, identifier: 'Electron', teamId: null, authority: null, hardenedRuntime: false, checkedAt: 1 })
  })
  it('reads a Developer ID signature with hardened runtime as signed', () => {
    const s = parseCodesignInfo(SIGNED, 2)
    expect(s).toMatchObject({ signed: true, adhoc: false, identifier: 'com.hormesislabs.workspace', teamId: 'TEAMID0001', authority: 'Developer ID Application: Jane Doe (TEAMID0001)', hardenedRuntime: true })
  })
  it('a signature without a Team ID is not "signed" for TCC purposes', () => {
    expect(parseCodesignInfo(SIGNED.replace('TeamIdentifier=TEAMID0001', 'TeamIdentifier=not set')).signed).toBe(false)
  })
  it('finds the .app bundle from the executable path', () => {
    expect(bundlePathOf('/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace')).toBe('/Applications/Hormesis Workspace.app')
    expect(bundlePathOf('/usr/local/bin/electron')).toBeNull()
  })
})
