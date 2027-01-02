# L23 — Computer use and browser

Status: **browser use** ships in M9 as beta. **Desktop use** ships in M9 labelled **Experimental —
not verified on real machines** until every desktop item of the manual checklist (L28 §9: M7, M8,
M9) passes on macOS and Windows; the label is a feature-flag property, not copy, and is removed
only by a release that records the checklist evidence.

## 1. Purpose and scope

Covers how an agent operates a web browser and, separately, the user's desktop: the tools it gets,
which model features they map to, browser profiles, the take-over hand-off, filling credentials
from the vault, screenshots and coordinate scaling, the input driver, macOS permissions, the
always-visible indicator, the global stop hotkey, per-action-class approval, how a session is
recorded, and computer use on SSH hosts (§5.11).

Not covered: the generic approval engine and risk evaluation (L09), the session event log and run
states (L06), the vault and secret records (L03), artifact storage of downloads (L14), the model
capability catalogue (L04), process supervision and the pid table (L01), the setting keys (L26),
how blobs and frames reach paired devices (L24).

Screens served: chat (`work` blocks, `decision` blocks, the take-over card, a new computer-session
card), the agent editor (Permissions → browser profile), Settings (group "Computer use" under
General), the status bar (Agents popover shows "controlling the screen"), the inbox (needs-you items
for take-over and permissions).

## 2. Data model

All tables in `koda.db` (L02). IDs and times per L00 §4.1.

### 2.1 `browser_profiles`

| Column         | Type    | Null | Default                 | Notes                                                                                                               |
| -------------- | ------- | ---- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`           | TEXT    | no   | —                       | PK, `bpr_`. The folder is `browser-profiles/<id>` under the data directory of its machine and is not stored (R4492) |
| `kind`         | TEXT    | no   | —                       | `shared` \| `agent` \| `named`                                                                                      |
| `name`         | TEXT    | yes  | NULL                    | 1–60 chars; only for `named`. The screens name the others after the agent or with the text "Shared" (R4493)         |
| `name_key`     | TEXT    | yes  | NULL                    | the name, trimmed, NFKC and lower case                                                                              |
| `agent_id`     | TEXT    | yes  | NULL                    | FK `agents.id` ON DELETE CASCADE; only for `agent`                                                                  |
| `host_id`      | TEXT    | yes  | NULL                    | always null: the profiles of a host are in the database of its Core (§5.11, R5041)                                  |
| `engine`       | TEXT    | no   | `'playwright-chromium'` | `playwright-chromium` \| `chrome` \| `msedge`                                                                       |
| `size_bytes`   | INTEGER | no   | 0                       | refreshed on context close                                                                                          |
| `created_at`   | INTEGER | no   | —                       |                                                                                                                     |
| `last_used_at` | INTEGER | yes  | NULL                    |                                                                                                                     |

Indexes, each with `IFNULL(host_id,'')`: unique `agent_id` where `kind='agent'`, one row where
`kind='shared'` (the Core creates the one of the desktop when it starts, and that of a host at the
first browser use there), and unique `name_key` where `kind='named'`. An agent that runs on the
desktop and on a host has one `agent` profile on each.

A restored row keeps its name and reports `missing` until the profile is used and its folder exists
again. The folder is not part of a backup.

### 2.2 `computer_sessions`

One row per contiguous use of a browser context or the desktop by one run.

| Column             | Type    | Null | Default      | Notes                                                                                                                                                         |
| ------------------ | ------- | ---- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | TEXT    | no   | —            | PK, `cus_`                                                                                                                                                    |
| `kind`             | TEXT    | no   | —            | `browser` \| `desktop`                                                                                                                                        |
| `run_id`           | TEXT    | no   | —            | FK `runs.id`; index                                                                                                                                           |
| `session_id`       | TEXT    | no   | —            | FK `sessions.id`; index                                                                                                                                       |
| `agent_id`         | TEXT    | no   | —            | FK `agents.id`                                                                                                                                                |
| `profile_id`       | TEXT    | yes  | NULL         | FK `browser_profiles.id`; browser only                                                                                                                        |
| `display_id`       | TEXT    | yes  | NULL         | desktop only; OS display id                                                                                                                                   |
| `host_id`          | TEXT    | yes  | NULL         | the host whose browser or screen is used (§5.11); null = this computer                                                                                        |
| `driver`           | TEXT    | no   | —            | `native:anthropic` \| `native:openai` \| `native:google` \| `generic` \| `playwright`                                                                         |
| `input_backend`    | TEXT    | yes  | NULL         | desktop only: the `InputDriver` used (§5.4, §5.11): `robotjs` \| `wayland-portal` \| `uinput` \| `koda-desk`                                                  |
| `state`            | TEXT    | no   | `'starting'` | §4.1                                                                                                                                                          |
| `pause_cause`      | TEXT    | yes  | NULL         | `user_input` \| `display_changed`; set exactly while `paused` (R4493)                                                                                         |
| `takeover`         | TEXT    | yes  | NULL         | JSON `{ reasonKey, url?, requestedAt, expiresAt }`; set exactly while `taken_over`                                                                            |
| `end_reason`       | TEXT    | yes  | NULL         | `completed` \| `stopped_by_user` \| `hotkey` \| `user_input` \| `timeout` \| `action_limit` \| `failed` \| `run_ended`; set exactly when `ended`              |
| `ask_every_action` | INTEGER | no   | 0            | 1 when the run is tainted by a source other than this session's own observation (at start or later, L09 §5.15): every `pointer`/`keyboard` action asks (§5.5) |
| `grants`           | TEXT    | no   | `'[]'`       | JSON array of `{ class, domain? }` granted "for this session" (§5.5, R4448); empty while `ask_every_action` is 1                                              |
| `action_count`     | INTEGER | no   | 0            |                                                                                                                                                               |
| `frame_count`      | INTEGER | no   | 0            | screenshots stored                                                                                                                                            |
| `frame_bytes`      | INTEGER | no   | 0            |                                                                                                                                                               |
| `started_at`       | INTEGER | no   | —            |                                                                                                                                                               |
| `ended_at`         | INTEGER | yes  | NULL         |                                                                                                                                                               |

Indexes: `(state) WHERE state <> 'ended'` — the live set, and one unique row of kind `desktop` that has
not ended for each machine (§5.7).

### 2.3 Session events (L06 log, not tables)

Every action is a session event so the session can be replayed and audited. Payload version 1.

| Event                                  | Payload                                                                                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `computer.started`                     | `{ computerSessionId, kind, driver, profileId?, display?: {id, widthPx, heightPx, scale} }`                                                       |
| `computer.action`                      | `{ computerSessionId, n, class, action, params, result: 'ok'\|'denied'\|'error', errorCode?, beforeFrame?: blb_, afterFrame?: blb_, durationMs }` |
| `computer.takeover_requested`          | `{ computerSessionId, reasonKey, url? }`                                                                                                          |
| `computer.takeover_ended`              | `{ computerSessionId, by: principal, afterFrame: blb_ }`                                                                                          |
| `computer.paused` / `computer.resumed` | `{ computerSessionId, cause }`                                                                                                                    |
| `computer.ended`                       | `{ computerSessionId, reason }`                                                                                                                   |

These names replace the placeholder `computer.event`, which no version wrote (R4447). `params` never
contains secret values: a vault fill records `{ ref, credentialId, field }`; a typed
string is recorded in full only when it came from the model (it is already in the transcript).
Frames are blobs (`blb_`, WebP quality 80) referenced from the event; L14 refcounts them.

### 2.4 Settings

The `computer.*` keys (browser on/off, engine, headless, desktop on/off, frame retention, and the
ranged limits of §5.1, §5.4, §5.7 and §5.8: `computer.browser.contextIdleMinutes`,
`computer.desktop.typeDelayMs`, `computer.desktop.maxSessionMinutes`,
`computer.desktop.maxActions`, `computer.browser.maxSessionMinutes`,
`computer.browser.takeOverMinutes`) are declared in the L26 registry (L26 §5.1), which holds their
defaults and ranges. The browser's 1,000-action limit per session is fixed. The stop hotkey is the global shortcut
`stop-computer-use` in the L26 shortcut catalogue (L26 §5.4); there is no separate setting key.

## 3. Contract

### 3.1 Queries, commands and streams

| Name                           | Shape   | Input → Output                                                                                                                                                                                                                                                                                                                                                                                                      | Principal                             | Errors                                                  |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------- |
| `computer.status`              | query   | `{}` → `{ browser: {enabled, engine, engineInstalled, installable, installFailed?, installing?: {pct}, channels}, desktop: {enabled, experimental: true, platformSupport, permissions: {screen, accessibility}, hotkeyRegistered, needsRelaunch}, live: ComputerSessionView[] }`. `installable` is false in a build without a browser for this platform, and `channels` lists the installed Chrome and Edge (R4495) | remote-allowed                        | —                                                       |
| `computer.sessions.list`       | query   | `{ conversationId?, runId?, cursor? }` → page of `ComputerSessionView`                                                                                                                                                                                                                                                                                                                                              | remote-allowed                        | —                                                       |
| `computer.sessions.frames`     | query   | `{ computerSessionId, cursor? }` → page of `{ n, at, class, action, result, hadPicture, frame: blb_ \| null }`, one for each action in order. `hadPicture` is false for an action that never had a picture (a denied one, for example); with true and a null `frame` the picture is no longer kept (§5.10, R5207)                                                                                                   | remote-allowed (scope `observe`, L24) | `computer.not_found`                                    |
| `computer.live`                | stream  | `{ computerSessionId }` → `{ jpeg: bytes, at, widthPx, heightPx }`, ≤ 640 px wide at ≤ 2 fps and never stored (R4495); sends nothing while the session is `taken_over`                                                                                                                                                                                                                                              | remote-allowed (scope `observe`)      | `computer.not_found`, `computer.ended`                  |
| `computer.takeover.view`       | stream  | `{ computerSessionId }` → `{ jpeg: bytes \| null, at, widthPx, heightPx, dialog?: { id, kind, text, defaultText? }, fileRefused? }` (CDP screencast of the taken-over page, §5.8); the bytes are null for a second viewer (R4452), which gets no `dialog` and no `fileRefused` either (R5225); never stored, logged or mirrored                                                                                     | local-only                            | `computer.not_taken_over`                               |
| `computer.takeover.input`      | command | `{ computerSessionId, inputId, event: { kind: 'mouse' \| 'key' \| 'wheel' \| 'text' \| 'dialog', … } }` → `{ ok }` (forwarded as CDP `Input.*`; `dialog` is `{ id, accept, text? }`, the answer to an open dialog, R5225); never stored, logged or mirrored                                                                                                                                                         | local-only                            | `computer.not_taken_over`                               |
| `computer.stop`                | command | `{ computerSessionId? }` (absent = stop all) → `{ stopped: number }`                                                                                                                                                                                                                                                                                                                                                | remote-allowed                        | —                                                       |
| `computer.takeover.done`       | command | `{ computerSessionId }` → `ComputerSessionView`                                                                                                                                                                                                                                                                                                                                                                     | remote-allowed                        | `computer.not_taken_over`                               |
| `computer.resume`              | command | `{ computerSessionId }` (after a pause) → view                                                                                                                                                                                                                                                                                                                                                                      | local-only                            | `computer.not_paused`                                   |
| `computer.permissions.check`   | command | `{}` → `{ screen, accessibility }` each `granted \| stale \| denied \| not-determined \| restricted \| unsupported` (`stale`: §5.4). The answer goes to every window through topic `computer` (R4833)                                                                                                                                                                                                               | local-only                            | —                                                       |
| `computer.permissions.request` | command | `{ kind: 'screen' \| 'accessibility' }` → `{ openedSettings: boolean, relaunchRequired: boolean }`                                                                                                                                                                                                                                                                                                                  | local-only                            | —                                                       |
| `computer.browser.install`     | command | `{}` → `{ ok: true }`, progress on change feed topic `computer`                                                                                                                                                                                                                                                                                                                                                     | local-only                            | `computer.install_failed`                               |
| `browser.profiles.list`        | query   | `{}` → `BrowserProfileView[]`                                                                                                                                                                                                                                                                                                                                                                                       | remote-allowed                        | —                                                       |
| `browser.profiles.create`      | command | `{ name }` → view                                                                                                                                                                                                                                                                                                                                                                                                   | local-only                            | `browser.profile_name_taken`                            |
| `browser.profiles.rename`      | command | `{ id, name }` → view                                                                                                                                                                                                                                                                                                                                                                                               | local-only                            | `browser.profile_name_taken`, `browser.profile_builtin` |
| `browser.profiles.clearData`   | command | `{ id }` → view (refused while any context uses the profile)                                                                                                                                                                                                                                                                                                                                                        | local-only                            | `browser.profile_in_use`                                |
| `browser.profiles.delete`      | command | `{ id }` → `{ ok }`                                                                                                                                                                                                                                                                                                                                                                                                 | local-only                            | `browser.profile_in_use`, `browser.profile_builtin`     |

Stored frames are blob ids. The desktop renderer shows them through `koda-frame:` (L01 bridge
`frames.resolve`); paired devices read them with `blobs.read` (L14) over `/rpc` under the device
scope L24 assigns, never through a custom protocol.

### 3.2 Tools (registered in L08 §5.10, which owns their names and risk classes)

Browser tools (driver `playwright`):

| Tool                                                                                                                | Action class |
| ------------------------------------------------------------------------------------------------------------------- | ------------ |
| `browser_open { url }`, `browser_back {}`                                                                           | `navigate`   |
| `browser_snapshot {}` → ARIA snapshot with element refs                                                             | `observe`    |
| `browser_screenshot { fullPage? }`                                                                                  | `observe`    |
| `browser_extract { ref? }` → Markdown                                                                               | `observe`    |
| `browser_click { ref }`, `browser_hover`, `browser_select { ref, values }`, `browser_scroll`                        | `pointer`    |
| `browser_type { ref, text, submit? }`, `browser_press { keys }`                                                     | `keyboard`   |
| `browser_fill_secret { ref, secret_ref, field? }` (`field`: `username` \| `password` \| `totp` for a `login` entry) | `credential` |
| `browser_upload { ref, artifactId \| attachment: { message_id, ord } }`                                             | `upload`     |
| `browser_download { ref }` → `art_`                                                                                 | `download`   |
| `browser_tabs { op: list \| open \| switch \| close }`                                                              | `navigate`   |
| `browser_take_over { reason, kind? }`                                                                               | `takeover`   |

Risk classes of every tool are L08 §5.10's (the tool catalogue owns them); the action class above
drives §5.5's approvals. No browser tool takes a profile: the profile of a browser session is the
agent's `browserProfile` setting (§5.2), resolved by the Core at the session's first browser tool,
so a model can never choose another profile's sign-ins.

A ref is `s<snapshot>e<number>`, such as `s3e12`, with the number of the frame between the two for an
element of a frame. The snapshot number counts up for the whole Core, so a ref of an older snapshot,
of another tab or of nobody is known as such (R4450). A page can hold text that looks like a ref: only
the attributes that the browser writes behind the name of a node count.

Desktop tools: when the active model profile has `computerUse` set (L04), the provider-native
tool is declared (`computer_toolset_20260801` for Claude 5.x; `{ type: 'computer' }` on the OpenAI
Responses API) and its actions are translated 1:1 to the driver. Otherwise Koda declares its own
`computer` tool with actions `screenshot, zoom, cursor_position, move, click, double_click,
right_click, drag, scroll, type, key, wait` — same coordinates contract (§5.3).
Its other arguments are `coordinate`, `to` (the end of a drag), `region` (zoom), `text`, `keys`,
`scroll { direction, amount }` and `seconds` (wait). The first call of a run without a desktop session
starts one and returns the picture of the screen. It does nothing else, because the model has not seen
the screen (R4591). Gemini's
provider-native `computer_use` tool is declared once the M8 spike records its model IDs and
request shape in the L04 capability catalogue (`computerUse`); until then Gemini models get Koda's
own `computer` tool above, so desktop use works with them either way. Desktop action classes: `observe` (screenshot, zoom, cursor_position, wait),
`pointer`, `keyboard`, `system` (key chords in the system list §5.6, launching or quitting apps).

### 3.3 Domain events

Emitted: `computer.session_started`, `computer.session_ended`, `computer.takeover_requested`,
`computer.takeover_ended`, `computer.permission_missing`, `computer.user_input_detected`,
`browser.profile_changed`. Consumed: `run.cancelled`, `run.paused`, `run.completed`, `run.failed`
(end the computer session), `approval.resolved` (L09), `session.tainted` (L09; sets
`ask_every_action` unless its only source is this computer session, §4.1), `agent.deleted` (delete its agent profile). Names follow the L18 §2.6
catalogue.

## 4. State machines

### 4.1 Computer session

| State \ Event       | `ready`  | `action` | `needs_approval`    | `approved` | `denied`                      | `tainted` | `takeover_requested` | `takeover_done` | `user_input` | `display_changed` | `resume` | `stop` / hotkey | `limit`           | `run_ended` | `error` |
| ------------------- | -------- | -------- | ------------------- | ---------- | ----------------------------- | --------- | -------------------- | --------------- | ------------ | ----------------- | -------- | --------------- | ----------------- | ----------- | ------- |
| `starting`          | `active` | —        | `awaiting_approval` | —          | `ended`                       | same      | —                    | —               | —            | same (late)       | —        | `ended`         | —                 | `ended`     | `ended` |
| `active`            | —        | `active` | `awaiting_approval` | —          | —                             | same      | `taken_over`         | —               | `paused`     | `paused`          | —        | `ended`         | `ended`           | `ended`     | `ended` |
| `awaiting_approval` | —        | —        | —                   | `active`   | `active` (tool gets `denied`) | same      | —                    | —               | —            | same (late)       | —        | `ended`         | `ended`           | `ended`     | —       |
| `taken_over`        | —        | rejected | —                   | —          | —                             | same      | —                    | `active`        | —            | same (late)       | —        | `ended`         | `ended` (timeout) | `ended`     | —       |
| `paused`            | —        | rejected | —                   | —          | —                             | same      | —                    | —               | —            | same (late)       | `active` | `ended`         | `ended`           | `ended`     | —       |

`—` means the event cannot occur in that state and is ignored; "rejected" means the agent's tool
call returns `computer.taken_over` or `computer.paused`; "same" means the state does not change;
when the taint's source is not this session itself (source other than
`{ kind: 'computer', ref: <this cus_> }`), `ask_every_action` becomes 1 and `grants` is emptied. The
session's own observations (§5.1) taint the run but leave `ask_every_action` at 0 (§5.5).

"same (late)" means that the change of the screens is remembered. When the question is over, when the
person gives the screen back or resumes, the session that would become `active` goes to `paused` with
`display_changed`, whatever the answer was. The action that was allowed does not start, and its call
returns `computer.paused` (R5195). A resume reads the screens again, so only a change after that
counts.

Triggers: `action`, `needs_approval`, `takeover_requested`, `limit`, `error` — the Core (on the
agent's tool call); `approved`/`denied` — the answering principal (L09, first answer wins);
`tainted` — L09 `session.tainted`; `takeover_done` — `local-desktop` or a device with scope `chat`;
`user_input` — the input watcher (§5.7) or the display watcher; `resume` — `local-desktop` only
(`computer.resume`); `stop` — any principal with `computer.stop`, the hotkey, the indicator button
(both handled by main first, §5.7) or the run being stopped. `ended` is terminal. While
`awaiting_approval` or `taken_over`, the run is in `waiting_approval` / `waiting_input` (L06).

An action refused by the self-target rule (§5.7) returns `computer.self_target` to the model and
leaves the state unchanged.

A refused start approval ends the session with `stopped_by_user`, and one that nobody answered in
time with `timeout` (R4530). The first call that meets a pause waits with its run (`waiting_input`)
until the person decides, and still returns `computer.paused`: the screen is not the one that the
model saw. Other calls of the session fail at once (R4531).

The run events of §3.3 are stored and have no live subscriber, so the Core reads the rows of the run,
of its approvals and of its taint after each change of the feed while a session lives. A paused run
ends its desktop session, because nobody leaves the screen to a run that stands still. A browser
session waits for its run (R4534).

### 4.2 Browser engine install

`absent → installing → installed`; `installing → failed → installing` (retry, user-triggered);
`installed → absent` when the folder is deleted, its revision marker does not match the pinned
`playwright-core` revision, or the executable fails to launch (§5.1).

## 5. Rules and limits

### 5.1 Browser runtime

- Library: `playwright-core` at the version of `@playwright/test`, so CI tests the revision that people
  install (R4441), imported only inside `core/computer`. The Core launches the browser
  with `chromium.launchPersistentContext(profile.dir, { headless, channel?, viewport: 1280×800,
acceptDownloads: true, downloadsPath: userData/browser-downloads/<context id>/ })` — a Core temp
  directory per context, emptied when the context closes and at boot.
- **Downloads.** Only a `browser_download` call saves a file. The Core waits for the download that
  call starts, checks its size against L14's per-file cap (larger → cancelled,
  `browser.download_too_large`), moves it from the context's temp directory into the **calling run's**
  file root (`<agent output dir>/downloads/`, or for an external-instruction run the R90 root
  `<outputDir>/external/<cnv_id>/downloads/`), creates the artifact, and records `path + sha256` in
  L09's `tainted_files` through `Taint.markFile(realpath, sha256, runId, hostId?)` (L09 §3.2, §5.15
  effect 5), because the bytes come from a page (the browser session's own observation has already
  tainted the run, §5.5). A download no tool
  call asked for (started by a page script or a navigation) is cancelled and leaves no file. Runs
  sharing a context therefore each receive their own downloads.
- A link to another http(s) document is followed by an element that Koda makes outside the document,
  so no script of the page sees a click. Such a download is `write` alone (R4589), and L09 judges its
  address as it does for `browser_open` (L09 step 23).
- **A followed link never becomes the page (R5221).** The browser ignores the wish for a file when the
  address is on another site, and would open it in the tab. So the Core holds the requests of that
  document while it follows. Each address of a chain of redirects is judged like the first one before it
  is asked. The answer of the person to this call covers them, and without one an address that would
  need a question is refused. A page of another site, an error status and a missing answer are refused
  before the tab leaves: `browser.download_failed`, with a detail that says so. Everything else arrives
  as a file. A click of `browser_download` or `browser_upload` that gives no file did click, and the
  error says that. An error after an address was asked names the hosts of the chain, also when the kill
  switch ended it. A value of the vault in a host is covered.
- **Nothing else moves while Koda follows (R5230).** The link of Koda has an absolute address and opens in
  its own document, so `<base target>` and `<base href>` of the page say nothing about it. The site gets
  the referrer of an ordinary click, with the referrer policy of the link of the page, because sites
  that keep files look at it. The page hears nothing: Koda is in the document before the page is and
  keeps `navigate` and `beforeunload` from it. Every other document that a frame of the page or a new
  tab asks for in this time waits, and goes on after the file is known. In a document where a listener
  of the page can have come first, it is refused instead. Only the download whose address is the last
  one of the chain is the file.
- **The file of a click (R5232).** After the click of `browser_download`, only a download that began in a
  frame of the same site counts, or one in a new tab when only that site opened a tab. Every other one
  is dropped. Limit: a frame of another site that sends the whole tab to a file in this moment looks
  like the page itself. The answer names the file, and its bytes are data in any case.
- A button, a link
  that runs a script, and a link whose words or form say more (§5.5) are clicks too: they get `computer`
  and the classes of those words beside `write`, and the person is asked as for a click.
  The address of such a link is a part of the question (R5190). The download follows that address and
  no other. When the link has another one right before the act, or is no such link any more, nothing
  is followed or clicked and the answer is `browser.stale_ref` with the page as it is now.
- The name that the server gives is cleaned (R4590): its last part only, without control characters,
  leading dots, the characters and device names of Windows, and at most 200 bytes. A name that is taken
  gets a number, also between two runs at the same moment, so a download never replaces a file. A file
  of a kind that L14 does not keep fails with `browser.download_failed` and is not saved. The transfer
  stops as soon as it is over the limit.
- Engine: Playwright's Chromium is **not** in the installer (L29 §5.1); it is downloaded on first
  use into `userData/ms-playwright` (`PLAYWRIGHT_BROWSERS_PATH`) with progress shown in chat and
  Settings. Reason: it adds ~170 MB per platform to every download for a feature many users never
  open. Users with Chrome or Edge installed may pick `chrome`/`msedge` instead and skip the
  download.
- Download mechanism (edge4#18): the archive is pinned like every other downloaded executable.
  L29 §5.10's `release.yml` downloads Playwright's Chromium archive for every desktop and host
  platform at the revision pinned by the bundled `playwright-core`, records `{ platform, revision,
url, mirrorUrl, size, sha256 }` per platform in the build manifest (`browserBuilds`) and attaches
  the archives to the release as a mirror. Koda downloads the archive itself (Playwright's CLI is
  not the downloader): the Core streams it from `url`, falling back to `mirrorUrl`, through the L09
  egress proxy into a temporary file under `userData`, checks size and SHA-256 against
  `browserBuilds`, then unpacks it into `PLAYWRIGHT_BROWSERS_PATH` in Playwright's layout
  (`chromium-<revision>/` plus its marker file), with progress on the `computer` topic. Any
  mismatch deletes the temporary file and the folder and fails with `computer.install_failed`;
  only a server that does not give the whole file is asked again, with its mirror, after 2, 8 and
  30 seconds (§7). After any other failure the same pin is never retried automatically (a new pin
  arrives only with an app update; the user may retry, which downloads again from scratch). After
  unpacking, the revision marker must equal the pinned revision and the executable must launch and report a version, else the same failure.
  A build without a `browserBuilds` entry for the platform offers only `chrome`/`msedge`.
- What the archive may hold (R4524). Size and SHA-256 of the whole file are right before the first
  entry is read. An absolute name, `..`, a backslash, a name that is there twice, and more bytes or
  entries than the limit end the installation with `reason: 'unpack'`. Links are refused on Linux and
  Windows. An archive for macOS may hold them, because a framework needs them, and the platform of the
  pinned build decides that, not the archive. Such a link is relative, has at most 1,024 bytes, stays
  inside the folder at each part of its path and ends at a real entry within 8 steps. No other entry
  has a path through a link, the links are made last, and the real path of each is checked again.
  The rules have tests with small archives on Linux. **The real archive for macOS is not verified
  here**; it needs a Mac.
- The marker file `INSTALLATION_COMPLETE` holds the revision. A folder without it, or with another
  revision, is not an engine. A finished installation removes the folders of older revisions.
- One persistent context per profile at a time (Chromium's own profile lock). Runs that share a
  profile share the context and get their own pages; each run may hold ≤ 4 pages.
- ≤ 3 contexts open at once across the app. A fourth run needing a different profile is held with
  reason `computer-busy` until one closes. Inside the Core this is the error `computer.busy`, which
  the engine turns into the hold and no model or client reads (R4498). A browser that no run uses does
  not hold a place: the one unused for longest closes at once for the fourth profile (R4523).
- A context closes after setting `computer.browser.contextIdleMinutes` with no action from any run,
  and on app quit. A context with a session in `taken_over` or `awaiting_approval` is not idle (the
  person is using it or deciding), so the timer starts only after that session leaves those states.
- The browser process is spawned in its own process group and registered in the pid table (L01) so
  boot reaps orphans. A window on Linux gets the path of the X authority file, and a headless browser
  no display at all (L03 §5.5, R4499). Its pid is also reported to main so the stop path can kill it (§5.7).
- **Network guard (edge3#21).** All browser traffic goes through a Koda loopback proxy, a
  dedicated listener of the L09 egress proxy (L09 §5.11) per context: the browser is launched with
  `--proxy-server=http://127.0.0.1:<port>` and no bypass list (`--proxy-bypass-list=<-loopback>`,
  so loopback is proxied too), and the context with `serviceWorkers: 'block'`. HTTP, HTTPS
  (`CONNECT`) and WebSocket connections — including those of subresources, workers and redirects —
  all reach the proxy, which resolves the name itself and applies the address rule **at connect
  time on the IP it connects to**: refused when the address is loopback (127.0.0.0/8, ::1), private
  (RFC 1918, fc00::/7) or link-local (169.254/16, fe80::/10). A link-local, metadata or unspecified
  address is always refused (L03 §5.11, R4521). The others pass when the session is a coding
  session whose worktree has that port detected (L20) or the agent's egress rules allow the host
  (L09). Runs on one profile share the listener, so such an address is open only while every run with a
  page in the context may reach it, and it means the same port for each of them (R4497, R4852). Only an egress entry or a `host` rule that the person made
  allows it, never the list that Koda brings and never an "Allow once" (R4525). Loopback ports owned by Koda (remote server, OAuth callback listeners, the CLI bridge, the
  webhook listener) are refused even then. Because the check and the connection use the same
  resolved address, DNS rebinding cannot pass it. A refused connection fails the request; the tool
  returns `browser.url_blocked` with the host when the refused request was a document.
  - `context.route('**/*')` remains only for schemes: `file:`, `chrome:`, `devtools:`,
    `javascript:` and `data:` documents are refused (`browser.url_blocked`).
  - QUIC is disabled (`--disable-quic`) so no UDP path bypasses the proxy.
  - **Proof of the proxy (R5224).** A policy of the computer wins over the switch, and then no rule of
    this list would hold. So after each launch and before the first page of an agent the browser loads
    `http://koda-<random>.invalid/`. Only the listener of this context can answer it, once, and it
    never asks the network. Without that answer the browser is closed and the start fails with
    `browser.page_failed` (reason `proxy`), whose text tells the person about the policy.
  - WebRTC (edge4#17): the browser is launched with
    `--force-webrtc-ip-handling-policy=disable_non_proxied_udp` and
    `--webrtc-ip-handling-policy=disable_non_proxied_udp`; for the `chrome` and `msedge` channels,
    whose user policy can override command-line flags, Koda also writes the profile preference
    `webrtc.ip_handling_policy = "disable_non_proxied_udp"` (and an empty
    `webrtc.udp_port_range`) into the profile's `Preferences` file before each launch, beside the
    switches; managed policy is machine-level and needs administrator rights, so Koda does not
    use it. Whether Chrome and Edge honour the preference needs a computer with them and is in the
    manual checklist (`docs/research/spikes/browser-channels-webrtc.md`). In Chromium 159 the
    second switch and the preference each work alone and the first has no effect. ICE then gathers no host or server-reflexive candidate and
    sends media and data only over a proxied TCP TURN relay, which reaches the proxy like any other
    connection and is subject to the same address rule. **No UDP leaves the browser.** The same
    flags and policy apply to host browsers (§5.11).
- Content shown by a computer session is untrusted (L09 taint): any `observe` result taints the
  run — browser snapshots, screenshots and extracts, and desktop `screenshot` and `zoom` — with
  source `{ kind: 'computer', ref: <cus_id> }` (L09 §5.15, L08 §5.10 `taint` on these rows). A
  desktop screenshot can show a mail client or a web page, so it taints exactly as a page does.
- **Reading a page (R5180).** What decides about an action is read in the isolated world of the
  document: the focus, the texts of an element, its form, its link, its kind of field and whether it can
  be changed. That world has the nodes of the page and none of its JavaScript, so a changed prototype
  answers nothing. Names in the markup count for nothing either (`<img name="activeElement">`), because
  each reading goes through the prototype of the node. The frame of an element comes from the browser,
  and the document of the element confirms it. An element that moved to another document is stale. A
  reference is about an element of a document: when the page only changes its address (`pushState`,
  `#part`), it stays good, and a new document ends all of them (R5222). The address stays in the
  binding of an approval where it was in the question. The
  text itself stays a word of the page: this rule says that the Core reads the right word, not that the
  word is true.
- **Writing into a page (R5181, R5182).** `browser_type` and `browser_fill_secret` set the value on the
  field itself, in the isolated world of its document, and tell the page with `input` and `change`. No key
  is pressed, so who has the focus does not matter. For pages that wait for a key, `keydown` and `keyup`
  go with it. Their key is `Unidentified`, and they never say a character (R5226). A field takes at most its
  `maxlength`. A field that is disabled, hidden or no field for text, and a text that the field empties,
  are refused. What the page does at these events counts too: a field that is empty or has its old text
  after them, and a list that lost the choice of `browser_select`, are an error (R5231). An editor
  (`contenteditable`) has no value to set. Its document inserts the text at the
  editor itself, so no other document gets a part of it (R5220). Then the Core reads what the editor
  shows, for up to a second. Only white space and signs of no width may differ from the text. An editor
  that shows its old text or another one, such as one that takes only real keys, is
  `tool.invalid_input` with `browser_take_over` as the way out (R5231). For the Enter of `submit` and for
  `browser_press` the element must hold the focus right before, and every other document of the page
  refuses keys and text meanwhile.
- **The element says that it got it (R5229).** A key or a click is a success only when the document that was
  judged recorded a trusted `keydown` or `pointerdown` at the element. A key that makes a character also
  needs its `keypress`, unless the page stopped the `keydown`. The silence of the other documents is no
  proof, because a page can listen before Koda and tell nobody. The record is made in the isolated
  world, by a listener that is there before any script of the page, and it goes to the Core at once, so
  it outlives a document that the key sends away. What the page does with the key is its own matter.
  Without the record the answer is `browser.stale_ref`. When a document refused the event before anybody
  got it, the error says that no part of the page acted on it. In every other case the error says that Koda pressed or clicked and that
  another part of the page can have acted on it. A run gets a new page only after Koda is in it.
- **The guard comes back (R5220, R5229).** `document.open()` takes every listener of a document away and
  lets the document stay, also those of the isolated world. So each question sets the guard again, and
  while a document lives, an observer in the isolated world sets it as soon as it is written anew. A
  document whose listeners were once gone, or that began before Koda had it, can have a listener of the
  page before the guard, and what it says is never taken for a proof. A frame that only opens itself again
  does not stop the page of the person from being used.
  Limits: a frame of another site has a process of its own, and Koda comes to it after its first document
  began. Such a frame, and one that opens itself again, can take the focus or lie under the pointer in the
  few milliseconds between the last look and the event. Then it gets this one key (such as Enter) or click
  and can act on it. The answer is an error that says so, never a success. It never gets a text or a
  value of the vault.
- **What the page is after an action (R5233).** When an action sends the page to another document, the
  result waits for it, at most 5 s, and names the new address. The browser tells of such a wish before it
  answers the next question, so nobody has to guess whether one comes.
- **What an error says (R5222).** "Nothing was done" is in an error only when it is true. A tool that did
  a part says which one: the text is typed and Enter was not pressed, the click is done and no file came.

- **Where the pointer lands (R5187, R5188).** A frame or a plugin (`iframe`, `frame`, `object`,
  `embed` and their newer kinds) is no target of a tool: it shows another document, and the approval
  names this one. The answer is `tool.invalid_input` with the hint to use a ref inside the frame.
  Before a click, a hover and the click of an upload or a download, and after the element is free, the
  document says what lies in the middle of the element, down through its open components. When that is a
  frame or a plugin, nothing is clicked and the answer is `browser.stale_ref` with the page as it is
  now. The page hears of the scrolling with its next picture and can change the element then, so this
  look and the last one at the name of the element come two pictures later (R5234). From the first movement of a click to its end every other document of the page refuses the
  press, also one that the look cannot see (a closed component) or that the pointer reveals. A press
  that the element did not get is `browser.stale_ref` too (R5229). An upload gives its file only to a file
  field of the site that was judged, and `browser_select` compares the texts of its options once more.
  Limits: a frame that the page makes or that loads another document in these few milliseconds is not
  told in time, and a plugin that appears in them gets the press. In a window, a click of the person
  into another frame of the page is refused while a tool clicks.

### 5.2 Profiles

| Kind     | Created                                                            | Used by                                            | Deletable                |
| -------- | ------------------------------------------------------------------ | -------------------------------------------------- | ------------------------ |
| `agent`  | lazily, on the agent's first browser use when its setting is `own` | that agent only (the default for every agent, L10) | deleted with the agent   |
| `shared` | seeded at first boot, name "Shared"                                | agents whose setting the user changed to `shared`  | no; "Clear data" allowed |
| `named`  | by the user                                                        | agents that pick it in Permissions                 | yes, when not in use     |

The agent setting is `browserProfile: 'shared' | 'own' | <bpr_id>`, default `own` (L10). Reason
for `own`: a sign-in made during one agent's take-over would otherwise serve every agent and
bypass that agent's integration grants (L16). Choosing `shared` or a named profile shows "Sign-ins
in this profile can be used by every agent that uses it". The Core opens a browser session in the
profile this setting names; no tool argument can choose another (§3.2). Clearing data deletes the
folder and recreates it empty; cookies and sign-ins are lost. A profile with an open context cannot
be cleared or deleted (`browser.profile_in_use`).

### 5.3 Screenshots and coordinate scaling

1. Capture the full display (desktop) or viewport (browser) at physical pixels.
2. Compute scale `s = min(1, maxW / w, maxH / h, sqrt(maxPixels / (w·h)))` with the model's
   `computerUseScreenshot` from L04 (default `maxW 1568, maxH 1568, maxPixels 1_150_000`).
3. Resize with Lanczos to `(round(w·s), round(h·s))`; encode WebP q80 for storage and PNG for the
   provider when the provider requires PNG.
4. A model coordinate `(x, y)` maps to physical `(round(x / s), round(y / s))`, then to the
   driver's unit: on macOS the input driver takes logical points, so divide by the display's
   `scaleFactor`. Clamp to the display bounds; a coordinate more than 2 % outside is rejected with
   `computer.out_of_bounds` (the model gets the error, nothing is clicked).
5. `zoom { region }` captures the region at full resolution, scaled by the same rule.
6. One display per desktop session: the primary display unless the user picks another in the
   indicator. Displays added or removed mid-session pause the session (`display_changed`), and so does a
   change of place, size or scale. News that comes while a question is open is kept until the answer
   (§4.1). Before each action the Core also compares the display of the session with the ones that main
   has now, so an action never uses the geometry of a screen that is gone (R5195). A start, once
   it is allowed, and a resume take the display that is there and move the indicator to it (R5209).
7. Minimum interval between captures: 250 ms. A capture of the screen returns within 1 s, and one of a
   page within 5 s because it waits for fonts and a frame, or fails with `computer.capture_timeout`
   (R4533). When the picture before an action cannot be made, the action does not start.

### 5.4 Desktop input driver

- Interface `InputDriver { displays(); cursor(); move(p); click(p, button, count); down/up(button);
drag(from, to); scroll(p, dx, dy); type(text, perCharDelayMs); key(chord); releaseAll() }` in
  `core/computer/ports.ts`. Implementations: `RobotJsDriver` (`robotjs` 0.9.1, MIT, published Aug
  2026), and `FakeInputDriver` for tests. Reason for robotjs over `@nut-tree-fork/nut-js`: it is the
  more recently published package; the M0 spike may swap it behind the interface without touching
  callers. `releaseAll()` sends button-up for every mouse button and key-up for every modifier
  (Shift, Control, Alt/Option, Meta/Command/Windows).
- The driver runs in a dedicated Electron `utilityProcess` ("computer-driver") that main starts on
  the Core's request and connects with a MessagePort. A native crash kills only that process; the
  session ends with `failed` and the run receives a tool error. Main also kills it to stop (§5.7).
  A driver that lets its keys go at the end of a session serves nobody any more: a start or a
  self-test in that moment waits for its end and gets a new one (R5299).
- Screenshots on desktop are taken by main with `desktopCapturer.getSources({ types: ['screen'],
thumbnailSize: physical size })` over the main bridge (L01), because the Core does not import
  Electron.
- Typing: ≤ 2,000 characters per `type` tool call, sent to the driver in chunks of ≤ 50 characters;
  between chunks the Core checks for stop, pause and user input, so no single driver call blocks
  longer than 50 × the per-character delay. The delay between characters is setting
  `computer.desktop.typeDelayMs`. The driver looks at the focus before every character.
- On X11 the driver types over its own connection to the X server, because `robotjs` drops `ã` and
  every emoji there (R4541, measured in the M9 spike
  `docs/research/spikes/desktop-driver-x11.md`). A character that the keyboard lacks borrows an
  unused key for the time of the text. With the caps lock on, a small letter of Latin-1 such as `ã`
  gets the key together with its capital, and Shift turns the lock around as on any other key
  (R5211). The server knows no such pair outside Latin-1. There the letter depends on the program:
  one that uses `libX11` shows it as it is, and another one can make a capital of it.
- `scroll` counts in the unit of a wheel: 120 is one notch, a positive `dy` goes down and a positive
  `dx` goes right (R4540).
- Platform support:

| Platform              | Desktop use  | Reason                                                                                                                                                                                                         |
| --------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS 13+             | experimental | needs Screen Recording + Accessibility; on the unsigned track the grants go stale after each update (below)                                                                                                    |
| Windows 10 22H2+ / 11 | experimental | no permission prompts; UIPI blocks input to elevated windows (reported as `computer.target_elevated`)                                                                                                          |
| Linux X11             | experimental | no content protection: the indicator and Koda windows appear in captures (§7)                                                                                                                                  |
| Linux Wayland         | experimental | through the XDG desktop portals with the user's consent (below); `platformSupport: 'wayland-portal'`; a compositor without the RemoteDesktop portal reports `wayland-no-portal` and offers the `uinput` opt-in |

- **Wayland.** A session with `WAYLAND_DISPLAY` or `XDG_SESSION_TYPE=wayland`. Capture uses the
  ScreenCast portal (Electron's `desktopCapturer` already goes through it and PipeWire on Wayland);
  input uses the RemoteDesktop portal (`org.freedesktop.portal.RemoteDesktop`: `SelectDevices`
  keyboard + pointer, `SelectSources` one monitor, `Start`, then `NotifyPointerMotionAbsolute` on
  the screencast stream, `NotifyPointerButton`, `NotifyPointerAxisDiscrete`,
  `NotifyKeyboardKeysym`), called over D-Bus in the driver process. The compositor shows its own
  consent dialog the first time; Koda asks for `persist_mode = 2` and keeps the restore token in the
  vault, so later sessions start without a prompt until the user revokes it in the system settings.
  A token works once: the new one takes the place of the old one in one write, right after the
  start. With a locked vault the portal asks each time (R4597).
  - _Trust._ Other processes of the user share the bus. The driver calls the owner of the portal's
    name by its unique name, and a `Response` counts only from that sender, on the path of a random
    `handle_token` and with the types of the portal. Every wait has a limit (R4595).
  - _Coordinates._ The portal counts in the logical unit of the compositor, which is not §5.3's
    pixel: 1920 pixels at 1.25 are 1536. The Core maps a pixel of the session's screen with the size
    of the stream. The size, and between screens of one size the place, must fit that screen, else
    the start is refused as below (R4596).
  - _States._ `platformSupport` comes from asking the portal, without a dialog, when Koda starts,
    when desktop use is turned on (R4594), after the end of a driver and before each start. There are
    three answers (R5203). A portal: `wayland-portal`. No portal, or one without pointer, keyboard or
    monitor: `wayland-no-portal` and `computer.unsupported`; only the driver's own refusal says that.
    No answer, for example while the desktop or its portal starts: `wayland-portal` with
    `permissions.accessibility = 'not-determined'`. Settings says that Koda does not know yet and
    "Check" asks again. A start is refused with `computer.driver_failed`, and `uinput` does not take
    the place of the portal. Koda asks again after 5 s, then after twice the time, at most ten
    minutes; a desktop without a portal is asked again every ten minutes. The user refuses, keeps the input or gives
    another screen: `computer.permission_missing`. The user ends the sharing, the portal or
    compositor ends, or the screen changes: the driver ends, the session is `failed` and the next
    start is a new one (R4598). The driver says so before it goes (`DriverNoticeSchema`), so the Core
    does not take it for a crash (R5205). Nothing takes the portal's place by itself, and the driver never
    opens the X server that runs beside a compositor.
  - _`uinput`._ The portal works where its backend implements RemoteDesktop (GNOME, KDE Plasma; real
    desktops `manual`, recorded in `docs/research/spikes/wayland-portal.md`). Where it does not, the
    user may turn on the `uinput` opt-in: Koda's driver writes to `/dev/uinput`, which needs the
    user to have access to it (Koda changes no permission; the card shows, with a copy button, the
    udev rule for a file such as `/etc/udev/rules.d/60-koda-uinput.rules`, whose `uaccess` gives
    the device to the person at the screen and to nobody else:
    `KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"`); the native confirmation states, with message key `computer.desktop.uinput_warning`,
    that `uinput` input reaches every window, including the lock screen prompt, and the opt-in is
    stored only after the user confirms that statement (R4601). A start says in `params.reason` what
    is missing: `uinput_missing` or `uinput_no_access`. It works with one screen, and types only
    characters that the layout has (R4600). The driver opens the device and the kernel removes it
    with the driver (R4599).

  Self-target rule on Wayland: a Wayland client is not told the global position of its own surfaces,
  so Koda's window bounds are unknown in the stream's space and the geometric check of §5.7 cannot
  run; the injected-input check of §5.7 is the control there. How late a compositor
  reports an event was not measured (`docs/research/spikes/wayland-portal.md`). The indicator stays on top where the compositor honours
  `alwaysOnTop` and otherwise is replaced by the compositor's own "screen is being shared" indicator
  plus Koda's tray icon (stated on the card).

- **Stale macOS grants (edge3#22).** On the unsigned track (ad-hoc signature, L29 §5.4) every update
  changes the code identity that Screen Recording and Accessibility grants are bound to: System
  Settings still shows Koda as allowed while capture returns a blank frame and input is dropped.
  So `computer.status.desktop.permissions` is not taken from the OS flags alone: on the first
  desktop-session start after a version change, and whenever a flag says "granted", the Core asks
  main over the L01 HostBridge (`computer.selfTest { kind }` → `{ ok, reason? }`, L01 §3.6) to run a
  self-test — capture one frame and check it is not uniformly blank, and move the pointer by one
  pixel and back through the driver and check the cursor read-back. A move by nothing would show
  nothing (R4543). A bare black screen is one colour as well, so a frame of one colour that is not
  empty gets a second look with a small bright mark of Koda on the screen (R4545). A failing self-test with the
  flag granted sets the permission to `stale`; the list of permissions then offers "Repair", whose
  guide says that the older Koda has to leave the list first (`docs/spec/16-permissions.md` §3), and a
  needs-you item (event `computer.permission_missing` with `{ permission, state: 'stale' }`), and desktop
  sessions refuse to start with tool error `computer.permission_stale` until a self-test passes.
  While a session has the screen no test runs, because it would move the pointer of the agent:
  "Check" answers from the flags and the last test (R5208). When main says that a permission came
  (`os.permissionsChanged`, L26 §5.14) the same test runs, so a grant that does not work is seen at once. The signed track keeps its grants across
  updates; the self-test still runs.

### 5.5 Approvals per action class

Desktop use is equivalent to unsandboxed full access: once it runs, the agent can open a terminal
or browser and do anything the user's account can (read `~/.ssh`, the Koda data directory, every
signed-in site). The start approval says so in those words (message key
`computer.desktop.start_warning`) in every mode. For the screen of a host (§5.11) those words name the
wrong computer, so that question has a row with the host and `computer.desktop.start_warning_host`
(R5063).

Decided by L09 with these computer-specific inputs:

| Class                  | Browser default                                                                                                                                         | Desktop default                                        | "Allow for this session" offered                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------- |
| session start          | no prompt                                                                                                                                               | **always asks**, in every mode including `full-access` | n/a (one approval starts it)                              |
| `observe`              | allow                                                                                                                                                   | allow after start                                      | —                                                         |
| `navigate`             | per L09 `network` and egress                                                                                                                            | n/a                                                    | yes                                                       |
| `pointer`, `keyboard`  | ask on first use per registrable domain, in every mode (the run always carries its own page taint, so the untainted shortcut of the mode never applies) | ask on first use                                       | yes (browser: per domain); never while `ask_every_action` |
| `credential`, `upload` | always ask                                                                                                                                              | n/a                                                    | no                                                        |
| `system`               | n/a                                                                                                                                                     | always ask                                             | no                                                        |
| `download`             | allow into the calling run's file root, marked tainted (§5.1 "Downloads")                                                                               | n/a                                                    | —                                                         |

Tainted runs (L09 §5.2 step 14 owns the rule): a computer session's own observations (§5.1) taint
its run with source `{ kind: 'computer', ref: <cus_id> }`. L09 step 14 does not ask a
`computer`-class call of a computer session when every taint source of the run is that session's
own observation; the table above then applies (so a browser session asks once per registrable
domain and may offer "Allow for this session"). Any other taint source (a `web_fetch`, an
integration result, another session, an external instruction) sets `ask_every_action = 1`: every
`pointer` and `keyboard` action asks, Allow once / Deny, with no session grant, as L09 step 14
requires. The Core checks the run's taint sources (L09 §5.15) before each `pointer` and `keyboard`
action, so a source added later switches the session at once (§4.1 `tainted`). A run already
tainted by another source before a desktop session starts opens it only with
`ask_every_action = 1`; the start approval states it. Escalated actions (word list below →
`send`/`spend`/`publish`/`delete`), `credential`, `upload` and `system` are unaffected by the
exception: they ask every time.

Allow for this session is an answer of its own (`allow-session`, L09 §5.8). Only the person at this
computer gives it: a phone, a chat and an unattended run have Allow once and Deny. It ends with the
session, whatever ends that (done, stop, kill switch, crash, another run that takes over), and no
rule or first use is saved. A plan mode, the kill switch, a user `ask` rule and the audience of the
agent win over it. For `navigate` it answers one question only, the new address of a tainted run
(L09 step 23).

Escalation: before a `pointer` or `keyboard` action the target's accessible name and role (browser)
are matched against a word list per locale (en, pt-BR: _buy, pay, order, purchase, checkout,
send, submit, post, publish, delete, remove, comprar, pagar, enviar, publicar, excluir, apagar…_).
A match adds `spend`, `send`, `publish` or `delete` to the action and L09 evaluates it with the
agent's flags (`canSpendMoney`, `canSendMessages`, `canPublish`, `canDeleteFiles`). With the flag on
or off the action asks each time. An off flag shows on the card and does not deny, as it does for
other tools: a word is no proof of what the button does (R4584). This is a
best-effort filter, shown in the UI as such; it is not a security boundary. The site is one: an
action reaches only the document whose site is on the card (§5.1, R5187). On desktop there is no
reliable accessible name, so `pointer` and `keyboard` keep their first-use approval and the agent's
flags are shown in the start approval.

Unattended runs (L09 §5.14) may use the browser in a capped mode (every `pointer`/`keyboard` asks,
whatever the taint source, as `ask_every_action = 1`)
and may **not** start desktop sessions (`computer.unattended_denied`). Desktop session start
approvals are answerable only by `local-desktop` (L09 `answerableBy`): a person must be at the
screen that will move, or at the desktop when it is the screen of a host. Every other computer
approval follows L24's per-procedure policy.

While any desktop session is live, every approval card in Koda accepts only a pointer click on its
buttons: keyboard activation (Enter, Space) of the answer buttons is disabled, so a `keyboard`
action cannot answer an approval that has focus. Screen readers announce the reason.

### 5.6 System chords

The `system` class covers every chord that leaves the program in front: it opens something of the
system, changes, hides or ends the program or its desktop, or takes a picture of the screen. The
lists are the defaults that each system documents. They live in `core/computer/chords.ts` (R5201).

- **macOS**: `cmd+q`, `cmd+tab`, `cmd+space`, `cmd+esc`, `cmd+shift+3/4/5/6` and `cmd+f5`, also with
  more modifiers (`ctrl+cmd+q` locks, `cmd+option+esc` forces to quit). Exactly as written: `cmd+h`,
  `cmd+option+d`, `ctrl` with an arrow, `ctrl+f3/f4/f8` and `f11`.
- **Windows**: `win` alone and with every key, `alt+tab`, `alt+esc`, `ctrl+esc`, `alt+f4`,
  `alt+space`, `ctrl+alt+delete` and `printscreen`, also with more modifiers (`ctrl+shift+esc`,
  `ctrl+alt+tab`).
- **Linux**: `super` alone and with every key, the chords of Windows, `alt+f1/f2/f3/f9`, `ctrl+fN`,
  `ctrl+alt+fN`, and `ctrl+alt` with `t`, `d`, `l`, `backspace`, an arrow, `pageup` or `pagedown`,
  also with more modifiers, and `ctrl+alt+shift+r`. The lists of GNOME, KDE Plasma and Xfce count
  together, because the Core does not know which one runs.

The `open`/`launch` actions of the generic tool are in the class too. Chords aimed at Koda are
refused outright by the self-target rule (§5.7), not asked.

### 5.7 Indicator, stop path, self-target rule and user-input detection

- Indicator: while a desktop session is in any non-ended state, main shows a frameless,
  always-on-top (`screen-saver` level), non-focusable window, 360×40 px, top-centre of the
  controlled display: mascot, agent name, current action, **Stop** button, hotkey hint. It uses
  `setContentProtection(true)` so it is excluded from captures on macOS and Windows, and
  `setIgnoreMouseEvents(true, { forward: true })` except over its button. The tray icon switches to
  a "controlling" variant. The indicator cannot be hidden while the session lives.
  The Core says when an action begins and ends (`computer.indicator.update`). The sign shows only the
  kind of the action (`computer.desktop.action.observe`, `pointer`, `keyboard` or `system`): never a
  text, a key, a place or the name of a window. An action does not wait for the sign (R5200).
  The hint names the keys that stop now: main writes the sign again when they change or are given
  back, also when no action follows (R5206).
- Browser sessions show no OS-level indicator; the chat card and the status bar Agents popover mark
  them. A headed window also gets the mark `[Koda · <agent>]` from the `--window-name` switch, where
  the browser honours it. Koda never writes it into the page title, which a page can read (R4454).
- Stop hotkey: the global shortcut `stop-computer-use` (default macOS `Control+Option+Command+K`,
  others `Control+Alt+Shift+S`; L26 §5.4), registered by main whenever desktop use is enabled. The settings hold it like every global key (R4732). If
  registration fails, `hotkeyRegistered=false` and **desktop sessions refuse to start**
  (`computer.hotkey_unavailable`) until the user picks a free accelerator.
  No session lives without its hotkey. When desktop use is turned off, every desktop session ends with
  `stopped_by_user`, also one whose question waits, and the keys are given back after that. A session
  ends as well when the keys are unassigned or the system refuses the new ones, and it lives on with
  new keys that the system gave. A start looks at both once more right before the session exists
  (R5199).
- Stop path (hotkey and indicator Stop), owned by main so it works while the Core is busy:
  1. main kills the driver utility process at once (no message to the Core first);
  2. main starts a fresh driver whose only job is `releaseAll()`. It ends when it has answered
     `released`, because no driver lives without a session (R4546). A fresh one takes some 60 ms;
  3. main tells the Core (`computer.stopped { by: 'hotkey' | 'indicator' | 'kill-switch' }`, L01 bridge), which
     ends every computer session with `hotkey` / `stopped_by_user`;
  4. browser sessions: the Core closes their pages; if the Core has not acknowledged within 1 s,
     main kills the reported browser process groups. A browser that is still there 5 s after the
     Core killed it is given up with its listener closed, so it reaches nothing (R5357). A browser
     that let go of the Core has 5 s to write its profile, and then the Core kills it (R5655).
     Budget: desktop input stops within 200 ms of the key press; browser sessions within 1 s.
     A second press during a stop is the same stop. A session that was stopped cannot show its sign
     again, and main starts no driver for a session without a sign (R4547). When main loses the
     window of the sign, it stops too.
- A release also ends what the driver does. The driver asks after each wait, and before each press,
  button, scroll and key, whether it was stopped. It sends nothing after the release, not even a
  button that goes up, because that button can be the one of the person by then (R5196).
- The Core has no hold on a driver that hangs inside a call. At the end of a session it closes the
  port and hides the sign, and main kills a driver that is still there after 500 ms. A driver that
  leaves by itself is reported after one second, which is the time a stop of main needs to say who
  stopped it (R4548).
- **Self-target rule (R54).** Input is refused only when its target is a Koda window: main sends
  the driver the bounds of every Koda window (the approval panel and the indicator included) and
  which one, if any, has keyboard focus, on each change. A `pointer` action whose target point lies
  inside a Koda window's bounds is refused; a `keyboard` action is refused while a Koda window has
  keyboard focus (that window is its target). Both return `computer.self_target`. Koda being the
  frontmost application does not by itself refuse anything. Where main cannot report bounds
  (Wayland, §5.4), the geometric check is skipped and the injected-input check below is the control.
  A dialog of the system that Koda opened and undocked developer tools do not say where they are.
  While one is open, every place and every key is refused (R4544).
- **Injected-input check (every platform).** The driver records the time of every event it injects
  (keyboard-detection bullet below). When the approval panel's renderer, or any Koda window during
  a live desktop session, calls `approvals.answer` for a click on an answer button, it sends the
  click time with `approvals.answer` (`clickAt`, L09 §3.1; a `local-desktop` answer without it
  during a live desktop session is refused `approval.injected_input`), and the Core asks main (`computer.wasInjected { at }`, L01
  §3.6, Core → main) before applying the answer; main asks the driver whether a driver
  pointer-button event was injected within 100 ms of that click. If so, the answer is refused with
  `approval.injected_input`, nothing is answered and the card stays pending. This needs no window
  geometry, so it holds on Wayland and with the `uinput` opt-in; combined with pointer-only answer
  buttons (§5.5) no injected event can answer an approval. The check runs from the start of the
  driver until one second after the end of a session that acted, because the last action can be the
  click. An error of main, or no answer within two seconds, refuses too (R4538). The question that
  starts the session comes before the driver, so it needs no `clickAt`. A driver that was killed
  takes its list with it. Main keeps the times at which each driver lived, and a click in the life of
  one that cannot answer counts as injected: the person clicks again (R4542).
  With the portal an event counts from the moment it is sent until 100 ms after the portal answered,
  however long that takes (R5212). Not proved: the answer of the portal says that the compositor has
  the event, and no answer says that a program has it. A compositor that delivers a click more than
  100 ms after its own answer gets it past this check, and
  the place does not help there, because on Wayland no window of Koda knows where it is.
- **Approval panel during desktop sessions (R54, edge3#20).** Main shows, updates and hides it on
  the Core's L01 bridge calls `computer.approvalPanel.show { sessionId, displayId, approvalIds }`,
  `computer.approvalPanel.update { approvalIds }` and `computer.approvalPanel.hide { sessionId }`.
  While a desktop session is live, every
  approval and take-over card raised for it is shown by main in a **non-activating, always-on-top
  panel** (macOS `NSPanel` with `nonactivatingPanel`; Windows `WS_EX_NOACTIVATE`; X11
  `_NET_WM_STATE_ABOVE` with input focus not taken), placed on the controlled display away from the
  pointer's last target. Clicking its buttons answers the approval without activating Koda or
  changing the frontmost application, so the app the agent controls keeps focus and the session
  continues; the main window is not raised. It goes with the session to another screen, and finds a
  new place on one whose size changed. Otherwise it stays where it opened, so that no button moves
  under a hand (R5210). The same card also appears in the chat and inbox as
  usual (first answer wins, L09). The panel's buttons take pointer clicks only (§5.5), and the
  panel's bounds are reported like any Koda window, so the agent cannot click them. The panel's
  renderer attaches as a `local-desktop` client (L01 `attachClient`, §3.1) and answers through
  `approvals.answer`.
- User-input detection: before each pointer action the driver reads the cursor; if it is more than
  24 px (logical) from the baseline, the session pauses with `user_input`, the run waits, and the
  chat shows "You moved the mouse — Resume / Stop". The baseline is where the last action left the
  cursor, and it is reset to the current cursor position after any approval is answered, after
  `resume` and after a take-over ends (answering on screen moves the mouse).
- Keyboard detection without hooks: before each action the driver reads the OS last-input time
  (macOS `CGEventSourceSecondsSinceLastEventType(kCGEventSourceStateHIDSystemState,
kCGAnyInputEventType)`, Windows `GetLastInputInfo`, X11 XScreenSaver `idle`, Wayland the portal's
  idle monitor). The driver records the time of each event it injects; a last-input time that
  moved while Koda injected nothing (outside a 100 ms window around its own events) is the user's,
  and the session pauses with `user_input` as for the mouse. Resolution is the OS's (Windows ms,
  others ≤ 1 s), so a keystroke is noticed before the next action, not mid-chunk. X11
  counts injected events. For macOS, Windows and Wayland nobody has measured it. Where a system does
  not count them the window check is simply never needed.
- The operating system tells the last input in full seconds (R4444). The Core
  reads it one full second after the last event of Koda, and an action that comes earlier waits for
  that look. An answer, a resume and the end of a take-over begin such a second too (R4532).
- The time service, a resume of the computer and the person can set the clock of the day. So every
  span above is measured on a clock that nobody sets: the second before a look, the 100 ms, the time
  between two pictures, the length of an action and of a take-over, and the ten minutes of §6 (R5204). Only a time that
  is shown, stored or told by a page is one of the day. The driver tells its last event as a time of
  the day counted back from now, and a click counts as injected when either of the two clocks says so.
- Limits per desktop session: settings `computer.desktop.maxSessionMinutes` and
  `computer.desktop.maxActions`. Per browser session: setting `computer.browser.maxSessionMinutes`
  and 1,000 actions (fixed). One desktop session in the whole app at a time; a second run is held
  `computer-busy`. The end of a session releases the run that waits longest and no other one. A run
  that was released and does not take the place passes it on. After a restart every place is free
  (R4535). A start has the place too, from its first check on. When its checks end without a session,
  whatever the reason, the longest waiting run is released in the same way (R5202).

### 5.8 Take over → I'm done

1. The agent calls `browser_take_over { reason, kind }`. `kind` is `captcha`, `sign_in`, `passkey`,
   `payment` or `other` and gives the card its title in the language of the person. `reason` is in the
   words of the agent, and only the card shows it. The Core does not start a take-over by itself
   (R4592): when a page shows a CAPTCHA, a passkey or the sign-in of another site, the snapshot has a
   line that tells the model to call the tool. Those words come from the page, and a page could
   otherwise stop a run for thirty minutes as often as it likes.
2. Session → `taken_over`; run → `waiting_input`; chat shows the card (reason, URL, "Show browser",
   **I'm done**, "Stop"); an inbox needs-you item is created (its title is the text of `reasonKey`,
   it ends with the take-over, L25 §5.13, R4828). A headed browser window is raised; a
   headless browser, local or on a host (§5.11), is never relaunched (that would drop session
   cookies, the page that needed the person and other runs' pages on the profile): the card opens
   the **live view** — the page's CDP `Page.startScreencast` frames on `computer.takeover.view` and
   the user's clicks, keys and wheel on `computer.takeover.input`, forwarded as CDP
   `Input.dispatch*` events. Both are `local-only`, so a paired device can end a take-over
   ("I'm done", "Stop") but never type into the page. Whether there is a window comes from the browser
   that runs, not from the setting, which can have changed since.

   **Dialogs (R5225).** During a take-over an `alert`, `confirm`, `prompt` or `beforeunload` belongs to
   the person. A window shows it itself. Without one it goes with the next message of the view, as
   `dialog` with an id, its kind, its text and the first text of a `prompt`, and the view shows it over
   the picture as a question of the page. The page stands still until the answer comes (`kind: 'dialog'`
   on `computer.takeover.input`), so every other input is dropped until then. An id that is not open does
   nothing. A dialog that is open at the end of the take-over is dismissed. Its texts are treated as the
   frames are: nothing keeps them. Before and after a take-over the model reads a dialog and never
   answers one.

   Limit: without a window there is no choice of a file. The choice is cancelled, the message carries
   `fileRefused`, and the card says that files can be given only through the agent (`browser_upload`).

3. All agent tool calls for that session are rejected with `computer.taken_over` while taken over.
4. **I'm done** captures a fresh snapshot and screenshot, appends `computer.takeover_ended`, and
   resumes the run with a tool result `{ takenOverMs, url }`. Nothing the user typed is recorded:
   take-over frames and input events are never stored as blobs, logged, written to the session log
   or mirrored, and `computer.live` sends nothing while the session is `taken_over`.
5. Take-over expires after setting `computer.browser.takeOverMinutes` → session `ended`
   (`timeout`), run held `approval-expired` with an inbox item (L09 expiry semantics). The expired
   take-over has no approval, so the `run.held` event writes the item `inbox.approval_expired`
   itself (R4830).

### 5.9 Vault fill

- Credentials are vault entries of kind `login` (L03 addition, §11): `{ username, password,
totpSeed?, origins[] }`. The agent sees only `{ credentialId, label, origins }` from
  `request_secret`/the agent's granted credentials list (L03 §5.4); `browser_fill_secret` takes the
  entry's `secret://` reference as `secret_ref` and the `field` to fill.
- `browser_fill_secret` checks the origin of the **frame that contains the field** (not the
  top-level page) against `origins` (exact scheme + host + port; `*.` subdomain wildcard allowed
  when the user wrote it). Mismatch → `browser.credential_origin_mismatch`, nothing is filled. An
  entry without an origin and a frame without one (`about:blank`, `srcdoc`, `data:`) match nothing.
  The check runs before the question and again at the write.
- A secret that is no `login` entry has one value. It is filled only for the agent whose
  `request_secret` made it (R4593), so the key of a provider or of an account never goes into a page.
- The Core resolves the value and sets it on the checked field, in the document whose origin was
  checked, and never through the keyboard (§5.1, R5181). The document compares its own origin once more
  in the same step. When it is gone, nothing is filled. The value never enters the model
  context, a tool result, an event, a log or a frame. TOTP codes are generated in the Core (RFC 6238,
  30 s, 6 digits) and filled the same way.
- **A whole value or none (R5223).** A code can go over a row of fields for one character each: when
  they follow the field in the same form or group of the same document, are visible, can be changed
  and are as many as the code has digits. Each is judged and written like the first. When a field
  takes less than the value in any other way, what was written is taken out again, the tool claims
  nothing and its error names `browser_take_over`. When the page does not let the part go, the error
  says that a part is still there.
- **Hidden by element (R5183).** A filled value stays in the DOM, and a key press or a script can
  change it there. So the document remembers which field got which part, for as long as it lives. In
  every snapshot that field reads `[filled:<field>]` and each other text field of the document
  `[hidden]`, whatever they hold now. A password field reads `[hidden]` in every document, also when
  the page gives it another role or no reference.
- **Hidden by text (R5184).** The rest of what the page says (text, title, address, dialogs, names of
  elements, the address of `browser_back`) is compared with the filled values and with what the
  filled fields hold now. Only letters and digits count, in any case, so a value in groups, in an
  address or in markup is found too. That needs six of them. A shorter value is compared as it
  stands, and one of three characters or fewer only as a word. Matches become `[filled:<field>]`. A
  text is cut to its length after that and never before.
- The Core keeps the values of a browser until the browser closes, because another tab of the site can
  show them and the browser puts them back into a field when the person or the agent returns (R5185).
  Outside the browser the L03 redactor knows them until the page closes or navigates to another
  origin.
- **Pictures (R5186).** A picture covers every text field of a document with a fill, and each element
  of the site that shows a value, also in groups. The document finds them itself: the selector of the
  mask says nothing about the value, and only documents of the site that got the value are told it.
  When one of them does not answer, there is no picture (`computer.capture_timeout`).
- Limits: a page can show a value in a form that no comparison finds (reversed, spelled out, drawn in
  a canvas or in the content of a style). A picture does not cover a value that a page gave to a frame
  of another site. The text of such a frame is compared like any other.
- Every fill asks (Allow once / Deny); no "Always allow" or session grant is offered, matching
  §5.5 (`credential`: always ask), L09 step 14 and the host rule (§5.11).
- **No tool uses the clipboard (R5191).** With a window it is the clipboard of the person, and all
  browsers of Koda share it. `browser_press` takes no chord for copy, cut or paste
  (`Control/Meta+C`, `+X` and `+V` with any other modifier, `Control/Shift/Meta+Insert`,
  `Shift+Delete`): `tool.invalid_input` with the hint to use `browser_type` or `browser_extract`.
  While a page holds a filled value, the answer to copy and cut is `browser.filled_page_copy`, until
  the page closes or navigates to another origin. So is that of a `browser_select` that starts on a
  filled element. Koda has no tool that drags in a page. A download is kept only when neither the
  file nor its name or address holds the value.
- **No page reads the clipboard (R5192).** Each browser denies the permissions `clipboard-read` and
  `clipboard-write` for as long as it runs, with and without a window, and leaves every other
  permission alone. A browser that cannot do so does not start (`browser.page_failed`). Limits: after
  a click a page may still replace the clipboard with the old copy command, as in any browser. A
  "Copy" button that uses the newer interface does not work, also while the person has the page. On
  Linux a selection is a clipboard of its own, and the middle button of the mouse pastes it.

### 5.10 Recording and retention

- Each action stores at most two frames (before, after); `observe` actions store one. Per session
  cap: 500 MB; above it, every second older frame's blob is released (thinning). The event is not
  rewritten (the log is append-only, L00 principle 3): its frame reference then resolves as "no
  longer kept", as for a frame released by retention.
- Frames older than the retention setting (`computer.frames.retentionDays`, L26) are released by a
  daily job (L02 GC). The same job lets go the pictures that these actions gave to the model, which are
  the ones in the rows of the chat (L08 §9.1). A row stays as it is in the log and says that its
  picture is no longer kept, also after a rebuild, and a later model call gets the text of the result
  without the picture. A picture that the user sent, or that another tool made, is not touched. `0`
  keeps both kinds as long as the conversation exists (R5198).
- The replay is the ordered `computer.action` events; no video is encoded. A strip of pictures shows
  the actions with `hadPicture`. "Last action" shows the newest one with its result, also one that the
  person denied (R5207).

### 5.11 Computer use on SSH hosts

Host runs (L24b §5.12) get browser and desktop tools as on the desktop, with the differences below.
L24b's capability probe reports each host's display capability as the `display` field of
`HostCapabilities` (L24b §5.8; `{ kind: 'aqua' | 'win-interactive' | 'x11' | 'wayland' | null,
permissions }`).

| Host and mode                      | Browser tools                                                                                                                                                                         | Desktop tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agentless (any OS)                 | the desktop's browser (the run executes on the desktop); `localhost:<port>` of a port detected on the host is rewritten to its L24b forward, so dev servers on the host are reachable | Linux X11: `koda-desk` (below), placed once for each connection and started over SSH in the session of the host user when there is one at a screen of the host; macOS, Windows and Wayland need a process inside the GUI session, which an SSH session is not: the card offers "Install Koda on <host>" (remote-core)                                                                                                                                                        |
| Remote-core, no display            | the host Core's own Chromium (§5.1 download with the `browserBuilds` pin for the host's platform, verified on the host, after the same consent; WebRTC flags of §5.1), headless       | not available; the card says the host has no display session                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Remote-core with a display session | headed or headless per `computer.browser.headless`                                                                                                                                    | `koda-desk` in the GUI session: macOS — `koda-desk` runs as its own app bundle and launch agent in the user's Aqua session (below) and the user grants Screen Recording and Accessibility to **Koda Desk only**, never to the Core's `node`, on the host's own screen (the card shows how, and the §5.4 self-test runs on the host); Windows — a second `koda-desk` that Windows starts once in the session of the person (below); Linux — X11. Under Wayland there are none |

- **The desktop's browser for a run on a host without a Core.** The run has the profile of its agent
  on this computer, and its `computer_sessions.host_id` is null (§2.2). For its pages `localhost` is
  the host and never this computer. The listener of §5.1 asks for a port of the host in place of the
  one that the page named, and gets one only when the host was seen to listen there: by a command of
  an agent, by a terminal of the host, or by a terminal of the run's own worktree. The connection
  then goes to `127.0.0.1` and the number of a forward of L24b §5.9, while the page keeps its
  address. A rule or an egress entry for a local address opens nothing to such a run, because the
  person named an address of this computer's network (R4850).
  - Every connection is judged for itself, so a redirect or a socket to another port of `localhost`
    needs a port of its own. A port of Koda is refused both as the number that the page named and as
    the number that would be dialled. The listeners of forwards are not ports of Koda here.
  - The runs of one Core share the forward of one port. It closes with the last run that used it and
    with the link of the host, and the next connection asks for a new one. It is looked up again
    right before the connection: after its end the number can belong to any program of this computer,
    so the page is refused (R4851).
  - Two runs with pages in one browser have to get the same answer for an address. Runs on two
    machines never do for `localhost`, so it is refused to both while both have a page there (R4852).
  - A download is a file of this computer, and its taint mark says so.
- **The browser of a host with a Core** is started by that Core with the arguments, the denied
  permissions and the closed clipboard of §5.1 and §5.9, because both use one file for it. Its engine
  comes with the pin for the system of the host, which is part of the bundle of the Core (R5046).
  What the settings of the desktop say about headless, idle time and limits comes in the run bundle
  (`computer`, L24b §5.15).
- **`koda-desk`** is a host helper (L29 §5.2) with one driver per OS behind the same
  `InputDriver` interface, plus capture and a native **indicator** (a small always-on-top,
  click-through window with the agent name, the action and a Stop button, the macOS and Windows
  ones excluded from capture as on the desktop). Stop on the host's indicator, the desktop's stop
  hotkey and the desktop's kill switch all end the host session; `koda-desk` releases all inputs
  on stop and on losing its parent. It speaks lines of JSON, and a picture follows its line as QOI
  (R5059). It has the words of the sign itself, in English and Portuguese.
  - **Which hosts have it.** Linux with X11, macOS and Windows, each on both processors. There is none
    for Wayland, and none for another system. A run gets the tool `computer` only when desktop use is
    on, the host has such a screen and the program is there (R5047). The card of the host says which of
    these is missing (§9). The probe reports `aqua` when the user of the host owns the console of the
    Mac, and `win-interactive` when a desktop of that user runs outside session 0, which a user
    without rights may ask as well (R5662). It says nothing
    about the permissions of macOS: over SSH the answer would be about the SSH server (R5384).
  - **The session at the screen (R5055).** A Core that started over SSH has no display. It reads what
    the programs of its own user were started with, takes the display and the sign-in to it from
    there, and never the one that SSH forwards. One program under Wayland makes the session a Wayland
    session. No program of another user or of root is read.
  - **On Linux it is a child** of the host Core with pipes, or the command of one SSH channel
    (R5057). Nobody else can speak to it, and it lets go of every key when either ends. The host Core
    gives it the display and the sign-in as arguments, because no child of a Core has them in its
    environment (R5056, R4499).
  - **On Windows there are two (R5380).** The Core runs in session 0, which has no desktop. It asks
    its own `koda-desk session` who is at the screen. Then `koda-desk bridge <pipe>` is its child and
    makes a named pipe with 128 random bits in its name, open to this user and the system only.
    A task with the token of the person who is logged in starts `koda-desk join <pipe>` once in their
    session, with the rights of their other programs. Its definition is a file in `run/` until Windows
    has read it, and the task goes with the first word of the program. Each side checks that the other
    one runs from the same file before a byte goes. When either ends, the other lets go of every key and ends. The
    program takes the picture with GDI, counts in the pixels of each screen, and cannot give input to
    a window with higher rights: that action fails with a reason and is not silently lost.
  - **Nobody at the screen (R5384).** A host whose session is locked, logged out or somebody else's
    has no screen for an agent. The program looks before its first word, before each picture and before
    each input, and the Core says `computer.unattended_denied`. It never returns a black picture, and it
    never unlocks anything.
  - **The person at the host (R5058).** The program sees its own events and the last input of the
    system with one clock, so it says when the last input of somebody else was, and the Core pauses
    the session as in §5.7.
- **Who holds the macOS grants (edge4#16).** Screen Recording and Accessibility belong to
  `koda-desk` alone, so that they survive Core updates and no other child of the host Core inherits
  them:
  1. `koda-desk` ships as a minimal app bundle with a fixed bundle id (`dev.koda.desk`) at a path
     that does not change with the core version, `~/.koda/desk/Koda Desk.app` (L24b §2.6), replaced
     only when its own SHA-256 changes (L29 §5.2 builds it, Developer-ID signed on the signed
     track), so a Koda update that does not change `koda-desk` keeps the grants.
  2. `launchd` starts it as an **agent of its own** (`dev.koda.desk.<ns>`, one per namespace) in the
     session at the screen, so macOS attributes it to itself as the responsible process, not to the
     Core. The host Core writes its definition to `run/desk.plist` (L24b §2.6) and loads it for each
     desktop session. It is not in `~/Library/LaunchAgents`, so nothing of it starts at a login and
     macOS shows no notice about a background item (R5381). It ends 60 seconds after its last
     connection. Before each start the Core compares the hash of the app with the one that the desktop
     placed, and starts no other one.
  3. On macOS it talks to the Core over the Unix socket `~/.koda/n/<ns>/run/desk.sock` (L24b §2.6)
     with mode 0600, and every connection presents a token that the Core writes to `run/desk.token`
     (0600) before each start and that no other start has; a connection without it is closed.
     `koda-desk connect` carries the lines between the pipes of the Core and that socket. It has no
     permission and needs none.
  4. The host Core spawns every other child (shell commands, terminals, CLIs, MCP servers, browsers)
     with responsibility disclaimed (`responsibility_spawnattrs_setdisclaim`), so none inherits a TCC
     grant through the Core. Node cannot set that attribute, so each child starts through
     `koda-disclaim` (`helpers/disclaim`), a program beside the Node of the bundle that starts
     the real one in its own place. It starts nothing when the attribute cannot be set (R5061).
     What such a child starts itself answers for itself too (measured in CI on macOS 15).
     `launchd` starts `koda-desk`, so that one is no child. A grant that goes stale anyway
     (unsigned track, `koda-desk` hash changed) is detected by the §5.4 self-test as on the desktop.
  5. The program never asks for a permission by itself. It says `granted` or `denied` for each, and a
     session without one of them does not start: `computer.permission_missing`. The test at the
     start of a session asks macOS to put the question on the screen of the host, one permission at a
     time and each once for each start of the Core (R5385).
- **Take-over of a host browser.** A headless host browser cannot be handed to a person at that
  machine, so take-over opens the **live view** of §5.8 in the desktop's take-over card: the host
  streams CDP `Page.startScreencast` frames over the host link (`hostlink.computer.screencast`,
  JPEG chunks only, never a stored blob) to `computer.takeover.view`, and `computer.takeover.input`
  forwards the user's clicks and keys as CDP `Input.dispatch*` events (`hostlink.computer.input`);
  "I'm done" ends it as in §5.8 (`hostlink.computer.control`, which also carries Stop and Resume).
  Neither the pictures nor the input are logged on either side. A headed host browser also
  accepts take-over on the host's own screen.
  - One picture is on its way at a time. The browser makes the next one when the last has arrived, so
    a slow link gets fewer and never a queue (R5049). An input does not wait for the answer to the one
    before, and a move of the pointer is left out while 16 are on their way (R5050).
  - The take-over goes on when the link is lost. The card says that it waits for the host, and the
    view comes back with the link (R5051). Its time runs on the host.
  - A question of the page (§5.8, R5225) goes over the link as a message of its own between the
    pictures, `{ dialog, fileRefused }`, and its answer as an input. A browser of a host has no window,
    so this is the only way to answer one there. The host says it again when the link comes back.
  - The address on the card is what the host says, and the card says so (R5065).
- **The rows at the desktop (R5052).** `computer_sessions` has a row for each session of a host, with
  its `host_id`. It follows the log of the run and the block `computer` in it, and ends at the latest
  with the run. A block that names a session, a run or an agent of this computer or of another host is
  refused like any other foreign id (L24b §5.27).
- **Vault fill on hosts (edge4#5, R79).** `browser_fill_secret` on a remote-core host needs the
  value on the host. The host can request only a fill of a `login` entry the run's bundle grants,
  and the desktop decides it; the protocol is L24b §5.20 (`home.vault.requestFill`). The rule:
  1. only entries whose "Allow on hosts" switch is on (local-only opt-in with the risk text: a
     compromised host can keep the value) can be filled on a host;
  2. the host runs §5.9's frame-origin check and reports `origin` and `frameOrigin`; the desktop
     checks them again against the entry (`browser.credential_origin_mismatch` on a mismatch);
  3. "every fill asks" (§5.9) is a **desktop** approval, whose card shows the host and the origin
     the desktop checked; the host's own approval machinery is not involved. It is a `tool` approval
     of `browser_fill_secret` with `hostCall`, and has Allow once and Deny only (R5040);
  4. the desktop sends one value per requested field for that fill only, through
     `hostlink.runs.credentials` (`kind: 'vault-fill'`); for TOTP it sends the code current at
     that moment, **never the seed**;
  5. the host keeps the values in memory only, for §5.9's redactor, until the page navigates to
     another origin or closes, then zeroes them. A snapshot of the page is a tool result, and tool
     results stay on the host (L24b §5.16), where the text reads `[filled:<field>]`. The copy at the
     desktop has neither that text nor the value. The desktop primes its own redactor with the same
     values for 24 h all the same, for what the model says about the page.
     Entries without the switch, and any fill first requested while the link is down, make the
     tool return `computer.secret_not_on_host` and offer a take-over instead; a fill in flight when
     the link drops is repeated with the same `callId` after reconnect, and its values are sent at
     most once (L24b §5.19).
- **Approvals, recording and limits** are the desktop's: action classes of §5.5 evaluated by the
  host's L09 copy with proxied approvals (L24b §5.11), frames stored on the host and mirrored as
  blobs (L24b §5.16), the same per-session limits. One desktop session per host at a time.
- **Profiles** on a host live on that host, as rows in the database of its Core; they never sync to
  the desktop, which lists none of them (R5041). A run whose agent has a named profile of the desktop
  uses the agent's own profile there, because the named one does not exist on the host.

## 6. Failure and recovery

| Failure                                                                               | User sees                                                                                                                                                                      | Recovery                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser engine missing / download fails                                               | card "Installing browser… 42 %" / error with Retry                                                                                                                             | `computer.browser.install`; 3 automatic retries with backoff 2/8/30 s, for a failure of the network only                                                                    |
| Engine revision mismatch or launch failure                                            | Settings row "Browser needs reinstalling"                                                                                                                                      | folder deleted; install again                                                                                                                                               |
| Browser crashes                                                                       | tool error `browser.crashed` to the model; chat notice                                                                                                                         | next browser tool relaunches the context once per run; second crash fails the session                                                                                       |
| Profile locked by a stray Chromium                                                    | `browser.profile_locked`, only while a browser runs here with the number of the lock and names this profile folder in its command, or does not show its command (R4526, R5227) | boot reaper kills pid-table orphans; a lock without such a browser is removed before the start, whatever host name it holds; otherwise ask the user to close it             |
| Page redirects to a private or loopback address                                       | tool error `browser.url_blocked` with the blocked host                                                                                                                         | the user adds an egress rule (L09) if intended                                                                                                                              |
| macOS permission missing                                                              | the list of permissions in Settings shows it; needs-you item                                                                                                                   | its button opens the guide beside System Settings (L26 §5.14); Screen Recording counts only after a restart, which the guide offers                                         |
| macOS grant stale after an update (unsigned track)                                    | the list of permissions says "Not working" and offers "Repair"; needs-you item; desktop start refused `computer.permission_stale`                                              | user removes and re-adds Koda, as the guide shows; the next self-test clears it (§5.4)                                                                                      |
| Answering an approval during a desktop session                                        | the card appears in the non-activating panel; answering it does not activate Koda                                                                                              | the session continues on the controlled app (§5.7, R54)                                                                                                                     |
| Nobody is at the screen of a host, or it is locked (R5384)                            | tool error `computer.unattended_denied`, before the first picture or in the middle of a session; no picture is taken and nothing is typed                                      | the person logs in or unlocks at the host; the next session works                                                                                                           |
| macOS on a host has not given a permission to Koda Desk                               | tool error `computer.permission_missing` with its name; macOS asks at the screen of the host (R5385)                                                                           | the person allows it there; the next session starts the program again and finds it                                                                                          |
| The app of a Mac host is another one than the desktop placed                          | tool error `computer.unsupported`; it is not started                                                                                                                           | the next connection places the right one, which needs its permissions again on the unsigned track                                                                           |
| Driver process dies                                                                   | session `failed`, run gets tool error                                                                                                                                          | driver restarted on next session start; 3 deaths in 10 min disable desktop use until relaunch                                                                               |
| Wayland: the user refuses the portal, or gives another screen                         | tool error `computer.permission_missing`; the session ends `failed`                                                                                                            | the next start asks again                                                                                                                                                   |
| Wayland: sharing ended in the desktop, portal or compositor restarted, screen changed | session `failed`, as when the driver dies, and no death of the driver: it does not count for the three deaths above (R5205)                                                    | the next start opens a new portal session                                                                                                                                   |
| `uinput` chosen and `/dev/uinput` missing or closed to the user                       | tool error `computer.unsupported` with `params.reason`                                                                                                                         | the user gives access; Koda changes no permission                                                                                                                           |
| Stop pressed while the Core is busy                                                   | indicator disappears; input stops                                                                                                                                              | main's stop path (§5.7); the Core ends sessions when it processes `computer.stopped`                                                                                        |
| Agent clicks inside a Koda window or types while one has focus                        | tool error `computer.self_target` to the model                                                                                                                                 | the agent waits or asks the user; nothing is clicked or typed                                                                                                               |
| Hotkey taken                                                                          | Settings row warning; desktop start refused                                                                                                                                    | user rebinds                                                                                                                                                                |
| Display change                                                                        | session `paused`                                                                                                                                                               | Resume or Stop                                                                                                                                                              |
| Core crash mid-session                                                                | on boot (L06 recovery) open sessions are set `ended/failed`; pending `pointer`/`keyboard`/`credential` calls are "outcome unknown" and require confirmation, never replayed    | when the Core exits with a live desktop session, main runs steps 1–2 of the §5.7 stop path at once (kill the driver, `releaseAll()` from a fresh one), so no key stays held |
| Model returns out-of-bounds coordinates 3 times in a row                              | session ends `failed`                                                                                                                                                          | run continues without computer use                                                                                                                                          |
| Approval answer click coincides with an injected click                                | `approval.injected_input`; the card stays pending                                                                                                                              | the user clicks again (§5.7)                                                                                                                                                |
| Page starts a download no tool asked for                                              | nothing; the download is cancelled                                                                                                                                             | the agent calls `browser_download` (§5.1)                                                                                                                                   |
| Download larger than the L14 per-file cap                                             | tool error `browser.download_too_large`                                                                                                                                        | none                                                                                                                                                                        |

## 7. Security

| Threat                                                               | Control                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop use is full access to the user's account                     | stated in the start approval; start always asks and is `local-desktop`-only; unattended runs refused; runs tainted by a source other than the session's own observation ask every action (§5.5); indicator, stop path, limits                                                                                                                                                                                                                        |
| Prompt injection from a web page drives clicks or purchases          | taint (L09); per-domain first-use approval while the run's only taint is the session's own page, every action asks once any other source taints it (§5.5); escalation word list, agent flags, unattended cap                                                                                                                                                                                                                                         |
| Desktop screenshot carries injected text                             | desktop `screenshot`/`zoom` taint the run like a page (§5.1), so every non-computer sensitive call of the run asks (L09 step 14)                                                                                                                                                                                                                                                                                                                     |
| Downloaded file read later as trusted                                | only `browser_download` saves, into the calling run's root, recorded in `tainted_files`; page-initiated downloads cancelled, also those that begin beside the file of the call (§5.1, R5230, R5232)                                                                                                                                                                                                                                                  |
| Model picks another profile's sign-ins                               | no tool takes a profile; the agent's setting decides (§3.2, §5.2)                                                                                                                                                                                                                                                                                                                                                                                    |
| Another program of a host uses the screen through `koda-desk`        | no path to it for another user: pipes of the Core, or a socket and a pipe of this user only; macOS: a token for each start, and `koda-disclaim` keeps the permissions from all other children; Windows: both ends check that they run from one file (§5.11). What stays: a program of the same user outside a sandbox can read that token, and could change the Core as well                                                                         |
| Phishing page or hostile iframe receives a vault credential          | origin binding of `login` entries to the field's frame; ask on every fill                                                                                                                                                                                                                                                                                                                                                                            |
| A page puts a frame of another site under the pointer                | a frame is no target; the point of the click is looked at last; every other document refuses the press meanwhile, and only the element can say that it came (R5187, R5188, R5229)                                                                                                                                                                                                                                                                    |
| Filled credential read back from the DOM or the clipboard            | the fields of a filled document are hidden by element, and every text of the page is compared with the values without spaces and signs, before it is cut (R5183, R5184); no tool presses a chord of the clipboard (R5191)                                                                                                                                                                                                                            |
| A tool or a page takes or replaces what the person copied            | no chord for copy, cut or paste; both permissions of the clipboard denied in every browser (R5191, R5192); a page can still replace it after a click (§5.9)                                                                                                                                                                                                                                                                                          |
| Secrets leak through screenshots                                     | masking of the text fields of a filled document and of every element that shows the value (R5186); password inputs are already masked by the browser; frames leave the machine only to the model provider that ran the action, to paired devices with scope `observe` (`computer.live`, `computer.sessions.frames`, L24) and, for host sessions, from the host to the desktop mirror (§5.11); take-over frames never leave the take-over view (§5.8) |
| One agent uses another agent's sign-ins                              | per-agent browser profile by default (§5.2)                                                                                                                                                                                                                                                                                                                                                                                                          |
| Agent operates the desktop without the user knowing                  | session-start approval local-only; indicator always visible and excluded from capture (macOS, Windows); tray state                                                                                                                                                                                                                                                                                                                                   |
| User cannot stop it                                                  | global hotkey required to start; stop path in main that does not depend on the Core (§5.7); indicator Stop; mouse-movement pause; `computer.stop` from paired devices                                                                                                                                                                                                                                                                                |
| Agent quits apps or locks the screen                                 | `system` class always asks                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Agent clicks or presses a key on Koda's own approval                 | self-target rule refuses pointer actions inside any Koda window (the approval panel included) and keyboard actions while a Koda window has focus; the injected-input check refuses an answer click that coincides with an injected click, on every platform including Wayland; approvals appear in a non-activating panel; approval buttons take only pointer clicks during desktop sessions (§5.5, §5.7, R54)                                       |
| Linux X11: no content protection                                     | the indicator and Koda windows appear in captures sent to the model; the self-target rule is the control; documented in the Experimental notice                                                                                                                                                                                                                                                                                                      |
| Browser reaches the LAN, local admin panels or Koda's own servers    | every connection (HTTP, CONNECT, WebSocket, worker, redirect) goes through the Koda proxy, which applies the address rule at connect time; service workers blocked; QUIC off; Koda's loopback ports always refused (§5.1)                                                                                                                                                                                                                            |
| DNS rebinding between Koda's resolution and the browser's connection | closed: the proxy resolves and connects to the same address it checks (§5.1)                                                                                                                                                                                                                                                                                                                                                                         |
| Stale macOS grants make the app look allowed                         | real capture and input self-test after each update; `stale` state with reset steps (§5.4)                                                                                                                                                                                                                                                                                                                                                            |
| Profiles hold session cookies                                        | profiles live under `userData` (file-tool denylist, L03); not exported; "Clear data"                                                                                                                                                                                                                                                                                                                                                                 |

## 8. Performance

- Screenshot capture + resize + encode: L27 B29 (target ≤ 150 ms p95 at 2560×1600). The path
  (main capture, copy to the Core's worker, WebP encode) is measured in the M0 spike before the
  number is fixed; until then the value is report-only.
- Main hands over the raw pixels and encodes nothing. Resizing and encoding run with `sharp`, which
  uploads already ship, in a worker thread and never on the Core thread (R4445).
- `computer.live` sends thumbnails ≤ 640 px wide at ≤ 2 fps and only while a subscriber exists.
- Browser contexts idle-close (§5.1) to keep memory under the L27 idle budget.
- The browser proxy adds one name resolution per new host (cached for the record's TTL, at most
  60 s; the check always uses the address actually connected) and one loopback hop per connection;
  target ≤ 5 ms added per request at p95 (report-only until measured, L27).

## 9. UI mapping

| UI                         | Change                                                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chat `work` block          | browser/computer tool calls appear as `ToolCall`s with action class and a frame thumbnail                                                                                                                                 |
| Chat, a session on a host  | the card names the host in its title. It has the last picture and no Watch, because a host sends pictures only while the person has the page (R5064). The take-over names the host before the address                     |
| Chat                       | **new** block `computer` `{ computerSessionId, kind, state, agentId, pausedBy?, takeover?, endReason?, lastFrame? }` with Watch, Stop, I'm done (take-over), Resume (paused)                                              |
| Chat `decision` block      | used for session-start, per-class and credential approvals; options Allow once / Allow for this session / Deny; buttons take pointer clicks only while a desktop session is live (§5.5)                                   |
| Agent editor → Permissions | **new** "Browser profile" select (Own — default / Shared / named profiles) with the shared-sign-ins note (§5.2)                                                                                                           |
| Settings → This computer   | **new** group "Computer use": rows for the L26 `computer.*` keys, desktop use (Experimental badge), the permissions of the system in a group above (L26 §5.14, R5920), browser profiles list (rename, clear data, delete) |
| Settings → This computer   | **new** group "Saved sign-ins" (M10, R5066): each `login` entry with its sites and the switch "Allow on hosts", with the text of `computer.vault_on_host_risk` beside it                                                  |
| Settings → Hosts → host    | the fact "Screen", and one sentence when agents cannot use it: no screen, Wayland, macOS or Windows without its program yet, another processor, or desktop use is off (R5067)                                             |
| Fill approval              | title "Fill in a saved sign-in?", rows with the host, the site and the entry for each field. The pinned card above the composer shows these rows too, and so does the inbox (R5040)                                       |
| Settings → Shortcuts       | row "Stop computer use" (global, `stop-computer-use`)                                                                                                                                                                     |
| Status bar Agents popover  | running agent line shows "controlling the screen" / "using the browser"                                                                                                                                                   |
| Inbox                      | needs-you items for take-over and missing permissions                                                                                                                                                                     |

View type changes (R18): `MessageBlock` gains the `computer` variant above, the 28th block type,
added at M9 (R39; `mcp-app` of L15 is the 27th); new
`ComputerSessionView { id, kind, state, agentId, runId, conversationId, profileId?, url?, askEveryAction,
actionCount, startedAt, endedAt?, endReason?, pausedBy?, takeover?, hostId? }`; new
`BrowserProfileView { id, kind, name?, agentId?, hostId?, engine, sizeBytes, lastUsedAt?, missing,
inUse }`; `Agent.permissions.browserProfile` (L10). `url` is the page of a live browser, redacted as in
`browser_tabs`. It is absent while the session is `taken_over` or `ended`, and for a page that is not
http(s) (R4827). `ToolCall` gains `actionClass?` and `frame?`, both from the action of its step (R4825).
`actionClass` is the class of the first `computer.action` of the step; a call that did nothing has none.
`frame` is the redacted picture that the model got with the result, so only a call that shows one has it,
and it goes with that result (R4831). A take-over gives no picture.

The block `computer` (R4826): one for each session, in the reply that its run had open when the
session started. It changes in place with the session and after each action, and goes on changing when
that reply is closed. A run without an open reply gets no block. `lastFrame` is the picture after the
last action, or the one before it when the action left none. A picture of a take-over never gets there.

## 10. Acceptance criteria

Criteria without a tag run on `linux-ci` (L28 §1).

1. With `FakeInputDriver` and a fake capturer at 2880×1800 (scale 2), a model click at the scaled
   centre lands on logical point (720, 450).
2. A model coordinate 3 % outside the screenshot returns `computer.out_of_bounds` and the driver
   receives no call.
3. Desktop session start produces a `decision` in `full-access` mode whose text key is
   `computer.desktop.start_warning`, and answering it from a `device:` principal is rejected with
   `approval.forbidden_principal` (L09 §5.8, `answerable_by = 'local-desktop'`).
4. With the hotkey registration mocked to fail, starting a desktop session returns
   `computer.hotkey_unavailable`.
5. With the fake main and a fake driver blocked inside a `type` call and the Core's event loop
   blocked, triggering the stop hotkey kills the driver process, a fresh driver receives
   `releaseAll()`, and once the Core resumes every live computer session ends with `hotkey`.
6. Moving the fake cursor 30 px between two actions pauses the session with `user_input`; moving it
   30 px while answering an approval, then acting, does not pause (baseline reset).
7. `browser_fill_secret` on a field inside an iframe whose origin is not in the credential's
   list fills nothing and returns `browser.credential_origin_mismatch`, even when the top-level
   origin is in the list.
8. After a scenario that fills a canary username, password and TOTP, `browser_snapshot` and
   `browser_extract` of that page contain none of them, and the DB, logs, events, blobs and provider
   request recordings contain no occurrence of the canary (L28 I2). On that page `browser_press`
   with `Control+A` then `Control+C` (or `Meta+C`) in the filled field returns
   `browser.filled_page_copy` and the clipboard of the context holds no canary; every fill asked
   Allow once / Deny with no "Always allow" option.
9. A take-over rejects agent tool calls with `computer.taken_over`; `computer.takeover.done`
   resumes the run with a tool result; an unanswered take-over after 30 min holds the run
   `approval-expired`.
10. Clicking a button named "Place order" on a fixture page asks for approval when the agent has
    `canSpendMoney=false`, even in `full-access`.
11. `browser_open` to `http://192.168.1.1/` is refused unless an egress rule allows it; a
    fixture page that redirects (302) to `http://127.0.0.1:<koda remote port>/` is refused at the
    redirect hop, and a link click to it is refused too.
12. A scheduled (unattended) run calling the desktop `computer` tool gets
    `computer.unattended_denied`.
13. Two runs needing different profiles with 3 contexts open: the fourth is held `computer-busy`
    and starts when one context closes.
14. Every `computer.action` event references frames that exist in the blob store or were released
    by thinning or retention (and then resolve as "no longer kept"); after retention elapses (fake
    clock) the frames are released and the events remain unchanged. A session whose frames pass
    500 MB releases every second older frame's blob and no event row is rewritten.
15. On Linux with `XDG_SESSION_TYPE=wayland` and a fake portal on the session bus,
    `platformSupport` is `wayland-portal`; a session start calls `SelectDevices` and `Start`, a
    click becomes `NotifyPointerMotionAbsolute` + `NotifyPointerButton` with the §5.3 coordinates,
    and the restore token is stored in the vault; with no RemoteDesktop portal, `platformSupport`
    is `wayland-no-portal`, desktop tools are not declared, and the `uinput` opt-in is offered.
    `linux-ci`; real GNOME and KDE `manual`.
16. A model profile with `computerUse='anthropic'` receives the native toolset declaration;
    one without native support receives the generic `computer` tool.
17. With the fake main reporting Koda window bounds and focus: a `click` inside a Koda window (the
    approval panel included) and a `key` while a Koda window has keyboard focus return
    `computer.self_target` and the driver receives no input call; with Koda frontmost but the click
    target outside every Koda window and no Koda window focused, the click is delivered (R54).
18. A run tainted by a `web_fetch` before a desktop session starts gets `ask_every_action = 1`:
    every `pointer` action produces an approval without "Allow for this session"; a taint from
    another source during a session empties `grants` and has the same effect. A browser run whose
    only taint is its own page gets one approval per registrable domain (a second click on the same
    domain after "Allow for this session" does not ask); the same run after a `web_fetch` of another
    site asks on every click.
19. A `type` call with 120 characters reaches the fake driver as 3 calls of ≤ 50 characters, and a
    stop between chunks prevents the remaining chunks.
20. Two agents with default settings use two different `agent` profiles; a cookie set in one is
    absent in the other.
21. An installed engine folder whose revision marker differs from the bundled `playwright-core`
    revision reports `engineInstalled: false`. A fixture archive served with one byte changed (same
    size) fails the install with `computer.install_failed`, leaves no folder under
    `PLAYWRIGHT_BROWSERS_PATH` and is not retried; the correct fixture archive installs and the
    engine launches (edge4#18).
22. Real-machine items (permissions, content protection, Retina scaling, UIPI, X11, the
    non-activating approval panel, stale grants after an unsigned update) are covered by L28 manual
    checklist items M7–M9 `[manual]`.
23. During a live desktop session (fake main and fake focus bridge), an approval raised for it is
    shown in the non-activating panel; answering it with a pointer click leaves the recorded
    frontmost application and keyboard focus unchanged, and the agent's next `key` action is
    delivered to that application (edge3#20).
24. A rebinding fixture name that resolves to a public address on the first lookup and to
    `127.0.0.1` on the next is refused when the browser connects, and no request reaches the
    loopback fixture server; a page script opening `ws://127.0.0.1:<koda remote port>/` is refused;
    a page that registers a service worker gets none; a subresource on a private address is
    refused at connect time (edge3#21).
25. On a fake unsigned-track macOS build after a version change, with the OS flags "granted" and the
    fake capturer returning a blank frame, `computer.permissions.check` reports `stale`, a desktop
    start returns `computer.permission_stale`, and a passing self-test clears it (edge3#22).
26. Changing `computer.desktop.maxActions` to 10 ends a desktop session after the 10th action with
    `limit`; `computer.browser.takeOverMinutes = 5` expires a take-over after 5 min (fake clock).
    With `contextIdleMinutes = 10` and a 30-minute take-over, the context is still open after
    20 minutes of take-over and closes 10 minutes after "I'm done" with no further action.

27. Keyboard detection: with the fake driver's last-input clock advanced while no injected event
    is pending, the next action pauses the session with `user_input`; advancing it only inside
    Koda's injection window does not. `linux-ci`
28. Host computer use against the SSH fake: a remote-core host without a display reports
    `display.kind = null` and desktop tools are not declared for its runs; a headless host browser
    take-over streams screencast frames to the desktop card and the card's click reaches the page
    as `Input.dispatchMouseEvent`; `browser_fill_secret` for an entry without "Allow on hosts"
    returns `computer.secret_not_on_host`; the desktop kill switch ends a fake `koda-desk` session
    and `releaseAll` is called. `linux-ci` (M10)
29. On an agentless host run, `browser_open http://localhost:3000` with port 3000 detected on the
    host loads the page through the L24b forward. `linux-ci` (M10)
30. WebRTC (edge4#17): a fixture page that creates an `RTCPeerConnection` and a data channel to a
    peer on `127.0.0.1` (and to a LAN fixture address) gathers no `host` or `srflx` candidate, the
    UDP fixture listener receives no packet and the connection never reaches `connected`; the
    launch arguments of a host browser carry the same two flags. Run per engine available on the
    runner (`playwright-chromium` always; `chrome`/`msedge` where installed), and for those two the
    profile's `Preferences` holds `webrtc.ip_handling_policy = disable_non_proxied_udp` before
    launch. `linux-ci`
31. Vault fill on a remote-core host (with L24b §10 #34 and #84): the desktop fill approval shows the host and
    the checked origin; the values reach the host only after it is allowed; a `frameOrigin` that
    does not match the entry is denied with `browser.credential_origin_mismatch` and nothing is
    sent; for a TOTP entry the host receives a 6-digit code and the seed canary appears nowhere on
    the host (wire capture and filesystem); a snapshot of the filled page reads `[filled:password]`
    on the host, and the mirror at the desktop has neither its text nor the value; with the link down
    the tool returns `computer.secret_not_on_host`. `linux-ci`
32. `koda-desk` on macOS (edge4#16): unit test — the host Core starts every child through
    `koda-disclaim` (`koda-desk` is started by `launchd`), a child that cannot be disclaimed does not
    start, and a `koda-desk` socket connection without the per-start token is closed;
    manual (L28 M24, R4485) — after a Koda update that does not change the `koda-desk` hash, Screen Recording and Accessibility still
    work on the host and a shell command started by an agent cannot capture the screen.
33. Profile choice: the `browser_open` tool schema has no profile field; an agent configured to use
    `own` that passes `profile: 'shared'` gets a schema validation error and its session uses its
    own profile; the shared profile's cookie is absent from its pages.
34. Desktop screenshots taint: after a desktop `screenshot`, a `send`-class integration call of the
    same run asks with reason `tainted_sensitive`, except with Full access and a person there (L09
    R5841); the session's next `pointer`
    action is still decided by §5.5 (first-use grant), not asked on every action.
35. Downloads: a file saved by `browser_download` lands in the calling run's root, has an artifact
    and a `tainted_files` row, and a later clean session that reads it with `read_file` becomes
    tainted; two agents on the shared profile each get their download in their own output dir; an
    external-instruction run's download lands under `external/<cnv_id>/downloads/`; a page-initiated
    download (script click, no tool call) leaves no file; a file above the L14 cap returns
    `browser.download_too_large`.
36. Injected-input check: with the fake main reporting no window bounds (Wayland), an injected
    driver click on the approval panel's Allow button does not answer the approval
    (`approval.injected_input`, card pending); a user click 500 ms after the last injected event
    answers it; an `approvals.answer` from `local-desktop` without `clickAt` during the live session
    is refused `approval.injected_input`.
37. Take-over of a headless local browser opens the live view (no relaunch; the page and its cookies
    are unchanged afterwards); `computer.takeover.input` from a `device:` principal gets
    `rpc.forbidden`; while `taken_over`, `computer.live` emits no frame and no take-over frame or
    input event appears in the blob store, logs or session log.
38. Host profiles: an agent with sessions on the desktop and on a host has two `agent` profiles;
    a host's shared profile is created at its first browser use while the desktop's shared profile
    exists.
39. Core crash: with a fake driver holding `Shift` down, killing the Core makes main kill the
    driver and a fresh driver receive `releaseAll()` before any Core restart; after restart the
    pending `pointer` call is "outcome unknown" and is not replayed.
40. Further guarantees: `browser_upload` and a `system` chord ask every time and never offer "Allow
    for this session"; `browser.profiles.delete` and `clearData` on a profile with an open context
    return `browser.profile_in_use`; three consecutive out-of-bounds coordinates end the session
    `failed`; `computer.stop` from a paired `device:` principal ends a live desktop session; turning
    on the `uinput` opt-in shows `computer.desktop.uinput_warning` and stores nothing until it is
    confirmed.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied in the closing pass: L01 §11 (§5.4 runs the self-test through `computer.selfTest`, §5.7
names `computer.approvalPanel.show/update/hide` and the panel's `local-desktop` client) and L08
§11 item 2 (§3.2 has no risk-class column and links L08 §5.10). The requests to L01 (bridge
messages, L01 §3.6), L09 (browser-context listener, L09 §5.11), L24b (`display` in the probe,
`koda-desk`, live view, one-fill vault values) and L29 (`koda-desk` builds, L29 §5.2) are satisfied
there.

Round 8 requests, satisfied by their owners (closing pass): L08 §5.10 drops `profile` from `browser_open` and adds `taint` to the `computer`
row's observations (`screenshot`, `zoom`); L09 §5.2 step 14 gains the exception "not asked when
every taint source of the run is that computer session's own observation" and §5.15 lists desktop
screenshots and `browser_download` (effect 5 reads "file tools and `browser_download`"); L01 §3.6
adds `computer.wasInjected` and main runs the stop path steps 1–2 when the Core exits with a live
desktop session; L24b §3.2 `hostlink.computer.screencast` carries JPEG chunks only (no
`frameBlobId`).

### Contracts (coordinator, at the owning milestone)

- Frozen with contract 0.10: the procedures of §3.1, the views and the block of §9, 34 error codes,
  the seven events of §3.3, the bodies of the bridge messages, the messages of the driver process
  (`src/contracts/computer-driver.ts`) and `browserBuilds` (`src/contracts/browser-builds.ts`).
  `secrets.setAllowOnHosts` came with contract 0.11.
- Round 8: procedures `computer.takeover.view` (stream) and `computer.takeover.input` (both
  local-only); error codes `approval.injected_input`, `browser.download_too_large`,
  `browser.filled_page_copy`; message key `computer.desktop.uinput_warning`; L01 bridge call
  `computer.wasInjected { at }` → `{ injected }`; `browser_open` loses `profile`;
  `approvals.answer` input field `clickAt?` (L09 §3.1).
- Error codes `computer.permission_stale`, `computer.secret_not_on_host`; `stale` in the permission
  value union; `platformSupport` values `wayland-portal`, `wayland-no-portal` (retire
  `wayland-unsupported`); setting key `computer.desktop.uinputOptIn` (in the L26 registry) in
  `src/contracts/settings.ts`; a dependency for a D-Bus client in the driver process.

### Other documents

- **Round 6 (edge4#5, #16, #17, #18):** vault fill on hosts follows L24b §5.20; `koda-desk` is an
  app bundle with its own launch agent (L29 §5.2 builds it, L24b §2.6 places it); WebRTC flags;
  `browserBuilds` pin (L29 §5.10). Contracts: `browserBuilds` in the build-manifest schema; the
  `browser.credential_origin_mismatch` code is reused for host fills.
- **L03:** vault records gain a local-only "Allow on hosts" switch for `login` entries, with the
  risk text key `computer.vault_on_host_risk` (§5.11 one-fill delivery); the Wayland portal restore
  token is stored as a vault record of kind `token` owned by `computer` (§5.4). Owner: L03.
