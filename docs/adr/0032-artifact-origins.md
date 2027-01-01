# Artifact origins and retained access

## Context

Opening a tracked file after the output folder changes needs evidence of its original
location. A local database row or a remote event can name an arbitrary path. A mirror
can also supply a blob id that happens to exist locally.

## Decision

Bind a local registration to its agent, id, canonical root and root identity, path and
digest under a Core-held key. Recheck identity and policy at use time. Keep host, session
and remote blob handles separate from file authority. Extend both STRICT tables in place.
Keep the coalescing deadline and bounded index text beside their artifact.

## Consequences

Earlier records need a fresh authorized observation to obtain a binding. Changing a
folder or swapping a symlink cannot transfer access to its replacement. A local version
can acquire a verified blob without rewriting the remote locator.

## Alternatives considered

Trusting a stored path alone would make the database an authority for local reads.
Discarding all registrations on folder changes would break access to unchanged outputs.
