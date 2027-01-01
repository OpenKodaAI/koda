# 0098. Scope managed MCP storage to the data directory

## Context

The desktop, a headless instance and an isolated test can run under one OS user.
Their data directory locks do not serialize writes to a shared installation.

## Decision

Use the SHA-256 of the canonical data directory path as the child directory
under the platform MCP base. Derive it again when recovering an interrupted
wipe. Check for redirects before traversal or removal. Logs stay in the data
directory. Use an isolated base for tests with a supplied temporary directory.

## Consequences

A wipe leaves sibling profiles alone. Moving a data directory requires a
fresh installation. Neither a database row nor a replacement marker can
choose a path to remove.

## Alternatives considered

Sharing one root risks deleting another profile. An instance id from SQLite
can be unavailable when a wipe resumes before the database opens.
