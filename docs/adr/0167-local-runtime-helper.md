# 0167. Resolve the local permission helper from the application

Accepted · [Runtime bridge](../spec/logic/L05-agent-runtimes.md#56-external-runtime-adapters)
· [Helper packaging](../spec/logic/L29-packaging-release.md#52-native-modules-helpers-and-asar)

## Context

The CLI needs a command it can start for PreToolUse and stdio MCP. Its
working directory belongs to the project. Neither its search path nor a
project file can supply a trusted interpreter. The desktop disables
Electron's RunAsNode fuse. File-based authentication still needs the
helper when the CLI supports HTTP hooks.

## Decision

Build the command as a separate Core entry. The headless Core selects its
own Node executable. Electron development and test builds capture the Node
executable used to build the application. Both use the compiled entry beside
the Core, including when the resolver runs from a shared chunk. The policy
module owns the signed protocol and the host owns process lifetime and
standard streams.

A production desktop build carries no development interpreter path. Resolve
the native executable in the installed application's resources and compare
its byte count and SHA-256 with the matching target's build manifest pin.
Use the same bytes as the host helper for that platform and architecture.
Release packaging owns those resources and their signature chain.

## Consequences

Resolution can return unavailable. Check again at launch, before advertising
a file-based bridge. Append the mode and endpoint arguments after the trusted
prefix. Keep the credential in the private process file. If the process
cannot start or deliver a reply, the caller must block the action and avoid
replay. A local protocol test cannot establish release signing or remote
supervision.

## Alternatives considered

Finding Node on PATH delegates execution to whichever directory wins that
search. Enabling RunAsNode would widen the installed application's execution
surface. A second JavaScript transport would duplicate the challenge, message
authentication and response validation already exercised by the Core.
