# Account expiry and run state

L16 §5.6, AC 24 and R1840 use the existing sign-in lifecycle from ADR 0104.
Import `createAccountWait` from `./m5-account-wait` in Core composition.
Pass the kernel and `{ m3, runner, engineRuns, inbox, policy }` with the live
integration access rows. Keep one instance per Core. Call `close()` on shutdown.
Existing sign-in recovery expires abandoned requests.

Use the authenticated executor's run, agent and session IDs and the selected
integration and account IDs. Pass the executor's abort signal, since adoption
invalidates the prior credential's signal. After a confirmed expiry, await
`request(call, signal)`. On `vault.locked` call `hold(call, signal)`. Propagate
the tool failure even on successful reconnect. A later call goes through normal
authorization. Neither method dispatches tools.

## Evidence

The offline regression run `m5-exp-red1` completed the run in both cases.
A fake model invokes a fixture tool backed by the native GitHub identity
connector and injected HTTP responses. The test uses the real account service,
signed grants, vault, runner, inbox, session events and SQLite. It checks the
same deep link as the renderer's integration account drawer.

The first rerun (`m5-exp-probe1`) exposed a synchronous permission rejection
in the test assertion. The complexity check (`m5-exp-static1`) led to separating
the hold recheck. The final `m5-exp-broad2` run passed all 89 tests across seven
files at a ceiling of eight workers, Core type checking, ESLint, the focused
complexity check (15) and the specification coverage ratchet. It exercised
unlock at 1 ms and 61 seconds, a second account, changed identity, revoked and
changed access, health-only recovery, cancellation, pause, timeout and shutdown.

The coordinator owns the dynamic executor hookup, full routed desktop checks,
managed OAuth publication and the integrated verification gates. The focused
test uses no live vendor or browser.
