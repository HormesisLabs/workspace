# Linux port baseline

Status of Hormesis Workspace 1.0.6 (commit `6576ebf`) on Linux before any
product change. This is a measurement, not a fix list: nothing under `src/`,
`mcp-server/`, or `scripts/` was modified to produce it.

## Host

| | |
|---|---|
| OS | Gentoo Linux, x86_64, OpenRC, X11 session |
| Node / npm | 26.13.1 / 11.20.0 (CI pins Node 22) |
| Compiler / Python | GCC 16.2.1 / Python 3.14.10 |
| Electron | 42.11.18 |
| Root filesystem | ext4, 13 GB free of 885 GB (99% full) |
| RAM | 14 GB |
| Present | `xvfb-run`, `lsof`, GNU `tar`, GNU coreutils `cp`, ImageMagick `import` |
| Absent | `xdotool`, a window manager inside Xvfb |

## 1. Build

Every step exited 0. There were no failures to record.

| Step | Exit | Notes |
|---|---|---|
| `npm ci` | 0 | 683 packages. `node-pty` 1.1.0 patched and rebuilt by the postinstall script. |
| `node node_modules/electron/install.js` | 0 | |
| `npm run rebuild:native` | 0 | `better-sqlite3` rebuilt for Electron (`NODE_MODULE_VERSION 146`). |
| `npm run build:mcp` | 0 | |
| `npx electron-vite build` | 0 | Only Vite "dynamically imported by ... but also statically imported" notices. |

Warnings, verbatim, none of them fatal:

```
npm warn install-scripts 7 packages have install scripts not yet covered by allowScripts:
npm warn install-scripts   better-sqlite3@12.11.1 (install: prebuild-install || node-gyp rebuild --release)
npm warn install-scripts   esbuild@0.21.5 (postinstall: node install.js)
npm warn install-scripts   electron-winstaller@5.4.0 (install: node ./script/select-7z-arch.js)
npm warn install-scripts   esbuild@0.19.12 (postinstall: node install.js)
npm warn install-scripts   koffi@3.3.2 (install: node ./cnoke.cjs -P . -D src/koffi --prebuild --release)
npm warn install-scripts   node-pty@1.1.0 (install: node scripts/prebuild.js || node-gyp rebuild; postinstall: node scripts/post-install.js)
```

```
18 vulnerabilities (12 moderate, 6 high)
```

## 2. Launch

Launched `dist/main/index.js` through Playwright's Electron driver under
`xvfb-run -a -s "-screen 0 1600x1000x24"`, with `--use-mock-keychain`,
`HORMESIS_USERDATA_OVERRIDE` pointing at a fresh temp directory, and a
minimal environment: an empty temp `HOME`, a temp `XDG_RUNTIME_DIR`, and no
`DBUS_SESSION_BUS_ADDRESS`. The API server was left enabled (port 7020).

| Check | Result |
|---|---|
| Window opens | Yes. One `BrowserWindow`, 1400x900, visible, title `HormesisWorkspace`. |
| First-run wizard renders | Yes ([screenshot](images/linux-port-baseline-first-run.png)). |
| Project can be created | Yes, through `window.workspace.createDomain`. |
| Shell pane spawns | Yes, after clicking **New shell**. Log: `[pty] Spawned shell session ... (pid ...)`. |
| PTY round trip | Yes. Typed `echo marker-$((40+2)); uname -s; basename $HOME`, read back `marker-42`, `Linux`, `home`. |
| Home isolation | Yes. The shell's `HOME` was the temp directory; the app wrote only under it and under the userData override. |
| Renderer errors | None (`pageerror` and `console.error` both empty). |
| Quit | Clean. `before-quit` ran to `closeDatabase`; the PTY exited on SIGHUP. |

![Shell pane under Xvfb](images/linux-port-baseline-shell-pane.png)

Observations from the launch:

- Activating a new project does not spawn a shell by itself; it shows "No
  terminals open here". `tests/e2e/pane-spawn.spec.ts` says it should ("Activating
  the project auto-spawns a single shell tab"). Not checked on macOS, so this may be
  a stale e2e comment and not a Linux difference.
- A brand-new pane printed `── restored from previous session ──` above the
  first prompt even though the userData directory was new.
- The governor reported `RED: 13 GB free on disk (red below 20 GB)`. That is
  this machine's real disk, so it is environment, but it also confirms the
  governor reads the whole host: it counted `agents=26` from processes outside
  the app.
- Chromium logged `Failed to connect to the bus: Could not parse server
  address` repeatedly. Expected with no session bus in the environment.

Not verified headless:

- Window chrome. Xvfb had no window manager, so nothing here shows whether
  `titleBarStyle: 'hiddenInset'` leaves the window without controls.
- Keyring. `--use-mock-keychain` bypasses libsecret/kwallet entirely.
- External terminal and editor launch (`xdg-open`, editor detection).
- GPU rendering. xterm ran with its DOM renderer under automation.
- Playwright e2e specs (`npm run e2e`) were not run.

## 3. Checks

| Command | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run test:mcp` | Pass, 3 of 3 |
| `npm test -- --maxWorkers=2` (Node 26, isolated `HOME`) | **Fail**: 1,641 failed, 20,401 passed, 607 skipped of 22,649 tests; 246 of 2,162 files failed; 2 unhandled rejections; 19 m 58 s |

The Node 26 numbers above are mostly noise (cause 1 below). A full rerun on
Node 22, which is what CI uses, is the number to compare against:

| Commit | Node | Failed | Passed | Skipped | Files failed |
|---|---|---|---|---|---|
| `6576ebf` (1.0.6) | 26.13.1 | 1,641 | 20,401 | 607 | 246 of 2,162 |
| `b9e7d48` (`main` after an upstream merge) | 22.23.5 | **80** | 21,999 | 612 | 30 of 2,170 |
| `d806080` (`main` plus Linux Antigravity support) | 22.23.5 | 81 | 22,016 | 612 | 31 of 2,174 |

The Node 22 runs had `better-sqlite3` rebuilt for Node first
(`npm rebuild better-sqlite3`), so cause 2 does not appear in them either. The
80 failures are the same tests in both Node 22 runs. The one extra on the
Antigravity commit, in `accounts/account-truth-host.test.ts`, is flaky: it
passed in 2 of 3 reruns of that file.

### Classification

Classes: **(a)** product bug on Linux, **(b)** test assumes macOS output,
**(c)** environment.

| # | Class | Tests | Files | Cause |
|---|---|---|---|---|
| 1 | (c) | ~1,560 | 216 renderer, 1 main | Node 26 defines a global `localStorage` that is `undefined` without `--localstorage-file`, and it shadows the happy-dom one. `TypeError: Cannot read properties of undefined (reading 'clear' / 'setItem' / 'getItem')`. Confirmed: none of these fail on Node 22. |
| 2 | (c) | 1 | `never-briefed-wiring.c1` | `better_sqlite3.node ... compiled against a different Node.js version using NODE_MODULE_VERSION 146`. Caused by running `rebuild:native` (Electron ABI) before the tests. CI does not. The second failure in this file is probably a consequence. |
| 3 | (a) | 16 | `worker-trees/deps*`, `patch-deps*`, `quill-s2*`, `quill-s3*`, `sweep.435` | `cp -c` from `work-volume/copy.ts` `copyArgs`. GNU cp: `cp: invalid option -- 'c'`. `node_modules` is never cloned into a worker tree. |
| 4 | (a) | 1 | `approval-triage.review505` | Same `cp -c`, in `clone-file.ts` (`/bin/cp -c`). Not on the original suspect list. |
| 5 | (a) | 9 | `lane-copy/host.495`, `host.506`, `quill-race.495` | `lane-copy/plan.ts` hard-codes `TMP_ROOT = '/private/tmp'` and rewrites `/tmp` to `/private/tmp`. `EACCES: permission denied, mkdir '/private/tmp'`. Not on the original suspect list. |
| 6 | (a) | 4 | `terms-version.519` | `executableOf` returns `null` off darwin, so the running Claude version is never read: `expected [ 'up', null ] to deeply equal [ 'up', '2.1.312' ]`. |
| 7 | (a) | 1 | `scratch-gc/archive.328` | `the archive's listing does not match its 6 files` for a path containing `é`. GNU `tar -t` under `LC_ALL=C` prints non-ASCII names octal-escaped; bsdtar does not. Scratch archiving fails for such trees. Not on the original suspect list. |
| 8 | (b) | 1 file | `approval-allowlist` | Test calls `mkdtemp('/private/tmp/approval-git-XXXXXX')` directly. |
| 9 | (b) | 38 | `update-notifier*` (7 files), `update-signature` | The updater is deliberately macOS-only (`UPDATE_FEED_PLATFORMS = ['darwin']`, and `update-signature.ts` returns early off darwin). The tests read the real `process.platform`, so they see no update activity. Also the source of the 2 unhandled rejections. Fix belongs in the tests (inject the platform), not in the updater. |
| 10 | (b) | 1 | `node-missing.411` | Asserts `which node` fails with `PATH=/usr/bin:/bin`. This distro installs Node at `/usr/bin/node`. |
| 11 | (b), maybe (a) | 1 | `worker-trees/reclaim.717` | Expects a deleted and recreated reflog to get a new inode. ext4 reused the inode (`expected 46401475 not to be 46401475`). The product uses the inode as a branch generation, so this may also be a real weakness on ext4. Needs a closer look. |
| 12 | unclassified | 1 | `codex-approval-evidence` | "reads the actual bounded on-disk format": `expected [] to have a length of 1`. Not investigated. |
| 13 | unclassified | 1 | `scratch-gc/archive-then-delete.311` | "changed while archiving": `expected [] to deeply equal [ {...} ]`. Possibly mtime granularity. Passed on both Node 22 runs, so likely flaky. Not investigated. |
| 14 | unclassified | 1 | `agent-auto-reply-state.500` | `STACK_TRACE_ERROR`, which looks like a timeout under load. Other tests in the file passed. |
| 15 | unclassified | 7 | `home-work-model` (5), `home/lane-rows` (1), `home/resource-strip-model` (1) | Still fail on Node 22, so they are not knock-on from cause 1. Mostly a "Done today" group that comes back empty (`expected undefined to match object { group: 'Done today', ... }`). A date or time zone assumption is the first guess. Not investigated. |

On Node 22 only causes 3 to 15 remain, without cause 13, which did not recur.
They account for all 80 failed tests plus one file that fails to load: 31
product bugs (16 + 1 + 9 + 4 + 1), 41 macOS test assumptions, and 9
unclassified.

## 4. Suspect list, checked against the source

Static read only. "Confirmed" means the code is as described; none has a
regression test yet.

| Suspect | Finding |
|---|---|
| `accounts/process-env.ts` uses `ps -wwE` | Confirmed at line 131. `link/peer-process.ts` also calls `ps -E` but already has a `/proc` branch for Linux. |
| `process-snapshot.ts` `comm=` | Confirmed. Consumers of `row.comm`: `pane-archive-signals.ts` (`basename(row.comm) === 'caffeinate'`, `AGENT_COMM`, `CODEX_HELPER`), `accounts/process-env.ts` (`/(^|\/)claude$/`), `agent-runtime-capability.ts`, `claude-discovery.ts`, `workspace-health/invariants.ts` (`programName`). procps gives a name, truncated to 15 characters for user processes, never a path. Every consumer now names a row through `process-program.ts` (`programOf`, `executableName`), which on Linux repairs the cut name and reads a Node script from `command`; other platforms get `comm` unchanged. |
| `cp -c` | Confirmed in `work-volume/copy.ts`, `lanes/host.ts:192`, and also `clone-file.ts:12`. The agent-facing lane text in `lanes/events.ts` and the `approval-triage.ts` rule `/^cp -c .+ .+$/` name `cp -c` too. |
| `host-governor.ts` memory | Confirmed. Off darwin: `os.freemem()`, and swap and pressure readers return `''`. |
| `terms-accept-host.ts` `executableOf` | Confirmed. Returns `null` unless darwin. See cause 6. |
| `main/index.ts` `titleBarStyle` | Was unconditional (line 190). Now `windowChromeOptions(process.platform)` in `services/window-chrome.ts`: native frame on Linux, unchanged on macOS and Windows. Effect not observable headless. |
| `editors.ts` | Partly done already. `launchFallback` uses `xdg-open` off macOS and Windows. Only `winCandidates` and `macCandidates` exist; Linux relies on `pathBins`. |
| `lsof` call sites | About 30 non-test files mention it. Not audited for missing-binary handling. |
| `.github/workflows/ci.yml` | Confirmed. One job, `macos-latest`, Node 22. |

New, from the test run: `/private/tmp` in `lane-copy/plan.ts` (cause 5), GNU
`tar` listing (cause 7), and inode reuse (cause 11).

## 5. Reproducing

```bash
npm ci
node node_modules/electron/install.js
npm run rebuild:native
npm run build:mcp
npx electron-vite build
npm run typecheck
npm run test:mcp
HOME="$(mktemp -d)" npm test -- --maxWorkers=2
```

Run the unit tests on Node 22, and before `rebuild:native` or after
`npm rebuild better-sqlite3`, to avoid causes 1 and 2.
