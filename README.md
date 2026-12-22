# Joan’s Dashboard

A macOS plugin for managing tasks and Codex conversations on one board. A task holds the description, comments and results. Each linked chat gives you a place to investigate, write code or review a pull request.

For example, you can investigate a bug in your local checkout, start a fix in a separate worktree on a devbox, then read both reports on the same card. Open either report to return to the conversation on its original host.

## Install

You need the Codex desktop app on macOS and the `codex` CLI. The plugin uses the app’s bundled Node runtime or Node 24 on your `PATH`. Creating a linked chat also requires Python 3 on the selected host.

```sh
codex plugin marketplace add jsalvasoler/adam-codex-board --ref main
codex plugin add joans-taskboard@joan-taskboard-lab
```

Open a fresh Codex chat and ask **“Open Joan’s dashboard.”** The badge beside the dashboard title shows the running version.

## Remote work while disconnected

Connect the SSH host in Codex Desktop first. The dashboard uses the persistent Codex daemon on that host for remote chats, including Review PR and prompted dispatch. Once the daemon accepts a turn, you can disconnect your laptop. Keep the remote machine and daemon running. Approvals, questions and tools that depend on the laptop can still pause work.

Reopen the dashboard after reconnecting to collect missed task reports. If the daemon is unavailable, reconnect the host in Codex Desktop and retry. The dashboard never falls back to a temporary SSH session. Local chats still depend on your Mac.

## Start with one task

1. **Create a card.** Describe the goal and add relevant links, constraints or examples. You can also ask Codex to create it.
2. **Choose New thread.** Pick the host, project and working directory. Confirm to open a linked chat with the task context ready. The agent waits for your first prompt.
3. **Give the agent a specific job.** For example, ask it to trace a bug and identify the first commit that introduced it. You can steer the investigation in the chat.
4. **Read the result on the card.** The dashboard turns a marked summary from the agent’s final reply into a linked comment. Use **Linked chats** to reopen a conversation or its forks. The list hides spawned subagents.

You can also manage the board by prompt. Try these in Codex.

> Create a task called “Investigate slow imports” and add the error from this conversation to its description.

> Start a linked investigation for that task in the existing local checkout. Find where the import spends most of its time.

> Move the task to Done and add a comment linking the fix.

## Choose where work runs

| Action | Default workspace | What happens when you confirm |
| --- | --- | --- |
| **New thread** | New Git worktree at the checkout’s current commit | Opens the chat and waits for your prompt |
| **Review PR** | Existing project folder | Starts the review using the configured skill when available |
| **Linked chats** | Original host and working directory | Reopens the selected conversation |

You can change the workspace before starting a thread or review. The picker remembers the last host and project for each task. A new task starts with your most recent selection across the board.

A new worktree starts from committed files. Choose **Existing project folder** if the agent needs to see uncommitted changes. For **Review PR**, put the PR URL in the task and make sure the selected host can access the repository. To use a particular review skill, set `reviewSkill` in your local settings to its name without the leading dollar sign. Install that skill on the selected host.

## Reports and task status

The bundled [manage-taskboard skill](plugins/joans-taskboard/native-skills/manage-taskboard/SKILL.md) asks agents to report meaningful findings, changes and blockers. Routine back-and-forth stays in the chat. The dashboard looks for a **Task update** heading in the final reply and posts the summary below it. A reply without that heading produces no report.

| Status | When to use it |
| --- | --- |
| **In Progress** | Work is underway or the agent needs your input |
| **Review** | Someone else needs to respond |
| **Blocked** | An obstacle such as missing access prevents progress |
| **Done** | You explicitly mark the task complete or ask the agent to do so |

A completed PR review can stay **In Progress** while you read the findings. Move it to **Review** once you’re waiting for the author or another reviewer.

## Optional workspace presets

To work remotely, first configure an SSH host and project in Codex. The Mac must be able to reach the host over SSH without an interactive login, and the host needs the Codex CLI.

Edit `~/Library/Application Support/JoansTaskboard/settings.json` on your Mac. Replace the example paths and hostname with your own. You can omit the entire `devbox` entry for local work.

```json
{
  "dashboardTitle": "My dashboard",
  "greetingName": "Alex",
  "localCheckout": "/Users/alex/repos/project",
  "devbox": {
    "hostname": "devbox.example.com",
    "checkout": "/home/alex/work/project"
  }
}
```

**Investigate locally** selects the existing local checkout. **New devbox worktree** selects the configured remote project and a fresh worktree. Both presets leave the picker open for changes.

Set `additionalSkill` to the name of a skill installed in `~/.codex/skills/` on your Mac to personalize managed chats. When you create or reopen a chat through the board, the plugin appends the Markdown body of that skill’s `SKILL.md` to the task instructions on the selected host, including SSH hosts. Use only instructions you want to share with those hosts. Supporting files stay on the Mac.

Set `devbox.worktreeCheckout` to an alternate checkout of the same repository to create worktrees there at the selected project’s current commit. You can optionally set `devbox.checkoutCheck` to a trusted command and its arguments as a JSON array, and `devbox.checkoutReadyText` to the text its output must contain. This command runs on your SSH host in the alternate checkout. Keep machine-specific values in local settings.

## Where data lives

The default board database and chat links live under `~/Library/Application Support/JoansTaskboard/` on the Mac. The plugin reuses `~/repos/adam-codex-board/.data/taskboard.sqlite` if it exists. An explicit `TASKBOARD_DATABASE` path takes precedence.

When you open a managed chat, the plugin copies its task description, comments and skill instructions to `~/.codex/joan-task-context/<thread-id>/` on the selected host. Choose a host where you’re comfortable storing that context.

## Update the plugin

For an installation tracking `main`, refresh the marketplace and reinstall the current package with these commands.

```sh
codex plugin marketplace upgrade joan-taskboard-lab
codex plugin add joans-taskboard@joan-taskboard-lab
```

If the dashboard still shows the previous version, restart the desktop app and check the badge again. If you installed from a release tag, the marketplace stays on that tag until you change its Git ref.

## Build from source

From the repository root, use Node 24 and npm.

```sh
npm ci
npm ci --prefix plugins/joans-taskboard
npm run typecheck
npm run build --prefix plugins/joans-taskboard
```

The [marketplace](.agents/plugins/marketplace.json) installs the built files in [plugins/joans-taskboard/package](plugins/joans-taskboard/package). When releasing a change, bump the plugin and manifest versions, rebuild, and commit the generated package alongside the source.

## Repository provenance

[Joan’s Dashboard](https://github.com/jsalvasoler/adam-codex-board) is a fork of [Adam Dashboard by adamleex](https://github.com/adamleex/adam-codex-board). The original project provided the taskboard, task and comment storage, and Codex integration. This fork packages the board as a native desktop plugin and adds per-task chat links, local and SSH workspace selection, and agent reports on task cards.

The [original English README at the fork point](https://github.com/adamleex/adam-codex-board/blob/82ff51940629994e55a503e0435a72b9f8bcb730/README.md) covers the original launcher, CLI and sharing workflows. Its [acknowledgements](https://github.com/adamleex/adam-codex-board/blob/82ff51940629994e55a503e0435a72b9f8bcb730/README.md#acknowledgements) credit [Lingshan21](https://github.com/Lingshan21) for contributions to project completion and priority ordering. The original [Simplified Chinese guide](README.zh-CN.md) is also available.

This repository retains the [Apache License 2.0](LICENSE).
