# 0134. Keep Code and runtime discovery separate from execution

## Context

The Code panel needs a list of projects before it can select a workspace.
A registered workspace grants no execution authority. The external runtimes
also have several distinct states. A detected installation can be unsupported,
disabled, awaiting disclosure or signed out. The subscription setup flow needs
that distinction without probing an account on every read.

## Decision

Freeze 0.7.0 with independent Code, runtime and subscription handlers. An
unattached handler produces a typed missing-procedure response and does not
appear in the capability list. The desktop uses the same small metadata
tables as the server and imports Zod contracts only as types.

Use grants for folder selection. Give only the desktop access to a trust
preview. The confirmation names a digest of the reviewed inputs. Revalidate
the actual state at use. Pass the connection identity and cancellation signal
to each implementation. A device may request terminal input, but only the
desktop may approve it. The state used to authorize a terminal close must
identify that terminal.

Separate the concrete installation, CLI credential, protocol, runtime session
and consent. One runtime inventory supplies the onboarding projection. Keep
the disclosure of effective policy in the guardrails response. A session
selector can narrow the answer to one agent in a conversation. The execution
check remains authoritative.

## Consequences

Version 0.6 clients require a matching Core. The versioned inventory grows
before the capabilities do. Test both the uninstalled case and a narrow
composition, then compare each complete transport at the exit gate. Existing
UI view types may assemble separately paged data. Neither list pages nor the
change feed convey a terminal transcript.

## Alternatives considered

Advertising a namespace on the first installed method breaks capability
negotiation. Returning execution policy from each runtime probe makes stale
claims possible after a session switch. An extra remote approval class would
duplicate the existing flow. A restriction on the principal answering an
approval preserves that flow and the device scopes.
