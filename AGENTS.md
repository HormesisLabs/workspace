# Hormesis Workspace contributor guide

## What this is

Hormesis Workspace is an Electron app that runs Claude and Codex in terminal panes. Its React renderer shows the panes and the Home map. The MCP server lets agents operate Workspace.

## Entry points and module map

| Path | Responsibility |
|---|---|
| [src/main/index.ts](src/main/index.ts) | Starts Electron, opens windows and connects the services. |
| [src/main/services/pty-manager.ts](src/main/services/pty-manager.ts) | Starts and manages terminal processes through node-pty. |
| [src/main/services/tab-store.ts](src/main/services/tab-store.ts) | Tracks tabs and panes and restores their state. |
| [src/main/ipc/](src/main/ipc/) | Handles requests from the renderer. |
| [src/preload/index.ts](src/preload/index.ts) | Exposes the Workspace API to the renderer. |
| [src/renderer/main.tsx](src/renderer/main.tsx) | Mounts the React app. |
| [src/renderer/views/](src/renderer/views/) | Contains the main views, including the Home map. |
| [src/renderer/components/](src/renderer/components/) | Contains shared interface components. |
| [src/shared/](src/shared/) | Holds types and logic used by both main and renderer. |
| [mcp-server/server.ts](mcp-server/server.ts) | Defines the MCP tools agents can call. |

## Commands

Run these from the repository root.

| Command | Purpose |
|---|---|
| `npm ci` | Install the locked dependencies. |
| `node node_modules/electron/install.js` | Download Electron itself; `npm ci` doesn't. |
| `npm run rebuild:native` | Build the SQLite module for Electron. |
| `npm run build:mcp` | Build the MCP server that the development app gives agents. |
| `npm run dev` | Start the development app. |
| `npm run typecheck` | Check the TypeScript projects. |
| `npx vitest run <files>` | Run the selected test files. |
| `npm run test:mcp` | Build and test the MCP server. |
| `node --test scripts/<name>.test.mjs` | Run a script test, for example [the first-run tests](scripts/first-run.test.mjs). |

## Rules for changes

- Prove a regression test RED on the original code. Check that it fails for the expected reason, then make the fix and prove it GREEN.
- Use synthetic names and sample credentials in fixtures. Never put real people or keys in tests.
- Give tests an isolated home directory. Never read or modify the real `~/.claude` or `~/.codex` in a test.
- Pass `--use-mock-keychain` when launching Electron in a test.

## Agents running inside Workspace

The [agent handbook](resources/agent-handbook/) contains the role instructions Workspace gives agents. The [Workspace skill](resources/skill/SKILL.md) explains how to operate the app through its MCP tools.

## Contributing and DCO

Read the [contribution guide](CONTRIBUTING.md) before opening a pull request. Sign off every commit under the Developer Certificate of Origin using `git commit -s`.
