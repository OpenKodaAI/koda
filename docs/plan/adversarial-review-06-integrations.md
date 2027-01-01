# Adversarial review 06 (integrations slice) — L15, L16, L23

Coverage: read in full, every line including acceptance criteria and §11: L15-mcp.md,
L16-integrations-accounts.md, L23-computer-use.md; also L00 and RECONCILIATION R58–R90. Seams
checked by reading the cited passages only: L03 §5.11–§5.12 and the §5.5 MCP row, L08 §5.10
(browser and computer rows), L09 §5.2 (steps 12–27), §5.6.5, §5.11 (browser listener), §5.15, L18
§5.14 rule 3, L24b §2.6, §3.2 (`hostlink.computer.*`, `hostlink.vault.*`), §5.23, §5.33.3, L26
`computer.*` keys, L01 §3.6. Every BLOCKER/MAJOR candidate was re-read and grepped across the whole
spec before being written. Nothing was executed.

## Verdict

The three review-05 items that land in this slice are closed in the text. No blocker was found: no
rule in L15, L16 or L23, implemented as written, loses data or duplicates an external effect, and
the OAuth, pinning, consent and row-MAC mechanisms are coherent. Nine defects need a decision. Five
are in computer use (L23 with L08/L09): the model can choose its browser profile, the approval
model for browser and desktop actions contradicts L09's taint step, desktop screenshots are not a
taint source, browser downloads escape the tainted-file mark, and the self-target rule cannot work
on Wayland. Three are in L15 (secrets in argv and URLs, no scheme rule for URLs handed to the OS
browser, the review-05 SSRF fix has no user-liftable path for a private or non-443 authorization
server). One is in L16 (disconnect against recorded host grants). Every fix below removes or aligns
text; none adds a capability.

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 9     |
| MINOR    | 20    |

## Review 05 closure

| Review 05 item                                    | Status                                                                                                                             |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| edge5#8 MCP OAuth requests under the SSRF guard   | closed (L15 §5.8, §7, AC 36; L03 §5.11 consumer `mcp-oauth`, AC 45). Two side effects of the fix are findings 7 and 28             |
| edge5#11 `koda-desk` socket and launch-agent name | closed (L23 §5.11 items 1–3 and L24b §2.6 agree: `~/.koda/desk/Koda Desk.app`, `dev.koda.desk.<ns>.plist`, `n/<ns>/run/desk.sock`) |
| work5#6 bridge group context                      | closed (L18 §5.14 rule 3, L16 §5.2 Telegram row, §5.12 "Chat bridges", §7, AC 35)                                                  |

Nothing regressed.

## Findings

### 1. [MAJOR] `browser_open { profile? }` lets the model choose the browser profile

**Where:** L23 §3.2 (`browser_open { url, profile? }`), §5.2 ("The agent setting is
`browserProfile: 'shared' | 'own' | <bpr_id>`, default `own` … a sign-in made during one agent's
take-over would otherwise serve every agent and bypass that agent's integration grants"), §7 row
"One agent uses another agent's sign-ins"; L08 §5.10 (same signature, classes `read, network`).

**Problem:** No document says what `profile` accepts or that it is checked against the agent's
setting; the grep for the argument finds only the two signatures. Browser sessions start with "no
prompt" (§5.5) and `navigate` is `read, network`. An agent whose setting is `own`, reading an
injected page, calls `browser_open { url: 'https://mail.example/', profile: 'shared' }` (or a named
profile id listed by a previous error or guess) and gets the cookies of every sign-in the user made
in that profile. The §7 control is void.

**Fix:** L23 §3.2 and L08 §5.10: delete the `profile` argument. The profile of a browser session is
the agent's `browserProfile` setting, resolved by the Core at the session's first browser tool.
Add an AC to L23: an agent with setting `own` has no way to open a page in the shared profile (the
tool schema has no profile field).

### 2. [MAJOR] Browser and desktop action approvals contradict L09 step 14, and each other

**Where:** L23 §5.1 ("any `observe` result taints the run"), §5.5 table row `pointer`, `keyboard`
("ask on first use per registrable domain … 'Allow for this session' yes (browser: per domain)"),
§5.5 "Tainted runs" ("as L09 step 11 requires"), §2.2 `ask_every_action` ("1 when the run is
tainted"), §4.1 column `tainted` (every state, no `kind` condition), §5.5 "Unattended runs … capped
mode (every `pointer`/`keyboard` asks)"; L08 §5.10 (navigation "taints"; click/type/press class
`computer`); L09 §5.2 step 14 ("Session tainted and a class in `{…, computer}`" → ask, "always
allow" not offered) and the sentence after the table ("the cell of §5.3 is refined by … L23 §5.5").

**Problem:** A browser run is tainted by its first `browser_open`. From then on L09 step 14 makes
every `computer`-class call ask with Allow once / Deny, before the base-table cell that L23 §5.5
refines is ever reached. So the per-domain first-use grant, "Allow for this session" and the
"unless … the run is untainted" clause of the browser row can never apply, and the unattended
"capped mode" is identical to attended use. L23 §4.1 and §2.2 agree with L09 (taint sets
`ask_every_action` for any session kind); the §5.5 table and §7 ("per-domain first-use approval")
say the opposite. The text also cites "L09 step 11", which is not the taint step. An implementer
cannot tell whether a browser session asks once per site or on every click.

**Fix:** decide in L09 §5.2, state once, and make L23 follow:

- L09 step 14 gains one exception: a `computer`-class call of a computer session is not asked by
  step 14 when every taint source of the run is that session's own observation (source
  `{ kind: 'computer', ref: cus_… }`); L23 §5.5's table then applies. Any other taint source keeps
  step 14. Escalated actions (word list → `send`/`spend`/`publish`/`delete`), `credential`,
  `upload` and `system` are unaffected: they ask every time.
- L23 §2.2 and §4.1: `ask_every_action` becomes 1 on a taint whose source is not the session
  itself. §5.5 "Tainted runs" cites "L09 step 14".
- L23 AC: a browser run whose only taint is its own page gets one approval per registrable domain;
  the same run after a `web_fetch` of another site asks on every click.

If the owner prefers the stricter reading, delete the per-domain column, the "Allow for this
session" cells of the `pointer`/`keyboard` row and the "capped mode" sentence instead. Either way
one of the two texts goes.

### 3. [MAJOR] Desktop screenshots are not a taint source

**Where:** L08 §5.10 row `computer` ("computer; screenshot alone is read" — no `taint`, while every
browser observation row says "taint"); L23 §5.1 last bullet (taint stated for the browser only),
§5.5 "Tainted runs: a run tainted before the start …"; L09 §5.15 "Taint sources" (results of tools
with `taints`).

**Problem:** A desktop screenshot can show a mail client or a web page. Its text reaches the model
as an untainted `read` result. The same run then calls `gmail__send_draft` or `shell` and L09
decides it as an untainted call: step 14 and the URL rule of step 23 do not fire. The browser path
closes exactly this (page content taints); the desktop path, which sees strictly more, does not.

**Fix:** L08 §5.10: `computer` observations (`screenshot`, `zoom`) carry `taint`. L09 §5.15 lists
"desktop screenshots" as a source with `{ kind: 'computer', ref: cus_… }`. With finding 2's rule
the desktop session's own first-use grant survives its own screenshots, and every non-computer
sensitive call of the run asks. L23 AC: after a desktop screenshot, a `send`-class integration call
in `full-access` asks with reason `tainted_sensitive`.

### 4. [MAJOR] Browser downloads are not marked tainted, and the download directory belongs to the context, not the run

**Where:** L23 §5.1 (`launchPersistentContext(profile.dir, { … acceptDownloads: true,
downloadsPath: <agent output dir>/downloads })`, "Runs that share a profile share the context"),
§5.5 row `download` ("allow into the output dir"), §3.2 `browser_download { ref } → art_`; L09
§5.15 effect 5 ("Files written by a tainted run (file tools; path + sha256) are recorded in
`tainted_files`"); R90 (external-instruction runs have the file root
`<outputDir>/external/<cnv_id>/`).

**Problem:** (a) `browser_download` is not a file tool, so the file it writes inside the agent's
root gets no `tainted_files` mark. A tainted browser run downloads `notes.md` from an attacker
page; the agent's next, clean run reads it with `read_file` as a file inside its root, untainted.
This is the work5#3 hole through another writer. (b) `downloadsPath` is fixed when the context
launches, but a `shared` or `named` profile's context serves several agents, so agent B's download
lands in agent A's output dir; an external-instruction run's download lands outside its R90 root.
(c) `acceptDownloads: true` lets any page start a download with no tool call, no size limit and no
artifact row.

**Fix:** L23 §5.1 and §5.5:

- The context's `downloadsPath` is a Core temp directory per context under `userData`. Only a
  `browser_download` call saves a file: the Core moves it into the calling run's file root
  (`<outputDir>/downloads/`, or the R90 external root), creates the artifact and records
  `path + sha256` in `tainted_files`. A download no tool call asked for is cancelled.
- Size limit: the L14 per-file cap; larger → `browser.download_too_large`.
- L09 §5.15 effect 5 reads "(file tools and `browser_download`)".
- AC: a file saved by `browser_download` taints a later clean session that reads it; two agents on
  the shared profile each get their download in their own output dir; a page-initiated download
  leaves no file.

### 5. [MAJOR] Secrets in argv and in the URL of a user-added or imported server are stored and served in clear

**Where:** L15 §2.1 (`args_json` "strings only", `url`; only `env_json` and `headers_json` hold
`secret://` refs), §3.1 `mcp.getServer` ("`config` (args, env keys with `set: boolean`, url,
sandbox)", remote-allowed), §5.2 (consent shows args and URL), §5.3 ("Secret values never enter
argv, logs or the session log"), §5.12 (flag `has-secrets` = "env values present"; "env values are
moved to the vault only when the user ticks 'import values'"), §5.15 (the run bundle "carries each
such server's consented launch config", and the host persists the bundle), §9
(`McpServer.endpoint` = `npm:<name>@<version> <args>` or URL).

**Problem:** Many real configurations carry the credential in argv or in the URL: a database
server launched with `postgres://user:pass@host/db` as an argument, `--api-key=…`, a personal
server URL with a key in its path or query (L16 treats exactly that as `secret-url` for Zapier, but
only for the catalogue entry). Imported from a Claude or Cursor file, or typed into the Add dialog,
such a value is written to `koda.db` in clear, enters backups, is returned to every paired device
by `mcp.getServer` and `McpServer.endpoint`, is printed in the consent summary, and travels in the
persisted run bundle of a host server. Static header values of an imported HTTP server have no
stated treatment at all. AGENTS rule 6 and §5.3's own sentence are violated without anyone doing
anything unusual.

**Fix:** L15, reusing what exists:

- §2.1: an `args_json` entry is a string or `{ ref: 'secret://…' }`; `url` may be stored as a
  `secret://` ref (the `secret-url` treatment of L16, for user servers). `config_hash` covers the
  position of a ref, not its value (as for env keys).
- §5.12 and `mcp.createServer`: the L03 secret detector runs over args, URL userinfo, path and
  query, and header values. A hit sets `has-secrets`; the review step moves the value to the vault
  (or drops it when the user does not tick "import values"), and the stored config holds the ref.
  Imported header values follow the env rule.
- §3.1, §5.2, §9: views and the consent summary show a ref as "•••"; `mcp.getServer` never returns
  one. §5.15: the bundle carries arg refs like env names; values go through
  `hostlink.runs.credentials`.
- §5.3: replace "never enter argv" with "enter argv only for an argument the user stored as a
  secret; never the database, views, logs or the bundle".
- AC: importing a fixture config whose args hold a canary connection string leaves no canary in
  the database, in `mcp.getServer` for a device, in the log or in a run bundle.

### 6. [MAJOR] No scheme rule for server-supplied URLs handed to the OS browser

**Where:** L15 §5.8 "Authorization request: system browser via main `shell.openExternal`" (the URL
is the AS metadata's `authorization_endpoint`, never named or constrained in the text), §5.11
"`url` mode → a `decision` block showing the full origin, 'Open in browser'"; L16 §3.3
`deviceCode.verificationUri` and §9 "Open <host>"; L01 §3.6 (`os.openExternal`, no scheme list);
L03 §5.9 row "New windows" (`http:`/`https:`/`mailto:` — renderer links only), §5.12 ("URLs … are
checked for scheme", which scheme is not said for this bridge call).

**Problem:** The `mcp-oauth` guard covers URLs the Core fetches. The authorization endpoint, an
elicitation URL and a device-flow verification URI are not fetched; they are opened by the OS. A
user-added server's AS metadata with `authorization_endpoint: "file://…"`, `smb://…` or a
registered protocol-handler scheme reaches `shell.openExternal` when the user clicks "Sign in".
The issuer confirmation shows the issuer, not this URL. Nothing in the spec, and no AC, says these
three URLs must be `https:`.

**Fix:** L01 §3.6: `os.openExternal` accepts only `https:`, `http:` on a loopback host, and
`mailto:`; main refuses anything else with `net.blocked_scheme` (the code exists in L03). L15 §5.8
"OAuth discovery": `authorization_endpoint` must be `https:` (or `http:` on the exempt
user-configured loopback origin), else `mcp.oauth_metadata_invalid`; §5.11: a URL elicitation
whose URL is not `https:` is declined. L16 §5.10: `verification_uri` must be `https:`. AC in L15: a
fixture AS whose `authorization_endpoint` is `file:///tmp/x` fails the flow and main receives no
`os.openExternal` call.

### 7. [MAJOR] The `mcp-oauth` guard leaves no way to sign in to a server whose authorization server is private or not on port 443

**Where:** L15 §5.8 "Every OAuth request goes through the SSRF guard" ("https only, port 443 … The
only exemption is a URL whose origin equals the user-configured server origin"; "the guard, not the
confirmation, is what protects discovery"); L03 §5.11 row `mcp-oauth` and the closing paragraph
("Hosts the user explicitly configured … are not subject to the private-address rule"); R58 ("A
finding may be closed by a restriction only when … the user can lift it knowingly").

**Problem:** The review-05 fix is right for the default, but it is a restriction with no opt-in. A
self-hosted server `https://mcp.intra.example` (user-configured, so reachable) whose authorization
server is `https://sso.intra.example` on a private address, or a public one on `:8443`, fails with
`net.ssrf_blocked` every time. The user has no control to say "yes, that is my identity
provider". OAuth for self-hosted MCP servers worked before the fix and is now gone, which R58
forbids as the way to close a finding.

**Fix:** L15 §4.4 and §5.8, reusing the existing `confirming-issuer` step: when a discovery or
endpoint URL fails only the address rule or the port rule, the flow stops in `confirming-issuer`
**before any request to that origin**, the dialog shows the origin and the statement key
`mcp.oauth.private_issuer_risk`, and `mcp.confirmAuthIssuer` records the origin on the server row
(`oauth_allowed_origins_json`, part of `config_hash`, local-only). A recorded origin is user
configuration in L03 §5.11's sense and is exempt like the server origin. Link-local and cloud
metadata addresses are never offered. Extend AC 36: the private AS is refused without the
confirmation and no request leaves; after it, the flow completes.

### 8. [MAJOR] Disconnecting an account that has host grants cannot complete as written

**Where:** L16 §2.2 `integration_host_grants` (`account_id` "FK ON DELETE RESTRICT",
`UNIQUE(account_id, host_id) WHERE status <> 'revoked'` — revoked rows are kept; status
`revoke_owed`), §5.7 ("revoke its host grants per §5.11 …; delete its secrets … and grant row;
delete its agent links and activity"), §5.11 "Revocation" ("with `manual` … the row stays
`revoke_owed` until the user confirms"; "A host that is offline or abandoned does not delay the
vendor-side revocation"), §6 rows "Revocation fails on disconnect — account removed anyway" and
"Revoking a host grant while the host is offline — row stays `active` with a pending revocation;
done at the next link or by forget".

**Problem:** (a) §5.7 never deletes the host-grant rows, and they reference the account with
`RESTRICT`, so the account row cannot be deleted while any of them exists — not even a `revoked`
one. (b) A `manual` vendor keeps its row `revoke_owed` until the user confirms, for which no
procedure exists (finding 23), so "account removed anyway" is impossible there. (c) The §6 row
says an offline host delays the revocation and leaves the row `active`; §5.11 says the opposite
and has a status for it. A test written from §6 and one written from §5.11 disagree.

**Fix:** L16:

- §2.2: `integration_host_grants` gains `integration_id` and `account_label` (denormalised at
  insert); `account_id` becomes nullable with `ON DELETE SET NULL`. The row outlives the account
  only while `revoke_owed`, and is deleted when it reaches `revoked` after a disconnect.
- §5.7: state the order — vendor-side revocation of each host grant, rows to `revoked` (deleted) or
  `revoke_owed` (kept, shown in `HostOwedView`), then the account row.
- §6: replace the "row stays `active`" row with "vendor-side revocation runs at once; only the
  host's vault delete is owed (`hostlink.vault.delete`, L24b)".
- AC 31 gains: disconnect with an offline host and a `manual` vendor removes the account and leaves
  one `revoke_owed` row with the revoke link.

### 9. [MAJOR] The self-target rule cannot be implemented on Wayland

**Where:** L23 §5.4 "Wayland" ("Koda cannot read other windows' positions, but it knows its own
(Electron reports them), so the rule is unchanged"), §5.7 "Self-target rule" and "Approval panel"
("placed on the controlled display away from the pointer's last target", always on top), §7 row
"Agent clicks or presses a key on Koda's own approval", AC 15, AC 17.

**Problem:** A Wayland client is not told the global position of its own surfaces and cannot place
them; Electron's window bounds are not screen coordinates there, and "always on top" is the
compositor's choice (the same paragraph already concedes this for the indicator). The driver, which
acts in the screencast stream's absolute space, therefore has no Koda rectangle to compare with.
On Wayland, and with the `uinput` opt-in, an agent's pointer action can land on the "Allow" button
of its own approval, which is the one thing R54 exists to prevent. The assertion carries no
`m8-verify` tag and AC 17 runs with a fake main that reports bounds.

**Fix:** L23 §5.7, a rule that needs no geometry and holds on every platform: the driver already
records the time of every event it injects (keyboard-detection bullet). An approval answer is
refused (`approval.injected_input`, the card stays pending) when its click arrives within the
injection window of a driver pointer-button event, on any platform; the approval panel's renderer
asks main for that check before calling `approvals.answer`. §5.4 "Wayland": replace "the rule is
unchanged" with "bounds are unknown, so the injected-input check is the control", tagged
`m8-verify` for the portal's event timing. AC: with bounds unreported, an injected click on the
panel's Allow button does not answer the approval; a user click 500 ms later does.

### 10. [MINOR] Take-over through the live view has no client contract, and local headless take-over uses a second mechanism

**Where:** L23 §5.11 "Take-over of a host browser", §3.1 (only `computer.live` at ≤ 2 fps and
`computer.takeover.done`), §5.8 step 2 ("relaunched headed with the same profile (headless)"),
step 4 ("Nothing the user typed is recorded"); L24b §3.2 `hostlink.computer.screencast`
(`frameBlobId | jpeg chunk`) and `hostlink.computer.input`.

**Problem:** The host link has the two calls, but no procedure carries the card's clicks and keys
from a client to the Core, so its principal rule is undefined (a paired device typing a password
through the card?). `frameBlobId` implies take-over frames are stored, and nothing says key events
are kept out of link logs. Locally, relaunching a headless context headed drops session cookies
and the page that needed the person, and closes the pages of other runs sharing the profile.

**Fix:** L23 §3.1: add `computer.takeover.input { computerSessionId, inputId, event }`
(`local-only`) and `computer.takeover.view` (stream, `local-only`). §5.8: a headless browser,
local or on a host, is taken over through the live view (one mechanism); delete the relaunch. State
that take-over frames and input events are never stored, logged or mirrored, and `computer.live`
sends nothing while `taken_over`. L24b §3.2: the screencast item is a `jpeg chunk` only.

### 11. [MINOR] A filled credential can be read back through the clipboard

**Where:** L23 §5.9 (redactor "over every `observe` output"), §7 row "Filled credential read back
from the DOM", §3.2 `browser_press { keys }`.

**Problem:** After an approved fill, the agent presses select-all and copy in a filled text field
(username, TOTP, or a password field after the site's "show password" toggle) and pastes into a
form on another page. No `observe` output is involved, so the redactor never sees it.

**Fix:** L23 §5.9: while a page holds a filled value, `browser_press` chords for copy and cut and
drag gestures starting on a filled element are refused on that page (`browser.filled_page_copy`).
Add it to AC 8.

### 12. [MINOR] The context idle timer closes the browser during a take-over

**Where:** L23 §5.1 ("A context closes after `computer.browser.contextIdleMinutes` with no action
from any run"), §5.8 step 3 and 5; L26 (`contextIdleMinutes` default 10, `takeOverMinutes`
default 30).

**Problem:** During a take-over every agent action is rejected, so "no action from any run" is true
for the whole hand-off; with the defaults the context closes 10 minutes into a 30-minute sign-in.

**Fix:** §5.1: a context with a session in `taken_over` or `awaiting_approval` is not idle. AC 26
gains the case.

### 13. [MINOR] Host browser profiles collide with the uniqueness rules

**Where:** L23 §2.1 (`agent_id` "unique"; `UNIQUE(kind) WHERE kind='shared'`; `name` unique; `dir`
"absolute path `userData/browser-profiles/<id>`"), §5.11 "Profiles on a host live on that host".

**Problem:** An agent that runs on the desktop and on one host needs two `agent` profiles, and
each host needs its own shared profile; both are forbidden by the indexes.

**Fix:** §2.1: uniqueness on `(agent_id, IFNULL(host_id,''))`, `(kind, IFNULL(host_id,'')) WHERE
kind='shared'` and `(name, IFNULL(host_id,''))`; the shared profile of a host is created at its
first browser use.

### 14. [MINOR] The WebRTC policy for `chrome` and `msedge` names a file that does not exist per profile

**Where:** L23 §5.1 "WebRTC" ("Koda also sets the enterprise policy `WebRtcIPHandling` … in the
profile's managed-policy file for that launch"), AC 30.

**Problem:** Chrome and Edge read managed policy from machine-level locations that need
administrator rights; a profile directory has no managed-policy file. The guarantee "No UDP leaves
the browser" for those two channels rests on it, and AC 30 does not name a channel.

**Fix:** §5.1: for `chrome`/`msedge` Koda writes the profile preference `webrtc.ip_handling_policy
= disable_non_proxied_udp` in the profile's `Preferences` before launch, beside the
`--force-webrtc-ip-handling-policy` switch; tag the sentence `m8-verify`. AC 30 runs per engine
available on the runner.

### 15. [MINOR] `credential` is "always ask" in §5.5 and has "Always allow" in §5.9

**Where:** L23 §5.5 table (`credential`, `upload`: "always ask", session grant "no"); §5.9 last
bullet ("'Always allow' is offered only per credential × origin"); §5.11 item 3.

**Fix:** pick one. Recommended: §5.9 reads "Every fill asks (Allow once / Deny)", matching §5.5,
L09 step 14 (a browser run is tainted) and the host rule.

### 16. [MINOR] After a Core crash, held keys are released only "on the next driver start"

**Where:** L23 §6 row "Core crash mid-session"; §5.7 stop path step 2.

**Problem:** The driver is main's child and survives the Core. A modifier held when the Core died
stays down until some later session starts a driver.

**Fix:** §6: when the Core exits with a live desktop session, main runs the stop path of §5.7
(steps 1–2) at once.

### 17. [MINOR] The sensitive-elicitation pattern refuses ordinary forms

**Where:** L15 §5.11 (`/pass(word)?|secret|token|api[_-]?key|otp|pin|credential|private[_-]?key/i`
over "any field name, title or description").

**Problem:** Unanchored, it matches "shipping", "mapping", "opinion" (`pin`), "passenger",
"compass" (`pass`) and "tokenize" (`token`). A booking form with a "passenger name" field is
declined with `mcp.elicitation_sensitive`.

**Fix:** §5.11: match whole words (`\b(password|passcode|passphrase|secret|token|api[_-]?key|otp|
pin|credential|private[_-]?key)\b`) on the field name and title; `format: password` unchanged.
AC 16 gains a "shipping address" field that is shown.

### 18. [MINOR] An elicitation raised outside a run is undefined

**Where:** L15 §2.4 `mcp_elicitations(session_id, run_id, …)`, §4.5, §5.9 `callInternal`, §4.1
`previewTools`, `mcp.testDraft`, §5.13 `mcp.appToolCall` (the run that produced the block may have
ended).

**Fix:** §4.5: an elicitation with no live run to wait in is answered `cancel` at once and the
call returns `mcp.elicitation_expired`.

### 19. [MINOR] The `oci` launch does not say how env entries reach the container

**Where:** L15 §5.1 table row `oci` (`docker run --rm -i --network … <repo>@sha256:<digest>
<args>`), §5.3.

**Problem:** The environment is given to the `docker` client; without `-e` the container gets
none of it, and `-e KEY=value` would put the secret in argv.

**Fix:** §5.1: the run line carries `-e <KEY>` (name only) for each `env_json` key, so the value is
inherited from the client's environment.

### 20. [MINOR] `resource` on the token and refresh requests, and a grant left `refreshing`

**Where:** L15 §5.8 "Authorization request" (`resource` named only there), "Refresh"; §2.3
`status` (`refreshing` is stored).

**Fix:** §5.8: the token request and every refresh request carry the same `resource` (RFC 8707).
§6: at boot a grant found `refreshing` returns to `valid` and is refreshed on next use.

### 21. [MINOR] Tool-definition state machine has no row for three cases

**Where:** L15 §4.3.

**Problem:** `changed` when the server serves the approved hash again; `rejected` when the
definition changes; `removed` → reappears for a tool that was `rejected` at that same hash (the
table sends it to `pending` and asks again on every flap).

**Fix:** add: `changed` + `def_hash = approved_hash` → `approved`; `rejected` + any hash →
`rejected` (the rejected hash is stored; a different hash → `pending`); `removed` + reappears with
the rejected hash → `rejected`.

### 22. [MINOR] Three orders of client registration, and "shared per issuer"

**Where:** L15 §1 ("CIMD first, pre-registered, DCR fallback"); L15 §5.8 ("first match wins: 1.
Pre-registered 2. CIMD 3. DCR 4. BYO"); L16 §2.1 (`oauth-mcp` "CIMD → pre-registered → DCR"); L16
§5.4 ("OAuth client registrations … are shared per issuer") against L15 §5.8 item 3 ("other
servers of the same issuer register their own").

**Fix:** L15 §5.8 is the order; L15 §1 and L16 §2.1 copy it. L16 §5.4 reads "shared as L15 §5.8
binds them (catalogue clients per bound resource, DCR clients per server origin)".

### 23. [MINOR] `ihg_` is not registered, and two host-grant actions have no procedure

**Where:** L16 §2.2 (`ihg_<ulid>`), §9 item 6 ("'Hosts' row … with Revoke"), §5.11 ("stays
`revoke_owed` until the user confirms"); L00 §4.1 registry (no `ihg_`); L16 §11 Contracts (not
requested).

**Fix:** L00 §4.1 Integrations row adds `ihg_` integration host grant. L16 §3.2 adds
`integrations.revokeHostGrant { id, accountId, grantId }` and
`integrations.confirmHostGrantRevoked { grantId }`, both `local-only`; §11 lists them.

### 24. [MINOR] Revoking the "just-minted" token on a duplicate add can revoke the existing account

**Where:** L16 §4.2 ("`external_id` already connected (new/add) → `failed`
`integrations.account_exists` (token revoked if just minted)"), AC 3; §5.11 "Revocation"
("removing the last install that uses it"); §11 Spikes (only "whether revoking the initial
(superseded) refresh token … revokes the whole token family").

**Problem:** Some vendors revoke the whole authorisation of a client for a user when any of its
tokens is revoked. There, a user who picks the same Google account in "Add account" loses the
connected account, and removing a host install's grant disconnects the desktop.

**Fix:** §4.2: on a duplicate the new credential is adopted by the existing account (as a
reconnect) and the flow ends `completed` with that `accountId`; nothing is revoked. §11 Spikes:
the m5-verify record also states whether revoking one grant revokes sibling grants of the same
client and user; where it does, the host grant's `revocation` is `manual`. AC 3 follows.

### 25. [MINOR] A vendor tool that matches no catalogue scope

**Where:** L16 §5.5 ("`read` exposes tools of enabled scopes with `access: 'read'`; `write`
exposes all enabled scopes' tools"), §2.1 `scopes[].tools` (glob patterns).

**Fix:** §5.5: a tool matched by no scope is not exposed to any agent and is listed in the drawer
as "not covered by a permission" (deny by default, L00 principle 7). AC 16 gains the case.

### 26. [MINOR] The account state machine lacks the "vendor MCP down" transitions

**Where:** L16 §6 row "Vendor MCP down" ("3 consecutive failures, then `error`"; "automatic
recovery on the next success"), §2.2 reason `unreachable`; §4.1 (no such rows; `error` leaves only
by reconnect or `checkAccount`).

**Fix:** §4.1 adds `connected` + 3 consecutive transport failures → `error` (`unreachable`, no
inbox item) and `error` (`unreachable`) + a successful call or probe → `connected`.

### 27. [MINOR] Trello's `authorize-token` return does not fit the L15 loopback listener

**Where:** L16 §5.2 Trello row ("the token returns to the loopback page"); L15 §5.8 (the listener
"answers any request without the flow's exact `state` with 400"; "a static page … and no script").

**Problem:** This flow is not an authorization-code flow: there is no `state` to match, and a token
returned in a URL fragment never reaches a listener that serves no script. The row is gated
`m5-verify`, but the conflict is between two Koda texts.

**Fix:** L16 §5.2: the Trello path is "the user authorises on trello.com and pastes the token it
shows into the Secure Form" (`token` with the guide), unless the spike records a return that
carries a query parameter and a `state` equivalent.

### 28. [MINOR] Stale statements left by earlier fixes

**Where and fix:**

- L15 §7 row "MCP App exfiltration or privilege use" ends "never on devices (§5.13)"; §5.13
  renders them on paired devices. Delete the clause.
- L03 §5.11 table row "Headers" ("no cookies, no auth" for "all consumers") against `mcp-oauth`,
  which must POST form bodies, may send a BYO client secret and sends the RFC 7592 registration
  token. L03: the row excepts `mcp-oauth`, which sends only what L15 §5.8 defines.
- L03 §5.11 last sentence of the loopback paragraph ("Browser navigation (L23) applies the address
  rules in its request route handler") against L23 §5.1 (the proxy; `context.route` only for
  schemes). L03: "through its proxy listener (L23 §5.1, L09 §5.11)".
- L23 §7 row "Secrets leak through screenshots" ("frames never leave the machine except to the
  model provider") against §3.1 (`computer.live`, `computer.sessions.frames` for paired devices)
  and §5.11 (host frames mirrored). Reword to name those two paths.
- L23 §5.10 ("the event keeps its record with `frame: null`") against the append-only log (L00
  principle 3) and AC 14 ("references frames that exist"). Reword: the blob is released and the
  frame resolves as "no longer kept"; AC 14 says "exist or were released by thinning or retention".

### 29. [MINOR] Guarantees with no acceptance criterion

**Where and fix (add one AC each):**

- L15: URL-mode elicitation never opens by itself (§5.11); step-up on `403 insufficient_scope`
  puts the run in `waiting_input` (§5.8); the kill switch stops every server (§3.4); an `oci`
  server runs by digest with `--network none` (§5.1); `mcp.testDraft` for stdio shows the consent
  summary first (§5.2); static header values go only to the configured origin (§5.8).
- L16: the 6-hourly probe and `token_expiring` (§5.6, §4.1); `sso_required` cleared by
  `checkAccount` (§5.6); a second `startConnect` cancels the first (§4.2); the 10-account limit
  (§5.10); `setAllowOnHosts` risk text before the copy to an autonomous host (§5.11).
- L23: `upload` and `system` always ask (§5.5); a profile in use cannot be deleted or cleared
  (§3.1); three out-of-bounds coordinates end the session (§6); frame thinning above 500 MB
  (§5.10); a Core crash leaves pending `pointer`/`keyboard`/`credential` calls "outcome unknown"
  (§6); `computer.stop` from a paired device ends a desktop session (§3.1, §7); the `uinput`
  opt-in statement (§5.4).
