# 0054. Keep OAuth registrations separate from account grants

## Context

Two accounts can use the same registration. Replacing one account must not
authorize calls on a sibling or revoke its credentials. A host may be offline
when an account is disconnected. Servers can be reviewed independently of the
account catalogue.

## Decision

Let the registration own the issuer. Use one token set per standalone server
or account. Pair an account grant with the exact account id and client id in
both directions using deferred foreign keys. Create the account, insert the
grant and set the link in the same transaction. Finalize vault material before
entering that transaction. Clean up unadopted material on failure. Delete a
registration only after its last use and perform revocation outside the writer.

Keep host revocation obligations by label after local disconnect. Require active
host references to be revoked or marked owed before the account can go away.
The host port checks identity until M10 introduces the hosts table. Persist
runtime integrity failures separately so a failed update cannot overwrite the
installed pin. Apply consent and per-account access checks on use.

## Consequences

The four additive migrations introduce empty tables. SQLite allows a reference
to a later table during schema creation. No application writes are permitted
between migrations. The upgrade test reopens the migration sequence at each
boundary and checks referential integrity. A crossed grant aborts the write.
Existing sessions and history remain independent of account deletion.

## Alternatives considered

Keeping credentials on the registration conflates account and registration
lifetimes. Validating two independent pointers solely in a handler would leave
other writers free to mismatch them. Cascading all host rows on disconnect
would remove the only reminder to rotate a copied credential.
