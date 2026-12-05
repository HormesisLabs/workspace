# What Workspace sends over the network

[← Back to the README](../README.md)

Workspace keeps your projects, conversations and terminal history on your computer. You don't need an account with us. These are the only things it sends, and each one links to the code that does it.

**Your agents.** `claude` and `codex` talk to Anthropic and OpenAI exactly as they do in any terminal, with your own sign-in. Workspace doesn't send, proxy or store that sign-in. To label a Codex account with its email address, it reads that one field from Codex's `auth.json` on your Mac and drops the rest ([codex-auth-email.ts](../src/main/services/codex-auth-email.ts#L5-L15)).

**Update checks, official builds only.** The app asks hormesislabs.com for the update feed when it starts and every 4 hours ([update-notifier.ts](../src/main/services/update-notifier.ts#L52)), and downloads a new version in the background ([update-notifier.ts](../src/main/services/update-notifier.ts#L283-L289)). The request carries the app version, and on the very first check a first-run marker. It carries no install ID ([update-notifier.ts](../src/main/services/update-notifier.ts#L259-L268), [update-counting.ts](../src/main/services/update-counting.ts#L10-L18)). Only the signed builds we publish do this; a build from source never checks ([electron.vite.config.ts](../electron.vite.config.ts#L40), [update-notifier.ts](../src/main/services/update-notifier.ts#L45-L47)).

**Only when you or your agents use a feature:**

| What is sent | When | Code |
|---|---|---|
| A notification to an ntfy server (ntfy.sh unless another is named) | A project has an ntfy topic, or an agent sends a notification to a topic it names | [api-server.ts](../src/main/services/api-server.ts#L3756) |
| Requests to Railway's API with a token you entered | Not in the public build: the app refuses every Railway request, including sending a secret to Railway | [railway.ts](../src/main/services/railway.ts#L40) |
| Requests to GitHub through your own `gh` command | When you open Issues for a project hosted on GitHub, or an agent asks Workspace for a project's issues | [github.ts](../src/main/services/issue-providers/github.ts#L79-L85) |
| A worker's command, its folders, the path of its task brief, the npm script it would run and the rules it is checked against, to Claude through your own `claude` command and one of your Claude accounts | Off unless you set `approvals.proxy.modelCalls` to `true` in the app's `settings.json`. Then, when a worker asks to run a named test script (`npm run test:<name>`) in its own worktree and no local rule settles it, Workspace may ask Claude once | [approval-triage-host.ts](../src/main/services/approval-triage-host.ts#L17), [approval-triage-model.ts](../src/main/services/approval-triage-model.ts#L14) |
| A request for Claude Code's usage report (`claude --print /usage`), run through your own `claude` command for each signed-in Claude account | Off unless you turn on Claude plan usage in Settings. Once it is on, Workspace runs it when the app starts and again at intervals, with no further action from you | [settings.ts](../src/main/services/settings.ts#L1173-L1174), [idle-usage-host.ts](../src/main/services/accounts/idle-usage-host.ts#L19-L23), [idle-usage-reader.ts](../src/main/services/accounts/idle-usage-reader.ts#L16) |
| `git fetch` from the project's `origin` remote | When a worker gets its own Git worktree | [host.ts](../src/main/services/worker-trees/host.ts#L71) |
| An SSH connection, with your own `ssh` | When you open an SSH pane to a host you name | [pty-manager.ts](../src/main/services/pty-manager.ts#L2137) |
| Nothing, until you send it yourself | **Tell us what happened** opens a draft in your own mail app | [bug-report.ts](../src/shared/bug-report.ts#L101) |
| The page you open | Links open in your default browser; the browser pane loads the pages you open, and words that aren't an address search Google | [index.ts](../src/main/index.ts#L381-L383), [Browser.tsx](../src/renderer/views/Browser.tsx#L67) |

**Between your agents and the app.** The hooks and the MCP server talk to the app on `127.0.0.1` only ([api-server.ts](../src/main/services/api-server.ts#L4213)). Every request that changes something needs a key that is made for each install. The key is stored in Workspace's app data and in the entry it adds to your Claude Code and Codex settings ([api-auth.ts](../src/main/services/api-auth.ts#L30), [mcp-server-entry.ts](../src/main/services/mcp-server-entry.ts#L216), [api-server.ts](../src/main/services/api-server.ts#L166-L171)). Some reads need the key as well, such as the list of agents ([api-server.ts](../src/main/services/api-server.ts#L1375)). Others, such as the list of projects and tab summaries, currently answer any program on your computer without that key ([api-server.ts](../src/main/services/api-server.ts#L1874), [api-server.ts](../src/main/services/api-server.ts#L2932)). Workspace refuses requests whose Host header isn't a loopback name ([api-server.ts](../src/main/services/api-server.ts#L449-L456)); beyond that, your browser's ordinary cross-origin rules limit what a web page can read. The packaged app's main window loads nothing from the internet: its content policy allows only local files and the local API ([index.ts](../src/main/index.ts#L690-L698)).

The boundaries behind that last paragraph, and what is planned for the reads that need no key, are in the [security model](security-model.md#the-local-api).

## Where your data is

On a Mac:

- App data: `~/Library/Application Support/hormesis-workspace/`
- Logs: `~/Library/Logs/Hormesis Workspace/main.log`
- The terminal colour, `light` or `dark`, which shell panes read to follow the theme: `~/.cache/hormesis-workspace/term-theme` ([terminal-theme.ts](../src/main/services/terminal-theme.ts#L32))
