# Update checks and launch counting (590)

Index: [../CLAUDE.md](../CLAUDE.md). Evidence: `tmp/next191/590-downloads-not-running/REPORT.md`.

## When the public build checks
- At every launch, with no conditions: `createWindow()` (`src/main/index.ts:1111`), then `startUpdateNotifier()` (`:1115`), whose first `check()` runs at `update-notifier.ts:276`. After that, every 4 h (`:43`, `:273`). Welcome, a Claude sign-in, the CLIs and folder trust do not gate it. On a clean profile of the shipped 1.0.4, the check went out 0.4 s after `ready` and before the Welcome window painted (590 rig).
- Skipped only when the app is not packaged, has a `-founder.N` version, runs with `HORMESIS_E2E=1`, or has no `app-update.yml` (`updateMode`, `update-notifier.ts:62-65`, `:125`, `:239`). Founder builds never reach the public counter.
- The request is `GET <feed>/latest-mac.yml?noCache=<base32>` (electron-updater `GenericProvider`). Headers: `User-Agent: Hormesis Workspace/<version>` and `x-user-staging-id: ''` (`:247-251`), plus `X-Hormesis-First-Run: 1` on the first check after install only. The marker is claimed before sending (`update-counting.ts:10-18`), and an existing `.updaterId` means "returning". Builds before 1.0.4 send `User-Agent: electron-builder` (builder-util-runtime `httpExecutor.js:502`). The site counts that as version "unknown".

## Blind spot (closed by 592, release331)
- Before 592, once an update was downloaded and verified, `check()` returned early on `updateReady` and never checked again until relaunch, so every copy that stayed running went silent on the counter after a release (the 3 Nov silence came right after 1.0.3 shipped). Since 592 a copy with an update ready keeps asking the feed every 4 h but downloads nothing more (`update-notifier.ts:272`, `autoDownload = !updateReady` at `:279`). Copies older than 592 still go silent this way: read "0 check-ins" from them with that in mind.

## Testing against production
- Use a twin bundle id with a temp HOME (see the packaged-app rig notes), plus a CONNECT-logging tunnel via `--proxy-server` to time the check. A real check is counted (Amira N. confirmed one on 7 Nov), so give HormesisLabs its UTC time so they can subtract it. A GET to `/workspace/download/<arch>` counts as a press unless the UA is on the site's bot list. HEAD requests and requests to `downloads.hormesislabs.com` are never counted. Rig scripts: `tmp/next191/590-downloads-not-running/evidence/`.
