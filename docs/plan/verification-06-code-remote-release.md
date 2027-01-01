# Verification of review 06 — code-remote-release

Summary: 18 findings — 17 closed, 1 partly, 0 open (blockers/majors not closed: #1 partly)

| #   | Severity | Title (short)                                             | Status | Where fixed (doc §)                                                                                                                                                                   | What remains (if not closed)                                                                                                                                 |
| --- | -------- | --------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | BLOCKER  | Hardened git invocation misses program and transport keys | partly | L08 §5.12 (git program-key list, Enumeration, Merge drivers, environment), L08 AC 23/41/42; L03 §5.5 git row; L20 §4.1, §5.1, §5.6, §7, AC 3, AC 25                                   | The defect is removed, but the new merge-driver rule (trusted repo: driver runs in the sandbox) contradicts L08 AC 23 and L20 AC 3 (trusted repo: no marker) |
| 2   | MAJOR    | Fork PR branch name and push target                       | closed | L20 §2.1 `origin_pull_head`, §5.4, §6, §7, AC 42; L08 §5.10 `git_push`, §6, AC 42; L02 §2                                                                                             |                                                                                                                                                              |
| 3   | MAJOR    | "Open file" opens executables                             | closed | L20 §3.2 `code.openInEditor`, §5.5 "Open file", AC 43; L01 AC (line 932)                                                                                                              |                                                                                                                                                              |
| 4   | MAJOR    | Forge dedup key has two definitions                       | closed | L20 §3.6 (single suffix table), §5.12 Webhooks (links §3.6), AC 31; L18 §5.7.3 row (GitHub, GitLab, Bitbucket); L17 §4.1                                                              |                                                                                                                                                              |
| 5   | MAJOR    | 8-hour terminal input grant has no owner                  | closed | L24 §2.4, §3.1 `remote.endInputGrant`, §3.4 "Desktop-confirm only" and "Remote-input grant", §4.3, §7, AC 36; L20 §3.5, §7, AC 29; L09 §5.8.3                                         |                                                                                                                                                              |
| 6   | MAJOR    | Device idle lock is per connection                        | closed | L24 §2.4, §3.1/§3.3 (`remote.verification_required` params), §5.9 "Idle re-verification (per device)", §6, §7, AC 15; L30 §4.1                                                        |                                                                                                                                                              |
| 7   | MAJOR    | Guided rollback undone by next auto-update                | closed | L29 §4.1 "Rolled-back version", §5.5 guided recovery step 2, AC 14; L01 §3.6 (`update-state.json`)                                                                                    |                                                                                                                                                              |
| 8   | MAJOR    | Git LFS: push hook skipped, filter scope undefined        | closed | L08 §5.12 Enumeration (scope `local`/`worktree` only) and "Git LFS", §6 `git.lfs_missing`, AC 23/42; L20 §5.6 "Git LFS", §6, AC 44; L28 §5.3 fixture                                  |                                                                                                                                                              |
| 9   | MINOR    | Pairing stream never verified on the relay                | closed | L24 §5.8 "Verified and unverified streams", AC 35                                                                                                                                     |                                                                                                                                                              |
| 10  | MINOR    | L20 leftovers (Bitbucket, token env, port, PR close, …)   | closed | L20 §1, §2.1 `forge`, §5.7 copy, §5.6 (`host:port`, tier-2 exception), §7 token row, §3.4 `code.updatePull { state }`, §4.2 (dirty checked first), §3.2 `code.cloneOnHost` row, AC 45 |                                                                                                                                                              |
| 11  | MINOR    | `closeTerminal` ends a terminal without approval          | closed | L20 §3.5 (`accessFor`), §4.3, AC 29; scope `chat` on `sendNotes`, `sendCommentsToAgent`, `explainFailure` (§3.2, §3.4)                                                                |                                                                                                                                                              |
| 12  | MINOR    | Relay ingress cannot answer `503`                         | closed | L24 §5.8.1 "Endpoint" (ordered checks 1–5)                                                                                                                                            |                                                                                                                                                              |
| 13  | MINOR    | WebAuthn assertion checks and L24 contract gaps           | closed | L24 §5.9 (`clientDataJSON` checks, "How the device gets the challenge"), AC 25 (criterion 34), AC 37; L09 §5.8.3 `deviceChallenge`; L00 §4.2 `pairing` row                            |                                                                                                                                                              |
| 14  | MINOR    | Web Push endpoint not validated                           | closed | L24 §3.1, §3.3, §5.10 "Endpoint checks", §6, §7, AC (lines 839–840); L03 §5.11 `push` consumer row                                                                                    |                                                                                                                                                              |
| 15  | MINOR    | Trusted-comment formats and musl checksum                 | closed | L29 §5.5 (AppImage comment in §5.7's form), §5.7 ("every `.minisig` except a feed's"), §5.6 (musl row without "signed", official Node per §5.10)                                      |                                                                                                                                                              |
| 16  | MINOR    | Updater re-fetches feed; AppImage installs before check   | closed | L29 §5.5 mode table and "consume exactly the bytes main verified", AppImage `autoInstallOnAppQuit` off, AC 8                                                                          |                                                                                                                                                              |
| 17  | MINOR    | Crash-dump export does not mention secrets                | closed | L29 §5.9.1 (`privacy.export_dumps_risk`), §7, AC 15                                                                                                                                   |                                                                                                                                                              |
| 18  | MINOR    | Windows uninstaller data deletion has no mechanism        | closed | L29 §5.11 "How an installer reaches the Core" (`--prepare-removal [--wipe-data]`), AC 20; L01 §3.6                                                                                    |                                                                                                                                                              |

## Not closed

### 1. [BLOCKER] Hardened git invocation — partly

Everything the finding described is fixed: `core.askPass`, the `gpg.*.program` keys,
`gpg.ssh.defaultKeyCommand`, `commit.gpgSign`, merge and diff drivers, `core.gitProxy`, the
transport keys and the empty `GIT_ASKPASS`/`SSH_ASKPASS` are all in L08 §5.12's git program-key
list; L20 links to it without a list of its own; `git_config_hash` is checked before fetch and pull
(L20 §5.6, AC 25); L08 AC 41 is the completeness test the fix asked L28 for. In an untrusted
repository no repository program can run and no credential is given under local transport keys.

What remains is a contradiction the fix introduced, about a merge driver in a **trusted**
repository:

- L08 §5.12 "Merge drivers": "in a trusted repository the agent tool adds class `execute` and the
  git process runs inside the L09 §5.10 sandbox (the panel's action is the person's explicit act,
  L20, and runs in the same sandbox)" — so the repository's driver does run. L08 AC 42 agrees: "in
  a trusted one the agent call asks for `execute` and runs inside the sandbox".
- L08 AC 23: with `merge.x.driver` set to the marker script, "`git_stash { action: 'pop' }` with a
  conflicting change … in a trusted and an untrusted repository, never create the marker".
- L20 AC 3: "In an untrusted **and** in a trusted repo … a `merge.x.driver` with a `.gitattributes`
  entry on a conflicting `code.stashPop`" creates no marker.
- L20 §4.1 names only commits as the sandboxed path: "Hooks and repository merge drivers run only
  through an explicit `execute`-class call inside the L09 §5.10 sandbox (the panel's commit, or an
  agent's `git_commit` approved as `execute`, L09)" — stash pop and pull, the only operations that
  reach a merge driver, are not mentioned, and L20 never states that `code.stashPop` or `code.pull`
  run in the sandbox.

An implementer cannot satisfy both the rule and the two criteria, and the trusted-repo behaviour
of the panel's stash pop and pull is stated only in L08's parenthesis.

Smallest change that closes it:

1. L08 AC 23 and L20 AC 3: restrict the `merge.x.driver` no-marker case to the untrusted
   repository, and add "in a trusted repository the driver runs only inside the sandbox (agent:
   after an `execute` decision)", as L08 AC 42 already says.
2. L20 §4.1: change the parenthesis to "(the panel's commit, pull or stash pop, or an agent's
   `git_commit`, `git_pull` or `git_stash` approved as `execute`, L09)".

(Alternative, equally valid: make the driver always overridden with the built-in text merge, delete
the trusted branch of "Merge drivers" and of AC 42; then AC 23 and L20 AC 3 stand as written.)
