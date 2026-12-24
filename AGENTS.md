# Working on the dashboard

The shipped product is the macOS Codex plugin under `plugins/joans-taskboard`. Start with the [README](README.md) and [maintenance guide](docs/maintenance.md).

- Trace the installed workflow from a panel action or MCP tool through the server to its stored result. Preserve the existing board, linked chats, host settings and manual status decisions.
- Keep the interface, documentation, tests and agent instructions in English. Accept Unicode user input without translating it.
- Use synthetic tasks and isolated data directories for tests. Keep personal skills, organization-specific commands, credentials and real task or host details out of source, logs submitted to GitHub and release packages.
- Test local work first. Use remote hosts only when available and authorized. Keep SSH support for remote development environments.
- Opening a new chat must stay idle. Explicit review and dispatch can start immediately. Reports require opt-in. Importing requests must never start work or send messages.
- Build from source and commit the regenerated plugin package. Never patch the bundled runtime directly.
- Publish a release only when requested. Verify the target commit, archive and marketplace install before closing release-linked issues.
