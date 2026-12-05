# How it works

[← Back to the README](../README.md)

- Your agents are the ordinary `claude` and `codex` commands, each running in its own terminal. Workspace doesn't call model APIs itself, and usage counts against your own plans.
- Workspace follows each agent through the hooks of Claude Code and Codex, their conversation files on disk, and the terminal output.
- Agents use Workspace through the MCP server in `mcp-server/`. The tools, and the rules agents follow, are in `resources/skill/SKILL.md` and `resources/agent-handbook/`.

```
src/main/        Electron main process: tabs and panes, terminals, the local API for hooks, services
src/preload/     the bridge between the main process and the window (window.workspace)
src/renderer/    React interface: Home map, terminals, sidebar, previews
src/shared/      code both sides use: routing rules, types, feature flags
mcp-server/      the MCP server agents talk to
resources/       app icon, the agent skill and handbook, terminal theme helpers
```

## Questions

<details>
<summary><b>Does Workspace send my code or prompts anywhere?</b></summary>

Your projects, conversations and terminal history stay on your computer. Your agents talk to Anthropic and OpenAI as they do in any terminal, with your own sign-in. Workspace itself sends little: the builds we publish check hormesislabs.com for updates and download them, and features you turn on send what they need. For example, model-checked approvals send a worker's command, and the text of the test script it would run, to Claude through your own `claude` command. Everything is listed in [What Workspace sends over the network](privacy.md).
</details>

<details>
<summary><b>What does it cost?</b></summary>

Workspace is open source under Apache-2.0, and there is nothing to pay for it. You use your own Claude and Codex subscriptions. Hormesis Labs may offer paid help for teams separately.
</details>

<details>
<summary><b>Do I need both Claude Code and Codex?</b></summary>

No, either one is enough. With both, bigger hand-offs can also get a review from the other model.
</details>

<details>
<summary><b>Can I use more than one Claude account?</b></summary>

Yes. Add them under **Accounts** in Settings, choose the one new agents start on, and move agents between them. Codex agents all use one Codex login for now. Each account must be your own, used within its provider's terms; automatic moves between accounts are off unless you turn them on (see the [security model](security-model.md#accounts)).
</details>

<details>
<summary><b>Can I bring in the agents I already run?</b></summary>

Yes. **See running agents** lists the Claude and Codex agents you already have running. **Attach** moves a running Claude agent into Workspace: its conversation resumes here and the original process stops. **Browse Claude sessions** continues an earlier Claude conversation.

You can also ask an agent to list the sessions Workspace detects ([server.ts](../mcp-server/server.ts#L1383-L1385)). For an external Claude session with a known ID, ask the agent to stop the original, confirm it has exited, then resume by ID ([server.ts](../mcp-server/server.ts#L3109-L3115), [server.ts](../mcp-server/server.ts#L3127-L3129), [server.ts](../mcp-server/server.ts#L530-L532)). An exact resume request is refused while Workspace detects an external process using that conversation ([api-server.ts](../src/main/services/api-server.ts#L2461-L2465), [api-server.ts](../src/main/services/api-server.ts#L2476-L2478)). Resuming a conversation by its ID works for Codex too.
</details>

<details>
<summary><b>Does it run on Windows?</b></summary>

Windows is experimental. There is no Windows download: you build the app from source, and we haven't tested this version on Windows ourselves. See [Build from source](build.md#build-from-source).
</details>
