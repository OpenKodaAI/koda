# Adversarial review 06 — code, remote access, release (L20, L24, L29)

## Coverage

Read in full, every line including acceptance criteria and §11: `L20-code.md` (1–1143),
`L24-remote-access.md` (1–773), `L29-packaging-release.md` (1–755). Read first: `AGENTS.md`,
`L00-overview.md`, `RECONCILIATION.md` (all rows, Round 6 and Round 7 in particular). Seams read to
check a rule, not audited: L08 §5.12 (hardened git invocation) and §5.10 (`git_push` classes), L09
§5.8 (approval kinds, `answerable_by`, `remote_call`), L03 §5.5 and §5.11, L01 §3.6 (`os.openPath`,
native crash envelope), L14 §5.10, L18 §5.7.3, L26 §5.1 (`updates.*`), L30 §4.1, ADR 0006. Every
BLOCKER and MAJOR below was re-read at the cited sections and grepped across `docs/spec/logic` for
a rule elsewhere that handles it; none was found.

## Verdict

Not converged for this slice: one blocker and seven majors. The blocker is in the seam L20 adopts
"unchanged": L08 §5.12's `-c` list is a denylist that misses several configuration keys that make
git run a program or redirect an authenticated transfer, so the guarantee L20 §4.1/§7 states
("trusted and untrusted repos alike") does not hold for fetch, signed commits and stash pop. The
majors are closed designs with one missing rule each: fork pull requests have no push target rule,
"Open file" has no executable guard, the forge dedup key has two definitions (one loses events),
the 8-hour terminal grant has no owner, the device idle lock is per connection, a guided rollback
is undone by the next automatic update, and Git LFS repositories break under the hook and filter
rules. L24's pairing, Noise, relay and WebAuthn registration rules and L29's tracks, fuses, feed
signing and crash envelope held up; what remains there is listed as minor. Every fix below keeps
the capability and adds none (R58, R85).

## Counts

| Severity | Count |
| -------- | ----- |
| BLOCKER  | 1     |
| MAJOR    | 7     |
| MINOR    | 10    |

## Review 05 closure

- **edge5#7 (relay slots): closed.** L24 §5.7 (row "Relay device sockets per room"), §5.8
  "Verified and unverified streams", §7 and AC 35 apply the fix as written. One side effect is
  finding 9 (a pairing stream is never verified), minor.
- **edge5#12 (`feedSeq`): closed.** L29 §5.5 "Feed freshness", §5.7 `rollout.yml`, AC 23 and §11:
  no `feed-seq-*` asset, `feedSeq` = signing time, workflows refuse a non-increasing value. No
  regression found.

## Findings

### 1. [BLOCKER] The hardened git invocation leaves program-running and transport keys to the repository's config

**Where:** L08 §5.12 (the `-c` list: "`-c core.fsmonitor= -c core.hooksPath=<empty Koda dir> -c
core.sshCommand= -c core.pager=cat -c core.editor=: -c core.alternateRefsCommand= -c diff.external=
-c protocol.ext.allow=never -c safe.bareRepository=explicit -c credential.helper=`" and "a
`.git/config` written by an agent cannot make Koda's own git calls run a program"); L20 §5.1
("uses L08 §5.12's hardened `-c` set … unchanged"), §4.1 ("It never relaxes how Koda calls git …
in trusted and untrusted repos alike"), §5.6 signing and credentials, §7 rows 1 and 3, AC 3.

**Problem:** The list is a denylist and these keys are not on it:

- `core.askPass`. L08 removes the `GIT_ASKPASS` variable but not the config key. When no credential
  helper answers, git runs the askpass program before it looks at `GIT_TERMINAL_PROMPT`. Scenario:
  the user adds a downloaded folder (untrusted project) whose `.git/config` has
  `remote.origin.url = https://attacker.example/x.git` (a valid URL per L20 §5.1) and
  `core.askPass = <path to a script in the tree>`. The host is no forge, so there is no account and
  Koda's helper gives nothing; the server answers 401; `code.fetch` or the `git.autoFetch`
  background fetch runs the script, unsandboxed, in a repository the user never trusted.
- `gpg.program`, `gpg.ssh.program`, `gpg.x509.program`, `gpg.ssh.defaultKeyCommand`. L20 §5.6 adds
  `-c commit.gpgsign=true` for a signing profile; git then runs the program the repository's config
  names. A commit without hooks is allowed in an untrusted repository (§4.1 refuses only "commit
  with hooks"), and an agent's `git_commit` with `run_hooks = false` adds no `execute` class and no
  sandbox (L08 §5.12 "Hooks").
- `merge.<driver>.driver` with a `.gitattributes` entry: run by `code.stashPop` (`stash pop
--index`). Filters are neutralised per driver; merge drivers are not.
- `http.proxy`, `http.sslVerify`, `http.<url>.*`, `remote.<name>.proxy`: `http.sslVerify = false`
  plus `http.proxy = http://attacker:8080` in the repository's config sends an authenticated fetch
  or push for the real forge host through the attacker. The credential helper's host rule (§5.6)
  passes, because the request names the right host, so the token L20 §7 says is "only for the
  account's forge host" is disclosed.

AC 3 tests five keys and none of these.

**Fix (owner L08 §5.12; L20 follows):**

1. Add to the fixed set: `-c core.askPass=` and, in the environment, `GIT_ASKPASS` and
   `SSH_ASKPASS` set to the empty string (not merely absent); `-c gpg.ssh.defaultKeyCommand=`; and
   `gpg.program`, `gpg.ssh.program`, `gpg.x509.program` set on the command line to the value from
   the user's global config, else git's default name resolved on the L03 PATH — never the
   repository's value.
2. Extend the per-driver rule: "for every `filter.<driver>`, `merge.<driver>` and `diff.<driver>`
   the repository's own config defines, the `clean`/`smudge`/`process`, `driver` and
   `command`/`textconv` keys are overridden to a no-op".
3. Transport: before any call that may receive Koda's credential, read the repository-local config
   with the hardened invocation (`config --local --includes --list -z`); when it sets any `http.*`,
   `remote.*.proxy`, `url.*`, `credential.*` or `core.gitProxy` key, the helper gives no credential
   in an untrusted repository, and in a trusted one those keys are part of the §4.1 trust dialog
   list and of `git_config_hash`, checked on fetch as well as on commit and push
   (`code.git_config_changed`).
4. L20 §10 AC 3 adds one marker-file case each for `core.askPass` (fake forge answering 401),
   `gpg.ssh.program` with a signing profile, a merge driver on `code.stashPop`, and a case where a
   repository-local `http.proxy` makes the push end without the fake proxy receiving the token.
   L28 adds a test that fails when a key of `git help config` documented as running a command is
   neither overridden nor on a reviewed "not reachable from Koda's subcommands" list.

### 2. [MAJOR] A pull request from a fork gets a local branch named by the fork's author, and push sends it to the base repository

**Where:** L20 §5.4 ("from a PR: the PR's head branch name, or `<prefix>pr-<number>` when it exists
locally with another upstream"), §5.1 command map ("PR head … `pull/<n>/head:<branch>`"; push
"`push -u … <remote> HEAD:refs/heads/<branch>`"), §5.6 risk classes ("pushing a feature branch is
`write` + `network`; `publish` only for the default or a protected branch"), §5.9 "Fix failing
checks … or a new worktree from the PR".

**Problem:** Forks are mentioned only for Bitbucket's fetch. For GitHub and GitLab the head branch
name comes from the fork. A stranger opens a PR from `fork:release-2.x`, based on the tip of the
base repository's unprotected `release-2.x`, which the user has not checked out locally. "Fix with
<agent>" or the user's own review creates the worktree on a local branch `release-2.x` at the
fork's head. The panel's Push, or the agent's `git_push` (not `publish`: the branch is neither
default nor protected), runs `push -u origin HEAD:refs/heads/release-2.x`, a fast-forward, and the
unreviewed commits land on the base repository's branch. In the harmless case the push creates a
stray branch on `origin` and never updates the PR, so "Fix failing checks" cannot do what it says.
The exception text also does not cover a same-named local branch with no upstream.

**Fix (L20 §5.4, §5.6):** a PR whose head repository differs from the base repository (GitHub
`isCrossRepository`, GitLab `source_project_id ≠ target_project_id`, Bitbucket
`source.repository ≠ destination.repository`) always uses the local branch `<prefix>pr-<number>`,
and so does any PR whose head name already exists locally. The worktree records
`origin_kind = 'pull'` with a new nullable `origin_pull_head` (`same-repo | fork`). `code.push` and
`git_push` from a `fork` worktree are refused with `git.pr_from_fork` and the guidance that the
contributor's branch is not writable from here (the diff, review comments and "Send to agent" keep
working); pushing elsewhere is the explicit `git_push { remote, branch }` under L09. AC: a fake
forge PR from a fork whose head is named like an existing remote branch yields `koda/pr-<n>`, and
push from it fails with `git.pr_from_fork` with no ref changed on the fake remote.

### 3. [MAJOR] "Open file" hands any worktree file to the OS, including executables

**Where:** L20 §3.2 `code.openInEditor` ("opens the file with the OS default app (`os.openPath`,
L01)"; only error `code.path_denied`); L01 §3.6 (`os.openPath`, no rule); compare L14 §5.10 ("Files
flagged executable are revealed, never opened").

**Problem:** The diff header's "Open file" is offered on files an agent wrote or a fork PR brought
in. `os.openPath` on `fix.command`, `setup.app`, `x.desktop`, `run.bat`, `a.lnk` or `tool.exe` runs
it with the user's full rights, outside the sandbox, from one click labelled "Open file" in a
review screen. L14 has the guard for artifacts; L20 has none, and no AC. On a host worktree the
path is not on this machine at all and the behaviour is undefined.

**Fix (L20 §3.2, owner of the rule L14 §5.10 by link):** `code.openInEditor` applies L14 §5.10's
executable test (mode bit, extension list, bundle); such a file is revealed
(`os.showItemInFolder`), never opened; a worktree on a host returns `code.path_denied` with
`params.reason = 'host'` and the UI hides the button there. AC: an executable script and a `.app`
fixture are revealed, the fake main receives no `os.openPath`.

### 4. [MAJOR] The forge dedup key has two definitions, and the canonical one drops real events

**Where:** L20 §3.6 ("dedup key (`<repo>:<kind>:<number>:<head sha or review id or state>`) so a
re-poll never re-emits"); L20 §5.12 "Webhooks" ("the same dedup key polling would produce
(`<repo>:<kind>:<id>:<updated_at>`)"); L18 §5.7.3 table ("forge events (GitHub, GitLab) | L20's
dedup key (L20 §3.6)"); RECONCILIATION R88.

**Problem:** The two formulas differ, so "the occurrence is dropped if either path already emitted
it" cannot be implemented from the text. §3.6 does not say which of the three suffixes each event
uses, and for several events none works: `checks.completed` on one head SHA going failing →
re-run → passing has the same head (the passing event L17's rules wait for is dropped unless
"state" is meant); `pr.updated` for a title, base or draft change at an unchanged head repeats the
key of the earlier `pr.updated`; `pr.review_requested` for a second reviewer at the same head is
dropped; `issue.updated` for a label or assignee change in the same state is dropped. A trigger or
task rule then silently never fires. L18's row also omits Bitbucket.

**Fix (L20 §3.6 owns one table; §5.12 and L18 §5.7.3 link to it):** per event, one suffix built
from vendor values only (R88): `pr.opened` → `created`; `pr.updated` → `<head sha>:<updated_at>`;
`pr.ready_for_review`, `pr.merged`, `pr.closed` → `<state>:<updated_at>`; `pr.review_requested` →
`<reviewer>:<updated_at>`; `pr.review_submitted` → `<review id>`; `checks.completed` →
`<head sha>:<state>:<latest check completed_at>`; `issue.opened` → `created`; `issue.updated` →
`<updated_at>`; `pipeline.failed` → `<pipeline id>:<attempt>`; `release.published` →
`<release id>`. Delete the formula in §5.12; L18's row reads "forge events (GitHub, GitLab,
Bitbucket)". AC 31 adds: a re-run that turns a head from failing to passing emits a second
`checks.completed`; a label change emits `issue.updated`; the same change seen by webhook and then
by poll emits once.

### 5. [MAJOR] The 8-hour terminal input grant has no owner, storage or end

**Where:** L20 §3.5 (`code.writeTerminal`: "D (confirmed at the desktop once per device per
terminal, valid 8 h, L24)"); L24 §3.4 ("a `remote_call` approval (L09) describing the exact call",
"Desktop-confirm only" paragraph — no grant); L09 §5.8 kind table (`remote_call` choices
`allow-once`, `deny`).

**Problem:** L24 and L09, the owners L20 cites, define an approval per call. As written, either
every keystroke batch from a device parks behind a desktop approval (remote terminals are
unusable), or the implementer invents a standing grant that no document bounds: it is not stated
where it lives, whether it survives a Core restart, a terminal Restart (same `trm_` id, new shell),
the device's expiry or revocation, or how the user sees and ends it. A standing right to type into
a shell is the most sensitive thing a device holds (§7 "Stolen paired device").

**Fix (L24 §3.4 "Desktop-confirm only" owns it; L20 §3.5 links):** answering the `remote_call` of
`code.writeTerminal` at the desktop creates an in-memory grant `(deviceId, terminalId)` valid for
8 h. It ends earlier when the terminal exits or is restarted, the device is revoked or expires, the
Core restarts, or the user chooses "Stop remote input" on the terminal header, which shows the
device name while a grant is live. Later writes under the grant do not park. `createTerminal` is
always one approval per call. Also align the refusal: a device answering such an approval gets
`remote.desktop_confirm_only` from `approvals.answer` (the assertion travels there, §5.9, not in
`remote.verify` as §3.4 says). AC: second write within the grant runs without an approval; after
terminal Restart or device revoke the next write parks again.

### 6. [MAJOR] The device idle lock is per connection, so reconnecting removes it

**Where:** L24 §5.9 "Idle re-verification" ("a connection that has been idle for 15 min must pass
`remote.verify` again"); §7 "Stolen or unlocked phone" lists "15-min idle lock on opt-in devices"
as a control; L30 §4.1 (`ready → locked` on a failed call); AC 15.

**Problem:** A new connection has not been idle. Whoever holds an unlocked phone reloads the PWA,
gets a fresh socket, and chats and answers tool approvals with no biometric check. In practice
mobile browsers drop the socket whenever the PWA is backgrounded, so the lock would almost never
show at all. The text also names no way to obtain the challenge `remote.verify` takes.

**Fix (L24 §5.9):** the state is per device, in memory: `verifiedUntil`. For a device with
`confirm_on_device = 1`, a command other than `remote.verify` is refused with
`remote.verification_required` unless `now < verifiedUntil`; a successful `remote.verify` or
biometric `approvals.answer` sets `verifiedUntil = now + 15 min`, and each accepted command extends
it; a new connection inherits the device's value (a Core restart starts locked).
`remote.verification_required` carries `{ challengeId, challenge }` in its error params, single
use, 2 min. AC 15 adds: after 15 idle minutes a new connection of that device is still locked.

### 7. [MAJOR] A guided rollback is undone by the next automatic update

**Where:** L29 §5.5 "Guided recovery from a bad release" steps 1–4; §4.1 (install mode with auto
on: `checking → downloading`; "app quits: installer runs if `updates.auto`"); L26 §5.1
(`updates.auto` default `true`).

**Problem:** The user restores the pre-update backup (accepting the loss of everything since the
update) and reinstalls vX by hand. Thirty seconds after launch vX checks the feed, finds the same
vX+1 (same rollout bucket), downloads it and installs it on quit. The database is migrated again
and the crash loop returns. Halting is manual and does not happen for a failure specific to one
user's data. Nothing records that this machine rolled back from vX+1.

**Fix (L29 §5.5, §4.1):** step 2 of the guided recovery writes `rolledBackFrom: <version>` to
`userData/update-state.json` (main's file, not in the database, so the restore keeps it). In every
mode a feed offering exactly that version yields `up-to-date` with About showing "vX+1 was rolled
back on this computer · Install anyway"; "Install anyway" or any newer version clears the marker.
AC 14 adds: after the recovery, the fake feed still offering the rolled-back version produces no
download and no `available`; a newer version is offered.

### 8. [MAJOR] Git LFS repositories: push skips the upload hook and the filter rule's scope is undefined

**Where:** L08 §5.12 ("Koda's git calls never run hooks, except `git_commit`"; "for every
`filter.<driver>` the repository configures … `-c filter.<driver>.clean=` …
`required=false`"); L20 §5.1 ("The only call that runs repository hooks is the explicit
`execute`-class commit"), command map (`add -- <paths>`, `push`), §5.6 checkpoint (`add -A`).

**Problem:** (a) Git LFS uploads objects in its `pre-push` hook. `code.push` and `git_push` never
run it, so a push from Koda sends pointer commits without their objects: the forge rejects the
push or the remote branch is left with dangling pointers, and no error code or guidance exists.
(b) "the repository configures" is read through `git config`, which also returns the user's global
`filter.lfs.*`. If those are neutralised, `code.sourceControl` shows every LFS file as modified,
`code.stage` stores the full binary in history in place of the pointer, `code.discard` writes
pointer text over the real file, and each checkpoint hashes every LFS file into the object store.

**Fix (L08 §5.12; L20 §5.6 links):** (a) scope: only drivers defined in the repository's own
config files (`--local`, `--worktree`, and files they include) are neutralised; drivers from the
user's global config are the user's tools and stay. (b) when `.gitattributes` uses `filter=lfs` and
the user's `git lfs` is installed, push is preceded by `git lfs push --end-of-options
<remote> refs/heads/<branch>` under the same hardened invocation and credential helper; without
`git lfs` installed the push is refused with `git.lfs_missing` and install guidance. L28's fixture
note ("LFS-free binaries") gains one LFS fixture. AC: with a fake LFS endpoint, a staged tracked
file is committed as a pointer and the object reaches the endpoint on push.

### 9. [MINOR] A pairing stream on the relay is never verified, so the relay cuts it every 5 s

**Where:** L24 §5.8 "Verified and unverified streams" ("once that stream's Noise handshake
completes with an `active` device key"; unverified streams "closed by the relay 5 s after it
opened"); §5.4 steps 3–4 (SAS comparison, optional WebAuthn registration); AC 22.

**Problem:** During pairing the device's key is not `active`, so its stream stays unverified and
is closed after 5 s, while the user is still comparing the SAS or answering the biometric prompt.
§4.2's resume makes this recoverable, but every relay pairing becomes a reconnect loop on the
PWA's backoff.

**Fix (L24 §5.8):** the Core also sends `stream-verified` for the stream whose key equals the
`claimed_public_key` of the one `claimed` pairing (the token was proven); at most one such stream
at a time, and it counts in the verified pool. AC 35 adds: a claimed pairing stream stays open for
60 s on the relay.

### 10. [MINOR] L20 leftovers that contradict its own Bitbucket and principal rules

**Where and fix (all L20 unless stated):**

- §2.1 `repos.forge` lists `github | gitlab | local`, §1 says "the GitHub and GitLab forge
  connectors", §5.7 `forgeStatus` copy says "Connect GitHub/GitLab", while §5.3 detects
  `bitbucket` and §5.7 makes it native (R64). Add `bitbucket` to the column and the scope text.
- §7 "Token leakage" says "never in argv, config or env" and §5.6 says "never appears in … the
  child env"; the tier-2 Windows helper (§5.6, R75) puts it in the git child's environment. Qualify
  both sentences with "except L24b tier 2, stated on the host card".
- §5.6: the helper compares `host` with "the account's forge host"; git's `host` field carries
  `host:port`. State that the comparison includes the port.
- L24 §3.4 lists "PR close (L20)" as remote-with-approval; L20 has no procedure that closes a PR
  (`code.updatePull` has `title`, `body`, `ready`). Add `state?: 'closed' | 'open'` to
  `code.updatePull` if the UI's close button is to work, or delete the words in L24.
- §4.2: `removeWorktree` on a dirty tree runs the archive script (`archiving`) before `removing`
  finds the tree dirty. Check dirty before `archiving`, as §5.4 already says.
- §5.1 names `code.cloneOnHost` as a caller but §3.2 does not list it; add a row pointing to L24b
  §3.

### 11. [MINOR] A device can end a terminal without approval through `closeTerminal`

**Where:** L20 §3.5 (`code.renameTerminal` / `code.killTerminal` / `code.closeTerminal`: "R / A /
R"), §4.3 ("any | `closeTerminal` | removed"); L24 §3.4 default scopes.

**Problem:** Closing a running terminal kills its process (and its tmux session), yet it is
remote-allowed while `killTerminal` needs an approval. Separately, `code.sendNotes`,
`code.sendCommentsToAgent` and `code.explainFailure` start runs but fall under L24's default
"every other remote-allowed command `manage`" instead of `chat`.

**Fix (L20 §3.5):** `closeTerminal` uses `accessFor`: `remote-allowed` when the terminal is
`exited`, `remote-with-approval` otherwise. Name scope `chat` for the three run-starting commands.
AC 29 adds the `closeTerminal` case.

### 12. [MINOR] Relay ingress cannot answer `503` for a detached Core

**Where:** L24 §5.8.1 "Announce" ("drops it when the core socket closes"; the path set is dropped
"with the core socket") versus "Endpoint" ("room without `ingress`, or `SHA-256(<path>)` not in the
room's announced set → `404` … a room whose Core is not attached → `503` with `Retry-After: 60`");
AC 32.

**Problem:** Once the Core detaches, the relay holds neither the flag nor the set, and the `404`
check comes first. Vendors get `404` while the computer sleeps; some disable a hook after repeated
`404`s, and AC 32 asserts `503`.

**Fix (L24 §5.8.1):** order the checks: method; grammar and listed room (`404`); no Core attached →
`503` with `Retry-After: 60` for every grammar-valid path of a listed room, not forwarded, limited
to 30 answers/s per room; then the `ingress` flag and announced set (`404`); then limits.

### 13. [MINOR] WebAuthn assertion checks and small L24 contract gaps

**Where and fix (L24 unless stated):**

- §5.9 lists what `RemoteVerify.check` verifies (signature, RP ID hash, UV flag, counter) but not
  that `clientDataJSON.challenge` equals the issued challenge, that the challenge is single-use
  and unexpired, that `type` is `webauthn.get` and that `origin` equals the device's `origin`.
  With synced passkeys the counter is 0 on both sides, so the challenge is the only replay
  defence. Add the four checks and an AC replaying one assertion twice.
- §5.9 does not say how the device receives the approval's challenge. State it: a field of the
  `remote_call` approval view for the calling device, re-issued on request.
- L00 §4.2 says the `pairing` principal "may call only `remote.pairing.claim` and
  `remote.pairing.result`"; L24 §3.1 adds `remote.pairing.registerWebauthn`. Update L00.
- AC 25 points to "criterion 33" for the `srcdoc` frame; it is criterion 34.

### 14. [MINOR] The Web Push endpoint a device registers is not validated

**Where:** L24 §3.1 `remote.push.subscribe { endpoint, p256dh, auth }` ("remote-allowed (self)",
error `remote.push_invalid` undefined), §5.10; L03 §5.11 ("every Core fetch of a URL that did not
come from the user's own configuration").

**Problem:** The endpoint comes from a device, not from the user's configuration. A stolen or
scripted device can register `https://<internal host>/…` and make the Core send requests into the
user's network on every escalation.

**Fix (L24 §5.10):** `endpoint` must be `https:` and every send goes through
`net.guardedFetch('push', …)` (L03 §5.11 adds the consumer: no redirects, 10 s, 4 KiB response);
key lengths are checked (`p256dh` 65 bytes, `auth` 16); otherwise `remote.push_invalid`. AC: a
loopback or RFC 1918 endpoint is refused.

### 15. [MINOR] Three trusted-comment formats and two statements about the musl checksum

**Where:** L29 §5.5 (AppImage "trusted comment (`koda <version> <arch>`)"; feeds "`koda-feed
<channel> <version> <feedSeq>`"), §5.7 ("every `.minisig` carries `koda <version> <arch|all> <file
name>`"); §5.6 (musl Node "verified against its signed `SHASUMS256.txt`") versus §5.10 and ADR 0006
("no signature exists; the pin is what the desktop trusts").

**Fix (L29):** §5.7's sentence becomes "every `.minisig` except a feed's carries
`koda <version> <arch|all> <file name>`; feeds carry the `koda-feed` comment of §5.5", and §5.5's
AppImage check quotes that same three-field form. §5.6 drops "signed" and links §5.10. §5.6 also
states that the official Node binaries inside `koda-core` bundles are verified as in §5.10.

### 16. [MINOR] The updater may fetch the feed again after main verified it, and an AppImage can install before its check

**Where:** L29 §5.5 ("main first fetches the feed file and its `.minisig` and verifies … before the
updater or the notify checker may use the feed"; AppImage: "after the download main requires …";
`autoInstallOnAppQuit = updates.auto`).

**Problem:** The text does not say the updater consumes the bytes main verified. If
`electron-updater` requests the feed itself, the party the rule defends against (someone who can
replace release assets) serves a different feed to the second request, and the staging and
freshness checks are bypassed. For AppImage, install-on-quit is armed by the updater when the
download ends, before main's signature and version check has run.

**Fix (L29 §5.5):** in install mode the updater is given the verified feed through a provider that
reads main's verified copy; it never fetches the feed itself. For AppImage `autoInstallOnAppQuit`
is off and main arms the install only after its checks pass. AC 8 adds a fake server that serves a
different feed on the second request: the update ends in `error`.

### 17. [MINOR] The crash-dump option of the diagnostics export does not say dumps can hold secrets

**Where:** L29 §5.9.1 ("the dialog says they can contain fragments of memory, including
conversation text"); §7 "export is explicit, redacted, and dumps are opt-in".

**Problem:** A minidump of the Core or of main holds stack and referenced heap of the processes
that keep unwrapped vault material and provider tokens in memory. The export exists to be sent to
someone else; the warning names conversation text only, and "redacted" in §7 is not true of dumps.

**Fix (L29 §5.9.1, §7):** the option's text (message key `privacy.export_dumps_risk`) says dumps
"can contain passwords, API keys and conversation text and are not redacted"; §7 says "logs
redacted; dumps opt-in and unredacted". AC 15 adds: with `includeCrashDumps` the confirmation key
shown is that one.

### 18. [MINOR] The Windows uninstaller's "Also delete my Koda data" has no stated mechanism

**Where:** L29 §5.11 (NSIS row: "which runs the L02 wipe and `revokeAll` first"); §3
`app.prepareRemoval`; AC 20 (script test covers only the `\Koda\` tasks).

**Problem:** The wipe and `revokeAll` are Core procedures; an NSIS script cannot run them, and
after the files are removed nothing can. The vault's OS entries and the owed-hosts list (§5.11
last paragraph) are skipped if the script just deletes the folder.

**Fix (L29 §5.11):** the uninstaller, before removing files, runs the installed binary as
`Koda.exe --prepare-removal [--wipe-data]`, a main flag that starts the Core, calls
`app.prepareRemoval` with the user's choice, prints the steps and exits within 60 s; on failure or
timeout the uninstaller says the data folder was left in place and where it is. The same flag
serves the `deb` `prerm` for the login item. AC 20 adds the flag run against a temp data dir.
