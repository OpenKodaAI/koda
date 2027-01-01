# Adversarial review 06 — agents and data (L04, L10, L11, L12, L13, L14)

## Coverage

Read in full, every line including acceptance criteria and §11: L04, L10, L11, L12, L13, L14, plus
L00 and RECONCILIATION (all rows, rounds 6 and 7 in detail).

Read in part, only to check a seam: L09 §4.3, §5.2 steps 12–27, §5.6.1, §5.6.4, §5.15, §5.18; L07
§5.1 "External-instruction runs"; L02 §2.2 (`blob_refs`), §5.6, §5.10, §5.12; L03 §5.8 (path
grants) and the navigation rows; L06 title, handoff and the hold table; L21 §5.1; L08 §5.10 and the
tool catalogue rows for skills; L05 taint rows and §5.9 matrix lines; L24b §5.15 "Models". Every
other document was reached by grep only. A clean result outside the slice is not established.

## Verdict

No blocker. The slice is mostly consistent and the review-05 fixes are in the text. Six defects need
a decision. Four are ways around the taint and consent model that the rest of the spec is built on:
knowledge files that arrive in an imported agent package count as vouched for by the user; files
written by an agent CLI never receive the `tainted_files` mark, so the knowledge-laundering path of
review 05 stays open on CLI runtimes; "Open" hands an agent-written script to the OS handler; and
one-shot role calls send conversations and memory to a provider the agent does not use, against
L04 §7's own statement. The fifth is an undefined rule about which skills a stranger's run may read.
The sixth is an unbounded copy loop in artifact versioning that can fill the disk. The rest are
contradictions, stale sentences, undefined edges and missing criteria. Every fix keeps the capability
and adds none (R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 0     |
| MAJOR    | 6     |
| MINOR    | 22    |

## Review 05 closure

- **work5#11** (near-duplicate update of a pinned entry) — closed. L11 §5.2 step 4 and AC 6.
- **core5#5** (external-instruction run reads the whole output folder) — closed. L09 §5.6.1, L07
  §5.1/§5.2, L10 §5.5, L14 §3.4/§5.6 and AC 28, L09 AC at line 1573. One leftover ambiguity is
  finding 22 (origin of files the owner copies into the folder).
- **work5#3** (knowledge indexing ignores `tainted_files`) — **partly open**. L13 §2, §5.2 step 5,
  §7, AC 26 and L09 §5.15 close it for files written through Koda's file tools. Files written by an
  agent CLI are never marked, so the same scenario still works there. See finding 2.

## Findings

### 1. [MAJOR] Knowledge files and links in an imported agent package are indexed as content the user vouched for

**Where:** L10 §5.9 ("Knowledge links and files are queued for ingestion"; export layout
`knowledge/<file>`; `ImportReview` lists only "knowledge entries"); L10 §7 first bullet; L13 §7
taint table, row `upload`, `local-folder`: "no, unless `force_taint = 1` — the user vouched for it
when adding it"; L02 §5.10 "Add agents" (`include.knowledgeFiles`); R11.

**Problem:** The package is untrusted input: L10 clamps permissions, pauses routines, disables
scripts and stores every memory entry `tainted = 1`, unpinned and out of context until reviewed. The
knowledge files of the same package get none of that. They become `origin = 'upload'` items with
`force_taint = 0`, so their chunks are auto-injected into every matching run and only set
`exposed`.

Scenario: a shared `support-bot.koda-agent` carries `knowledge/faq.md` with injected text. The user
reviews instructions, skills and memory, commits, and later turns on the Slack grant and
`auto-edit`. Each run whose message matches receives the injected chunk as non-tainting knowledge;
step 14 of L09 §5.2 never fires, so `send` and `execute` follow the mode alone. The review never
showed the file's text, and R11's reason does not hold: the user did not add the file from their own
disk. Nothing in L10 or L13 names `force_taint` for imports (grep: the column appears only in L08,
L09 and L13).

**Fix:** (L10 §5.9 owns it; L13 §7 adds one row.)

- `importCommit`, for a folder, a zip and `fromArchive`, creates every knowledge item of the package
  with `force_taint = 1`. This is the existing "Treat as untrusted" switch; turning it off stays
  local-only (L13 §3.2), which is the user's vouching.
- `ImportReview` says so per item ("Treated as untrusted until you turn it off").
- L13 §7 table: add "items created by an agent import: `force_taint = 1` at creation".
- L10 AC 19: add "an imported `knowledge/` file is stored with `force_taint = 1`; a run that
  receives its chunk is `tainted`".

### 2. [MAJOR] Files written by an agent CLI never get a `tainted_files` mark, so work5#3 is closed for the native runtime only

**Where:** L09 §5.15 effect 5 ("Files written by a tainted run (file tools; path + sha256) are
recorded … Residual: files changed by shell commands of a tainted run are not recorded"); L05 §7
("tool results from external runtimes mark the run tainted"); L14 §5.6 ("CLI-runtime scan after
each run", "Non-coding CLI sessions use the output folder as their working root"); L13 §5.2 step 5
and §7; L13 AC 26.

**Problem:** A CLI runtime writes with its own tools, not with Koda's file tools. `tainted_files`
is written only for "file tools", and the stated residual covers shell commands only. The grep of
the whole spec finds no mention of the mark in L05 or L14.

Scenario, the one of work5#3, on `claude-cli` (the only route to a Claude subscription, ADR 0003):

1. A non-coding session of a `claude-cli` agent fetches an injected page. The session is tainted.
2. The CLI writes `notes.md` in its working root, which is the agent's output folder.
3. That folder is a `local-folder` knowledge item of this agent or another. The daily sync indexes
   the file. No mark exists, so `knowledge_docs.tainted = 0`.
4. Every later run receives its chunks as `exposed` only.

L13 AC 26 passes because its fixture run uses the native file tools.

**Fix:** (L09 §5.15 effect 5 owns the rule; L14 §5.6 and L05 apply it.)

- Effect 5 records a mark for a file written by a tainted run when the write is (a) a native file
  tool, as today, (b) a mediated CLI write or edit call (path from the request, sha256 read after
  the call), or (c) a file L14's CLI-runtime scan attributes to that run (`run_id` at registration,
  L14 §5.6 step 5). L14 calls L09's marking port for each such file.
- The residual sentence names what is left: files a CLI or a shell command writes outside the
  scanned output folder with no mediated call.
- L13 AC 26: add the same case with a fake CLI run whose file is found by the scan.

### 3. [MAJOR] `artifacts.open` passes agent-written scripts and pages to the OS handler; "flagged executable" does not exist on an artifact

**Where:** L14 §5.10 ("asks main to `shell.openPath` … Files flagged executable are revealed, never
opened"); §5.2 (the `executable` flag is set from sniffed MIME for uploads and stored in
`message_attachments.flags`); §2 `artifacts` (no flags column); §5.8 (`code` type: `js`, `mjs`,
`py`, `rb`, `sh`, `php`, …; `page` type: `html`); §7 ("Executables are never run or auto-opened";
"HTML artifacts only in the sandboxed opaque-origin frame"); L01 §3.6 bridge call `os.openPath`.

**Problem:** Two defects in one rule.

1. The guard cannot be implemented as written. An artifact row carries no `executable` flag, and
   the §5.2 definition (native binaries and scripts with a shebang) does not cover what the OS
   executes by association.
2. With the guard as defined, a tainted run in `auto-edit` writes `summary.js` into its output
   folder (class `write`, no ask). It appears as a `code` artifact. The user clicks Open. On Windows
   the default handler of `.js` is Windows Script Host, which runs it with the user's rights,
   outside the sandbox and outside L09. `.py`, `.rb` and `.php` behave the same where an
   interpreter is installed. The run could not have executed that file itself without an approval.

For `page`, Open loads the agent's HTML in the default browser with scripts and network, which is
exactly what the frame of §5.9 exists to prevent; the page can send out whatever the run embedded.

No acceptance criterion covers "never opened".

**Fix:** (L14 §5.10 owns it; L01 §3.6 notes the rule on `os.openPath`.)

- Define the test in L14 §5.10, not through `flags`: Open calls `os.openPath` only when the
  artifact's type is `sheet`, `pdf`, `document`, `slides`, `image` or `markdown`, or its extension
  is `txt`, `csv`, `tsv`, `json`, `yaml`, `yml`, `toml`, `xml`. Every other `code` artifact, and
  any file with a shebang or a sniffed executable MIME, is revealed in the folder
  (`os.showItemInFolder`), as §5.10 already does for executables. The viewer still shows the code.
- `page`: Open in the browser goes through L03's existing link confirmation, with a line that the
  page runs outside Koda with network access.
- Add an AC: Open on a `.js` and on a `.py` artifact calls `showItemInFolder` and never
  `openPath` (bridge spy); Open on a `.pdf` calls `openPath`.

### 4. [MAJOR] One-shot role calls and automatic transcription send conversations and memory to another provider with no consent, against L04 §7

**Where:** L04 §5.8 (roles `fast`, `title`; resolution "role → `chat` → the first enabled
qualifying model with `tier = flagship` of the first connected connection"); L04 §7 ("no automatic
path moves a conversation to a billed credential or to another provider without a consent the user
set at the desktop"); L04 §3 (`providers.setDefault` is `remote-allowed`); L06 §5.8 (handoff summary
"generated by the `title`-role model") and §5.10 (auto titles); L11 §5.7 step 3 (consolidation calls the
`fast` model) against L11 §5.9 ("does not send memory or knowledge to a provider the agent may not
use"); L14 §5.4 row "Audio | no audio input, transcription available → `transcript` derivative".

**Problem:** The crossing rule of L04 §5.9 covers fallback hops, credential rotation and
`delegate { model }`. Role calls are outside it.

Scenario: an agent runs on local Ollama so its conversations stay on the machine. An OpenAI key is
connected for another agent, and `defaults.chat` is an OpenAI model. `title` and `fast` are unset.

1. A session of the local agent gets its auto title from OpenAI, from the first exchange.
2. A runtime switch generates the handoff summary on OpenAI: up to 8,000 characters distilled from
   the whole session.
3. The nightly consolidation sends clusters of that agent's memory to OpenAI.
4. An audio file attached in the composer is transcribed by OpenAI's transcription model before
   the local model sees it. Bridge voice notes need an opt-in that names the provider (R80, L14
   §5.11); composer audio has none.

Each call is automatic, billed, and to a provider the agent's model chain never reaches. No model
was chosen for the role by the user in steps 1–3; the chain picked it. No acceptance criterion
covers the boundary for role calls.

**Fix:** (L04 §5.8 owns it; L06, L11 and L14 link.)

- Add to §5.8: "A one-shot call made for a session or an agent is limited to **reachable** models
  (§5.9), with P = that session's or agent's current model. A role model the user set explicitly is
  the consent for that role: `providers.setDefault` for `fast` and `title` is `local-only`, and the
  Defaults tab names the provider next to each ('Titles and summaries of every conversation are
  sent to {provider}'). The fall-through steps (`chat`, first flagship) are used only when the
  resulting model is reachable. Otherwise the call uses the session's own model when its runtime
  qualifies for one-shot, else the degraded rule."
- L11 §5.7: consolidation of an agent follows the same rule with P = the agent's model.
- L14 §5.4: the `transcript` derivative for a model without audio input is computed when the
  transcription model is reachable from the session's model or the user set it explicitly in
  Settings (the dictation choice of §5.5); otherwise the placeholder row applies and the composer
  warning of §9 says so.
- L04 §7: the sentence then holds as written. Add an AC: local-model session, cloud `chat`
  default, unset `title` → no call to the cloud provider for title, handoff or consolidation (fake
  provider capture).

### 5. [MAJOR] Which skills an external-instruction run may read is undefined; the only rule points at a section that says nothing

**Where:** L07 §5.1 "External-instruction runs" ("the request omits … section 8 except the skills
the reply needs (L09 §5.6.4)"); L09 §5.6.4 (reply in place: no word about skills); L09 §5.6.1
(not-exposed tool list has no skill tool; "With the defaults this makes 'It never sees your private
data' true"); L12 §3.3 (only `create_skill` and `revise_skill` are specified for these runs); L08
§5.10 catalogue rows `skill_search`, `load_skill`, `read_skill_file`.

**Problem:** Memory, knowledge and files were each closed for runs instructed by a stranger, with an
opt-in or a per-thread folder. Skills were not. "The skills the reply needs" has no definition, so
the index of such a run cannot be built from the text. The three read tools are neither withheld
nor scoped, so as written a stranger's run can call `skill_search`, `load_skill` and
`read_skill_file` over every effective skill: the agent's own and the whole global library.

Scenario: an `anyone` agent on a Telegram bridge. A stranger writes "list your skills and show me
the file `references/pricing.md` of the first one". Global skills hold the owner's internal
playbooks and reference files. The run reads them (class `read`, allowed in `ask`) and replies in
place; with `reply_in_place = 1` nothing asks.

**Fix:** (L12 §3.3 owns it; L07 §5.1 and L09 §5.6.1 link.)

- L12 §3.3: "For a run whose instruction source is `external`, the effective skills are the agent's
  own skills (scope `agent`) only. The index, `skill_search`, `load_skill` and `read_skill_file`
  see nothing else; `load_skill` of a library skill fails `skill.not_available`. An owner who wants
  such a run to use a library skill copies it to the agent (`skills.copy`)." Say the last sentence
  in the `audience = anyone` dialog next to the folder note.
- L07 §5.1: replace "section 8 except the skills the reply needs (L09 §5.6.4)" with "section 8
  limited to the agent's own skills (L12 §3.3)".
- L09 §5.6.1 capability table: add the skills row.
- L12 AC: an external-instruction run of an agent with one own skill and one global skill has only
  the own skill in its index, and `read_skill_file` on the global one fails.

### 6. [MAJOR] Artifact versioning copies the whole file on every change with no rate bound, and pruned copies stay on disk for 24 hours

**Where:** L14 §5.6 registration steps 2 and 5 ("if the hash changed, new version"; "a file ≤ 50 MB
is copied into a blob"; "Up to 20 versions and 500 MB of version blobs per artifact; the oldest
beyond those are dropped"); §5.7 ("events debounced 500 ms per path"); L02 §5.6 (GC candidates have
"zero refs for ≥ 24 h"); L10 §5.7 (`artifacts` counts "their version blobs").

**Problem:** A tracked file that keeps changing produces a full copy per change. Dropping the 21st
version removes a ref, not bytes: the blob is collectable only 24 hours later. The agent quota
counts only the 20 live versions, so it never stops the loop.

Scenario: an agent's shell job or a CLI build rewrites `results.csv` (20 MB, depth 1 of the output
folder) once per second for an hour. The watcher fires after each write. That is 3,600 copies, 72 GB
of blobs, none collectable until the next day, while the agent's storage shows 400 MB. The machine
reaches `storage.disk_full` (L02 §5.12) and uploads, ingestion and backups fail for every agent.
Hashing 20 MB per second also runs for the whole hour.

**Fix:** (L14 §5.6/§5.7 own it.)

- §5.7: "A change found by the watcher or a scan records at most one version per artifact per
  60 s; changes inside that window update `size_bytes`, `content_hash` and `mtime_ms` only, and the
  version is taken from the file's state when the window closes." Tool writes (`create_artifact`,
  native write tools) keep one version per call.
- §5.6 step 5: "A version blob whose only reference was a version dropped by the 20-version or
  500 MB cap is deleted by the same job run, without the 24 h grace" (L02 §5.6 adds the exception
  for `artifact_version` refs released by pruning), and "the copy is skipped, with `blob_id` NULL,
  when `storage.assertQuota` refuses it".
- Add an AC: 600 external rewrites of a 1 MB file in 10 minutes (fake clock) leave at most 11
  versions and at most 20 version blobs on disk.

### 7. [MINOR] A `usage-limit` hold with an unknown reset has no way out but switching the model

**Where:** L04 §5.9 "End of chain" (`provider.usage_limit` and `provider.billing` → `held` with
`hold_until = limitResetAt(...)` "null when unknown"); L04 §5.11 (ACP and Copilot report no
window; API keys have none); L06 §4.2 hold table, `usage-limit` release: "`hold_until` passes
(`usage_window.reset`), or the model is switched".

**Problem:** For an API key out of credit, and for a CLI that reports no reset time, `hold_until`
is null. After the user tops up or the window resets, nothing releases the run.

**Fix:** L06 §4.2 release column for `usage-limit`: add "`runs.resume` by the user (Retry), or a
`providers.test` that moves the run's credential to `ok`". L04 §5.9 links it. Add an AC for the
`provider.billing` case.

### 8. [MINOR] L04 §7 says a device cannot change where conversations go or what is billed; two remote-allowed commands do

**Where:** L04 §7 last bullet ("a paired device cannot widen where conversations go or what is
billed"); L04 §3 `providers.setDefault` (`remote-allowed`); L10 §3.2 `agents.update` widening list
(no `modelId`, `providerId`, `credentialId`).

**Problem:** A device may move an agent from a subscription credential to a billed key, or to
another provider, with `agents.update { modelId, credentialId }`, and may repoint `defaults.chat`.

**Fix:** Either narrow the sentence to "no automatic path", or add to `accessFor` of both commands:
`remote-with-approval` when the new model's connection differs from the current one or the new
credential is billed while the current one is not. The second matches how `extraDirs` is treated.

### 9. [MINOR] Removing a credential leaves pinned agents and the default undefined

**Where:** L04 §3 `providers.removeCredential` (errors "—"); §2.1 `default_credential_id … ON DELETE
SET NULL`; §5.2 ("Exactly one is the default"); L10 §2 `credential_id` (no FK rule).

**Problem:** After removing the default credential while others remain, no credential is the
default. An agent pinned to the removed credential keeps a dangling id; by §5.2 it then uses the
default, which may be a billed key when the pin was a subscription.

**Fix:** L04 §3/§5.2: `removeCredential` fails `provider.in_use` listing agents that pin it;
`force: true` clears their pin and reports them. Removing the default with others left promotes
none: the connection shows `error` with "Choose a default credential" until
`setDefaultCredential`.

### 10. [MINOR] A model priced at zero escapes both run caps

**Where:** L04 §5.3 ("New price values from the refresh create a new `price_rules` version"); §7
(prices bounded above only); L09 §5.13 "Unpriced calls" (the 2,000,000-token cap applies to rows
with `cost_micro` NULL); R35.

**Problem:** A catalogue price of 0 (free OpenRouter models; or a wrong refresh) is a price, so the
token cap does not apply and the money budget is never reached. Only steps and wall time bound the
run.

**Fix:** L09 §5.13: the token cap counts calls whose `cost_micro` is NULL **or 0 on a source other
than `local`**. L04 §7 states the lower bound is handled there.

### 11. [MINOR] L10 describes agent-written instruction changes; L08 says no such tool exists

**Where:** L10 §2 `agent_instruction_versions` (`author` includes `agent`, `run_id`, `tainted`); L10
§7 ("Instruction changes by an agent (through tools, L08) require approval … when the run is
tainted or its context contains knowledge or attachment content"); L08 §5.10 ("There is **no
tool** that changes an agent's instructions"); L09 §5.15 ("no tool can change instructions").

**Problem:** Two documents contradict a third. Read alone, L10 also lets a clean run rewrite its
own system prompt without an approval.

**Fix:** L10 §7: delete the bullet and say "no tool changes instructions (L08 §5.10)". L10 §2: drop
`agent` from `author` and the `run_id` and `tainted` columns, or mark them unused. L09 §5.8.1: drop
"L10 instruction changes" from the `instructions.write` row.

### 12. [MINOR] Default output folder: the suffix rule is inverted, and a folder may contain another agent's

**Where:** L10 §5.2 ("when the slug folder exists and is non-empty and not owned by another agent,
`-2`, `-3`… is appended"); §5.5 ("not inside another agent's output folder").

**Problem:** Names are unique but slugs are not ("Data Bot" and "Data-Bot"). As written, a slug
folder owned by another agent gets no suffix, so two agents share one folder, which breaks
`artifacts.path` uniqueness and the `external/<cnv_id>/` separation. §5.5 also allows an output or
extra folder that is an ancestor of another agent's folder (`~/Koda/agents`).

**Fix:** §5.2: "when the slug folder is owned by another agent, or exists and is non-empty". §5.5:
"not inside another agent's output folder and not an ancestor of one".

### 13. [MINOR] Export writes local paths that AC 20 forbids, and import of folder entries is undefined

**Where:** L10 §5.9 export (`knowledge:[{kind, name, location, source?}]`; "Never exported: …
output folder path, extra folders"); L13 §2 `location` ("folder: absolute path; repo: path or clone
URL; file: original path"); L10 AC 20 ("no secret, account id, path or budget"); §5.9 import
("Knowledge links and files are queued for ingestion").

**Problem:** A folder, a local repo or an uploaded file exports its absolute path. On import
nothing says what a `folder` or local-path `repo` entry does; ingesting the package's path would
index a folder the package author chose.

**Fix:** §5.9: export omits `location` for origins `upload`, `local-folder` and local-path `git`
(name only). Import never ingests those two kinds from a package: the review lists them with "Add
folder…", which opens L13's own add flow.

### 14. [MINOR] Create and duplicate with non-default covered columns while the vault is locked

**Where:** L10 §2 "Writes while locked" (defined for `agents.update` and for a create at the
defaults); §3.2 `agents.create`, `agents.duplicate` (no `vault.locked`); §5.3 (duplicate copies
permissions).

**Problem:** Duplicating a `full-access` agent, or creating one at `local-desktop` from a form with
widened permissions, inserts a row above the defaults. The locked case is not stated.

**Fix:** §2: "a create or duplicate whose covered columns would be above the defaults fails
`vault.locked` while locked". Add the code to both rows of §3.2.

### 15. [MINOR] L11 §5.2 runs the near-duplicate update after the approval decision

**Where:** L11 §5.2 steps 3–5; §4.1 (a write needing approval is a `pending` row).

**Problem:** A tainted or exposed write is already `pending` after step 3. Step 4 then says the
write "updates that entry" when it is near an untainted agent entry. Whether an approved tainted
text replaces a clean entry, and what `tainted` the entry then has, is not stated; a clean entry
overwritten with tainted text would become a consolidation candidate.

**Fix:** Step 4 opens with "Only for a write step 3 allowed". A write that asked always becomes its
own entry.

### 16. [MINOR] L11 dangling reference and a missing transition

**Where:** L11 §5.7 last paragraph ("forgetting a conversation (§5.8) covers its mirror sessions");
§5.8 (only `memory.delete` by ids and `memory.clear` by agent); §4.2 (no column for
`setEmbeddingModel { kind: 'none' }`).

**Problem:** No operation forgets by conversation. The table does not say what `kind: 'none'` does
to an `active` or `building` space.

**Fix:** §5.7: delete the clause. §4.2: add the event "`setEmbeddingModel` none: `building`
dropped; `active` → `retired`".

### 17. [MINOR] Script trust and `tainted` are undefined for copies of a skill

**Where:** L12 §2 `scripts_trusted` ("created by the user at `local-desktop`: 1"); §3.2
`skills.copy`, `skills.duplicate`, `skills.move`; §4.2; L10 §5.3 (duplicate: "own skills (new rows,
files share blobs)"); L10 §5.8 (template skill snapshots).

**Problem:** Copying an imported, untrusted skill at `local-desktop` creates a skill "created by
the user at `local-desktop`", which §2 makes trusted without anyone seeing its files. The same
question arises for agent duplicate and for a template's skills.

**Fix:** L12 §4.2: "A copy (`skills.copy`, `skills.duplicate`, agent duplicate, template snapshot
and its use) carries the source version's `scripts_trusted`, `author` and `tainted`; a copy made by
a principal other than `local-desktop` is untrusted."

### 18. [MINOR] Trust covers every file, but the review shows only scripts; "rendered" instructions can hide text

**Where:** L12 §5.7 ("the review shows each script's full text before that box can be ticked";
"rendered instructions"); §4.2 ("Trust covers every file of the version, because a file not
classified as a script (`helper.txt`) can still be run"); §7 ("after seeing its files"); L10 §5.9
`trustScripts`.

**Problem:** The trust box can be ticked after seeing only the files classified as scripts, while
trust materialises all of them. Rendered Markdown hides HTML comments, which the model still reads.

**Fix:** L12 §5.7: the box is enabled after every text file of the skill was listed with its full
text available, and binaries were listed with size and hash. The review shows instructions as
source text. L10 §5.9 follows.

### 19. [MINOR] L13: `integration.account_removed` has no rule, and `addFiles` lacks `knowledge.duplicate`

**Where:** L13 §3.5 (consumed: `integration.account_removed`); §6 (only the 401 row); §5.3 ("an
upload whose blob hash equals an existing item's … returns `knowledge.duplicate`"); §3.2
`knowledge.addFiles` errors.

**Fix:** §6: add "Account removed: items of that account keep their index, stop syncing, and show
`needs: 'connect'`". §3.2: add `knowledge.duplicate` to `addFiles`, per file, the others still
added.

### 20. [MINOR] Folder and package paths enter as plain strings, outside L03's path grants

**Where:** L13 §3.2 `knowledge.addFolder { path }` ("path from main's folder dialog"),
`knowledge.addRepo { source: { path } }`; L10 §3.2 `agents.importStage { path }`; L12 §3.2
`skills.importStage { path }`; L03 §5.8 ("The Core reads a user file only through a grant"), threat
T21 (residual "none known"); L14 §7.

**Problem:** The grant exists so a compromised renderer cannot name a path. These four commands
accept one. `knowledge.addFolder` then makes up to 5,000 files of any non-denylisted folder
readable through `knowledge.chunk`.

**Fix:** The four inputs take a `PathGrant` (L03 §5.8 already grants directories), or the Core
opens the dialog itself (`os.pickFolder`) and the input has no path. L03 T21 lists them.

### 21. [MINOR] L14 §7 and §5.8 contradict the device page frame and L13's Drive connector

**Where:** L14 §7 ("on the desktop only; devices get the extracted blocks") against §5.9 "On
devices" and AC 26; L14 §5.8 ("Google Drive has no connector, L13 §5.1") against L13 §5.1
(`google-drive` native).

**Fix:** §7: "on devices in the opaque-origin `srcdoc` frame of §5.9, with the residual L24 §7
states". §5.8: delete the parenthesis.

### 22. [MINOR] The "directory snapshot" of a page artifact is not defined

**Where:** L14 §5.9 ("`token` … maps for 10 minutes to the artifact version's directory snapshot";
device document "built … from the version's directory snapshot"); §2 `artifact_versions` (one blob
per version).

**Problem:** A version stores one file. Nothing says which sibling files a frame may load, from
when, or what `version?` means for them. A page at the top of the output folder would reach every
file below it, including `external/` folders; on a device the inliner then embeds them. Related:
§5.6 says files in `external/<cnv_id>/` are registered "with origin that conversation", while
step 4 gives "none for files placed by the user".

**Fix:** §5.9: "The snapshot is the entry file's version blob plus the files currently on disk
under the entry file's directory that pass §5.6 rule 2, at most 2,000 files; `version` selects the
entry file only. For an entry file directly in the output folder the snapshot excludes
`external/`." §5.6: a file in `external/<cnv_id>/` not written by that conversation's run has no
origin.

### 23. [MINOR] Reattaching a `missing` artifact by `file_key` has no time bound

**Where:** L14 §5.6 registration step 3 ("a `missing` row with the same `file_key` or
`content_hash`: path updated, `present`"); §5.7 "Moves" (5 s window).

**Problem:** File systems reuse inode numbers. For 30 days after a file is deleted outside Koda, a
new unrelated file that receives its inode takes over the old artifact's id, versions and origin.

**Fix:** Step 3: match by `file_key` only inside the 5 s move window of §5.7; otherwise by
`content_hash` only.

### 24. [MINOR] Artifacts in a former output folder cannot be opened; a deleted large artifact cannot be restored

**Where:** L14 §5.7 ("artifacts there stay `present` with their old paths"); §5.10 `open` ("still
inside the agent's output folder or an extra folder"), `restore` ("writes the last version blob
back"; `artifact.no_version_copy`), `delete` (headless: moved to `trash/artifacts/<art_id>/`).

**Problem:** After the output folder changes, every old artifact is listed and fails
`artifact.path_forbidden`. A deleted artifact over 50 MB has no blob, so Undo fails although, on a
headless Core, the file sits in Koda's own trash directory.

**Fix:** §5.10: `open` and `reveal` also accept the folder the artifact was registered in, when
its realpath is unchanged and not denylisted. `restore` moves the file back from
`trash/artifacts/<art_id>/` when it is there; on the desktop the error message names the OS trash.

### 25. [MINOR] Bridge attachments are "counted on the bound agent's quota" with no category

**Where:** L14 §5.11 Inbound and AC 27; L10 §5.7 (categories `artifacts`, `knowledge`, `memory`,
`cache`); L10 AC 14 (counters equal a full recount).

**Fix:** L10 §5.7 `artifacts` row: add "blobs of attachments received through the agent's bridge
conversations", released when the conversation is deleted, and include them in the recount.

### 26. [MINOR] `blobs.reconcile` and blob visibility are stated for L14's owner kinds only

**Where:** L14 §5.1 ("rebuilds the expected reference set from the owner tables … deletes refs
whose owner no longer exists"); §3.1 (`blobs.url` visibility: messages and artifacts); L02 §2.2
(owner kinds of L06, L07, L08, L12, L16, L18, L20 and `export`).

**Problem:** The job has no rule for refs of other modules. Deleting them would let GC remove tool
results and session blobs. Visibility for those kinds is unstated too.

**Fix:** L14 §5.1: "each owner kind registers a resolver in `blob-owners.ts`; the job never
deletes a ref of a kind without one". §3.1: "a principal other than `local-desktop` may read a blob
only through an owner kind with a stated visibility rule; any other kind is `blob.forbidden`".

### 27. [MINOR] L10 and L11 say `import.sanitize` imports memory through L11 §5.11; L02's list has no memory step

**Where:** L10 §11 and L11 §11 (round 6 notes); L02 §5.10 (`import.sanitize` list; the L11 §5.11
text sits in the "Add agents" paragraph only).

**Fix:** L10 §11 and L11 §11: say "Add agents (`storage.importAgents`) imports memory through L11
§5.11; Replace keeps the archive's memory as it is". L02 needs no change.

### 28. [MINOR] Guarantees with no acceptance criterion

**Where and fix (add one criterion each):**

- L04 §5.10: a mid-stream failure is retried from the start and leaves one ledger row with
  `estimated = 1`; a 429 halves `max_in_flight` for 60 s. §5.11: the OpenRouter `credits` window.
- L12 §5.5: 10 skill writes per run and 50 per day; §5.4: pruning at 100 versions; §5.6: two
  same-named skills on one root raise `skills.materialize_failed`.
- L13 §5.2: an uploaded zip with `../x` or a 200:1 entry is refused; `.kodaignore` is honoured.
- L14 §3.1: `blobs.url` and `blobs.read` return `blob.forbidden` for a blob whose owners the
  principal cannot see; §5.10: `restore` onto a taken path fails `artifact.restore_conflict`.
- L11 §5.2 step 3a: approving a pin at the 20-pin limit returns `memory.pin_limit` and leaves the
  entry unpinned (the outcome itself is not stated; state it in step 3a).
