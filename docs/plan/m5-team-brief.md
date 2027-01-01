# M5 team brief

Use the [work breakdown](m5-work-breakdown.md) for the complete acceptance ledger,
the [handoff](handoff.md) for the preceding boundary and L00 for global invariants.
The 96 assignments include tests on the shared surfaces. Keep a test's AC title
only when it exercises the stated property. Report every unexercised variant.

## Baseline and ownership

The 0.6 contract contains 35 MCP procedures and 20 integration procedures. A handler
is available only with its facade. All commands return the L01 envelope. Sensitive
calls never get a replay key from the UI. See L03 §3. Read the ten M5 migrations in
timestamp order. The grant identity is the exact two-string JSON pair in ADR 0055.
A relation to a host is a port until L24b. Do not enroll a real host for tests.

The coordinator owns contracts, migrations, public routing, dependencies, build
configuration, central composition, transports shared with the renderer and the
evidence index. Report additions before using them. Preserve the public interface
of another module and export only what composition and consumers need. Fill the
following boundaries in parallel using independent branches.

- Launch owns `core/mcp/launch`, the server store, review, consent, supervised
  process lifecycle, runtime, registry, import, stop and logs. Export
  `createMcpLauncher` returning `McpLauncher`. Use the dialer for all handshakes
  including one-shot drafts. Pass the live child, never a command string.
  The launch owner controls restart and idle stop. A preview on a consented
  disabled server is allowed. An ordinary acquisition requires enabled state.
  Never spawn at boot or for a search. Read the runtime pin selector and S3.
- OAuth owns `core/mcp/oauth` and `core/provider-net/connections`. Export
  `createMcpAuthorization` and `createConnectionTransport`. Reuse the physical
  request guard. Bind credentials to the reviewed origin and an immutable owner.
  Include fixture discovery, registration, callbacks, refresh and revocation.
  The transport implements the five policy variants. It accepts one physical
  request at a time per call. No implicit redirects or retry. The client supplies
  the destination policy, never an RPC caller. OAuth uses the three fixed
  callbacks. No deployment URL, public id or credential may be synthesized.
- Catalogue owns `resources/catalogue/integrations.json`, `core/integrations/catalogue`,
  guides and offline verification tools. Export `createIntegrationCatalogue`
  returning `IntegrationCataloguePort`. Validate inside the build test and again
  at boot. Keep all 40 rows, their actual authentication choices and coverage of
  every existing UI id. Methods that lack an owner registration remain visible
  with a localized reason and a working alternative where available. A completed
  public metadata read does not imply a working grant. Drift checks return a
  report and the proposed issue text. Publishing and schedules are separate.
- The coordinator owns `core/mcp/tools` and `core/mcp/protocol`. The dialer wraps
  the official SDK over one live supervised transport. It validates version,
  handles roots, notifications, bounded lists, resource and prompt dispatch,
  cancellation and the deferred tool registry. Preview holds the exact hash,
  display model and validity deadline. Recheck after approval. Stop invalidates
  a preview. An internal read must remain read-only at the instant of dispatch.

Wave 2 owns account state transitions, native connector adapters, policy, access
signing and agent grants. Use `IntegrationAccountService`, `IntegrationPolicyService`
and `IntegrationHostService` to partition handlers. Membership and grant reads
match `IntegrationAccessRows` and must also be checked at commit. Wave 3 connects
the engine, storage, credential and host ports. Wave 4 covers the renderer, mock,
contract matrix and production Electron flows. The launch, OAuth and catalogue
owners must export dependency types together with their factories. Keep
initialization lazy and provide shutdown for every open resource.

## Security and transaction rules

Use injected clocks, ids and randomness. No transaction spans a network call,
model step, directory scan, vault operation or user decision. Prepare integrity
tickets before the writer and consume them with the update and feed in one
transaction. An unverified or missing grant cannot widen access. Keep the
revocation overlay effective while locked. Guard agent deletion, duplicate
accounts, expiry and the last reference to a shared registration. On account
removal, stop dispatch first and preserve outstanding revocation obligations.

Treat descriptors, app HTML, provider messages and returned data as untrusted.
Do not log requests, headers, values, private form data, secret URLs or raw
driver errors. Register private fields in the vault and return redacted views.
Every permission decision uses exactly the executable arguments and the
actual account. Emit stable message keys and translate both locales. Test
the isolation as well as the positive path.

## Evidence and integration

Run one heavy command at a time with the shared local queue. There are at most
eight local test workers. Preserve stricter suite limits. Keep tests offline by
default. Use fixture authorities on loopback, real temporary databases and an
actual child or renderer where required. Do not contact a vendor on a user's
behalf. Label manual and release-only checks explicitly. Use the existing
production composition and capability checks in end-to-end tests. A substitute
port does not prove the application is wired.

Each change includes its specification decision and focused tests. Keep
decisions unique, list the affected ACs, summarize measured results and
report a precise handoff. The coordinator merges serially after validating the
combined tree, runs independent adversarial reviews and verifies the exit
matrix on the final candidate.
