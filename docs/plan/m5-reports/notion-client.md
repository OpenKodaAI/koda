# Notion account and knowledge verification

Use `notionVendor` from `test/fixtures/mcp-oauth/notion` as the
`connections` override for `openTestCore` from `core/api/testing`.
The fixture accepts the bundled issuer and resource, applies the production
OAuth destination checks with an offline resolver, and maps requests to a
loopback authority and SDK handler. No vendor account or public DNS is used.

The independent peer control exercises DCR, the callback, pending authorization,
discovery and all three tools. The desktop tests use `createInProcessClient`,
the production vault and router, and an isolated profile. They check workspace
adoption, granted access and read review (L16 AC 3, 8, 16), plus the missing
fetch tool, scoped browse, page refresh, failed sync and reconnection (L13
AC 16–18, 29). The desktop checks use explicit refresh. The separate knowledge
source suite checks scheduled embedding calls. Neither proves live vendor behavior.

## Evidence

At `6685c3dc`, `m5-notion-client-peer1` passed the initial independent
peer control. This verifies the local protocol before adoption. The production
router still requires the combined composition to exercise account adoption.

In `m5-notion-client-red1`, 14 existing knowledge tests passed. All five new
desktop cases stopped at `integrations.startConnect` with `rpc.not_found` on
this base. The initial complexity check flagged the callback validation,
which now binds the callback to the listener URI.

The connect and reconnect events go to the domain bus. The desktop check
uses the two stored activity entries from `integrations.listActivity`.
In `m5-notion-client-verify2`, formatting, ESLint with a complexity limit of
10, Core type checking and four peer, REST and identity controls passed.
Recheck all five desktop cases on the integrated router before counting
their downstream assertions as evidence.

## Integrated Core

All 5 client cases ran in the integrated router suite on macOS. Account reuse, scope restrictions, incomplete sync, expiration and removal all ran past the earlier connection stub. The peers were local fixtures. This does not establish live vendor behavior.
