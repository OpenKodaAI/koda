# ADR 0080 — Bind an MCP App to its producing tool call

## Context

Two servers can advertise the same UI URI or return the same bytes. Neither the
URI nor the blob digest identifies the authority that produced the block. The
desktop and a paired browser must share tool and network policy.

## Decision

Bind the producing step and blob digest to the agent, run, session, server and
reviewed configuration in Core memory. Intersect declared connect origins with
the reviewed list. Require a live grant for every desktop mount and device blob
read. Require the same grant, a recent single-use renderer gesture and current
same-server tool approval for a tainted invocation.

The opaque document receives a per-render routing token. The first bootstrap
message supplies the parent with a separate challenge before the app executes.
Only the bootstrap's native event listeners repeat this private challenge. The
renderer checks the window, opaque origin and time and sends a fresh identifier
for one tool invocation. Core rejects replay and out-of-window timestamps. This
assumes the renderer or paired client itself is trusted. An app script cannot
supply the gesture identifier used by the renderer.

## Consequences

A disconnected server, expired permission or Core restart can leave the text
usable while the interactive part is unavailable. The phone browser cannot
prevent self-navigation by the frame. The setting discloses that limitation.
A paired client with a clock too far from Core may need to repeat the gesture.

## Alternatives considered

Using the resource URI as a capability permits cross-server confusion. Authorizing
reads by blob ownership alone keeps access after revocation. Reading a gesture
field from the app lets a script invoke tools without human input.
