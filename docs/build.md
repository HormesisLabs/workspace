# Install and build from source

[← Back to the README](../README.md)

## Install

### What you need

- A Mac with macOS 12 (Monterey) or later, or a Windows PC (see **Windows** below). On the Mac, Apple silicon is what we test on every day. There is also an Intel build, which gets far less testing.
- Claude Code, Codex CLI or both, installed and signed in to your own account. Either one is enough. See [Set up Claude Code](https://code.claude.com/docs/en/setup) and [Codex CLI](https://developers.openai.com/codex/cli). Several Claude accounts are supported: add more later, under **Accounts** in Settings.
- [Node.js](https://nodejs.org/en/download). Workspace uses it for the hooks that report agent status and for the tools it gives agents. Without it, your agents still run, and the map follows them from their terminals and conversation files.

Workspace doesn't install Claude Code or Codex for you, and it doesn't sign you in to them.

**Windows (experimental).** There is no Windows download. On Windows, build the app from source (see [Build from source](#build-from-source)), or make an installer with `npm run dist:win`. We haven't tested these steps, or this version, on Windows ourselves, so please tell us in the [issues](https://github.com/HormesisLabs/workspace/issues) what works and what doesn't.

### Download and open

1. Download the app for your Mac (Apple silicon or Intel) from [hormesislabs.com/workspace](https://hormesislabs.com/workspace). It is signed, and notarised by Apple.
2. Open the downloaded file and drag Hormesis Workspace into Applications.
3. Open Hormesis Workspace from Applications.

### The first launch

A short setup opens. It has five steps. You can leave it with **Skip setup** on the first step, or with Escape on any step.

1. **Welcome to Hormesis Workspace.** Three hints on how to read the map.
2. **Your agents.** Workspace looks for Claude Code and Codex on your Mac and shows where it found them. If one is missing, **Install** opens its install page. If neither is there, you can go on with **Continue without an agent**.
3. **Connect Workspace to your agents.** Workspace lists every file it would change in your Claude Code and Codex settings: an MCP server entry, hooks, and an agent skill. On a fresh install, nothing changes until you choose **Allow these changes**, at the bottom of the window, beside **Not now**. Before your first Allow, Workspace records the original state of each file in its own app data, so Remove can put it back. If Workspace's entries were already there from an earlier version, it treats them as what you agreed to before, and has no original copy of those files. It never deletes or overwrites your own `.bak` files. **Remove** in Settings → Claude & Codex takes out Workspace's entries, and uses the original copy where there is one. If some cleanup can't finish, it tells you, and you can try again. If you choose **Not now**, Workspace skips these changes: your agents still run, and the map still follows them from their terminals and conversation files. Hooks or tools you set up yourself keep working.
4. **Add your first project.** A project is a folder. Pick **Choose a folder…** for a folder you already work in, **Find projects in a folder…** to add several at once, or **Open the sample project**, a small made-up web page to try an agent on.
5. **Bring in the agents you already run.** **Start Claude** or **Start Codex** opens a new agent in the project. **Browse Claude sessions** lets you continue an earlier Claude conversation here. **See running agents** lists the agents running outside Workspace: for a running Claude agent whose conversation Workspace can identify, **Attach** resumes its conversation here and asks the original process to stop. You can also ask an agent to bring your running agents in.

### Updates

The app checks for updates when it starts and then every 4 hours. It downloads a new version in the background. When the update is ready you see **Update ready**, with **Restart now** and **Later**. Nothing is installed until you choose **Restart now**. Workspace lists any busy agents before it restarts, and your tabs and the agent conversations that can be resumed come back afterwards.

## Your first five minutes

1. Install the app and open it. On the **Connect** step, read the list and choose **Allow these changes**.
2. Add a folder you already work in, or open the sample project.
3. Choose **Start Claude** or **Start Codex**. The agent starts in your project folder, in its own terminal, and a card for it appears on the map.
4. Give it a task that takes a few minutes, for example "Add a search box to the page".
5. Watch its card. It says **Working** while the agent works and **Idle** when it has finished.
6. When the agent needs your answer, it comes to **Needs you** in the Work list on the left, unless you've muted it or routed it elsewhere. Open it, read the question and answer the agent.
7. To get a second opinion, choose **+ Agent** on the project, pick the other model (Codex if the first agent is Claude, or the other way round), and ask it to review the first agent's change. Both work in the project's folder, so it sees the change.

An agent can also start helpers on its own: it opens each one in a pane you can watch, and the map draws a line from the lead to each worker. A worker's questions go to its lead first, so only what needs a person reaches you.

## Build from source

On a Mac you need Node.js 22 (22.12 or later) with npm, and the Xcode Command Line Tools (`xcode-select --install`), which bring Git and build the native modules. On Windows you need Git for Windows, Node.js 22 (22.12 or later) with npm, Python 3, and Visual Studio 2022 Build Tools with the **Desktop development with C++** workload, to build the native modules. Windows is experimental: we haven't checked these steps on Windows ourselves.

```bash
git clone https://github.com/HormesisLabs/workspace.git
cd workspace
npm ci                                # installs the packages and the terminal module
node node_modules/electron/install.js # downloads Electron itself; `npm ci` doesn't
npm run rebuild:native                # builds the SQLite module for Electron
npm run build:mcp                     # builds the MCP server that gives agents Workspace's tools
npm run dev                           # starts the app with hot reload
```

Quit the installed app before you run `npm run dev`. A source build uses the same data folder, and only one copy of the app runs at a time. To run it beside the installed app on a Mac instead, give it its own data folder and port:

```bash
HORMESIS_SECONDARY_INSTANCE=1 HORMESIS_USERDATA_OVERRIDE=/tmp/hw-dev HORMESIS_API_PORT=7121 npm run dev
```

A second copy like this never changes your Claude Code or Codex settings; those belong to the installed app.

To check a change:

```bash
npm run typecheck                       # type-checks the app (main, preload, window, shared code)
npx vitest run src/shared               # tests for one folder; `npm test` runs the configured Vitest suite
npm run test:mcp                        # type-checks, builds and tests the MCP server agents use
```

**Linux.** CI builds and launches the app on `ubuntu-latest` for every pull request. To run the same check yourself, build first (`npm run build:mcp && npx electron-vite build`), then run `scripts/linux-smoke.sh headless`. It starts the built app under Xvfb with a throwaway home and data folder, opens a project, spawns a shell pane, types a command, saves screenshots, and prints a JSON result. It exits non-zero if no window opened, the shell echo failed, or it recorded an error. `scripts/linux-smoke.sh` with no argument opens a real window on your display instead. You need `xvfb-run` for the headless mode.

A source build never checks Hormesis's update feed. To update it, pull and build again.

To make your own app (unsigned):

```bash
npm run dist:public -- --pack-only
```

This prints the path of each `.app` it builds. It needs about 15 GB of free disk space, and no Apple Developer ID. An unsigned app runs on the Mac that built it; on another Mac, Gatekeeper blocks it until you allow it in System Settings → Privacy & Security. If you share your build with others, give it its own name and icon: see [TRADEMARKS.md](../TRADEMARKS.md).
