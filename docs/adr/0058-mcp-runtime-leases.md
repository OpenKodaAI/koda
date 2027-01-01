# 0058. Hold a runtime lease for each managed MCP process

## Context

An app release can pin a newer Node or uv while a local MCP server still uses
the previous version. A running Node process may still load its bundled npm
files. Replacing the version directory under it can mix installations.

## Decision

Serialize installation and selection by runtime kind. Verify the exact archive
bytes from the signed pin, validate archive entries and run a supervised version
probe in a private sibling directory. Rename into place only after verification.
Record the major the owner accepted. Require new consent across major versions
and never repeat a known bad digest. Give each managed consumer a lease. Retire
the previous directory when its last lease ends.

## Consequences

Two versions can occupy disk while a server is active. A failed update leaves
the prior installation in place. Local installations and failed digests are
machine state and cannot confer authority on another machine.

## Alternatives considered

Replacing a single directory in place risks a partial update and may fail on
Windows while executable files are open. Installing globally would change the
user's own toolchain and affect unrelated processes.
