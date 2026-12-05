# Security model

[← Back to the README](../README.md)

This page says where the boundaries are today, and where there are none. Each point links to the code. What we plan to tighten is in the [roadmap](../ROADMAP.md#security). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## The short version

- Workspace is not a sandbox. Your agents are the ordinary `claude` and `codex` commands, and they run as you, with your files and your permissions. What an agent may do in its terminal is decided by Claude Code's and Codex's own permission settings, and by the approval policy you choose in Workspace.
- Workspace's own controls are about attention and process: who reviews a change, who merges it, what reaches you, and what stays out of the conversation.
- Any program running as your user on the same computer is inside the same boundary as Workspace. The notes on the local API and on secrets below say what that means.
- Workspace handles the keys and pastes you send to its own panes. In a public build it keeps no copy of the line you are typing. What a terminal shows is saved on your computer so you can scroll back. Details are in [What Workspace reads and keeps](#what-workspace-reads-and-keeps-on-your-computer).

## The local API

The hooks and the MCP server talk to the app over HTTP on `127.0.0.1` only ([api-server.ts](../src/main/services/api-server.ts#L4258)).

- **Requests that change something need the key.** A key is made for each install. It is stored in Workspace's app data ([api-auth.ts](../src/main/services/api-auth.ts#L30)), and in the entry Workspace adds to your Claude Code and Codex settings ([mcp-server-entry.ts](../src/main/services/mcp-server-entry.ts#L216)). A request without it is refused ([api-server.ts](../src/main/services/api-server.ts#L167-L173)).
- **Reads need the key too.** By default every request is refused without it, reads included ([api-server.ts](../src/main/services/api-server.ts#L462), [api-read-auth.ts](../src/main/services/api-read-auth.ts#L17)): the list of projects, tabs, a project's plan, tasks and Git status, the timeline, the project scanner (which also never looks more than six folders deep), and the list of Claude and Codex processes. The one check runs before any route, so another name for the same data can't answer without the key either. Three answers stay open, because they say nothing about you or your work: the health check, which features this build has, and which kinds of view it can show ([api-server.ts](../src/main/services/api-server.ts#L633), [api-server.ts](../src/main/services/api-server.ts#L2876)).
- **Process lists name a process, not its command line.** With the key, the list of agent processes gives each one's agent (Claude or Codex), process id, folder and conversation, and never the arguments it was started with, where a prompt or a password could appear ([api-server.ts](../src/main/services/api-server.ts#L3978), [api-read-auth.ts](../src/main/services/api-read-auth.ts#L37)).
- **What the hooks send.** In a public build, the hook that runs when you send Claude a prompt reads Claude's event on your computer and sends the app the pane, conversation and process ids, never the prompt ([hook-toast-script.ts](../src/main/services/hook-toast-script.ts#L357-L384)). The other hooks send the app permission requests (the tool, what it would do, the folder and the path of the conversation file), notifications and the agent's last reply ([hook-toast-script.ts](../src/main/services/hook-toast-script.ts#L477-L483), [hook-toast-script.ts](../src/main/services/hook-toast-script.ts#L796-L809), [codex-notify-script.ts](../src/main/services/codex-notify-script.ts#L38-L51)). All of it goes to `127.0.0.1`.
- **A check on the host name.** Workspace refuses any request whose Host header isn't `127.0.0.1` or `localhost` ([api-server.ts](../src/main/services/api-server.ts#L449-L456)). That stops a web page that points its own domain at `127.0.0.1`. Beyond that, what a web page can read from the local API is limited by your browser's ordinary cross-origin rules, not by Workspace.
- **Recognised secret values are redacted from text responses.** Workspace replaces a stored value it recognises in a text response before the response leaves the app. Binary responses, such as files, pass through unchanged ([redact-response.ts](../src/main/services/secrets/redact-response.ts#L5-L19)). It recognises the value as stored, and its JSON-escaped, URL-encoded and base64 forms. Any other form is not caught ([redactor.ts](../src/main/services/secrets/redactor.ts#L7-L9)).
- **The packaged app's main window loads nothing from the internet.** Its content policy allows only local files and the local API ([index.ts](../src/main/index.ts#L690-L698)). The browser pane is separate: it loads the websites you open in it.

## What Workspace reads and keeps on your computer

- **What you type.** Workspace handles the keys and pastes you send to its own panes, and has no keyboard listener outside its window. In a public build it keeps no copy of the line you are typing: the check that needs one, which catches a typed `/login`, is in founder builds ([pty-manager.ts](../src/main/services/pty-manager.ts#L4219-L4221), [login-intercept-host.ts](../src/main/services/accounts/login-intercept-host.ts#L64)). To tell whether an agent's input line holds your draft, it counts the characters you type, not what they are ([composer-state.ts](../src/main/services/composer-state.ts#L38)). Its input diagnostics count key events, focus changes and how long the terminal takes to echo, never the keys themselves, and write those counts to the log ([input-diagnostics.ts](../src/shared/input-diagnostics.ts#L1), [perf-probe.ts](../src/renderer/lib/perf-probe.ts#L71-L93)).
- **The clipboard.** **Paste** reads the clipboard when you choose it. Selecting text in a terminal copies it, and a program running in a terminal can set the clipboard with the terminal's copy sequence. A program that asks to read the clipboard gets no answer ([TerminalPane.tsx](../src/renderer/components/terminal/TerminalPane.tsx#L2745-L2749), [TerminalPane.tsx](../src/renderer/components/terminal/TerminalPane.tsx#L1945-L1957), [TerminalPane.tsx](../src/renderer/components/terminal/TerminalPane.tsx#L1865-L1876)).
- **Terminal history.** Each pane's output is saved in Workspace's app data so you can scroll back after a restart, up to 16 MB a pane by default ([scrollback-journal.ts](../src/main/services/scrollback-journal.ts#L88), [settings.ts](../src/main/services/settings.ts#L252)). Whatever a terminal shows ends up there: commands, pasted text the terminal echoes, and a password or token a program prints. Secret values stored in Workspace are redacted before the history is saved; any other secret is saved as shown ([scrollback-journal.ts](../src/main/services/scrollback-journal.ts#L509)).
- **Logs and crash dumps.** The app log also holds the main window's console messages, and the screen line of a Claude prompt that holds a message back ([index.ts](../src/main/index.ts#L245-L252), [pty-manager.ts](../src/main/services/pty-manager.ts#L4652)). Stored secret values are redacted from it ([logger.ts](../src/main/services/logger.ts#L17-L21)). Crash dumps stay in app data; uploading is switched off ([index.ts](../src/main/index.ts#L95-L101)). A crash dump can hold whatever was in the app's memory at the time.
- **The days you use it.** Workspace records the dates on which you use its window, and nothing else about that use: no keys, clicks or times. It keeps the last 64 dates in app data, to tell which old conversation files have gone unused ([active-days.ts](../src/main/services/transcript-archive/active-days.ts#L7-L24), [host.ts](../src/main/services/transcript-archive/host.ts#L42-L50)).
- **Other programs.** To find agents you started in other terminals, Workspace reads the process list, with each process's command line and folder ([process-snapshot.ts](../src/main/services/process-snapshot.ts#L105-L114), [index.ts](../src/main/services/agent-adapters/index.ts#L270-L276)). On a Mac it also reads the environment of running `claude` processes and keeps two values from it: the account folder and the Workspace pane ([process-env.ts](../src/main/services/accounts/process-env.ts#L24-L40), [process-env.ts](../src/main/services/accounts/process-env.ts#L131)). It reads Claude Code's and Codex's conversation files on your computer to find sessions, show activity and show an agent's last message ([agent-last-message.ts](../src/main/services/agent-last-message.ts#L10-L16)).
- **Your sign-ins and environment.** To label a Codex account, Workspace opens Codex's `auth.json`, takes the email address from it and drops the rest, sign-in tokens included ([codex-auth-email.ts](../src/main/services/codex-auth-email.ts#L21-L44)). Terminals Workspace starts inherit your login shell's environment, as in any terminal, so keys you export there reach your agents ([pty-manager.ts](../src/main/services/pty-manager.ts#L2306)). A public build saves just the paths, shell and locale settings from that environment to disk ([login-env.ts](../src/main/services/login-env.ts#L32-L36), [login-env.ts](../src/main/services/login-env.ts#L54-L57)). Secrets you enter in Workspace are stored encrypted; on a Mac the encryption key is in your Keychain, and when encryption isn't available Workspace refuses to save a secret ([host.ts](../src/main/services/secrets/host.ts#L37-L42), [store.ts](../src/main/services/secrets/store.ts#L555)).
- **File previews.** Workspace's preview opens a supported file from any folder your user can read, not just your projects, and an agent can open one in a pane. It refuses programs and file types it doesn't show ([hw-file-protocol.ts](../src/main/services/hw-file-protocol.ts#L73-L113)).
- **The browser pane.** Web pages there run in a separate process with no access to Workspace or Node, and keep their cookies and storage in the browser pane's own profile ([index.ts](../src/main/index.ts#L226-L235), [Browser.tsx](../src/renderer/views/Browser.tsx#L221)).

## What an agent can reach in other projects

Projects organise the work. They are not a wall between agents.

- An agent can start an agent in any project you have added, not only its own ([server.ts](../mcp-server/server.ts#L474-L476)).
- An agent can read the list of every Workspace agent, in every project ([server.ts](../mcp-server/server.ts#L1041-L1043)), and send a message to any of them. A message is typed into that agent's pane, labelled with who sent it.
- An agent's terminal can read any file your user can read, whatever project it started in. Workspace doesn't change that.
- Secrets are narrower. A secrets request is tied to the calling pane's own project ([routes.ts](../src/main/services/secrets/routes.ts#L110-L117)), and agents use the keys granted to their pane or project. A shared key that a project hasn't been allowed yet can ask for your approval on its first use there ([routes.ts](../src/main/services/secrets/routes.ts#L124-L134)). A lead can also give another project access to a key at once, with no card: you get a notice with Undo ([routes.ts](../src/main/services/secrets/routes.ts#L429-L436)).

Per-project limits on what an agent may reach are a planned direction, not something the app does today: see the [roadmap](../ROADMAP.md#security).

## When a worker can't get its own worktree

In a Git project, a coding worker that an agent starts gets its own worktree and branch by default. When Workspace tries to make one and can't, for example because it can't read how much disk space is left, the worker is not stopped. It starts in the project's shared folder, and the reply to the agent that started it, and the worker's brief, normally say why ([disk.ts](../src/main/services/worker-trees/disk.ts#L14), [api-server.ts](../src/main/services/api-server.ts#L2699-L2700)).

One case has no notice: by default, a project that isn't a Git repository, or a repository with no commits yet, starts its workers in the shared folder without saying so ([host.ts](../src/main/services/worker-trees/host.ts#L132-L133), [plan.ts](../src/main/services/worker-trees/plan.ts#L69-L70)).

Sharing keeps the work going, but two workers in one folder can step on each other's changes. Stopping instead of sharing is on the [roadmap](../ROADMAP.md#security).

## Secrets

When an agent needs a key, you type the value into a masked box in the app, not into the chat.

**What this protects.** Entering a key in the masked box keeps it out of the conversation. The agent names the key in a command, and Workspace gives the secret to that one command: a text key as an environment value, a file secret as the path of a temporary copy that is removed when the command ends ([exec.ts](../src/main/services/secrets/exec.ts#L7-L14), [exec.ts](../src/main/services/secrets/exec.ts#L33-L36)). Workspace redacts the secret values it recognises from the command's text output before the agent sees it.

**What it doesn't do.** The command still receives the secret. Redaction catches the value as stored and a few common encodings of it, not every form ([redactor.ts](../src/main/services/secrets/redactor.ts#L7-L9)). A command the agent runs with the key can use it however it is written to: call an API, save the value to a file, or send it somewhere ([exec.ts](../src/main/services/secrets/exec.ts#L11-L12)). If you let an agent write a key to the project's `.env` file, the value is in that file, and whatever can read the file can read the key. Workspace writes it only to a `.env` file that Git ignores ([env-file.ts](../src/main/services/secrets/env-file.ts#L6-L15)).

**Who can ask.** A request for a secret must come from an agent pane, which Workspace identifies by a token. That check is not a sandbox between programs running as the same user ([secrets/CLAUDE.md](../src/main/services/secrets/CLAUDE.md)).

## Accounts

- **Each account must be your own.** Sign in to Claude Code and Codex with your own accounts, and use each one within its provider's terms. Workspace doesn't send, proxy or store your sign-in.
- **Automatic moves between Claude accounts are off by default** ([accounts.ts](../src/shared/accounts.ts#L423)). Before you can turn them on, Workspace shows a notice: moving work between several personal subscriptions to get more capacity may conflict with the provider's usage terms, and you are responsible for how you use your accounts ([accounts.ts](../src/shared/accounts.ts#L427-L430)). Check your provider's terms before you turn this on.
- **Where a new Claude agent starts is a separate setting, and it is on by default.** When the default Claude account can't take work or is running low, a new Claude agent can start on another of your signed-in Claude accounts. No running agent is moved by it ([accounts.ts](../src/shared/accounts.ts#L423), [routing.ts](../src/main/services/accounts/routing.ts#L43-L80)).
- You can move a Claude agent to another of your Claude accounts by hand. Agents can also ask for a move, and some of those need your approval on a card ([api-server.ts](../src/main/services/api-server.ts#L2330-L2354)).

## Changes to your Claude Code and Codex settings

On a fresh install, Workspace lists every file it would change and changes nothing until you choose **Allow these changes**. It records each file's original state first. If Workspace's entries were already in your settings from an earlier version, it treats them as what you agreed to before, and there is no original copy of those files.

**Remove** in Settings → Claude & Codex takes out Workspace's entries, and uses the original copy where there is one. If some cleanup can't finish, it tells you, and you can try again. The steps are in [Install](build.md#the-first-launch).

**Workspace's Codex hook approves two kinds of request.** If you trust that hook in Codex, it approves calls to Workspace's own MCP server and a single plain `ps` or `pgrep` command in a Workspace pane, without another Codex prompt. It approves nothing else, and denies nothing ([codex-hooks.ts](../src/main/services/codex-hooks.ts#L147-L163), [codex-hooks.ts](../src/main/services/codex-hooks.ts#L175), [codex-hooks.ts](../src/main/services/codex-hooks.ts#L193)). The setup screen says so before you choose **Allow these changes** ([global-config-consent.ts](../src/main/services/global-config-consent.ts#L593)).

**Other files Workspace writes outside its app data.** When you or an agent use the feature, Workspace writes a project's `PLAN.md` ([api-server.ts](../src/main/services/api-server.ts#L3679)), makes a worker's Git worktree and branch ([host.ts](../src/main/services/worker-trees/host.ts#L145)), and adds a key to a project's `.env` file that Git ignores ([env-file.ts](../src/main/services/secrets/env-file.ts#L6-L15)). The terminal colour file is listed in [privacy.md](privacy.md#where-your-data-is).

**Old Claude Code conversations are compressed, by default.** Workspace compresses a Claude Code conversation file, in Claude Code's own folders, once it has gone unchanged over 7 of the days you use Workspace, and restores it when you resume that conversation from Workspace. Until then, resuming it from your own terminal won't find it. Leads and agents on the map are left alone. Settings → Storage → **Archive old agent logs** turns this off ([transcript-archive.ts](../src/shared/transcript-archive.ts#L3), [roots.ts](../src/main/services/transcript-archive/roots.ts#L7-L10), [TranscriptArchive.tsx](../src/renderer/components/shared/TranscriptArchive.tsx#L36)).

## Founder builds

The source also builds a founder edition. Its extra features are switched off in the public build when the app is built, not in Settings ([feature-flags.ts](../src/shared/feature-flags.ts#L67)). They include:

- the relay that checks a message was typed by you. It records prompts and pastes; in a public build the hook sends no prompt text, and the app keeps no record of either ([hook-toast-script.ts](../src/main/services/hook-toast-script.ts#L60-L62), [pty-manager.ts](../src/main/services/pty-manager.ts#L4160), [pty-manager.ts](../src/main/services/pty-manager.ts#L5158));
- the `/login` check described above;
- Railway ([railway.ts](../src/main/services/railway.ts#L40)), Workspace Link between computers ([feature-flags.ts](../src/shared/feature-flags.ts#L195)) and copying permission rules between Claude accounts ([permission-sync.ts](../src/main/services/accounts/permission-sync.ts#L62)).

## Signed builds and updates

The Mac download is signed, and notarised by Apple. Only those builds check our update feed, and nothing is installed until you choose **Restart now**. A build from source never contacts the update server ([update-notifier.ts](../src/main/services/update-notifier.ts#L45-L47)). What the update check sends is in [privacy.md](privacy.md).
