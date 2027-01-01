# 0065. Separate public drift detection from account validation

## Context

Provider documentation, public discovery, signed-in smoke tests and release approval
answer different questions. The release process must detect changes without using a
developer account, following an untrusted URL or silently deleting a catalogue entry.

## Decision

Replay the dated observations by default. A live check uses fixed HTTPS GET targets
from a digest-bound snapshot, pins a global address after checking every DNS answer
and disables redirects. Review the entire target list before changing the digest.
Compare public capabilities without retaining payloads. An unchanged guide is only
evidence that the guide responds. A public path can pass a narrower metadata check
when its reviewed resource and issuer still agree on registration, or a documented
token route still advertises header support. Preserve array order and report the
original index. Disclose the evidence level in the report.

The optional release candidate is a new file composed from the bundled entries.
It carries only public verification status and a zero-based preferred index from
the check. No provider payload can supply a URL or a method. Runtime selection
still requires local availability. Exclude offline replay from candidate creation.
A failed check still produces its issue draft and nonzero status.

## Consequences

A changed or inaccessible endpoint produces a nonzero result and proposed issue.
The operator reviews the selection before updating the release. A successful replay
does not validate a real grant, publish an issue or install a recurring schedule.
The login service must separately persist a detected registration failure and show
the add-server action. New account methods need signed-in smoke.

## Alternatives considered

Using the live issuer document as an outbound allowlist would allow metadata to
redirect the job. Selecting any fallback on a successful documentation response
would conflate a reachable document with working authentication.
