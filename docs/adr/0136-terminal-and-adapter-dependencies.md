# 0136. Separate the terminal host and runtime adapters from user CLIs

Accepted · [L05 §5](../spec/logic/L05-agent-runtimes.md) · [L20 §5](../spec/logic/L20-code.md) · [L29](../spec/logic/L29-packaging-release.md)

## Context

Koda needs an interactive terminal outside the Core thread, bounded replay
and a renderer that can reattach. A subprocess with pipes cannot provide
terminal line discipline, resizing or a screen snapshot. The shipped macOS
helper lost execute permission both at installation and in an unsigned
[packaging trial](../research/runtimes/pty.md).

The new [Copilot SDK](../research/runtimes/verification.md#github-copilot)
can resolve optional platform runtimes. An implicit runtime could differ
from the executable reviewed by the user and the account probe.

## Decision

Use node-pty 1.1.0 with a dedicated host. Share xterm 6.0.0 semantics between
the host (headless with addon-serialize 0.14.0) and renderer (addon-fit 0.11.0).
Keep prebuilds and release binaries outside the ASAR. On Darwin ensure mode
0755 on the matching helper in the install and the staged app before signing.
Replace the helper from a private file in the same directory when permission
is missing. Fail packaging if the required addon or helper is absent.

Use the ACP 2.15.0 client SDK and Microsoft Copilot SDK 2.0.15. Exclude all
eight optional Copilot runtime distributions through version-specific pnpm
overrides. Start only an explicitly selected and checked user CLI. Use
Koffi's published platform packages without running its build script.
Promote the existing MCP server 2.5.0 to a production dependency for the
tool bridge. Use ignore 7.0.17 for gitignore matching in worktree includes.
Enforce file and symlink boundaries independently of the matcher.

## Consequences

An SDK update requires another check of the executable selection, dependency
graph and shipped archive. Test native loading for each target. A development
install and an unsigned fixture cannot establish release signing, entitlement
or Windows ConPTY behavior. The project still needs an actual application
test through the supervisor. No runtime flag changes here.

## Alternatives considered

Changing permissions in place could also change another checkout through
pnpm's hard links. Fixing only the archive left development broken. Reusing
the agent command runner for the terminal would mix user input with model
execution. Bundling the CLI would create a second installation and update
path. Handwritten ignore patterns would diverge on escapes and negation.
