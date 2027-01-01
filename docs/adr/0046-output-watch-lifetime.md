# ADR 0046 — Watch outputs after provisioning and permission verification

## Context

An agent creation event can arrive before the signing step and directory creation. At restart
the vault can still be locked when the artifact catalog starts. A disconnected drive also
prevents resolution of an otherwise authorized directory.

## Decision

The agent owner notifies the artifact owner after provisioning a new output and after a
committed change to its location or archive state. The notification carries only the agent
identifier. The artifact owner reads the effective output at use, retires obsolete watches
and serializes scans with catalog mutations.

The row MAC owner exposes completion of the verification already scheduled at unlock.
Composition observes that completion only for the current unlock while the Core is running.
The catalog can use the configured path to identify missing rows after a verified absence.
Opening files and installing a watch still require an available, checked root.

## Consequences

An agent can gain a watch before its gallery opens. Changes during downtime are recovered
by a scan. Initialization and recovery respect safe mode. Failed permission checks leave
catalog history intact.

## Alternatives considered

Subscribing only to creation events would race the signing step. Reading raw agent rows during
startup would bypass permission verification. Running another verification on every gallery
open would duplicate work and still leave unopened galleries stale.
