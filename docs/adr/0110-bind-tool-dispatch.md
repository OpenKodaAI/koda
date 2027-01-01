# 0110. Bind a tool call to its reviewed server and account

## Context

An agent can see two accounts offering the same operation. The model can spend
a turn deciding what to do. The user can edit grants or reconnect an account
in another window in that time. A pending approval, an embedded app and a
background knowledge sync can outlive a server connection. An approved tool
name alone cannot identify what the user reviewed.

## Decision

Create the catalogue, credentials, inventory, authorization manager and
launchers once per Core. Give the tool pipeline, account manager, knowledge
readers and embedded apps narrow references to the same instances. Resolve
cycles through the existing late ports during boot. Connect the run driver
and inbox before scheduling work or accepting an RPC.

Bind the selected account, server, configuration and effective classes to
the call. Recheck the signed tool and grant, actor, target and arguments
immediately before execution. Include the producing server when looking
up an app action, including approval replay. A managed MCP request and a
native request share the account's cancellation lifetime. Disconnect stops
new work as soon as removal starts. The separate run signal governs a
reconnect prompt, which can survive invalidation of the old credential.
Resume the conversation without repeating the failed operation.

## Consequences

A stale selection fails and requires a new decision. Interruption, shutdown
and account removal have to release leases, callbacks and pending prompts
while the database is still open. Tests open a real Core and substitute the
network peer or model at the boundary. They can exercise approvals and
cancellation without granting outside services access to a user's data.

## Alternatives considered

A second registry for apps and background reads would duplicate consent and
risk checks. Caching a final account choice for a whole session would keep
revoked bindings usable. Resolving the default again after a wait could
silently redirect an approved call to another account.
