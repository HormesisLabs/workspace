# Agent graphs

A graph is a set of Claude / Codex agents with edges between them: **this runs
after that**, **this one checks that one's work**. HW runs it — every node is a
real pane on your subscription, filed under the graph's own sidebar group, and
you can watch, steer or take over any of them.

Open the viewer with **⌘K → Open Agent graphs**. It lists the project's graphs,
draws each one, and has a Run button.

## Writing one

Graphs are JSON files at `.hormesis/graphs/<name>.json`. Write one by hand, or
ask any agent — they have `workspace.graph.create`, which validates before it
writes. The smallest useful graph:

```json
{
  "name": "smoke",
  "nodes": {
    "impl":   { "agent": "claude", "brief": "Create /tmp/ok.txt containing: ok" },
    "verify": { "agent": "claude", "verifies": "impl",
                "brief": "Confirm the file exists and says ok.",
                "gate": "grep -qx ok /tmp/ok.txt" }
  }
}
```

## The whole format

```json
{
  "name": "ship-feature",
  "schedule": "0 2 * * 1-5",
  "catchUp": false,
  "params": {
    "feature": { "description": "What to build" },
    "area":    { "default": "Backend" }
  },
  "nodes": {
    "<id>": {
      "uses":        "verify-ts",
      "agent":       "claude" | "codex",
      "brief":       "What this agent is asked to do. {{feature}} is substituted.",
      "needs":       ["other-id"],
      "verifies":    "other-id",
      "gate":        "npx tsc --noEmit && npx vitest run",
      "group":       "Backend",
      "cwd":         "packages/api",
      "maxAttempts": 3
    }
  }
}
```

| field | meaning |
|---|---|
| `needs` | Ordering. This node starts only once those have **passed**. |
| `verifies` | This node checks that node's work. It is briefed with the target's full transcript and must end its reply with `VERDICT: PASS` or `VERDICT: FAIL — reason`. Implies `needs`. |
| `gate` | Shell command run after a verifier answers, in the node's cwd. Non-zero exit is a FAIL **whatever the verdict said** — an agent can talk itself into PASS, a test suite cannot. A green gate never overrides a FAIL verdict. |
| `maxAttempts` | On a verifier: how many times its target is sent back before the run escalates to you. Default 3. |
| `group` | Sidebar group for the node's pane. Defaults to the run's own group. |
| `cwd` | Relative to the repo root. |
| `schedule` | Five-field cron. Fires while HW is open. Missed runs are skipped unless `catchUp: true` (then a missed run fires **once**, however many were missed). A run due while the previous is still going is queued — never stacked. A due run that does not start (leftover panes, a failed or stuck start) is reported to the graph's owner and lead with the reason and the next try; a stuck start never holds other graphs. A scheduled node pinned to an account that cannot take work (under 10 % of its week, 0 % of its five-hour window, stopped at its usage limit, or at Claude's sign-in or terms screen) starts on a signed-in account that can, while "route new agents by headroom" is on; with none, it stays and the run says why. |

## Reuse — the general parts

**Params** make one graph serve many runs. Declare them, use `{{name}}` in
`brief`, `gate`, `cwd` or `group`. A param with no `default` is required; a run
without it is refused rather than typing `{{feature}}` into an agent. The viewer
shows a box per param next to Run; agents pass `params` to `workspace.graph.run`.

**Components** make one node definition serve many graphs. A component is a
node fragment — any subset of the node fields — at
`.hormesis/graphs/components/<name>.json` (this project) or
`~/.hormesis/graph-components/<name>.json` (every project on this machine).
Refer to it with `"uses": "<name>"`; the node's own fields override the
component's. Components do not nest. Two ship with this repo:

- `verify-ts` — a Claude reviewer gated on `tsc && vitest`.
- `codex-tests` — a Codex node that writes and runs tests.

`ship-feature.json` uses both and takes a `feature` param — it is the template
to copy.

## What happens when it runs

```
pending → running → awaiting-verify → passed
                                    ↘ failed (after maxAttempts) → you are escalated to
```

A node's agent finishing a turn is the completion signal — there is no callback,
because nodes are panes, not API calls. A producer delivers by ending with its
`DELIVERED:` line; without it, a turn that reports work still going on is held, and a
node with `outputs` counts only when they were written since its brief. If something `verifies` it, it waits for
the verdict. On FAIL it is sent back **with the verifier's exact complaint** and
the verifier is re-armed to check the next attempt. Dependents never start on
rejected work.

Stopping a run leaves its panes running: an agent mid-edit is not killed by a
control-plane decision. Close them yourself.

## For agents

The MCP tools: `workspace.graph.list`, `.create`, `.validate`, `.run`,
`.status`, `.stop`. The server's own instructions tell agents when a graph is
the right tool (real ordering, or work that needs checking) instead of
hand-spawning a fan-out.

Feature flag: `FEATURES.agentGraphs` in `src/shared/feature-flags.ts`.
