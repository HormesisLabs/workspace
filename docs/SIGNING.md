# macOS Code Signing & Notarization — Runbook

The build is **already configured** for Developer ID signing + notarization
(`electron-builder.yml`: `appId`, `hardenedRuntime`, `entitlements`,
`notarize: true`; `resources/entitlements.mac.plist` has the Electron
hardened-runtime keys). The **only** missing piece is the certificate +
notarization credentials at build time.

Until those are set, builds fall back to an **ad-hoc signature** (generic
`Electron` identity, no Team ID, not notarized). That's why:
- Gatekeeper warns "unidentified developer", and
- **macOS notification clicks don't activate the app** — macOS routes the
  click through the signed identity, and an ad-hoc one isn't a trusted
  notification responder.

A proper Developer ID + notarized build fixes all of that (and unlocks
electron-updater auto-update).

---

## 1. One-time setup (Apple Developer account)

**a. Developer ID Application certificate** — NOT "Apple Distribution" or
"Mac App Store"; specifically **Developer ID Application** (for distribution
outside the App Store):
- Xcode → Settings → Accounts → (team) → Manage Certificates → **+** →
  *Developer ID Application*  — or developer.apple.com → Certificates.
- It installs into your **login keychain**. Confirm:
  ```bash
  security find-identity -v -p codesigning
  # expect: "Developer ID Application: <Your Name> (TEAMID)"
  ```

**b. App-specific password** (for notarization):
- appleid.apple.com → Sign-In and Security → App-Specific Passwords →
  generate one (e.g. label `hw-notarize`). Save the `xxxx-xxxx-xxxx-xxxx`.

**c. Team ID** (10 chars): developer.apple.com → Membership.

---

## 2. Build a signed + notarized dmg (local)

```bash
export APPLE_ID="you@your-apple-id.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="YOURTEAMID"
# The Developer ID cert is auto-discovered from the login keychain.

# arm64 only (fast — matches your machine, good for testing the fix):
npm run build && npx electron-builder --mac dmg --arm64

# or full release (arm64 + x64): npm run dist:mac
```

If you'd rather use an exported `.p12` than the keychain:
```bash
export CSC_LINK="/path/to/DeveloperID.p12"
export CSC_KEY_PASSWORD="p12-passphrase"
```

Notarization runs automatically (electron-builder → notarytool) and staples
the ticket. First notarization can take a few minutes.

---

## 3. Verify

```bash
APP="dist-pack/mac-arm64/Hormesis Workspace.app"
codesign -dvvv "$APP" 2>&1 | grep -E "Authority|TeamIdentifier|Identifier"
#   Identifier=com.hormesislabs.workspace      ← no longer "Electron"
#   Authority=Developer ID Application: … (TEAMID)
#   TeamIdentifier=TEAMID
spctl -a -vvv -t install "$APP"     # → "accepted, source=Notarized Developer ID"
xcrun stapler validate "$APP"       # → "The validate action worked!"
```

When you see **Notarized Developer ID**, reinstall and the OS notification
click will activate + navigate the app correctly.

---

## 4. CI signing (release.yml) — later

To sign in CI instead of locally, add these GitHub **repo secrets** and pass
them as `env` in the macOS build job:
- `CSC_LINK` — base64 of the `.p12` (`base64 -i cert.p12 | pbcopy`)
- `CSC_KEY_PASSWORD`
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`

(Needs GitHub Actions billing unblocked first.)
