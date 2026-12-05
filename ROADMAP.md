# Roadmap

Where Hormesis Workspace is going. Nothing here has a date, and nothing here is in the app until a release says so. Tell us what you need in the [issues](https://github.com/HormesisLabs/workspace/issues).

## The direction: always-on agents

Today you supervise agents while you are at your desk. The direction we care about most is agents that keep working when you are not: for example a chief of staff that keeps an eye on all your projects, and tells you in the morning what happened and what needs you.

The aim is that you run your projects through reports, exceptions and decisions, and open a terminal only when you want to. Monitors, reports and the Needs you list are the parts of this that exist today.

## Planned

In no fixed order:

- A Windows download. Today you build it from source.
- Google's Antigravity agents, next to Claude Code and Codex.
- Release and deployment status on the map.
- Several Codex accounts, as Claude has now.

## Security

Planned changes to the boundaries described in the [security model](docs/security-model.md):

- **The key for local reads too.** Today some read-only requests to the local API answer any program on your computer. The plan is to require the key for them by default.
- **Stop instead of sharing.** Today a coding worker whose own worktree can't be made starts in the shared project folder and says why. The plan is that it doesn't start until it can have its own.
- **Limits between projects.** Today an agent can start and message agents in any of your projects. The plan is settings for what an agent may do, and which projects it may reach.
