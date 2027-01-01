# Host integration handoff

## Composition

Export `createIntegrationHosts`, `IntegrationHostManager`, `IntegrationHostDeps` and
the link and authorization ports from `core/integrations/hosts` through the
integration index. Create one manager per Core. Supply the database, change feed,
event store, domain bus, clock, ids, cryptographic random bytes, vault, catalogue
and a lazy account view using `integrationViews`. Populate `grantsOnHosts` with
`grants(accountId)`. Use `owed()` for outstanding vendor actions after removal.
The four local RPCs use the account facade's existing connect stream.

On client disconnect call `cancelClient(clientId)`. Stop dispatch before account
removal. Call `revokeAccount(accountId, signal)` before deleting the account, or
`revokeHost(grantId, signal)` for individual cleanup. A false result means vendor
work remains. Keep the obligation. Wipe uses `revokeAll(signal)` and the same
report. The account service owns revocation of the original desktop family.

## M10 composition

- Supply `runAccess` from the signed desktop tool policy and `headers` from
  the desktop OAuth manager. `route` returns a reference for host dispatch or
  directs the caller to `home.mcp.call`. The bundle may persist the route only.
- Supply `IntegrationHostLink` from the authenticated host link. Derive the
  target and automation scope from local installation records. Reject a changed
  peer before sending. Record deletes in the host index in the same transaction
  as revocation and service them on reconnect. Deduplicate an owed put by its
  generation, including when the first receipt was lost after rotation.
- Supply `HostAuthorization` only for reviewed registrations. The flow controls
  progress, cancellation and disposal of unaccepted families. An endpoint adapter
  must send the initial token with the refresh-token hint to the reviewed
  family-specific endpoint. Keep the manual vendor or rotation URL separate.
- Call `installCopy` only for an approved installation. Use `reconnect` for
  initial delivery recovery, vault loss and changed key status. The public
  enrollment RPC fails closed without the host link.

No live host, vendor identity, production SSH channel or release deployment was
used. The encrypted channel implementation, host index, host vault and full
application composition need separate evidence.

## Local evidence

The first run (`m5-hosts-red1`) exposed an invalid feed topic and a fixture
foreign-key ordering error. The second (`m5-hosts-test2`) passed 19 of 22 cases.
The altered copy target and aborted initiating client required additional checks.
The issuer test also required explicit binding to issuer and resource.

After those changes `m5-hosts-check3` passed all 40 tests in four files with a
limit of eight workers. This includes 22 host cases for L16 AC 25, 30, 31 and 39,
plus the M5 schema and event contract suites. The same run passed the strict Core
type check and ESLint with a cyclomatic complexity limit of 12. The receiver and
issuer were isolated fixtures. SQLite, the vault and the event bus were real.
The integrated application, original desktop grant revocation on disconnect,
host index durability and actual link encryption remain separate checks.
