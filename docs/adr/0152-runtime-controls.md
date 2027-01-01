# 0152. Bind runtime controls to the selected Core identity

## Context

A provider can have several credentials. A CLI can be installed without an active
login. A named account in a separate configuration directory can still use the
same subscription as the system login. An agent and its current session may use
different runtimes.

## Decision

Share a runtime panel between Labs and Providers. Read the installation and its
credential IDs from the Core. Use the provider connection for the default
credential, the named credential for probes and the returned terminal ID for
interactive sign-in. A file selection conveys a single-use grant. An ACP review
shows the Core's resolved launch arguments and environment names. Trust is
bound to the digest of that review. Each secret travels through a Secure Form.

Use the selected agent or session as the target of a guarantee review. Keep the
runtime flag disclosure, full-access acknowledgement and external audience
consent separate. The renderer shows the Core's effective limitations even
after the user acknowledges them.

## Consequences

After reconnect or a concurrent edit, reread the selected target. Missing data
cannot be used as evidence of a signed-in account, accepted disclosure or
guaranteed mediation. The user can still manage other providers.

## Alternatives considered

A device preference for the active method would leave other windows out of
sync. Matching only by brand or model slug would conflate API credentials,
subscriptions and distinct ACP agents. Deriving enforcement from the selected
model would miss session handoffs and changes in mediation.
