# Security model

[← Back to the README](../README.md)

This page says where the boundaries are today, and where there are none. Each point links to the code. What we plan to tighten is in the [roadmap](../ROADMAP.md#security). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## The short version

- Workspace is not a sandbox. Your agents are the ordinary `claude` and `codex` commands, and they run as you, with your files and your permissions. What an agent may do in its terminal is decided by Claude Code's and Codex's own permission settings, and by the approval policy you choose in Workspace.
- Workspace's own controls are about attention and process: who reviews a change, who merges it, what reaches you, and what stays out of the conversation.
- Any program running as your user on the same computer is inside the same boundary as Workspace. The notes on the local API and on secrets below say what that means.

## The local API

The hooks and the MCP server talk to the app over HTTP on `127.0.0.1` only ([api-server.ts](../src/main/services/api-server.ts#L4213)).

- **Requests that change something need the key.** A key is made for each install. It is stored in Workspace's app data ([api-auth.ts](../src/main/services/api-auth.ts#L30)), and in the entry Workspace adds to your Claude Code and Codex settings ([mcp-server-entry.ts](../src/main/services/mcp-server-entry.ts#L216)). A request without it is refused ([api-server.ts](../src/main/services/api-server.ts#L166-L171)).
- **Some reads need the key too.** The list of agents, an agent's inbox and an agent's last message are refused without it ([api-server.ts](../src/main/services/api-server.ts#L1375), [api-server.ts](../src/main/services/api-server.ts#L918), [api-server.ts](../src/main/services/api-server.ts#L1467)).
- **Some reads don't need the key.** Today these answer any program running on your computer: the health check ([api-server.ts](../src/main/services/api-server.ts#L626)), the list of projects ([api-server.ts](../src/main/services/api-server.ts#L1874)), tab summaries, which give each tab's title, how many panes it has and what its active pane is ([api-server.ts](../src/main/services/api-server.ts#L2932)), a project's plan ([api-server.ts](../src/main/services/api-server.ts#L3627)) and Git status ([api-server.ts](../src/main/services/api-server.ts#L3838)), and the list of Claude and Codex processes running on the computer ([api-server.ts](../src/main/services/api-server.ts#L3948)). Project names, folder paths and tab titles can be sensitive, so treat this as a known gap. It is on the [roadmap](../ROADMAP.md#security) to require the key for reads too.
- **A check on the host name.** Workspace refuses any request whose Host header isn't `127.0.0.1` or `localhost` ([api-server.ts](../src/main/services/api-server.ts#L449-L456)). That stops a web page that points its own domain at `127.0.0.1`. Beyond that, what a web page can read from the local API is limited by your browser's ordinary cross-origin rules, not by Workspace.
- **Recognised secret values are redacted from text responses.** Workspace replaces a stored value it recognises in a text response before the response leaves the app. Binary responses, such as files, pass through unchanged ([redact-response.ts](../src/main/services/secrets/redact-response.ts#L5-L19)). It recognises the value as stored, and its JSON-escaped, URL-encoded and base64 forms. Any other form is not caught ([redactor.ts](../src/main/services/secrets/redactor.ts#L7-L9)).
- **The packaged app's main window loads nothing from the internet.** Its content policy allows only local files and the local API ([index.ts](../src/main/index.ts#L690-L698)). The browser pane is separate: it loads the websites you open in it.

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

## Signed builds and updates

The Mac download is signed, and notarised by Apple. Only those builds check our update feed, and nothing is installed until you choose **Restart now**. A build from source never contacts the update server ([update-notifier.ts](../src/main/services/update-notifier.ts#L45-L47)). What the update check sends is in [privacy.md](privacy.md).
