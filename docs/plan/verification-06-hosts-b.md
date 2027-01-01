# Verification of review 06 — hosts-b

Summary: 15 findings — 14 closed, 1 partly, 0 open (blockers/majors not closed: #1)

Checked against the current text of L24b (§2.3, §2.4, §2.6–§2.8, §3.1–§3.4, §4.1, §4.3–§4.9, §5.14,
§5.16–§5.28, §5.30, §5.32, §5.33, §6, §7, §9, §10 ACs 38, 59, 64, 81, 87, 92–108) and the
restatements in L02 §2.2, L03 §5.1.1 / §6 / ACs, L08 §5.10, L09 §5.20 and L17 §3.4. Nothing was
executed.

| #   | Severity | Title (short)                                                | Status | Where fixed (doc §)                                                                                                                                                                                              | What remains (if not closed)                                                                                                                                                              |
| --- | -------- | ------------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | BLOCKER  | `host_sync` survives a new host data directory               | partly | L24b §5.28 step 1 "New data directory", §2.3 `remote_data_dir_id`, §5.22 (`resetNamespace`), §5.23 (`hosts.forget` clears the id), §4.5 (runs settle `ended`), §6 row, AC 101                                    | `dataDirId` is never defined; a data directory restored from an older copy keeps its identity (L02 §2.2), so the rule does not fire on that path although step 1 and AC 101 claim it does |
| 2   | MAJOR    | `detached` mirror leaves host runs running                   | closed | L24b §4.5 "Detach settles the mirror's runs", §4.6 table column and rule 3, §4.7 column, §2.4 `pending_control`, §5.16 re-seed, §5.17, §5.27 last paragraph, §6 row, AC 93                                       | —                                                                                                                                                                                         |
| 3   | MAJOR    | Forget / archive / abandon discard host data, installs stuck | closed | L24b §5.23 (`hosts.forget` "Sync first", `hosts.archive`, `hosts.abandon`, wipe), §4.8 rule 5, §2.8 "Exception", §3.1 `hosts.archive` (`host.in_use`), §4.1 archive bullet, §6 row, ACs 99 and 102               | —                                                                                                                                                                                         |
| 4   | MAJOR    | `home.*` check names two grant sets                          | closed | L24b §2.4 (`root_run_id` "never for grants", new `grants_run_id`, `home_grants`), §3.2 closing paragraph, §4.6 rule 5, §5.19 first bullet, §5.32, §7 (two rows), AC 92; L08 §5.10, L09 §5.20, L17 §3.4 agree     | —                                                                                                                                                                                         |
| 5   | MAJOR    | `key_file_insecure`: re-push disagreement, reconnect loop    | closed | L24b §5.28 preamble (per-item refusal does not drop the link) and step 3, §3.2 `hostlink.vault.put`, §5.33.3, §6 row, AC 64; L03 §5.1.1, §6 row and AC                                                           | —                                                                                                                                                                                         |
| 6   | MAJOR    | Frozen / `newer_on_host` link does not count as a desktop    | closed | L24b §5.14 step 2 "A verified `proofD` is a desktop", §3.2 `hostlink.hello`, §5.26 offline limit, §5.22 (paused runs do not block the update), §5.33.8 (`lastDesktopAt`), AC 38                                  | —                                                                                                                                                                                         |
| 7   | MINOR    | Reconnect step 5 cannot complete with a detached mirror      | closed | L24b §5.28 step 5, AC 105                                                                                                                                                                                        | —                                                                                                                                                                                         |
| 8   | MINOR    | Disabling `autonomy.set` has no place in §5.28               | closed | L24b §5.28 steps 2 and 3, §3.2 `hostlink.autonomy.set`, §3.4 `host.installs_remain`, §5.33.10, AC 103                                                                                                            | —                                                                                                                                                                                         |
| 9   | MINOR    | Committed spend counted once per `host_runs` row             | closed | L24b §5.17 "Committed spend, per root", §2.4 `run_cap_micro_usd`, §4.6 rule 5, AC 104                                                                                                                            | —                                                                                                                                                                                         |
| 10  | MINOR    | Vault fill: lost acknowledgement, `expiresAt` on two clocks  | closed | L24b §5.20 step 4, §3.2 `hostlink.runs.credentials` (`ttlMs`), AC 87                                                                                                                                             | —                                                                                                                                                                                         |
| 11  | MINOR    | Runs paused by a lease expiry have no way back               | closed | L24b §5.33.8 install lease, AC 59                                                                                                                                                                                | —                                                                                                                                                                                         |
| 12  | MINOR    | Windows tier 2: secret channel, boot-service helper          | closed | L24b §5.30 "Tier 2: how a detached command gets its script and environment", §5.33.5 Windows row, AC 81                                                                                                          | —                                                                                                                                                                                         |
| 13  | MINOR    | Picker string "Plan mode only"                               | closed | L24b §9 row "New conversation / task / worktree dialogs"                                                                                                                                                         | —                                                                                                                                                                                         |
| 14  | MINOR    | Wording that leaves a case open                              | closed | L24b §5.18 and §5.27 rule 3 ("any `host_runs` row"); §3.2 closing paragraph and §5.19 (replayed call refused; timeout rule; pruning with the `host_runs` row); §6 row "Automation install cannot reach the host" | —                                                                                                                                                                                         |
| 15  | MINOR    | Guarantees with no acceptance criterion                      | closed | L24b §10 ACs 103, 106, 107, 108 (and 38, 64, 92, 93, 101, 102 for findings 1–6)                                                                                                                                  | —                                                                                                                                                                                         |

## Not closed

### 1. [BLOCKER] `host_sync` survives a change of the host's data directory — partly

**What is closed.** The reset itself is complete and consistent: §5.28 step 1 resets every cursor
and owed state in one transaction, sets `kill_switch_sent` NULL so the kill switch is re-sent at
step 2, marks the vault index `put_owed`, and settles the old directory's runs (§4.5). The two
paths the desktop itself causes are deterministic because the desktop clears the id:
`hosts.forget` (§5.23: "`host_sync.remote_data_dir_id` is set NULL") and `resetNamespace` (§5.22:
"`host_sync.remote_data_dir_id` is set NULL", plus `runs_on_host` cleared and `host_installs`
deleted). A lost directory re-created by a fresh host Core is covered as long as a fresh database
reports a new id.

**What remains.** The third path of the finding — "the data dir is restored from an old copy" — is
still not covered, because the trigger depends on a value the spec does not define:

- L24b names `dataDirId` only as "the host Core's data-dir identity" (§2.3) and lists it in the
  `hostlink.hello` output (§3.2); no sentence says which value it is or when it changes.
- The only data-directory identity the spec defines is L02 §2.2: "`instance.id` … identifies the
  data directory and changes only on "delete everything": a restore or an import keeps the replaced
  database's value". A file-level copy put back on the host keeps `data.epoch` as well.
- So a host data directory restored from an older copy answers `hello` with the **same**
  `dataDirId`. The rule of step 1 does not fire, `runs_cursor`, `usage_cursor`,
  `automation_cursor`, `remote_change_seq` and `deferred_acked_seq` stay ahead of the restored
  database, and the original scenario holds unchanged: runs created after the restore get `runSeq`
  values below `runs_cursor`, never get a header, and L21 §5.12 rule 2 rejects their spend;
  `kill_switch_sent = 'engaged'` still equals the desktop's state while the restored database may
  hold an older `link_state.killSwitch`.
- The text nevertheless claims the case: §5.28 step 1, "Without this, a re-installed or restored
  host Core's runs (`runSeq` from 1) would sit below the old `runs_cursor`"; AC 101, "the same holds
  after restoring the host's data directory from an older copy"; §6 row "Host data directory lost
  or replaced". AC 101's last clause cannot pass as the documents read together.

**Smallest change that closes it.** Two sentences in L24b:

1. §3.2 `hostlink.hello` (or §2.3 `remote_data_dir_id`): define the value, e.g. "`dataDirId` is the
   host database's `instance.id` (L02 §2.2); a fresh database has a new one".
2. §5.28 step 1, extend the trigger with a field `hello` already returns: "… or that column is
   NULL, **or `hello.changeSeqHead` is below `host_sync.remote_change_seq`** (the host database was
   rolled back to an older copy: its change feed is behind what the desktop already processed)".
   The same reset then applies, and AC 101's restore clause becomes testable.

## Notes on closed items (no status change)

- #2: §4.6 rule 4 still says in general that mirrored events of a `tombstoned` run "are still
  appended to the mirror", while §4.5 says a detached session's local copy "no longer receives
  host events". §4.5 is the specific rule and cites rule 4 only for ledger rows, so behaviour is
  not ambiguous; adding "(not for a run tombstoned by a detach, §4.5)" to rule 4 would remove the
  overlap.
- #4: §3.2 summarises `grants_run_id` as "the run's own bundle for `root`, `worker` and
  `autonomous`", while §2.4 sends a host-decided anonymous worker of the caller's own agent to its
  nearest bundled ancestor. Same agent, same grants, and §3.2 defers to §2.4; no defect.
