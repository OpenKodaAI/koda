# ADR 0009 — Preserve literal names in file approvals

Accepted on 2026-12-16. Implements R175 and L09 §5.7.1.

## Context

A directory actually named `docs?` can exist on POSIX. Interpolating it directly into
a persisted glob authorizes operations under `docsA` as well. The same applies to a
sensitive read when the name of an ancestor contains a wildcard.

## Decision

Add a distinct `literal_path` matcher for these grants, with explicit file or directory
scope. Normalize drive separators while retaining POSIX backslashes. Use the existing
signed rule store and its access, breadth and priority checks.

## Consequences

Ordinary proposals and existing patterns keep their syntax. The new matcher cannot be
mistaken for a pattern by an older parser. Previews identify what a grant covers. Previously
authored glob rules do not encode the intent of the name and cannot be reinterpreted safely.

## Alternatives considered

Escaping pattern characters would change the meaning of some saved globs. Adding a flag to
the existing matcher would allow older readers to drop the flag and apply the broader glob.
