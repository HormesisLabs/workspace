# What Workspace sends over the network

[← Back to the README](../README.md)

Workspace keeps your projects, conversations and terminal history on your computer. You don't need an account with us. These are the only things it sends, and each one links to the code that does it.

**Your agents.** `claude` and `codex` talk to Anthropic and OpenAI exactly as they do in any terminal, with your own sign-in. Workspace doesn't send, proxy or store that sign-in. To label a Codex account with its email address, it opens Codex's `auth.json` on your computer, takes the email address from it and drops the rest, sign-in tokens included ([codex-auth-email.ts](../src/main/services/codex-auth-email.ts#L21-L44)).

**Update checks, official builds only.** The app asks hormesislabs.com for the update feed when it starts and every 4 hours ([update-notifier.ts](../src/main/services/update-notifier.ts#L52)), and downloads a new version in the background ([update-notifier.ts](../src/main/services/update-notifier.ts#L283-L289)). The request carries the app version, and on the very first check a first-run marker. It carries no install ID ([update-notifier.ts](../src/main/services/update-notifier.ts#L259-L268), [update-counting.ts](../src/main/services/update-counting.ts#L10-L18)). We count these requests to see how many copies are in use and how many are new, and like any web request, each one shows our server your IP address. Only the signed builds we publish do this; a build from source never checks ([electron.vite.config.ts](../electron.vite.config.ts#L40), [update-notifier.ts](../src/main/services/update-notifier.ts#L45-L47)).

**Only when you or your agents use a feature:**

| What is sent | When | Code |
|---|---|---|
| A notification to an ntfy server (ntfy.sh unless another is named): its message and topic, and a title and priority if given | A project has an ntfy topic, or an agent sends a notification to a topic it names. An agent can send one without asking you | [api-server.ts](../src/main/services/api-server.ts#L3770-L3812) |
| Requests to Railway's API with a token you entered | Not in the public build: the app refuses every Railway request, including sending a secret to Railway | [railway.ts](../src/main/services/railway.ts#L40) |
| Requests to GitHub through your own `gh` command | When you open Issues for a project hosted on GitHub, or an agent asks Workspace for a project's issues | [github.ts](../src/main/services/issue-providers/github.ts#L79-L85) |
| A worker's command, its folders, the path of its task brief, the npm script it would run and the rules it is checked against, to Claude through your own `claude` command and one of your Claude accounts | Off unless you set `approvals.proxy.modelCalls` to `true` in the app's `settings.json`. Then, when a worker asks to run a named test script (`npm run test:<name>`) in its own worktree and no local rule settles it, Workspace may ask Claude once | [approval-triage-host.ts](../src/main/services/approval-triage-host.ts#L17), [approval-triage-model.ts](../src/main/services/approval-triage-model.ts#L14) |
| A request for Claude Code's usage report (`claude --print /usage`), run through your own `claude` command for each signed-in Claude account | Off unless you turn on Claude plan usage in Settings. Once it is on, Workspace runs it when the app starts and again at intervals, with no further action from you | [settings.ts](../src/main/services/settings.ts#L1173-L1174), [idle-usage-host.ts](../src/main/services/accounts/idle-usage-host.ts#L19-L23), [idle-usage-reader.ts](../src/main/services/accounts/idle-usage-reader.ts#L16) |
| `git fetch` from the project's `origin` remote | When a worker gets its own Git worktree | [host.ts](../src/main/services/worker-trees/host.ts#L71) |
| An SSH connection, with your own `ssh` | When you open an SSH pane to a host you name | [pty-manager.ts](../src/main/services/pty-manager.ts#L2137) |
| Nothing, until you send it yourself | **Tell us what happened** opens a draft in your own mail app | [bug-report.ts](../src/shared/bug-report.ts#L101) |
| The page you open | Links open in your default browser; the browser pane loads the pages you open, and words that aren't an address search Google | [index.ts](../src/main/index.ts#L381-L383), [Browser.tsx](../src/renderer/views/Browser.tsx#L67) |
| The text you search for | You select text in a terminal and choose a search: your browser opens Google, Stack Overflow, GitHub or MDN with that text | [TerminalPane.tsx](../src/renderer/components/terminal/TerminalPane.tsx#L2836-L2851) |
| Whatever a monitor or a command sends | An approved monitor script, like any command you or your agents run, runs as your user and can use the network | [process.ts](../src/main/services/monitors/process.ts#L9-L13) |

**Between your agents and the app.** The hooks and the MCP server talk to the app on `127.0.0.1` only ([api-server.ts](../src/main/services/api-server.ts#L4258)). Every request needs a key that is made for each install, reads included, such as the lists of projects, tabs and agent processes; a process list never carries a command line ([api-read-auth.ts](../src/main/services/api-read-auth.ts#L37)). Three answers need no key, because they say nothing about you or your work: the health check, which features this build has, and which kinds of view it can show ([api-server.ts](../src/main/services/api-server.ts#L462), [api-read-auth.ts](../src/main/services/api-read-auth.ts#L17)). The key is stored in Workspace's app data and in the entry it adds to your Claude Code and Codex settings ([api-auth.ts](../src/main/services/api-auth.ts#L30), [mcp-server-entry.ts](../src/main/services/mcp-server-entry.ts#L216)). Workspace refuses requests whose Host header isn't a loopback name ([api-server.ts](../src/main/services/api-server.ts#L449-L456)); beyond that, your browser's ordinary cross-origin rules limit what a web page can read. The packaged app's main window loads nothing from the internet: its content policy allows only local files and the local API ([index.ts](../src/main/index.ts#L690-L698)).

The boundaries behind that last paragraph, and what each hook sends to the app, are in the [security model](security-model.md#the-local-api). What Workspace reads and keeps on your computer, such as terminal history, logs and crash dumps, is there too ([What Workspace reads and keeps](security-model.md#what-workspace-reads-and-keeps-on-your-computer)).

## Where your data is

On a Mac:

- App data: `~/Library/Application Support/hormesis-workspace/`
- Terminal history and crash dumps: the `scrollback` and `Crashpad` folders in app data ([scrollback-journal.ts](../src/main/services/scrollback-journal.ts#L88), [index.ts](../src/main/index.ts#L95-L101))
- Logs: `~/Library/Logs/Hormesis Workspace/main.log`
- The terminal colour, `light` or `dark`, which shell panes read to follow the theme: `~/.cache/hormesis-workspace/term-theme` ([terminal-theme.ts](../src/main/services/terminal-theme.ts#L32))
