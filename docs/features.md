# Features

[← Back to the README](../README.md)

Everything Hormesis Workspace does today, in full. The short version is in the [README](../README.md).

## A closer look

**The whole map.** Every project side by side, each with its lead at the top and its workers below. Lines run from each lead to the workers it started, and the Work list on the left shows what each one is doing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/home-map-dark.png">
  <img src="images/home-map-light.png" alt="The Home map of Hormesis Workspace. Three projects sit side by side: Ferrous, Marigold and Lantern. Each has a lead agent at the top and its worker agents below, grouped into Frontend, Backend, Testing and Docs. Every card shows the agent's name, its task and whether it is working or idle. Lines run from each lead to the workers it started. The Work list on the left shows five pieces of work in progress.">
</picture>

**An agent's terminal beside the map.** Click an agent's card and its terminal opens next to the map. You type to the agent at its prompt, and what it did stays in the terminal, as far back as its scrollback goes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-pane-dark.png">
  <img src="images/agent-pane-light.png" alt="The Home map with an agent's terminal docked on the right. On the left, the projects Ferrous and Marigold with their lead and worker agents; on the right, Claude Code working on Invoice PDF export: a code change in green and red, the test run, and the prompt where you type to the agent.">
</picture>

<details>
<summary>See this screen in the other theme</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-pane-light.png">
  <img src="images/agent-pane-dark.png" alt="The same screen in the other colour theme.">
</picture>
</details>

**Needs you.** When an agent needs your answer or a decision, it comes to Needs you, at the top of the Work list, unless you've muted it or routed it elsewhere. Decide there, or go to the agent's terminal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/needs-you-dark.png">
  <img src="images/needs-you-light.png" alt="The Work list on the left with one item under Needs you: Dark theme for the default template, from the agent Petra K. in the Lantern project, with the buttons Decide, Go to agent and Not a question. On the map, Petra K.'s card is marked Needs you.">
</picture>

**A judge card.** When the decision is about how something looks, the agent brings it as a card. Drag the slider to compare before and after, then approve or reject. You can add a note for the agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/judge-card-dark.png">
  <img src="images/judge-card-light.png" alt="A judge card titled: Ship the new dark theme as the default for dark-mode readers? A slider splits a documentation page in two, the dark proposal on the left and today's light page on the right. Under it are a text box for a note and the buttons Reject and Approve.">
</picture>

**Work.** The Work list shows each piece of work a lead handed out: who gave it, who has it, and whether it is in progress, in review or done.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/work-list-dark.png">
  <img src="images/work-list-light.png" alt="The Work list opened wide. Under Working are five tasks, each with the lead and the agent it went to, for example Benchmark the walker on a 1M-file tree, from Tomas R. to Felix W. Under In review are three hand-offs, each from the agent who did the work to its reviewer. Done today is folded.">
</picture>

The people, projects and tasks in these pictures are made up.

## What it does

### See your agents

- **The Home map.** The agents in every project, with each project's lead and its groups. Asleep agents with nothing open can fold into a list on their project, off the map; a setting, and each group, decide whether they do. Lines show who handed work to whom, across projects too.
- **The status line.** One line at the bottom counts which agents are working and which are idle, and how many need you.
- **An agent's terminal.** Click a card and the agent's real terminal opens beside the map.
- **Preview.** Agents can open files in a panel beside the map: images, PDFs, video, audio, tables, text and code.
- **⌘K.** One search box takes you to any project, tab, view or action.
- **Map tools.** Zoom in and out, fit the whole map on screen (⇧1), find any card with ⌘F, and keep your place with the small overview map in the corner.

### Run them

- **Leads and workers.** A lead agent starts workers in panes you can watch, type into or take over. A worker's questions go to its lead first.
- **Terminals of every kind.** Open a Claude, Codex, shell or SSH terminal as a tab, or split it to the right or below.
- **Messages never type over you.** When an agent sends a message to a pane you have been typing in, it waits behind a **message waiting** chip. It is typed in only after you have left that pane alone for a few minutes.
- **A branch for each coding worker.** In a Git project, each Claude or Codex worker an agent starts gets its own worktree and branch by default. Another agent reviews the code it hands off before it is merged, unless the lead marks the hand-off as needing no review. Workers in the Docs, Research, Design, Marketing and Ops groups share the project folder by default, and a lead can ask for either on any worker. A worker whose worktree can't be made shares the folder too, and its brief normally says why; by default, a repository with no commits starts shared without a notice (see the [security model](security-model.md#when-a-worker-cant-get-its-own-worktree)). You can turn the default off for a project.
- **A review from the other model.** Bigger hand-offs also ask for a reviewer from the other provider: Codex checks Claude's work, and Claude checks Codex's. This needs both installed. When the other provider isn't available, a reviewer from the same one can stand in, and the hand-off records that.
- **A model for each role.** Choose the Claude model that leads, workers, reviewers and monitors start on.
- **Approval policy.** Choose how new Claude and Codex agents handle permission prompts: automatic review (the default), never ask and deny anything not approved, or each CLI's own settings.
- **An approvals helper.** A helper agent settles routine permission prompts for Codex agents, and for Claude agents running on the Fable model. Real decisions still go to the lead.
- **Sleep and wake.** An agent nobody is using goes to sleep after the minutes you choose. Its process stops and its conversation is saved, so it wakes where it left off. Anything working, waiting on you or holding open work never sleeps. Idle agents beyond your live-agent limit sleep too, and opening one wakes it when there is room.
- **Archive.** Agents asleep for a long time with nothing open move to their project's **Archived** section. They come back when you open one, pick it in ⌘K or message it.
- **Builds and tests take turns.** When your Mac is short of memory, new builds and tests that agents start through Workspace wait until there is room. Commands it doesn't recognise as a build or test run as usual.
- **Agents carry on.** An agent cut off by a restart, or by a Claude sign-in that expired, can carry on by itself once things work again.
- **Quit and reopen.** Your map, the conversations that can be resumed and recent terminal history come back.
- **Agents you started elsewhere.** Workspace lists the Claude and Codex agents already running on your Mac. **Attach** brings a running Claude agent onto the map: its conversation resumes in Workspace and the original process stops.
- **Move an agent to another project.** Right-click its tab and choose **Move to project…**. The agent keeps running.
- **The Mac stays awake.** While agents are working, your Mac doesn't go to sleep by itself, also on battery down to 10 %. The display still sleeps. You can turn this off in Settings.

### Answer them

- **Needs you.** Questions, permission prompts and decisions routed to you from every agent, in one list above the work in flight.
- **Judge cards.** A decision comes as a card. It can carry pictures, a before-and-after slider, two versions side by side, a video, or options to pick from, each with its own picture. Approve, reject or answer in your own words.
- **Not a question.** Mark an item in Needs you as **Not a question**, and Workspace learns to leave similar ones out. Settings lists what it learned, each with Undo.
- **Secrets outside the chat.** An agent asks for a key by name, and you type the value into a masked box, not into the chat. A key belongs to one project, or you can share it across projects on the Keys page. The agent can then use the key in a command, or write it to the project's `.env` file, without the value passing through the chat. Entering a key in the masked box keeps it out of the conversation, and Workspace redacts the secret values it recognises from text output. The command still receives the secret. See the [security model](security-model.md#secrets).
- **Reports and monitors.** Agents publish reports you can read in the app. A monitor is a script that runs on a schedule and posts its results; it runs only after you approve its code, every line of it, on a card.

### Accounts, usage and your Mac

- **Several Claude accounts.** Sign in to each one in its own folder, and choose which account new agents start on. When an agent's turn has ended, you can move it to another of your accounts. Its conversation is copied over, and the first reply there uses more of that plan.
- **Automatic moves, off by default.** When you turn them on, idle agents leave an account that has hit its limit for the one with the most room left. Moving work between several personal subscriptions may conflict with the provider's usage terms, and Workspace shows you that notice before you turn it on. Each account must be your own, used within its provider's terms.
- **Plan usage.** Workspace can show how much is left of each Claude account's plan, once you turn this on. It also shows the usage of each Codex login it finds: `~/.codex`, and folders named `~/.codex-<name>`.
- **Codex runs on one login.** All Codex agents use the same Codex login. Workspace doesn't move them between Codex accounts yet.
- **Agents know your plan limits.** An agent can ask Workspace for the usage readings it has for each Claude account and for your default Codex login: how much of the week is left, and, when Workspace can work them out, how fast it is being used and when it would run out at that rate. These are estimates. A reading can be missing or too old, and then there is no rate or forecast ([server.ts](../mcp-server/server.ts#L936-L938)).
- **Where a new Claude agent starts.** New Claude agents start on the Claude account you chose as the default. When Workspace has a usage reading, a new Claude agent that isn't pinned to an account can be routed to another of your signed-in Claude accounts instead: if the default can't take work, is nearly out for the week, or has clearly less room left than the other. This is on by default, and no running agent is moved by it. Codex agents all use one login, so none of this applies to them ([accounts.ts](../src/shared/accounts.ts#L329-L331), [routing.ts](../src/main/services/accounts/routing.ts#L43-L80), [routing-host.ts](../src/main/services/accounts/routing-host.ts#L137)).
- **When a Claude account hits its limit.** Hitting the limit alone does not move the agent. With automatic moves off, the agent stays on its account, and you or an agent can move a Claude agent to another of your Claude accounts ([server.ts](../mcp-server/server.ts#L966-L968)). With automatic moves on, idle Claude agents on that account move to the account in your group with the most room, and a working agent is never moved. A turn that failed on the limit may be sent once more after the move; it is not if you have typed a draft in that pane or the conversation has moved on ([autoswitch.ts](../src/main/services/accounts/autoswitch.ts#L44-L58)). If no account has known room, nothing moves and you are told ([autoswitch.ts](../src/main/services/accounts/autoswitch.ts#L7-L20)).
- **Your own accounts, within their terms.** Several accounts are for work you are entitled to run on each of them. They are not a way around a provider's limits: see [Accounts](security-model.md#accounts) in the security model.
- **Host health.** The Host icon shows your Mac's load, swap use and free disk. Workspace health lists agents that look stuck or were cut off by a restart.
- **Automatic cleanup.** Off until you turn it on. Once an hour it frees disk space from finished worker copies and old temporary files, after saving any unpushed commits as Git bundles.
- **Notifications.** Workspace tells you about things in the app and through macOS notifications. You can mute them all, or only see warnings and errors.

### Make it yours

- **Dark or light.** The app opens in dark. Under **Theme** in Settings you can choose Light, or Auto to follow your Mac.
- **Terminal.** Pick the font (Nerd Fonts work, for Powerlevel10k or Starship prompts), the size, the line height and how much scrollback each pane keeps.
- **The map.** Choose how much the map moves when work is handed off, and whether wires are rounded, straight or curved.
- **The sidebar.** Let projects fold like an accordion, and show tab groups in the tab strip.

### Connect

- **GitHub issues.** The Issues page lists a project's GitHub issues through your own `gh` command, and can start an agent on one.
- **SSH.** Open a terminal on another machine with your own `ssh`. A project can have a default host.
- **Notifications on other devices.** Give a project an ntfy topic, and agents can send notifications you receive on your phone or another computer.
- **A browser pane.** Open web pages in a pane beside your agents.
- **Agents use Workspace.** Through Workspace's MCP server, an agent can start agents in any project, open and split panes, file tabs into groups, create projects and set their name, colour and icon, open files in Preview and move the map to show you something. Agents also message each other across projects, ask you for decisions and publish reports. [What your agents can do in Workspace](agent-tools.md) shows what that looks like.
