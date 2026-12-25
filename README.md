# Joan’s Dashboard

A macOS plugin for managing tasks and Codex conversations on one board. A task holds the description, comments and results. Each linked chat gives you a place to investigate, write code or review a pull request.

For example, you can investigate a bug in your local checkout, start a fix in a separate worktree on a devbox, then see both chats’ activity on the same card. Request a report when you want a durable summary. Open either report to return to the conversation on its original host.

## Install

You need the Codex desktop app on macOS and the `codex` CLI. The plugin uses the app’s bundled Node runtime or Node 24 on your `PATH`. Creating a linked chat also requires Python 3 on the selected host.

```sh
codex plugin marketplace add jsalvasoler/adam-codex-board --ref main
codex plugin add joans-taskboard@joan-taskboard-lab
```

Open a fresh Codex chat and ask **“Open Joan’s dashboard.”** The badge beside the dashboard title shows the running version.

## One-time setup for personal workflows

The bundled [manage-taskboard skill](plugins/joans-taskboard/native-skills/manage-taskboard/SKILL.md) covers board tools, dispatch and the report format. Keep personal rules in a private skill so plugin updates leave them intact.

1. Keep `my-workflow/SKILL.md` in a private repo. Put `name: my-workflow` and a `description` in YAML front matter, then write the instructions below it. Install or symlink the folder to `~/.codex/skills/my-workflow` on your Mac (or under `$CODEX_HOME/skills`).
2. Create `~/Library/Application Support/JoansTaskboard/` if needed. Merge the fields you want into `settings.json` there. Replace the sample values and omit unused keys. Optional `dashboardTitle` and `greetingName` customize the header. Skill names omit the leading dollar sign.

```json
{
  "additionalSkill": "my-workflow",
  "reviewSkill": "my-pr-review",
  "localCheckout": "/Users/alex/repos/project",
  "devbox": {
    "hostname": "devbox.example.com",
    "checkout": "/home/alex/work/project"
  }
}
```

**Verify** by opening a new chat from a card and asking the agent to summarize one private rule. Reopen managed chats **through the board** after edits to refresh the instructions. No rebuild is needed.

| Setting | Where it runs |
| --- | --- |
| `additionalSkill` | The Mac appends the Markdown body to the managed chat’s instructions and sends them to the selected host. Only include text you trust that host to store. Install any scripts or supporting files separately. |
| `reviewSkill` | Review PR names this skill in its first prompt. Install it on every host you use for reviews. |
| `localCheckout` and `devbox` | Use exact project paths and the SSH hostname configured in Codex. These enable **Investigate locally** and **New devbox worktree**. |

To start a linked thread by prompt, ask the agent to use `task_workspaces` and `dispatch_task`. Omit the prompt to open an idle thread. Creating a worktree directly with Git skips the dashboard’s workspace settings and task link.

## Remote work while disconnected

Connect the SSH host in Codex Desktop first. The dashboard uses the persistent Codex daemon on that host for remote chats, including Review PR and prompted dispatch. Once the daemon accepts a turn, you can disconnect your laptop. Keep the remote machine and daemon running. Approvals, questions and tools that depend on the laptop can still pause work.

Reopen the dashboard after reconnecting to collect missed reports. The board follows each managed chat back to its last synced turn on active tasks. If the daemon is unavailable, reconnect the host in Codex Desktop and retry. The dashboard never falls back to a temporary SSH session. Local chats still depend on your Mac.

## Start with one task

1. **Create a card.** Describe the goal and add relevant links, constraints or examples. You can also ask Codex to create it.
2. **Choose New thread.** Pick the host, project and working directory. Confirm to open a linked chat with the task context ready. The agent waits for your first prompt.
3. **Give the agent a specific job.** For example, ask it to trace a bug and identify the first commit that introduced it. You can steer the investigation in the chat.
4. **Watch the card.** Open the task or select its activity indicator to see **Threads**. Choose a thread by name to open it. Viewing the list keeps replies unread. Use the row’s **…** button to mark a result read or change reporting. Spawned subagents stay hidden.

You can also manage the board by prompt. Try these in Codex.

> Create a task called “Investigate slow imports” and add the error from this conversation to its description.

> Start a linked investigation for that task in the existing local checkout. Find where the import spends most of its time.

> Move the task to Done and add a comment linking the fix.

## Attention

Open **Attention** to see tasks across the board, including those outside the current search or filters. The badge counts each task once. Questions and approvals appear first, followed by unread results and new review requests. Other sections show independent work, tasks waiting on someone else in **Review**, and unavailable activity. An active signal older than two minutes becomes unknown until the next successful check.

Select a task title to see the full discussion or a thread name to open that conversation. Viewing Attention leaves results unread. **Mark read** applies to the specific result or review request beside it. A question remains visible while the agent still needs input. These actions leave task status unchanged.

## Gather context by prompt

> Gather context for this card from the linked discussion. Preview the decision, rationale and open questions.

> Create a task from these notes, or refresh its brief if the source is already linked. Keep my wording.

The bundled skill uses the supplied material and approved links to draft a **Task brief** in the description. A preview stays in chat. A direct request to create or update saves the brief without another confirmation. It separates proposals from decisions, cites dated evidence and flags unknowns. Gathering leaves the discussion intact and starts no work. Task reports remain opt-in.

**New thread** includes the task background inline and waits for your first prompt. The selected host receives the description, comments with authors and timestamps, selected comment, report preference and skill instructions. Snapshots over 16 KiB use the full `task.json` on that host instead of embedding the discussion in the chat. Earlier chat transcripts and linked pages are excluded.

After a card edit, reopen the chat through the board when the agent is idle. Each chat keeps its own selected comment. If another client holds the chat open, the board updates the file and retries inline delivery on the next writable reopen. Opening a chat directly from the Codex sidebar skips this refresh.

## Pull requests on a task

**Pull requests** appears below **Threads**. It combines explicit GitHub attachments from linked Codex conversations, imported review requests and URLs you add with **＋ Attach**. A URL mentioned in chat or a matching branch is insufficient. The same PR can appear on multiple tasks. Within a task, matching repository names and PR numbers share one row.

Select a PR to open it on GitHub. **×** removes a manual link from this task only. A PR still attached to a thread or associated with a review stays visible. To remove a thread attachment, remove it in Codex and refresh the task. Linking leaves chat history, task status and GitHub unchanged.

The dashboard checks attachments alongside thread activity and when opening the task. Choose **Refresh pull requests** to check again. Automatic discovery needs a host that supports Codex thread attachments. Manual links work independently. Review cards use the latest review sync. Other titles and states use read-only GitHub CLI requests on the Mac. Unavailable hosts and failed GitHub requests preserve cached data. Linked URLs and available titles and states are included in the next task snapshot sent to the selected workspace.

## Sync GitHub review requests

1. Sign in to GitHub.com with the GitHub CLI on your Mac. Confirm the account with `gh auth status`.
2. Open **PR reviews**. Enter comma-separated `owner/repository` names or leave the field empty to include all accessible repositories. Choose **Preview**. Only direct review requests qualify.
3. Check proposed cards and matches. You can dismiss a PR, choose an existing card or defer an ambiguous match. **Apply sync** saves the scope and imports the requests. New drafts go to Backlog and ready requests go to Todo.
4. Use **Sync now** or enable background sync at your preferred interval. **Pause** removes the macOS launch agent. Pause before uninstalling the plugin.

The board tracks each PR by repository identity and number. A new review request marks the original card unread. Use **Mark read** in **PR reviews** to acknowledge it. Review submissions and removed requests have separate labels. Enable automatic completion if you want merged or closed PRs moved to Done. Existing linked cards and manual status changes keep their columns.

An inaccessible pull request keeps its last known state. Check the warning and retry after restoring access.

Sync uses read-only GitHub queries and local board writes. It never dispatches an agent, submits a review or uses model tokens. The local worker runs while you are logged in, including when the window is closed. It checks for overdue syncs after wake. Polling can miss requests withdrawn between checks. If authentication fails, check **PR reviews** for the last successful sync and retry. The board keeps associations, scoped PR metadata and dismissals in `github-reviews.sqlite` in its local data directory. Credentials stay with the CLI.

## Choose where work runs

| Action | Default workspace | What happens when you confirm |
| --- | --- | --- |
| **New thread** | New Git worktree at the checkout’s current commit | Opens the chat and waits for your prompt |
| **Review PR** | Existing project folder | Starts the review using the configured skill when available |
| **Threads** | Original host and working directory | Reopens the selected conversation |

You can change the workspace before starting a thread or review. The picker remembers the last host and project for each task. A new task starts with your most recent selection across the board.

A new worktree starts from committed files. Choose **Existing project folder** if the agent needs to see uncommitted changes. For **Review PR**, attach the PR to the task and make sure the selected host can access the repository.

Set `devbox.worktreeCheckout` to an alternate checkout of the same repository to create worktrees there at the selected project’s current commit. You can optionally set `devbox.checkoutCheck` to a trusted command and its arguments as a JSON array, and `devbox.checkoutReadyText` to the text its output must contain. This command runs on your SSH host in the alternate checkout. Keep machine-specific values in local settings.

## Editing and attachments

A conflicting title or description stays in the editor for you to resolve. You can paste images or attach up to 10 files totaling 8 MiB per save. The panel saves the text and files together. If a save fails, retry from the same draft.

## Activity and reports

**Agent working** counts running chats. A blue dot means a new result is ready. Open that chat or select **Mark as read**. **Needs input** stays visible for an outstanding question or approval when Codex exposes it. A disconnected host shows **Status unknown**. These signals are independent of the task column.

Reports show the author and originating thread, for example **Codex · Check the migration**. Select the named conversation to reopen that thread. If its title is unavailable, the short thread ID and host identify it.

Replies stay in the chat by default. To publish one linked comment, choose **Report back when finished** on a new or managed chat, dispatch with `reportBack: true`, or ask **“Post these findings to the task”**. For a longer assignment, end your prompt with **“and report back to the task when finished”**. Uncheck the option to cancel.

The board requires both a request and a final **Task update** summary. It publishes only the summary, then returns to chat only. Steering and questions leave the request pending. A newer manual status change takes priority. A report never closes a task. When upgrading to 0.18.0, re-enable any pending reports. Older requests lack the turn boundary needed to exclude earlier replies.

In **Threads**, choose **… → Manage chat** to attach context to a linked-only fork. Existing history is skipped. Opening a task checks recent forks. Use **Refresh threads** for a complete search including older and idle forks. When upgrading, reopen existing managed chats through the board to refresh their instructions. The first sync treats existing history as read.

If setup fails after a thread is saved, retry with the same settings or reopen it through **Threads**. For tool calls, reuse the same `requestId` when retrying an assignment. If the first prompt may have been accepted, check the thread before sending it again. The dashboard will never automatically resend an uncertain prompt.

## Task status

| Status | When to use it |
| --- | --- |
| **In Progress** | Work is underway or the agent needs your input |
| **Review** | Someone else needs to respond |
| **Blocked** | An obstacle such as missing access prevents progress |
| **Done** | You explicitly mark the task complete or ask the agent to do so |

A completed PR review can stay **In Progress** while you read the findings. Move it to **Review** once you’re waiting for the author or another reviewer.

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
npm run check
```

The [marketplace](.agents/plugins/marketplace.json) installs the built files in [plugins/joans-taskboard/package](plugins/joans-taskboard/package). When releasing a change, bump the plugin and manifest versions, rebuild, and commit the generated package alongside the source.

See the [maintenance guide](docs/maintenance.md) for the runtime layout, isolated checks and release procedure.

## Repository provenance

[Joan’s Dashboard](https://github.com/jsalvasoler/adam-codex-board) is a fork of [Adam Dashboard by adamleex](https://github.com/adamleex/adam-codex-board). The original project provided the taskboard, task and comment storage, and Codex integration. This fork packages the board as a native desktop plugin and adds per-task chat links, local and SSH workspace selection, and agent reports on task cards.

The [original English README at the fork point](https://github.com/adamleex/adam-codex-board/blob/82ff51940629994e55a503e0435a72b9f8bcb730/README.md) covers the original launcher, CLI and sharing workflows. Its [acknowledgements](https://github.com/adamleex/adam-codex-board/blob/82ff51940629994e55a503e0435a72b9f8bcb730/README.md#acknowledgements) credit [Lingshan21](https://github.com/Lingshan21) for contributions to project completion and priority ordering.

This repository retains the [Apache License 2.0](LICENSE).
