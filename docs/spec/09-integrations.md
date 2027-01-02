# 09 — Integrations

Connect the tools agents can use. Owner: `features/integrations`.

## Page (`/integrations`)

One scrolling page, no tabs, no filters and no side rail. Header: the way back, "Integrations", search
("Search apps and MCP servers", which also matches account names and handles) and `+`, "Add MCP
server".

- **Connected** comes first: one row for each service and each MCP server that is set up, with the logo
  in its colours and without a tile, the name, one line, and at most one action. A service that needs
  the person says so in that line ("@maya needs attention") and offers "Reconnect"; one that works has
  only a green dot. An MCP server says how many tools it has and how it starts, with "Start" or "Sign
  in" when it waits for that. The row opens the details.
- **Everything else** stands below as logos with their names, one group for each kind of work
  (Recommended, Code, Communication, Productivity, Project, Data, Design): one press connects it
  ("Webhooks" opens a new automation with that trigger). What an app brings is its tooltip, two to five
  words (R5815).
- Search shows one list, "Results".
- Loading uses `MascotLoader`.

Sample catalog: GitHub, GitLab, Linear, Jira, Slack, Discord, Gmail, Google Calendar, Google Drive,
Microsoft, Notion, Figma, Sentry, Vercel, Postgres, Stripe, Telegram, Webhooks, Magnific, Higgsfield,
vidIQ, Blender.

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

0. Pressing an app whose sign-in asks for nothing opens the page of the service at once and starts at
   step 2, where "Connect another way" leads to step 1.
1. What Koda will be able to do (scope list), the ways that work with the easiest one selected, and what
   that one needs: short steps, each with a button that opens the right page of the service, filled in
   where the service allows it, and the addresses and permissions that the page asks for, ready to copy.
   Koda picks up the token that was copied there when the person comes back, and connects by itself. A
   pasted token connects too. "Continue with GitHub" is there for everything else. Where the vendor
   wants an app of one's own, a sentence says so and that this happens once (L16 §5.1.1, §5.2.1).
   After a failed attempt the dialog says why, and offers to report it while nobody has confirmed the
   connection with a real account.
2. Connecting state (logo, Koda mascot link animation, "Waiting for GitHub…", Cancel). The person is in
   the browser now, and the way back is often a click beside the dialog: that does not close it. Only
   the buttons, the cross and Escape end the sign-in.
3. Success: the new account's handle, "Choose which agents can use it" quick picker, Done. When the
   vendor gave access but did not answer Koda's first questions, the step says so: the account is
   connected, and Koda checks it again by itself (L16 §5.8).

A sign-in that fails says at which step (registration, the sign-in page, the exchange, or too late)
and, when the vendor gave a reason that Koda knows, what it means (L15 §5.8).

## MCP servers

"Add MCP server" starts with one field that takes what the page of the server says to copy: an address,
a command, or its JSON. Koda reads the name, the transport, the arguments and the variables from it and
shows them to check. "Fill in by hand" opens the empty form, and a server can also come from the
registry or from another app on this computer. The form has the name, where it runs, command or URL and
the variables; what few need (times, calls at once, scripts, sandbox) is in "Advanced". "Test
connection" starts the server once and lists its tools (L15 §5.2). Errors show "View log" (log dialog).

## Side panel

Connected count, and per account needing attention ("Gmail · maya@acme.dev token expired") with
"Reconnect".

## States

Search with no results: "No integration called “x”" + "Request it" / "Add as MCP server".

## Acceptance

- Connect, add account, reconnect, set default and disconnect update rows and drawer immediately
  with a toast.
- Filters and search combine; account logic is covered by `lib/accounts.test.ts`.
