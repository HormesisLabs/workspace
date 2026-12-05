# Plan: scratch GC — agents clean up after themselves, Workspace backstops

Status: P1 implemented (16 Sep 2026, lane `scratch-hygiene`, founder ask 07:05). Related: `resources/skill/SKILL.md` §5b (the contract every agent follows), Workspace Health (founder.140), the per-project resource ledger (R1a).

## Problem
Disk hit 100 % (6.5 GiB free). The audit found 109 old founder DMGs (13.4 GB), 105 stale `/private/tmp/hw-*` worker copies and 12 old candidate trees, 318 dead-session scratchpads under `/private/tmp/claude-501/<project>/<session>/scratchpad` (8 GB), plus BirdBite evidence and `.claude/` (off-limits). Nothing owned its own mess, and nothing told the human.

Founder: *"this should be a big part of the agent instructions, to clean up after themselves if they're done but not affect others."*

## Two halves
1. **The contract (agents).** SKILL.md §5b: temporary files only in the session scratchpad or a lane-named `/private/tmp/hw-<lane>-<HHMMSS>`; repo copies are APFS clones; register copies with `workspace.resources.registerScratch`; delete your own scratch when DELIVERED/PASSED and report it as `cleanup: <paths>`; never delete another agent's dir, a candidate, `dist-pack`, home, or anything with an open file. Leads check `cleanup:` before closing a lane; the Integrator retires candidates older than N−3 after a release.
2. **The backstop (harness).** `src/main/services/scratch-gc/`: a service that finds scratch owned by sessions with no running process, reports it on the Health card, and deletes only with a confirm or an explicit setting.

## Harness GC (implemented)

### What it looks at
- **Session scratchpads** `/private/tmp/claude-<uid>/<project>/<sessionId>/` — owner = the Claude Code session id (the dir name).
- **Lane dirs** `/private/tmp/hw-*` — owner known only through `registerScratch` (PTY session id of the calling pane, stored in `userData/scratch-gc/registry.json`).
- **Never**: `/private/tmp/hormesis-founder-*` (candidates), any project path (repo, its `dist-pack/`), the user's home. These are `protectedRoots`; the selector keeps them and `remove()` refuses them again at rm time.

### Selector (`selector.ts`, pure, tested)
A dir is **kept** when any of: protected; outside the scratch roots; a file open under it (`lsof -Fn +D`); its owner session is live; younger than **12 h** (newest mtime sampled two levels deep). Otherwise it is **reclaimable**: **deletable** when its owner is known (scratchpad, or a registered hw-dir); **report-only** when the owner is unknown or the hw-dir was never registered. Every keep carries its reasons.

### Liveness
Live = every PTY session id + every Claude session id from the panes (assigned/resumed), from `ps` command lines (`--session-id`, `--resume`), and from `claude-discovery`'s open-transcript resolution. If `ps` cannot be read, every owner counts as live (report only). If `lsof` fails, everything counts as open (nothing reclaimable, scan marked incomplete).

### Service (`service.ts`, tested)
- `scan()` (one in flight) → the current **report**: reclaimable / deletable bytes, dead sessions, unregistered dirs, disk free, per-dir decision + reasons.
- `apply({ confirm, paths? })` deletes only from the **current** report's `delete` set, re-checks liveness and open files at the moment of `rm`, appends one JSON line per deletion to `userData/scratch-gc/scratch-gc.log` (`at, path, bytes, owner, kind, reason`), forgets the registration. Without `confirm: true` it refuses unless the setting `scratchGc.auto` is `true` (default **off**).
- `pass(trigger)` = scan, then delete only under `scratchGc.auto` and only when the scan is complete.

### When it runs (`host.ts`)
90 s after boot, hourly, and 15 s after a pane archive or close (debounced to one pass per 5 min; `tabStore.setScratchGcTrigger`).

### Health (`workspace-health`, invariant `scratch-disk`)
- `reclaimable-scratch` (amber) when ≥ 512 MB is reclaimable: *"8 GB reclaimable scratch, 12 sessions"*, with the action **Delete N GB of dead scratch** (`scratch-gc`, mutating, human-only → the card's dry run lists the paths, the confirm applies). Unregistered hw-dirs are named in the detail and never included.
- `disk-low` (amber < 20 GB free, red < 5 GB) with the reclaimable estimate; no delete action when the scan is incomplete or nothing is deletable.

### API / MCP
- `POST /api/resources/register-scratch { path, label? }` ← `workspace.resources.registerScratch`. Owner = the calling pane; refused from outside a pane and for paths outside `/private/tmp` (or `..`).
- `GET /api/scratch-gc` (report; scans if none yet), `POST /api/scratch-gc/scan`. **No apply route on the agent API** (r2, review): every API-key holder is an agent pane and the confirm is the human's — deletion happens only through the Health card's `scratch-gc` action (IPC, human-only) or `scratchGc.auto`.
- Setting: `settings.scratchGc.auto` (`getScratchGcPrefsSync` / `setScratchGcPrefs`); no UI toggle yet (edit the settings file or a follow-up Settings row).

## Not in P1
- A Settings row for `scratchGc.auto` and a "Scratch" section listing dirs with owners (the Health card is the surface today).
- Project `tmp/` evidence (`tmp/stages-*`), `.claude/` transcripts, DMGs: outside scratch by definition; the Integrator's release routine owns candidates and `dist-pack`.
- Size is `du -sk` (logical); APFS clones report more than they cost. Fine for a warning, not for accounting.
- Codex scratch conventions (no per-session scratchpad today).

## Verification
- `scratch-gc/selector.test.ts` (8): keep/report/delete per rule, the 12 h floor, exclusions (candidate, repo, home, outside roots, parent of a protected path), open-file prefix vs sibling, stacked reasons.
- `scratch-gc/service.test.ts` (13): registry validation and persistence (atomic write, reload, corrupt file), scan/report numbers, confirm-only deletion, re-check at rm time (owner back, file open), narrowed apply, incomplete scans (lsof/ps failures) delete nothing, `auto` passes, rm failure reported, shared in-flight scan.
- `workspace-health/invariants.test.ts`: the `scratch-disk` findings and thresholds.
