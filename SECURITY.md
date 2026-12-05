# Security

## Reporting a vulnerability

Please report security issues privately, never in a public issue:

- use GitHub's **Report a vulnerability** button on the repository's Security tab (a private advisory), or
- email biro@hormesislabs.com.

Include what you found, how to reproduce it, and the version (Settings → About, or the release tag). We acknowledge within 3 working days and tell you what we plan to do. Please give us reasonable time to ship a fix before you disclose it publicly; we credit reporters in the release notes unless you ask us not to. There is no paid bug bounty.

## Scope

Hormesis Workspace runs agents with your permissions on your machine, so these areas matter most:

- the local HTTP API on `127.0.0.1` that hooks and the MCP server use: every request needs a per-install key, except the health check, the feature list and the list of view kinds;
- the `hw-file://` preview protocol: it opens a file your user can read, of a type it shows, and refuses programs; anything that gets past those checks, and any other path handling that could read outside what you opened;
- the hooks and config entries the app writes into `~/.claude/`, `~/.claude.json` and `~/.codex/`;
- approval routing: anything that lets an agent approve an action that should reach a human. Workspace's Codex hook, once you trust it in Codex, approves Workspace MCP calls and a plain `ps` or `pgrep` in Workspace panes by design; anything beyond that is in scope;
- input and local records: anything that keeps or sends what you type or paste, or keeps terminal output, beyond what the security model describes;
- the secrets store (`workspace.secrets.*`): anything that exposes a stored value to an agent or a log.

Where the boundaries are today, and the gaps we already know about, is in [docs/security-model.md](docs/security-model.md).

Vulnerabilities in Claude Code, Codex or other third-party tools belong with their maintainers.

## Supported versions

Only the latest release receives security fixes.
