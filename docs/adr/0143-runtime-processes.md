# 0143. Bind external sessions to supervised processes

Accepted · [L05](../spec/logic/L05-agent-runtimes.md)

## Context

A CLI can stay idle between turns. Installation, account, bridge or permission
changes during that interval can invalidate the previous launch. Two agents
can share a conversation and still have different execution authority.

## Decision

Use a separate supervised process and protocol connection per active handle.
Pass the session, agent and process identity to callbacks. Publish the
negotiated identity before sending a turn. Compare the current launch revision
against the original and reject stale handles. Keep durable state with the
engine and make process capacity a shared resource across all four adapters.

## Consequences

A lost process needs a new authorization check and a confirmed resume.
Delivery failures never trigger an automatic replay of a sent message.
A process that is still starting or stopping occupies a slot.

## Alternatives considered

A process per message loses steering and incurs repeated startup cost.
Sharing a process across agents risks mixing permission replies, usage
reports and credential state.

## SDK transport

ACP 2.15.0 accepts streams, so the client reads and writes the supervised
pipes directly. Copilot SDK 2.0.15 accepts an external TCP endpoint or
starts its own process. Use the former to retain process group ownership,
keep stderr private and verify the selected executable. The supervisor
provides a fresh connection credential through the child environment.
Only the Core SDK talks to that loopback port. An agentless host requires
an explicit authenticated forward. A missing forward fails the launch.

Use the permission helper as a stdio MCP server for ACP and Copilot.
The private transport is established by the helper. Its arguments contain
only connection coordinates and paths. Claude and Codex can also use the
direct loopback MCP endpoint through their child environment bindings.
