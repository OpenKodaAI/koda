# 0142. Bind CLI authority to a machine and a reviewed installation

Accepted · [L05](../spec/logic/L05-agent-runtimes.md) · [L04](../spec/logic/L04-providers-models.md)

## Context

Runtime discovery is rebuildable. A saved executable path can refer to a different program after
a restore. An isolated credential changed to a null directory could silently select a user's
system account. Grok and generic ACP share a protocol but have different terms and launch data.

## Decision

Use the signed grant reader for the current disclosure, selected path, credential binding and ACP
definition. Sign only digests of structured data. Include the concrete installation, connection,
target machine and configuration directory in a login binding. Check that grant again before
starting a process. Rebuild executable identity at detection and check it again at use. Keep
probes in temporary working directories outside the project. A vendor process owns authentication.
A secure form supplies any explicitly reviewed ACP environment references.

## Consequences

A missing grant cannot turn a projection into executable authority. Replacing an executable requires
detection before reuse. The runtime checks identity by filesystem metadata, which cannot provide
an atomic guarantee against concurrent replacement between the last check and operating system
execution. A sandbox and a working permission handler require separate evidence. Hosts supply their
own process and filesystem operations. No local program substitutes for an unavailable host.

## Alternatives considered

Signing just the feature flag would leave an editable ACP command and credential machine. Reading
login files would couple Koda to private vendor formats and expose third-party credentials.
