# Catalogue handoff

Import `createIntegrationCatalogue`, `IntegrationCatalogueDeps`, `integrationViews` and
`reviewRegistration` from `src/core/integrations/catalogue`. Construct once at boot
without a source override. Inject the local, host-bound `cliAvailable` probe. Pass
the same delivery milestone to the factory and list projection (default M5).
Use `integrationViews(catalogue, accountsByIntegrationId, delivery, scopeOverride)`
after the joined account query. The shared summary orders the default first.
Persist the returned account error on a registration mismatch, expose the
add-server action and keep network outages separate. Apply eligibility again at
connect, including region, supplied app ID, grant scope, actual host and transport.
Resolve Shopify and Postgres host templates only against validated account settings.
Treat the Slack manifest as a template pending installation and event configuration.

- L16 AC 1 and 2 cover 39 existing UI keys plus Microsoft, all setup guides, ordered
  methods and list projections. Production RPC composition and metrics remain open.
- AC 14 exercises the manual, weekly and release commands offline. The report compares
  39 vendors to the December 16 snapshot. Its six required public paths pass replay.
  The original method index is zero-based. A public check proves no account grant.
  Live execution, release review, publication and scheduling remain external.
- AC 17 exercises a fake loss of DCR. Account persistence and the recovery button need
  the account and renderer flows. AC 27, 28, 32, 35 and 40 have catalogue declarations
  only. Check actual names, identity, policy and event metadata during connector tests.
- For both UI locales remove example organizations and channels from GitHub, Linear
  and Slack. Add Microsoft, Gmail `gmail.modify`, YouTube `captions` and Shopify
  `inventory`, `orders`, `customers`, `inventory_write` and `orders_write`. Localize
  the two Shopify product scopes and credential field names. Distinguish both Trello
  choices by API key field and both Datadog token forms by application key field.

The `m5-catalog-finish` run passed 18 cases in four files, scoped lint, Core
typechecking and all three offline CLI modes with a maximum of eight local test
workers. Earlier failing runs include `m5-catalog-fallback-red`,
`m5-catalog-network-red` and `m5-catalog-telegram-red`. Check the complete integrated
tree separately. See ADRs 0064 and 0065 and decisions R690 and R691.
