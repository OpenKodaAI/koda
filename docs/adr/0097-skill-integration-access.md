# 0097. Resolve skill requirements through integration policy

## Context

A skill names an integration without selecting a vendor operation. Its library
entry can stay cached while the agent loses access or an account expires.
Building the full catalogue view for each requirement also visits unrelated
accounts and scopes.

## Decision

Expose a connection check on the existing integration policy. Use the
same account query as routing, including membership, account health, expiry,
agent state and account ID validation. Check the effective signed grant
separately. Inject both checks into skills and use the same policy for
agent edits and transfers.

## Consequences

A skill can explain which condition is missing and refresh its availability
on each lookup. A passing requirement never authorizes a particular tool.
Dispatch still verifies the account, scopes, operation and definition.

## Alternatives considered

A cached connection flag could survive a deadline without a change event.
A second query in skills would duplicate the rules that routing already
owns. Calling the tool selector would require inventing an operation and
a schema for a skill that declares neither.
