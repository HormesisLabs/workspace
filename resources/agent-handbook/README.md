# Hormesis Workspace agent handbook

How agents work inside Hormesis Workspace: one source, versioned with the app, split by role.

| File | Role | Read it when |
|---|---|---|
| `everyone.md` | Everyone | Always. How Workspace works, how to reach the human, safety rules. |
| `lead.md` | Lead | You plan work and staff other agents. |
| `worker.md` | Worker | You were given a brief to implement or produce something. |
| `checker.md` | Checker | You verify someone else's delivery. |
| `monitor.md` | Monitor | You watch a fleet, a queue or a schedule and report. |
| `secretary.md` | Secretary | You answer the human's questions about a project from its record and take the lead's routine notices. |

## How it reaches agents

- **MCP tool** `workspace.guide({ role?, section? })` returns one role, or one `##` section of it, so an agent loads only what it needs. With no arguments it returns this index.
- **MCP server instructions** carry the short "Everyone" core on every connection, Claude and Codex alike. Claude Code shows only their first 2,048 characters (tool descriptions too), so the core comes first and a guard test keeps it there.
- **First brief.** A pane spawned through Workspace (`workspace.openClaudePane`, or a graph node) gets its role's guide appended to the first brief it receives: `lead` for a lead spawn, `checker` for a verifier node or a reviewer/verifier/checker role, `monitor` for a monitor role, `secretary` for a secretary role, `worker` otherwise.
- **The bundled skill** (`hormesis-workspace`) points here.

## Editing rules

- Each role file starts with `# <Role>` and splits into `##` sections; `workspace.guide` addresses sections by heading.
- Keep it generic: no people, projects, machine paths or internal lane numbers. A guard test enforces a denylist.
- Keep each role file short enough to paste into a brief (the test caps the size).
- Name only tools the server offers, with their real arguments, every required one in a call example; a tool some builds hide goes with "when your build lists it". A guard test checks these here, in the server instructions, the skill and the lines typed into a new agent.
