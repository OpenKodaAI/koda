# Account revocation and manual follow-up

L16 AC 12 and 19, L02 AC 14. Decisions R2200 and R2201.

## Composition

`buildConnections` still supplies the account manager with the same guarded
transport and the authorization manager from `buildMcpAuth`. Use
`createIntegrationAccounts` from `core/integrations` and
`createMcpAuthorization` from `core/mcp`. The latter now returns a boolean
from `revoke`. The launcher only awaits completion. Account removal observes
the outcome, including missing endpoints. Wipe still uses `revokeOnly`.
No additional registration or contract change is needed beyond R2187.

Slack user credentials bind to the Web API origin when adopted. A GET to the
fixed [auth.revoke](https://docs.slack.dev/reference/methods/auth.revoke/)
path uses the guarded integration policy, as discovery GETs strip the bearer.
An existing MCP-only binding stays restricted and requires manual revocation.
Slack confirmation covers only the supplied access token.

A failed disconnect commits a vendor-only inbox warning with the removal.
A failed wipe step uses the same public guidance. GitHub distinguishes
[personal access tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)
and [OAuth applications](https://docs.github.com/en/apps/oauth-apps/using-oauth-apps/reviewing-your-authorized-oauth-apps).
Use public documentation for a privately configured forge. For other vendors
a bundled guide may describe setup rather than provide a direct revoke action.
Omit unavailable links. An unknown vendor cannot supply a name or URL.

## Evidence

On the original account implementation at `49c3ec34`, `m5-r1-rev-red4`
reported 14 failures and one passing control. Both Slack methods missed
the endpoint on disconnect and wipe. Two rejected Notion revocations left
no warning. The GitHub wipe reached a fresh boot with no vendor or link.

The network tests remap Slack to loopback after destination validation and
header filtering. The Notion and GitHub tests exercise composed Core clients,
a fixture OAuth authority or simulated vendor responses, and temporary
databases. No live vendor account, browser interaction or release build was
tested here.

The first local run (`m5-r1-rev-green1`) passed the 15 regression cases.
A type check then identified a missing guard on the inbox title in the test.
After adding that guard and an orphaned-vendor control, local worker startup
timed out before any tests ran (`m5-r1-rev-green2`). On Linux, the same source
passed all 203 Node tests across 28 files including the opt-in account benchmark
(`m5-r1-rev-vm`). The type checker exhausted its default heap. A separate run
with a 3 GiB heap passed Core type checking, scoped lint and the locale tests
(`m5-r1-rev-vm2`). Both Linux runs used two test workers.
