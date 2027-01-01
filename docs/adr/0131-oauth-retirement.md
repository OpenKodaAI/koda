# 0131. Confirm both OAuth generations on disconnect

## Context

An authorization server can accept a refresh before sending a delayed response. Both revocation requests for the old pair can succeed while the replacement remains valid. The account and its activity are gone by the time a late revocation fails.

## Decision

When removing an active grant, retain the registration and a result for the pending rotation. Remove local access immediately. A confirmed outcome requires both the original result and confirmation for any successor at the time removal completes. Keep the existing bounded cleanup and the integration's public guidance for an uncertain result.

## Consequences

A late response is revoked and erased even if the account has gone. A notice can remain after a later success. It reports that revocation could not be confirmed at disconnect. It holds no account details or credentials.

## Alternatives considered

Waiting for the refresh would let a blocked server hold up local removal. Reporting success on the original pair alone would hide a rejected successor. Delaying the warning until a later callback would lose it if the process stopped first.
