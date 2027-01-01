# 09 — Integrations

Connect the tools agents can use. Owner: `features/integrations`.

## Page (`/integrations`)

One scrolling catalog, no tabs and no side rail.

- **Hero**: large title "Integrations" and, when anything is set up, a summary line "N connected"
  with a row of logos and a chevron. It toggles the Connected list and reads as selected
  while that list shows (no extra pill, so the pill row never wraps).
- **Search**: one wide rounded field ("Search apps and MCP servers") with an "Add MCP server" pill
  beside it (icon only when the page is narrow). Search also matches account names and handles.
- **Filter pills** (one row): All · Code · Communication · Productivity · Project · MCP servers, then
  "More" (menu: Data, Design & media).
- **Sections** (filter All): "Recommended for you" (six recommended entries not yet set up; they
  are not repeated in their category preview), "On this
  computer" (local stdio MCP servers), one section per category (first 4 rows, quiet "View all"
  switches to that category's pill), "Remote MCP servers". Other filters show one flat section;
  search shows "Results".
- **Rows** (two columns at wide widths, no borders or cards): the logo in its colours, without a tile, with the
  real brand colour, name, what it brings in two to five words so that nothing is cut off (R5815), exactly one action:
  - not connected → "Connect" ("Webhooks" opens a new automation with that trigger);
  - connected → "✓ Connected" or "✓ 2 accounts" (opens the detail drawer);
  - an account expired or errored → "Reconnect" (opens the connect dialog for that account).
- MCP server rows use the same language: tile with a server glyph, name, transport · tools count,
  and one action (Start, or a status label with a `⋯` menu: Stop, View log, Remove).
- Loading uses `MascotLoader`; an empty filter uses `EmptyState` with the mascot.

Sample catalog: GitHub, GitLab, Linear, Jira, Slack, Discord, Gmail, Google Calendar, Google Drive,
Notion, Figma, Sentry, Vercel, Postgres, Stripe, Telegram, Webhooks.

## Accounts

An integration holds `accounts[]`: id, name, handle, optional avatar (initials otherwise), status
(connected / expired / error), connectedAt, agentIds and isDefault. Exactly one account is the
default while any exist. The integration's `status`, `account`, `agentIds` and `connectedAt` are a
summary derived from the accounts (worst status wins; agents are the union) so older consumers keep
working. Sample data: GitHub 2 accounts, Slack 2, Gmail 3 (default one expired), Linear 1.

## Integration detail (drawer)

- Header: large logo, name, summary ("2 accounts · used by 4 agents").
- **Accounts**: one quiet row per account (avatar, name, handle, "Default" or status, connected
  time) with a `⋯` menu: Set as default, Reconnect, Agent access…, Disconnect. "Add account" reopens
  the connect dialog in add mode and appends a new account.
- **Agents**: which agents may use it, access level (Off / Read / Read & write) and "Ask before
  acting".
- **Permissions**: scopes as rows with switch, label and description (risky ones marked with a dot).
- **Activity**: last 5 tool calls (agent, action, time, result glyph).
- **API key for events**: a separate key where the service needs one. Jira has three fields (site,
  e-mail, API token), because its key names the one site that Koda may use (R4662).
- **Chat with your agent** (Telegram, Discord, WhatsApp; one block for each account): the state of the
  connection with the way out when it needs one; the people paired with it, "Pair a user" (who it is,
  then a code that works once for 10 minutes) and "Unpair"; how many messages were dropped and why;
  the limits for one person; "Transcribe voice notes" with a confirmation that names the provider;
  for WhatsApp the webhook at Meta and the template used after 24 hours. Pairing and voice notes
  change only on the computer that runs Koda.
- Footer: "Disconnect" (one account) or "Disconnect all" (several), with confirmation.

## Connect flow (dialog)

Modes: new, add account, reconnect account.

1. What Koda will be able to do (scope list) + "Continue with GitHub" (OAuth) or API key field.
2. Connecting state (logo, Koda mascot link animation, "Waiting for GitHub…", Cancel).
3. Success: the new account's handle, "Choose which agents can use it" quick picker, Done.

## MCP servers

"Add MCP server" dialog: name, transport segmented control, command + args or URL, environment
variables (key/value rows), "Test connection" (starts the server once and lists its tools, L15 §5.2). Errors show
"View log" (log dialog).

## Side panel

Connected count, and per account needing attention ("Gmail · maya@acme.dev token expired") with
"Reconnect".

## States

Search with no results: "No integration called “x”" + "Request it" / "Add as MCP server".

## Acceptance

- Connect, add account, reconnect, set default and disconnect update rows and drawer immediately
  with a toast.
- Filters and search combine; account logic is covered by `lib/accounts.test.ts`.
