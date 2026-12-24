# Plugin maintenance

## Runtime

The [marketplace](../.agents/plugins/marketplace.json) installs the checked-in package. Its `launch` script starts the bundled MCP server. The panel loads the bundled handshake JavaScript and CSS, which include the React application and assets. The panel calls board tools over MCP. No separate web distribution is needed.

| Area | Source |
| --- | --- |
| Panel and task views | `web/src/` and `plugins/joans-taskboard/ui.js` |
| Tools and local service | `plugins/joans-taskboard/server.mjs`, `task-tools.mjs` and `server/app.mjs` |
| Cards, comments and migrations | `server/database.mjs` and `shared/` |
| Local and SSH chats | `routing.mjs`, `chat-launch.mjs`, `activity.mjs` and `task-context.mjs` in the plugin |
| Task PR links | `pull-requests.mjs` stores thread snapshots, manual links and metadata in `chats.sqlite`. `TaskPullRequests.tsx` displays them alongside review associations. |
| Review requests | `github-reviews.mjs`, `review-sync.mjs`, `review-schedule.mjs` and `review-worker.mjs` in the plugin |
| Generic agent instructions | `plugins/joans-taskboard/native-skills/manage-taskboard/SKILL.md` |

The shared server still contains routes for stored conversations, project sharing, Jira and cloud connections. Keep these separate from changes to the native chat path. The packaged CLI remains available for existing clients. Avoid removing tables or rewriting user content during interface cleanup.

## Verification and release

1. Use Node 24. Run `npm ci`, `npm ci --prefix plugins/joans-taskboard` and `npm run check`. The last command checks types, builds the packaged plugin and runs the tests.
2. For manual checks set both `TASKBOARD_STATE_DIR` and `TASKBOARD_DATABASE` to isolated paths. Use a disposable board to test card edits, list and board views, selected comments, idle and dispatched chats, reports, unread state, and the GitHub preview. Verify upgrades on a copy of earlier data. Never exercise scheduled jobs on a live board during testing.
3. For a release, update the version in both npm packages and lockfiles and the plugin manifest. Rebuild, check the version badge and compare the generated package with a clean build. Inspect changed files and the ZIP for private references.
4. Commit the source and generated package together. Tag the shipped commit on main as `taskboard-plugin-vX.Y.Z`. Use `git archive --format=zip -o joans-taskboard-X.Y.Z.zip HEAD:plugins/joans-taskboard/package`. Publish the ZIP as a GitHub Release and verify its digest.
5. Follow the [update instructions](../README.md#update-the-plugin). Compare the installed files to the archive and reopen a dashboard in a fresh chat. Keep remote validation separate when a development host is offline.
