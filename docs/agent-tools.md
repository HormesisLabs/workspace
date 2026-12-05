# What your agents can do in Workspace

[← Back to the README](../README.md)

Agents get Workspace's own tools, so you can ask an agent, in plain words, to do things like these. The projects and tasks below are made up.

### Projects and agents

| You ask an agent | What happens |
|---|---|
| "Add the folder `~/code/ferrous` as a new project called Ferrous." | Ferrous appears in the sidebar as a project, ready for its first agent. |
| "Look in `~/code` for projects I haven't added yet." | The agent gets a list of folders that look like projects, and adds the ones you choose. |
| "Start a Codex worker in Ferrous to fix the failing invoice test." | A Codex agent opens in its own pane in Ferrous, with a card on the map. You can watch it, type to it or take over. |
| "Start a Claude reviewer for the backend, on its own branch." | The new agent gets the role Reviewer and is filed under Backend. In a Git project it works in its own worktree and branch. If Workspace can't make one, the agent shares the project folder and its brief says why. |
| "Start a lead for Marigold on my second Claude account." | A lead agent opens in Marigold, signed in to the account you named. An account Workspace doesn't know is refused, not swapped for another. |

### Accounts, sleep and wake

| You ask an agent | What happens |
|---|---|
| "Move the docs agent to my other Claude account." | Workspace copies the conversation to that account and restarts the agent in the same pane, where it carries on. A busy agent can be moved at its next idle moment. Some moves wait for your approval on a card first. Codex agents can't be moved. |
| "Put the agents in Ferrous that have been idle for a while to sleep." | Idle here means idle for at least two hours, unless you name another time. Workspace first lists which agents it would stop and which it keeps, with the reason for each. Then the agent stops the ones it picks from that list. Their conversations are saved. An agent that is working, waiting on you or holding open work is left alone. |
| "Wake the docs agent and ask it to update the changelog." | A message to a sleeping agent wakes it. It resumes its conversation and reads the message. |
| "Stay awake until the import has finished." | The agent marks its own pane keep-alive until the time it gives. Workspace doesn't put it to sleep or archive it before then, and you see a keep-alive badge. |

### Across projects

| You ask an agent | What happens |
|---|---|
| "Start a Claude agent in Marigold to update the API docs." | An agent in one project can start agents in any other. The new agent appears under Marigold on the map. |
| "Ask Marigold's lead whether the new endpoint is live." | The message is typed into that agent's pane, labelled with who sent it. If you are typing there yourself, it waits behind the **message waiting** chip. |
| "Which agents are working right now, in all projects?" | The agent reads the list of every Workspace agent, Claude and Codex, with its project and what it is doing. Asleep and archived agents are on the list too. |

To move an agent to another project and keep it in its own tab, right-click its tab and choose **Move to project…**. Agents have no tool for that. An agent can dock a running agent's tab into a tab of another project. The agent keeps running there, and its working folder stays the same.

### Work, review and decisions

| You ask an agent | What happens |
|---|---|
| "Hand the export fix to a worker, and have another agent review it." | The lead records the hand-off with a worker and a reviewer. Workspace briefs the reviewer when the worker delivers, and a failed review goes back to the worker with the fixes it needs. The author and the reviewer can't merge the work. The lead does, unless the branch it goes into is checked out somewhere, for example in your own folder. Then Workspace marks the work ready to merge, and you merge it yourself in the app. You follow it in the Work list. |
| "Show me both versions of the pricing page and let me pick." | A judge card arrives in Needs you with a picture for each version. You pick one, or answer in your own words, and the agent gets your decision. |
| "Ask me for the Stripe test key." | A card names the agent and what the key is for. You type the value into a masked box. The agent then uses the key by name in a command, and never sees the value in the chat. |
| "Tell me when you need my sign-off to publish." | The agent puts an item in Needs you, and it stays there until you open it or answer. Your own attention settings still apply to it. |

Entering a key in the masked box keeps it out of the conversation, and Workspace redacts the secret values it recognises from text output. The command still receives the secret: see the [security model](security-model.md#secrets).

Agents also take turns on builds and tests without being asked. When your Mac is short of memory, a run waits in a queue. When Workspace grants the turn, the agent starts the tests.

### What you see

| You ask an agent | What happens |
|---|---|
| "Set up a monitor that counts new sign-ups every hour." | The agent writes a script in your project and shows you a test run. You approve every line of it on a card. After that Workspace runs it on the schedule, with no agent involved, and posts the results in Reports. |
| "Publish a report when the release is out." | A report with one headline appears in Reports. It can carry a short note, a small table or a trend line. |
| "Show me today's sign-ups on your agent card." | The agent publishes the number, and how it changed, as a live view on its own card. A small icon with a count appears on the card. Click it to read the number. The agent keeps it up to date. |
| "Build me a table of the open bugs that I can open again later." | The agent builds the table as a pane and saves it by name in your Tools shelf. It can fill it in as it works. |
| "Open the new mock-up in Preview." | The agent adds the file to its Preview panel. Open the panel to see it. |
| "Put the two Marigold agents side by side, and file them under Docs." | The two tabs become one tab with two panes, and the agents keep running. The tab moves to the Docs group in the sidebar. |
| "Take me to the agent working on invoices." | Workspace selects that agent's project and tab. The agent can also move the map to show you a card, a group or a project. |
| "Send a notification to my phone when the build is done." | The agent posts a short message to an ntfy topic, and you get it on any device subscribed to that topic. Anyone who knows the topic's name can read it, so agents are told to send nothing private that way. |

<details>
<summary><b>139 Workspace tools, by family</b></summary>

The list below covers 139 tools: 122 in 24 families, and 17 with no family. Each name starts with `workspace.`, for example `workspace.agents.list`.

- **No family (17):** `getCurrentProject`, `listProjects`, `findProject`, `createProject`, `scanForProjects`, `openClaudePane` (Claude or Codex), `openShellPane`, `openSshPane`, `providers`, `agentApprovals`, `getPlan`, `setPlan`, `getTimeline`, `getGitStatus`, `memory`, `guide`, `toast`
- **projects (4):** `setColor`, `detectIcon`, `setIcon`, `update`
- **agents (15):** `list`, `find`, `lastMessage`, `queueInput`, `inbox`, `interactions`, `notify`, `role`, `promoteLead`, `switchAccount`, `interrupted`, `prune`, `archive`, `unarchive`, `keepAlive`
- **claude (4):** `listActiveProcesses`, `killProcess`, `attach`, `attachMany`
- **accounts (4):** `list`, `capacity`, `autoSwitch.get`, `autoSwitch.set`
- **usage (1):** `report`
- **context (2):** `status`, `defer`
- **lanes (17):** `create`, `start`, `deliver`, `assignReviewer`, `review`, `stage`, `merge`, `ship`, `drop`, `repoint`, `reopen`, `resolve`, `hold`, `status`, `next`, `watch`, `list`
- **questions (3):** `list`, `answer`, `toHuman`
- **approvals (3):** `list`, `decide`, `proxy`
- **tasks (1):** `escalate`
- **attention (3):** `route`, `list`, `why`
- **judge (7):** `request`, `get`, `await`, `ack`, `withdraw`, `open`, `list`
- **secrets (8):** `request`, `list`, `exec`, `execStatus`, `writeEnv`, `rotate`, `revoke`, `share`
- **reports (2):** `publish`, `list`
- **monitors (5):** `validate`, `submit`, `list`, `runNow`, `ack`
- **surfaces (4):** `publish`, `update`, `list`, `open`
- **viewers (2):** `list`, `register`
- **widgets (5):** `create`, `update`, `remove`, `list`, `runSource`
- **layout (20):** `listTabs`, `activateTab`, `renameTab`, `renamePane`, `closeTab`, `closePane`, `splitPane`, `moveTabIntoPane`, `setPaneSize`, `setTabGroup`, `frame`, `openOverlay`, `openPreview`, `openIssues`, `createViewPane`, `updateViewState`, `listViewKinds`, `renderComponent`, `listComponents`, `openComponent`
- **issues (1):** `list`
- **heavy (5):** `acquire`, `wait`, `bind`, `release`, `status`
- **health (3):** `list`, `clearStaleLimit`, `act`
- **resources (2):** `byProject`, `registerScratch`
- **workerTrees (1):** `reclaim`

The definitions are in [`mcp-server/server.ts`](../mcp-server/server.ts).
</details>
