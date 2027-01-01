# Knowledge integration and synchronization

Supply `integrations` on the dependency object passed to `buildKnowledge`
from `src/core/api/compose/knowledge`. The type `KnowledgeIntegrations`
in `src/core/api/compose/m5-knowledge` uses the same account manager, policy,
MCP internal caller, native clients, catalogue and guarded transport as
the other integration handlers. Shutdown stays with their existing owners.
The knowledge lifecycle owns its change subscriptions. Missing dependencies
leave public and local sources available without exposing any account.

Require `read_content` from a verified Notion API probe. REST requests resolve
the independent credential for the exact origin. Do not pass credentials to
the internal MCP caller. No Confluence REST credential may be used until
the site and authentication mechanism are verified. The M6 Drive fixture
turns on availability only for its own composition. Keep the catalogue gate
unchanged. A signed Windows credential relay and packaged verification
remain L29 obligations. See ADR 0095.

## Evidence

The offline runs `m5-sync-red1` and `m5-sync-red2` reproduced two knowledge
regressions and three service failures. The SDK fixture runs the production
dialer against a local server and bridges the internal call port in the
test. Account and tool records are synthetic. The fixture exercises
`buildKnowledge`, storage, job execution and the desktop service. Verify
the final composition, signed discovery and live grants separately.

The Git regression run `m5-sync-red3` failed the path assertion and credential
round trip. After the correction, `m5-sync-joint2` passed 148 tests across
21 files with a maximum of eight workers. The run covered the knowledge and
Git suites, connector selection and composed service flows. Git requested a
synthetic credential from the account vault through the local relay on macOS.
Wrong paths, authorities and disabled scopes received no credential. No
remote clone or Windows execution was attempted.

Core TypeScript and scoped ESLint passed. The composition, credential
channel and connector, creation and fetch files passed a separate complexity
limit of 15. Existing functions in knowledge job handling and planning
exceeded that threshold on the earlier check. The new truncation check is
separate from the planner. The fixture uses synthetic Notion search filters
and Confluence payloads. Confirm the live account-specific schemas before
claiming vendor coverage. Graph site discovery and site pages remain subject
to the native connector limitations.
