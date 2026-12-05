# Public update feed

Set a plain `X.Y.Z` package version, then run:

```sh
HORMESIS_UPDATE_URL=https://hormesislabs.com/workspace/updates/ npm run dist:public
```

The URL is required and must be HTTPS. It is embedded in each public app; there
is no default or GitHub fallback. Developer ID signing and notarization remain
mandatory. The existing `APPLE_KEYCHAIN_PROFILE` defaults to `hormesis-notary`.
Both architectures must pass the signing, Team ID, notarization and content
checks before `dist-pack/public/` is replaced with the completed release.

1. Verify `dist-pack/public/SHA256SUMS` with `shasum -a 256 -c SHA256SUMS`
   from that folder.
2. Copy its ZIPs, ZIP blockmaps, DMGs, manifest and checksum file to the exact
   HTTPS folder above. Keep older versioned ZIPs/blockmaps for clients already
   downloading and differential updates. Stable DMG links are overwritten.
3. Upload `latest-mac.yml` **last**, using an atomic rename on the host. Serve
   metadata with `Cache-Control: no-cache`; preserve filenames and bytes. The
   merged metadata includes both arm64 and x64 ZIPs and their SHA-512 hashes.
4. Check the public metadata and both download links. Launch the prior signed
   version and confirm download, native signature acceptance, and the restart
   offer before announcing the release. A signed-to-signed upgrade must retain
   the running app's Developer ID Team ID and bundle identity.

The app checks at launch and every four hours. It downloads without restarting,
then waits for Squirrel.Mac to validate the candidate against the running app's
Team-bound signing requirement before offering **Restart now / Later**.
Restart now uses the existing busy-agent question (including agent names and
Wait/Cancel) and flushes sessions before handing control to the installer.
Later never restarts the app; macOS may apply an already staged update on a
subsequent user-initiated quit. Founder `-founder.N` builds carry no feed and
never check the public feed.

GitHub remains an explicit option:

```sh
HORMESIS_UPDATE_PROVIDER=github HORMESIS_RELEASE_OWNER=ORG HORMESIS_RELEASE_REPO=REPO npm run dist:public
```

Upload the generated assets to that public GitHub release using the command
printed by the build. Unsigned local proof fixtures are never public releases;
the production updater has no unsigned-mode environment switch.

Update counting (560): public checks send `User-Agent: Hormesis Workspace/<version>`
(`src/main/services/update-notifier.ts:259`). The first check adds
`X-Hormesis-First-Run: 1`; an empty local `userData/update-first-check` file is
claimed before sending, so a failed/offline first attempt is not retried as a
first run. The existing `.updaterId` file suppresses the marker for upgrades
from older installations; its contents are never read by the counting code
(`src/main/services/update-counting.ts:10`). Clearing userData resets this state;
reinstalling while keeping userData does not. This counts attempts, not unique
people or completed onboarding, and an offline first attempt can go uncounted.
The updater's default `x-user-staging-id` is overridden with an empty value, so
no installation ID is transmitted. The marker is cleared before downloads and
later checks. Wire regression: `update-notifier.counting.560.test.ts` uses the
real updater against a localhost feed; no test hits the public counter.

Checks after an update is ready (592): up to public 1.0.4, `check()` returned
early once a download was verified, so a copy left open went silent on the feed
until relaunch (lane 590). Now the four-hourly check goes on
(`src/main/services/update-notifier.ts:276`) but only reads the feed: nothing is
downloaded or shown, and the native updater (Squirrel) is never handed a second
candidate, so "Restart now" installs the update it verified (592 r2, review
592-r1). A newer version is fetched by the launch after the restart. This
reaches the counter only from copies running the next public release after
1.0.4: copies on 1.0.0–1.0.4 stay silent once their update is ready, and copies
on that release show up when the release after it ships. Founder builds never
check. Regressions: `update-notifier.after-ready.592.test.ts` and
`update-notifier.handoff.592.test.ts` (the real MacUpdater hand-off).
