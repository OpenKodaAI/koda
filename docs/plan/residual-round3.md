# Residual contradictions after the round 3 consistency pass

Collected from the three consistency editors. Each line names the owner that must change.

## Spec

1. `GIT_SSH_COMMAND`: L08 §5.12 forbids it "from anywhere else"; L03 §5.5 and L20 §5.1 set `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` for SSH remotes. Decision: L08 §5.12 allows exactly that value, set by Koda only, for SSH remotes.
2. L08 §5.10 lacks the L23 §3.2 browser tools (`browser_extract`, `hover`, `press`, `upload`, `download`, `tabs`) and the `field` argument of `browser_fill_secret`. Owner: L08 adds them with classes from L23.
3. L03 §5.1 still describes the "Store keys on this host" key-file wrap that L24b withdrew. Owner: L03 removes it.
4. L25 §5.12 and §10 #15 use a bare `badge`; L26 has `notifications.badge`. Owner: L25.
5. Host approvals: L09 §5.20 says they are created on the desktop (proxied); L24b §5.18 says the host Core creates them and the desktop keeps a copy. Decision: L24b's model (host creates, desktop mirrors and answers); L09 follows, adds `approvals.host_id`, and states that a host run's cap counts as committed spend against the desktop budgets.
6. L11 and L25 do not say how mirrored (host-origin) transcripts are treated. Decision: mirrored sessions are searchable like local ones; memory consolidation treats them like local sessions of the same agent, keeping taint.
7. L09 §5.13 names `billable_micro`; the L21 column is `billed_micro`. Basis `equivalent` = `billed_micro + equivalent_micro`. Owner: L09.
8. L09 §5.6.1 has no line for `system` delivering a Telegram bridge message (`owner` for an owner pairing, `external` otherwise). Owner: L09.
9. L03 does not list L18 among callers of `secrets.deleteOwned`. Owner: L03.
10. L07 §3 consumes `conversation.updated`, which L06 does not emit and L18 §2.6 does not list. Decision: L06 emits it (bus-only) on title/model/mode/archive changes; L18 adds the row.
11. L24b §7 still calls triggers fired by mirrored events external-instruction runs; L24b §5 and L18 run them as `owner`, tainted from the start. Owner: L24b §7. Also L24b §5.7 line ~508 says CLIs "run only in remote-core mode"; R34 says no host. Owner: L24b.
12. L20 §3.6 forge payloads lack the PR author's login, `reviewer` on `pr.review_requested`, `reviewId` on `pr.review_submitted`, `additions`/`deletions` on `pr.updated` (L17 needs them). Owner: L20; L18 §2.6 payload column follows.
13. L10 needs from L06 a read port over a run's `tool.finished` events and a query for paths held open by an agent's active runs; from L09 a port that copies an agent's `agent-day` budget row on duplicate. Owners: L06, L09.
14. L20 `code.createTerminal` cannot run a given command with a given environment, which L05 `runtimes.signIn` needs. Decision: L20 offers an internal port `terminals.spawnForSignIn({ argv, env, cwd })` (not an RPC); L05 uses it.
15. L26: verify it has no `guardrails.limits.stepsPerRun` / `attendedWallMinutes` (R40), has the L09 §2.5 and L08 §5.8 keys, and cites L09 §5.8 (not §5.14) for approval expiry.
16. L00 §4.2 principals must include what L24/L24b/L18 use; verify after the edits above.

## Code (skeleton vs spec)

17. `src/contracts/errors.ts`: `core.internal`, `db.readonly`, `storage.disk_full` must be retryable as L01 §3.7 / L02 §3.1 say.
18. `src/core/db/migrate.ts`: pre-migration backup name is `<ts>_<head>_<appVersion>.db` (L02 §5.4).
19. `src/core/db/migrations/20261211000000_kernel_init.ts`: the comment mentions a future `locks` table, retired by L02 §2.2.
20. `drizzle-kit` is removed from devDependencies (ADR 0004).
