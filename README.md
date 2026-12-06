<p align="center">
  <img src="docs/images/icon.png" alt="" width="96">
</p>

<h1 align="center">Hormesis Workspace</h1>

<p align="center"><b>Run your software projects with teams of AI agents.</b></p>

<p align="center">Hormesis Workspace is an open-source Integrated Agentic Environment (IAE) for building, releasing, operating and growing software products.<br>Claude Code and Codex work side by side and can review each other's work. Coordinate agents across projects, delegate work, monitor production, manage marketing, and step in only when they need you.</p>

<p align="center">
  <a href="https://hormesislabs.com/workspace"><b>Download</b></a> ·
  <a href="docs/features.md">Features</a> ·
  <a href="docs/agent-tools.md">Agent tools</a> ·
  <a href="#install">Install</a> ·
  <a href="docs/privacy.md">Privacy</a> ·
  <a href="docs/security-model.md">Security model</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="#support-workspace">Support Workspace</a>
</p>

<p align="center">
  <img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue">
  <img alt="Runs on macOS; Windows is experimental, from source" src="https://img.shields.io/badge/runs%20on-macOS%20%C2%B7%20Windows%20experimental-lightgrey">
  <img alt="Status: open alpha" src="https://img.shields.io/badge/status-open%20alpha-orange">
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/feature-map-dark.png">
  <img src="docs/images/feature-map-light.png" alt="Everything in one window: one screenshot of Hormesis Workspace with ten numbered callouts. The window shows the sidebar with the projects and the Work list on the left, the Home map in the middle with the made-up projects Ferrous, Marigold and Lantern and lines between their agents, an agent's Claude Code terminal docked on the right, and the status line along the bottom. The callouts: 1. One map: every project with its lead and its groups of agents. 2. Hand-offs: lines show who handed work to whom, across projects too. 3. Sleep and wake: the moon counts sleeping and archived agents; open a sleeping agent to wake it when there is room. 4. Claude and Codex: a Claude agent, and beside it the Codex agent reviewing its work. 5. Docked terminal: click an agent and its real terminal opens beside the map; type to it there. 6. Needs you: questions and decisions from every agent, in one list above the work. 7. Reports and monitors: reports from your agents, and scripts you approved that run on a schedule. 8. Accounts and usage: turn on Claude usage to see what's left; Codex shows usage from its session logs. 9. Host health: your Mac's load, swap and free disk, and a check for agents that look stuck. 10. Status at a glance: one line counts working agents and items that need you.">
</picture>

> [!NOTE]
> **This is an open alpha.** Expect bugs, and please report them in the [issues](https://github.com/HormesisLabs/workspace/issues). The Mac version is tested every day, on Apple silicon. Windows is experimental: you build it from source, we haven't tested this version on Windows ourselves, and there is no Windows download. Workspace is open source under Apache-2.0, and there is nothing to pay for it. You use your own Claude and Codex subscriptions. Hormesis Labs may offer paid help for teams separately.

## Why I built this

**With that many agents, the limit was my attention, not how fast they write code.**

I run several products at once, each with its own agents. When I started Workspace in May 2026, the tools I tried were mostly terminal managers, and I kept losing track of which agent was doing what and which one was waiting for me.

| Way of working | Where the limit is |
|---|---|
| Traditional development | How fast a person writes code |
| AI-assisted development | Directing one agent and checking its work |
| Multi-agent development | One person's attention, and keeping the agents coordinated |

So Workspace draws it as a map: every project, its lead and workers, and which agent is waiting for me. I take in a picture much faster than a page of text. The aim is that one person can supervise more agents, across more projects.

## Beyond the IDE

An Integrated Development Environment (IDE) brings together the tools a developer needs to write software.

An Integrated Agentic Environment (IAE) brings together the agents, tools and workflows a person needs to direct an entire operation. Development, testing, releases, production monitoring, marketing and business operations become connected work within one environment.

The goal is not to maximise how much code one person can write, but how much work one person can direct, supervise and verify.

| IDE | IAE |
|---|---|
| Code-centric | Objective-centric |
| Integrated development tools | Integrated agent teams |
| You execute | You direct |
| Software development | The whole product lifecycle |
| Coding productivity | Organisational productivity |

## What it does

- **[See every agent on one map.](docs/features.md#see-your-agents)** Each project with its lead and workers, and who is working, idle or waiting for you.
- **[One model checks the other.](docs/features.md#run-them)** With both installed, bigger hand-offs request a review from the other provider before they merge, when one is available: Codex checks Claude's work, and Claude checks Codex's.
- **[Delegate like a team.](docs/features.md#run-them)** A lead agent hands work to workers, in any of your projects, in panes you can watch or take over.
- **[Claude Code and Codex in one place.](docs/features.md#run-them)** Each agent is the real `claude` or `codex` command in its own terminal, on your own accounts.
- **[See your usage.](docs/features.md#accounts-usage-and-your-mac)** You and your agents can see how much of each account's week is left, where Workspace has a reading, so you can plan the work around it. Every agent runs on your own accounts, within each provider's terms.
- **[One list for everything that needs you.](docs/features.md#answer-them)** Questions and permission prompts routed to you come to Needs you, and a decision arrives as a card you approve, reject or answer.
- **[Views and reports your agents build.](docs/agent-tools.md#what-you-see)** Agents publish reports, live numbers on their cards and tables you can open again later.
- **[Monitors with no model running.](docs/features.md#answer-them)** A script from your project runs on a schedule, once you have approved every line, and posts what it finds.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/decision-card-dark.png">
  <img src="docs/images/decision-card-light.png" width="760" alt="A decision card in Hormesis Workspace: the Marigold lead asks which look to use for the pricing page on a phone, with three pictured options, A Airy, B Bold and C Warm, each with a Pick button.">
</picture>

A decision as it reaches you: the lead of a demo project asks which of three looks to use, and you pick one.

Every feature, with screenshots: [docs/features.md](docs/features.md).

## What your agents can do

Agents get Workspace's own tools, so you can ask one, in plain words, to run the workspace for you:

| You ask an agent | What happens |
|---|---|
| "Add the folder `~/code/ferrous` as a new project called Ferrous." | Ferrous appears in the sidebar, ready for its first agent. |
| "Start a Codex worker in Ferrous to fix the failing invoice test." | A Codex agent opens in its own pane, with a card on the map. You can watch it, type to it or take over. |
| "Ask the marketing agent for the launch plan and coordinate it with the engineering lead." | The agents message each other across projects and roles and coordinate the work, so you don't have to relay messages by hand. |
| "Put the idle agents to sleep." | Idle agents stop, and their conversations are saved, so they carry on where they left off when you wake them. |
| "Which of my accounts has the most room left this week?" | The agent reports the readings Workspace has for each Claude account and your Codex login: how much of the week is left, and, when it can work them out, how fast it is being used and when it would run out. |
| "Set up a monitor that counts new sign-ups every hour." | The agent writes the script, you approve every line on a card, and Workspace runs it on the schedule. |

All 139 tools, with more examples: [docs/agent-tools.md](docs/agent-tools.md).

## Install

You need a Mac with macOS 12 or later, and Claude Code, Codex CLI or both, signed in to your own account. Workspace uses [Node.js](https://nodejs.org/en/download) for the tools it gives agents.

1. Download the app from [hormesislabs.com/workspace](https://hormesislabs.com/workspace), and drag it into Applications.
2. Open it. A short setup lists every change it would make to your Claude Code and Codex settings. On a fresh install, nothing changes until you choose **Allow these changes**.
3. Add a folder you already work in, or open the sample project.
4. Choose **Start Claude** or **Start Codex**, and give the agent a task that takes a few minutes.
5. Watch its card on the map. When the agent needs your answer or a decision, it comes to **Needs you**, unless you've muted it or routed it elsewhere.

The full install steps, updates, and building from source on a Mac or on Windows (experimental): [docs/build.md](docs/build.md).

## Privacy and trust

- **No account with us.** Your agents talk to Anthropic and OpenAI directly, with your own sign-in.
- **Local-first.** Your projects, conversations and terminal history stay on your computer.
- **No copy of your typing.** Workspace handles keys and pastes in its own panes, and keeps no copy of the line you type. Terminal output, which can include what you typed, is saved on your computer so you can scroll back.
- **A key for the local API.** Hooks and agent tools talk to the app on `127.0.0.1`, and every request needs this install's key, except a health check and two lists of what the build can do.
- **It asks first.** On a fresh install, Workspace changes your Claude Code or Codex settings only after you allow it. **Remove** takes its entries back out.
- **Signed and notarised.** The Mac download is signed, and notarised by Apple.
- **Update checks count use.** The official Mac app checks for updates at launch and every 4 hours, and we count those requests. They carry the app version and no install ID. A build from source never contacts our update server.

Everything Workspace sends, with the code that sends it: [docs/privacy.md](docs/privacy.md). Where the boundaries are, and where there are none yet: [docs/security-model.md](docs/security-model.md). How it is built: [docs/architecture.md](docs/architecture.md).

## Roadmap

The direction is always-on agents, such as a chief of staff that keeps an eye on all your projects, so you supervise through reports and decisions. Also planned are a Windows download, more agent providers and tighter security defaults. There are no dates yet: see [ROADMAP.md](ROADMAP.md).

## Support Workspace

Hormesis Workspace is open source under the Apache-2.0 licence, and everything in it is available to everyone.

If Workspace makes you or your team more productive, you can support its development. Support pays for maintenance, reliability work, more platforms and new features.

Companies that want to fund a feature or an integration, or that need professional support or help adopting AI-native engineering, can write to biro@hormesislabs.com.

Supporting Workspace is optional.

## Contributing and security

Pull requests, issues and discussions are welcome. Every commit needs a DCO sign-off (`git commit -s`). See [CONTRIBUTING.md](CONTRIBUTING.md). Questions, ideas and the workflows you use: [Discussions](https://github.com/HormesisLabs/workspace/discussions).

Please don't report security problems in the issues. See [SECURITY.md](SECURITY.md), or email biro@hormesislabs.com. Known boundaries are in the [security model](docs/security-model.md).

## Licence and trademarks

Hormesis Workspace is open source under the [Apache License, Version 2.0](LICENSE) (SPDX `Apache-2.0`). Copyright © 2026 Hormesis Labs. Parts by others keep their own licences; see [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).

You can use, change and ship it, also in commercial products, and you don't have to publish your changes. When you share it, changed or not, follow [section 4 of the Apache License](LICENSE#L89-L128).

The licence covers the code, not the names or the icon. "Hormesis", "Hormesis Workspace", "Hormesis Labs" and the app icon belong to Hormesis Labs. If you share a changed version, you may not use those names or the icon for it: give it its own. See [TRADEMARKS.md](TRADEMARKS.md).

We also recommend your own app ID and update feed, so your build doesn't install over ours or get our updates. That is advice, not a condition of the licence.

## Credits

Hormesis Workspace is made by Andrei-Robert Biro at Hormesis Labs.

Thanks to Jan for the Windows support work, and to Ovidiu and Raluca for their early contributions to Workspace.
