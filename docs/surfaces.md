# Agent surfaces — clickable view cards on agents

Anything an agent exposes for humans to open from its card. Generalised from judge cards (`docs/judge-cards.md`); spec `docs/PLAN-PERMA-AGENTS.md` "agent surfaces".

Judge delivery retries preserve unchanged surface content and timestamps; only a changed mirrored state/title/supersession or newly seen decision writes and broadcasts. This avoids whole-store writes and renderer refreshes every retry tick (`src/main/services/surface-store.ts:upsertJudgeSurface`, `src/main/services/surface-service.ts:syncJudgeSurface`; regression: `src/main/services/surface-judge.perf.test.ts`).

## Map

| Piece | File | Notes |
|---|---|---|
| Contract | `src/shared/surfaces.ts` | `ViewerDef`, `Surface`, built-in viewers, `normalizePublish` / `normalizeRegister`, `fillTemplate`, per-pane counts, `primarySurface`. |
| Viewer registry | `src/main/services/viewer-registry.ts` | Built-ins + `<project>/.hormesis/viewers/<id>/{viewer.json,template.html\|md,style.css}` + `userData/viewers/<id>/`. Project shadows global; built-in ids can't be shadowed. |
| Store | `src/main/services/surface-store.ts` | `userData/surfaces.json` + `userData/surfaces/<id>/v<n>/`. Same key from the same agent ⇒ v(n+1), earlier kept with `supersededBy`. `update` pushes the old content into `history` (≤20). Judge cards mirrored as `judge-<cardId>` surfaces. |
| Artifact fence | `src/main/services/artifact-snapshot.ts` | Extracted from judge-store-r2 (R3): real path under project / cwd / git top level, no exec bit, credential deny list, size cap (64 MB files, 1 MB data). Judge-store now imports it. |
| Provenance | `src/main/services/agent-provenance.ts` | Extracted from judge-service; used by both. |
| Service | `src/main/services/surface-service.ts` | publish / update / list / get / seen / pin / counts / open; `SURFACES_UPDATED` + `SURFACES_OPEN` pushes. |
| API | `api-server.ts` | `GET/POST /api/viewers`, `POST /api/surfaces`, `GET /api/surfaces[?paneId=self|…&projectId=current|…]`, `GET /api/surfaces/:id`, `POST /api/surfaces/:id/update`, `POST /api/surfaces/:id/open`. |
| MCP | `mcp-server/server.ts` | `workspace.viewers.list/register`, `workspace.surfaces.publish/update/list/open`. |
| UI | `src/renderer/components/surfaces/` | `PopOut` (the one shell, judge uses it too), `Media` (image / pair / markdown, moved from JudgeViewer), `SurfaceContent` (renderers), `SurfacesPopOut` (list + viewer + pin / open in pane / history), `SurfacesHost` (events, counts store), `SurfacesBadge` (tile icon), `surfaces-model.ts` (iframe doc, plans, sort). `views/SurfaceView.tsx` is the `surface` view kind ("Open in pane"). |

## Rendering

- Markdown (file or `data.markdown`) → `renderMarkdown` (escaped) inline.
- HTML (file, `data.html`, or a plugin html template filled from `data`) → `<iframe sandbox="allow-scripts" src="hw-surface://surface/<id>/<version>">`. **Never `srcdoc`:** an `about:srcdoc` frame inherits the app page's CSP, which in the packaged build is `script-src 'self'` — every surface script would be dead in releases and a meta CSP cannot loosen an inherited one. The `hw-surface://` protocol (`main/services/hw-surface-protocol.ts`) builds the document in main (`shared/surface-html.ts`: our doctype/head with the CSP meta first, the agent's markup only inside `<body>`, never spliced by regex) and serves it with `SURFACE_CSP` as a **response header** (`default-src 'none'`, no connect/frames, `data:` images only; scripts and styles inline). `main/services/csp-headers.ts` exempts `hw-surface://` responses from the app's `onHeadersReceived` append (and falls closed to `default-src 'none'` if the header were ever missing); the app policy frames `hw-surface:`. No `allow-same-origin` → opaque origin, no workspace DOM, storage or Electron. Scheme privileges: standard, secure, no fetch API, `bypassCSP: false`.
- Media → `ZoomImage` / `Pair` (slider or side by side). Table → sortable. Live → scalar tiles + JSON. `judge` → opens the judge viewer.

## Card UI

- `SurfacesBadge`: window-with-arrow glyph + unseen count at the agent tile's **bottom-right** corner (top-right is the dependency badges' slot); hidden when nothing is published; accent when unseen. Click → `openSurfaces({paneId, anchor})` → pop-out anchored below/above the badge (`anchoredStyle`).
- Counts come from `useSurfaceCounts()` (`surfaces.list({all:true})` folded by `unseenByPane` / `totalByPane`, refreshed on `SURFACES_UPDATED`). Group / project roll-ups: sum the pane counts of their members — the container headers are the hr-containers lane's; not wired here.
- Opening a surface marks it seen. Pin = the card's primary (one per agent). Open in pane = `createViewPane({viewKind:'surface', initialState:{surfaceId}, region:'right'})`.

## Contract

SKILL.md §7 *Surfaces* + `### Surfaces` reference; `mcp-server/instructions.ts` `SURFACES.` paragraph. Expected surfaces per role: `EXPECTED_SURFACES` in `src/shared/surfaces.ts` (integrator `release-notes`; reviewer `review-verdict`; monitor `daily-report`, `queue`; lead `status`). Health's "missing or stale expected surface" warning is not built yet.

## Quirks

- `surfaces.list` with no filter lists every project; the MCP tool defaults to `paneId: "self"`.
- `update` requires the caller to resolve to the surface's own project — pane, cwd or explicit `projectId` — for every caller; no project ⇒ 403 (`canUpdateFrom`). The updater's own scope fences its files.
- Judge mirrors are `seen` once the card is decided, so a decided card never inflates the unseen count.
