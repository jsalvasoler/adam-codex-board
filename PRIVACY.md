# Dashboard data and access

The plugin runs a local server bound to the loopback interface. Its MCP tools and embedded panel read and write the board using that server. See [storage and setup](README.md#where-data-lives) for the database and settings locations. Back up the entire data directory, including attachments and chat links, before moving it.

Opening a managed chat copies a skill and a snapshot of the task to the chosen host. The snapshot includes descriptions and comments. Configured extra instructions travel with it. An agent may process these details through Codex. Only select a destination authorized to handle that information. Existing chat history and files may remain on that host after the plugin is removed.

GitHub sync uses the signed-in GitHub CLI to read pull request details. It keeps matching metadata, review status and dismissals locally. Background checks require explicit setup. Pause them in **PR reviews** before uninstalling. A request to review or dispatch starts a separate Codex turn. The sync job itself never submits a review.

A requested task report copies the summary into a board comment. Connected services, shared boards and externally linked resources have their own permissions. Check the audience before including sensitive content. Keep personal instructions, credentials and workspace settings outside this repository.
