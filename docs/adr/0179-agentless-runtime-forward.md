# 0179. Admit agentless runtime calls on the reserved forward

Accepted · [Runtime mediation](../spec/logic/L05-agent-runtimes.md#5142-agentless-drive)
· [Agentless hosts](../spec/logic/L24b-remote-hosts-ssh.md#531-agent-clis-on-hosts-r59-replaces-r34)

## Context

A process on an agentless host reaches the desktop through a remote forward.
The operating system can reassign a port. A host can refuse forwarding even
when the exec channel and the CLI's own approval mechanism are healthy.

## Decision

Reserve the process socket first. Request an allocated loopback port only
on explicit refusal. Bind incoming streams to the authenticated channel,
process, live reservation and confirmed destination before handing them to
the same HTTP parser and challenge protocol as the local helper. Inject each
stream directly into that parser. Keep the key in the private process file
prepared through the host's stdin script.

Recheck ownership when asynchronous work completes. Revoke the reservation
and the active streams together on exit, cancellation or loss of the link.
Keep the mediation level verified for the installation. The existing policy
resolver decides the mode when mediation changes.

## Consequences

No desktop port is needed. Losing authority stops pending calls. Refusal of
both forwards removes the tool bridge while channel approvals remain usable.
The controlled host tests exercise selection and protocol behavior. The SSH
transport, host file provisioning and supervisor integration still require
validation on actual hosts at M10.

## Alternatives considered

A desktop proxy listener would introduce an unnecessary second admission
point. Accepting a port number alone would lose channel identity on reuse.
A distinct protocol on the socket would duplicate the authentication and
response checks already required for the TCP fallback.
