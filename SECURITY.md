# Security

Only the latest community branch is maintained. Please report sensitive issues through GitHub private vulnerability reporting if available. Otherwise ask a maintainer for a private reporting channel without posting details publicly. Provide the affected revision, supported browser or Node version, and a minimal reproduction with disposable data. Never send credentials or production databases.

This application handles local project files, optional user accounts and server storage. Treat imported projects, plug-ins, generated scripts, agent pairings and third-party model endpoints as trust decisions. Pair only with a trusted tool and end the session when finished. An operator-installed compute adapter has the same access as the server process.

The default development service is for loopback use. For a shared deployment follow the [self-hosting guide](docs/self-host.md). Keep the content security policy enabled, use a fresh data directory, maintain tested backups and restrict access to runtime configuration.
