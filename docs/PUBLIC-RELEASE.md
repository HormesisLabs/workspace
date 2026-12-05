# Public releases — download + auto-update

`npm run dist:public` (scripts/public-build.mjs; rules in scripts/public-release.mjs) builds what strangers download:
signed with Developer ID, notarized and stapled (app **and** DMG), for **Apple Silicon and Intel**, with one
auto-update feed. Founder builds (`npm run dist:founder`, `…-founder.N`) are separate: no feed, manual updates.

## Before the first build (once per Mac)

- A `Developer ID Application` identity in the login keychain (`security find-identity -v -p codesigning`); several → set `CSC_NAME`.
- A notarytool keychain profile, created by the account holder in a plain Terminal:
  `xcrun notarytool store-credentials "hormesis-notary" --apple-id <id> --team-id <TEAM>` (prompts for an app-specific
  password; never pass `--password`). Another name → `APPLE_KEYCHAIN_PROFILE=<name>`. No credential ever enters the
  environment or this repo: the build passes only the profile name, and strips `APPLE_ID` / `APPLE_API_*` so the
  profile is what electron-builder uses.

## A release

1. Set the version in `package.json`: plain `X.Y.Z` (1.0.0, 1.0.1 …). Anything else is refused.
2. Pick where the update feed lives (`releaseFeed` in scripts/public-release.mjs). There is no default location, and
   the provider defaults to **generic**:
   - **Static HTTPS folder (generic, the default):**
     `HORMESIS_UPDATE_URL=https://<host>/<path>/ npm run dist:public`. Must be HTTPS, with no credentials, query or
     fragment.
   - **GitHub Releases:**
     `HORMESIS_UPDATE_PROVIDER=github HORMESIS_RELEASE_OWNER=<owner> HORMESIS_RELEASE_REPO=<repo> npm run dist:public`.
     The repo is the PUBLIC GitHub repo whose Releases host the files; installed apps read its feed without a token.
     Setting OWNER/REPO without `HORMESIS_UPDATE_PROVIDER=github` still means generic, which then refuses for lack
     of `HORMESIS_UPDATE_URL`.
3. Optional smoke per arch: `node scripts/public-smoke.mjs "dist-pack/public-arm64/mac-arm64/Hormesis Workspace.app" arm64`
   and `… "dist-pack/public-x64/mac/Hormesis Workspace.app" x64` (on Apple Silicon, x64 runs under Rosetta 2).
4. Upload `dist-pack/public/*` except `RELEASE-MANIFEST.json` (the build prints the exact step). Keep
   `latest-mac.yml`: it IS the feed.
   - **Generic:** copy the files to the `HORMESIS_UPDATE_URL` folder, uploading `latest-mac.yml` last.
   - **GitHub:** create one release `vX.Y.Z` with the printed `gh release create` line.

## What the build guarantees (and refuses)

| Step | Guarantee |
|---|---|
| Preflight | version X.Y.Z · feed set (an HTTPS `HORMESIS_UPDATE_URL`, or `HORMESIS_UPDATE_PROVIDER=github` with OWNER/REPO) · Developer ID present · notary profile works (`notarytool history`) · `FEATURES.licensing` false |
| Gate | `typecheck`, `typecheck:strict`, full vitest, `test:mcp` |
| Per arch | better-sqlite3 + node-pty (patched, with `spawn-helper`) rebuilt for that arch and checked with `file`; after packing, EVERY Mach-O in the bundle (main binary, Frameworks, helpers, app.asar.unpacked) must carry that arch, and no node-pty `prebuilds/` may ship (mac.files excludes them: the unpatched addon); a refused arch's output folder is deleted |
| Content | the packed app (asar + app.asar.unpacked) holds ONLY `dist/{main,preload,renderer,mcp-server}`, `resources/{icon.*,skill,agent-handbook}`, `package.json` and non-dev `node_modules`; anything else (src/, docs/, scripts/, tests, dist/src compiled tests, configs, tmp/) refuses the build with a grouped list. founder-build runs the same check. A node test also runs electron-builder's own config loading and fails if any platform would pack `**/*` (a platform `files` list of only exclusions does that: release224) |
| Text | every packed text file outside `node_modules` is scanned: generic rules (lane/brief paths, real build trees, home paths, real account ids, `sourcesContent`) plus the PRIVATE name rules in `scripts/founder-release-denylist.mjs` (people, customers, other products; never in the public repo, where `scripts/founder-*` is dropped). The build refuses without that file, and reports rule, count and files, never the matched text. Bundles ship without comments or source maps (`electron.vite.config.ts` strip plugin, `build-mcp.mjs`) |
| Notarization | electron-builder notarizes + staples the app (profile only); the build then notarizes + staples the DMG and requires `spctl` "Notarized Developer ID" on both and `stapler validate` |
| Feed | per-arch `latest-mac.yml` merged into one: both ZIPs (electron-updater installs from the ZIP), re-hashed from the uploaded bytes |
| After | native modules restored to the host arch (`npm run dev` / tests need them) |

Names: `Hormesis-Workspace-<arch>.dmg` (version-free, so `/releases/latest/download/…` is a stable page link) and
`Hormesis-Workspace-<ver>-<arch>-mac.zip`. electron-updater treats a URL containing `arm64` as the Apple Silicon build.

## In the app

`src/main/services/update-notifier.ts`: a public build (X.Y.Z with `app-update.yml` in Resources) checks at launch and
every four hours, downloads quietly, and offers "Restart now" / "Later" (installs on the next quit). Once an update is
ready it keeps checking the feed but downloads nothing until the restart (592, `docs/RELEASING.md`). Founder / E2E builds and a plain
`npm run dist` build (no feed file) never check.
