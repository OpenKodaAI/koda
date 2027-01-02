# L28 — Testing and quality

## 1. Purpose and scope

Defines how Koda is tested: the test layers and what each must cover, the deterministic fake
language model, the shared fixtures, contract tests between the mock and the real Core, headless
end-to-end scenarios, Electron end-to-end tests, the invariants checked on every run, the CI gates
that close a milestone, real-provider smoke tests, and the manual checklist for what CI cannot
verify.

Not covered: performance budgets and the perf job's gates (L27), packaging and release workflows
(L29), the behaviour under test (each L-document's acceptance criteria, which this document's
harness executes).

Every numbered acceptance criterion in §10 of L01–L30 (including L24b) maps to at least one
automated test or an explicit exception (§5.9). Use `it('L24 AC 7: …', …)` for new tests. The
coverage report counts distinct criteria named by tests. A title establishes traceability only.
Passing the test and reviewing the assertions are separate requirements.

**Environment tags.** Each criterion runs where its tag says. An untagged criterion is
`linux-ci` (it must pass on the `ubuntu-24.04` runner with fakes). Other tags, written at the end of
the criterion: `[macos-ci]`, `[windows-ci]` (runs only on that hosted runner), `[network]` (the
scheduled `network` job against live vendor test accounts, L16 §10; reported, not gating a push),
`[manual]` (needs a real machine, account or device; mapped to a §9 item). A criterion that a Linux
runner cannot verify (a real OS keychain, Seatbelt, Touch ID, Job Objects, a real agent CLI, a
phone) must carry one of these tags; tagging is the owning document's job. A criterion whose
scenario names a CI job of §5.5's "Runs in" column or of L29 §5.7 (`ssh` container job,
`ssh-windows`, `ssh-musl`, the PWA mobile job) runs in that job; such a job counts as `linux-ci`
or `windows-ci` by its runner.

**Verification markers (round 8).** A vendor or OS behaviour a document assumes but cannot prove
in CI carries `m<N>-verify` or "verify at M<N>" for the responsible milestone. These markers are
separate from environment tags. The `spec:coverage` command lists
every marker with its document and line, and the milestone close gate (§5.9) requires, for each
marker of that milestone, a recorded check (a test against the real vendor or OS, a `[network]`
run, or a §9 checklist entry with evidence) whose result either confirms the text or comes with
the document change that corrects it.

## 2. Data model

No product tables. Test assets in the repository:

| Path                                                         | Contents                                                                                                                                                             |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/fake-model/`                                           | the fake language model and script schema                                                                                                                            |
| `test/fixtures/db/v<N>.sqlite`                               | one database per released schema, written by `node scripts/db-fixture.mjs` with the data of S1; `<N>` is the id of its newest migration (R5529)                      |
| `test/fixtures/repos/`                                       | scripts that build temp git repositories (SHA-1 and SHA-256)                                                                                                         |
| `test/fixtures/forge/`                                       | recorded GitHub/GitLab/Bitbucket HTTP exchanges (JSON, secrets scrubbed)                                                                                             |
| `test/fixtures/git-config/`                                  | bundled snapshot of git's `config` documentation and the key registry of L08 §5.12's completeness test (L08 criterion 41)                                            |
| `test/fixtures/mcp/`                                         | MCP test server (stdio and HTTP) and fake OAuth authorisation server                                                                                                 |
| `test/fixtures/acp/`                                         | fake ACP agent                                                                                                                                                       |
| `test/fake-ssh/`, `test/ssh-container/`, `test/ssh-windows/` | in-process `ssh2` server, agent and link that cuts, freezes and slows; OpenSSH container (image pinned by digest); setup of the OpenSSH Server of the Windows runner |
| `test/fixtures/host-bundle.ts`                               | the Core of this commit for a Linux host as a release, the same under an older version, and a `curl` for a container without a network                               |
| `test/fixtures/web/`                                         | static pages for browser use (forms, iframes, redirects, CAPTCHA stand-in, "Place order" buttons)                                                                    |
| `test/fixtures/child-dump/`                                  | a child-process fixture that writes its argv and environment to a file for the canary scan                                                                           |
| `test/fixtures/updater/`                                     | updater feeds, signed and unsigned, with staging percentages (L29)                                                                                                   |
| `test/property/`                                             | fast-check property tests of parsers and handshake state machines (§5.10)                                                                                            |
| `test/contract/behaviour.list.json`                          | the ten most used commands (§5.4), generated by a script at M1 and reviewed on change                                                                                |
| `test/canaries.ts`                                           | canary secret generator and the scanner (§7.2)                                                                                                                       |
| `docs/testing/manual-checklist.md`                           | §9, with an evidence column per release                                                                                                                              |
| `docs/testing/verify-log.md`                                 | one entry per verification marker checked (§1, §5.9 item 7)                                                                                                          |

## 3. Contract

Test-only procedures exist **only** in builds made with `KODA_TEST_HOOKS=1` (a build-time constant;
the code is removed from production bundles by dead-code elimination, verified by criterion 12).
Test builds (`--mode test`) share `out/` with release builds, so each test bundle carries a marker
file, and the step before packing (`beforePack`, `scripts/package/hooks.ts`) refuses a marked or
incomplete `out/`, also when electron-builder is called directly.

| Name                                    | Shape   | Purpose                                                                                                                                                                                                    | Principal  |
| --------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `test.clock.set` / `test.clock.advance` | command | drive `kernel/clock`                                                                                                                                                                                       | local-only |
| `test.fakeModel.load`                   | command | install a fake-model script for a provider connection                                                                                                                                                      | local-only |
| `test.fakeModel.calls`                  | query   | the requests the fake model received                                                                                                                                                                       | local-only |
| `test.crash`                            | command | `{ process: 'core' \| 'renderer' \| 'driver' }` crash on purpose (M3: `core` only, killed after the reply; the others answer `rpc.invalid_input` until L05's external runtimes and a main-side hook exist) | local-only |
| `test.seed`                             | command | `{ workload: 'W-small' \| 'W-large' }`                                                                                                                                                                     | local-only |
| `test.scan`                             | query   | run the canary scanner over every location of I2                                                                                                                                                           | local-only |

No events.

For the M6 headless contract scenario (R2381), opt in with both runtime
switches `KODA_TEST_HOOKS=1` and `KODA_TEST_CODE_PICKER=1` on a test
build with dev attach. Use a disposable home beside the test data directory.
Only that socket may request a grant for the existing `contract-repo`
directory under its home. Verify its identity again on use. This grants
no desktop file or frame access. The local user terminal runs a fixed
line echo program in the real PTY. Sign-in and worktree scripts keep their
normal policies. Verify that the release bundle omits every fixture.

## 4. State machines

None.

## 5. Rules and limits

### 5.1 Test layers

| Layer               | Tool / environment                                                                                                                                                                                                                                                                                                                                          | Scope                                                                                                                     | Runs on                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Unit                | Vitest, project `node` (Core, contracts, main logic) and project `web` (jsdom, renderer — the existing config)                                                                                                                                                                                                                                              | pure functions, reducers, schemas, single modules with fakes; fake clock and IDs                                          | every push, 3 OSes for `node`                                                           |
| Property            | Vitest `node` + `fast-check`                                                                                                                                                                                                                                                                                                                                | parsers of untrusted bytes and handshake state machines (§5.10)                                                           | every push, Linux                                                                       |
| Integration (Core)  | Vitest `node`; real SQLite in a temp dir; real worker threads; fakes for network                                                                                                                                                                                                                                                                            | one module with its real dependencies, or several modules through the router                                              | every push, 3 OSes                                                                      |
| Contract            | Vitest `node` + `web`                                                                                                                                                                                                                                                                                                                                       | the same suite against the in-memory mock Core and the real Core: shapes and behaviour (§5.4)                             | every push                                                                              |
| Headless end-to-end | Vitest `node` driving a headless `koda-core` process over the WebSocket transport; the test client connects by dev attach (below)                                                                                                                                                                                                                           | multi-module scenarios with process kills (§5.5)                                                                          | every push, Linux + macOS + Windows                                                     |
| Web e2e (mock)      | Playwright (existing `e2e/` suite) against the web build with the mock transport                                                                                                                                                                                                                                                                            | UI flows, a11y (axe), screenshots                                                                                         | every push, Linux                                                                       |
| Web e2e (real Core) | the same Playwright suite, tagged `@core-flow`, with `?core=attach`; one Vite dev server (`dev:web`), one headless Core and one data dir per Playwright worker, each pair on its own ports, the Core started with that dev server's origin as `--dev-origin` and the dev server with that Core's port and data dir (L30 §5.1 rule 2); `W-small`, fake model | the core flows: chat with an approval, tasks, integrations (fake MCP/OAuth server), code changes in a temp repo, settings | every push, Linux                                                                       |
| PWA mobile          | Playwright mobile emulation against the real PWA bundle (`build:pwa`) and a headless Core                                                                                                                                                                                                                                                                   | pairing with the real WebCrypto/IndexedDB code, approval answer, reconnect (L24)                                          | every push, Linux                                                                       |
| Electron e2e        | Playwright `_electron` with the built app, real Core, fake model                                                                                                                                                                                                                                                                                            | desktop flows (§5.6)                                                                                                      | every push on Linux (xvfb); macOS and Windows on `main`, the working branch and nightly |
| Packaged smoke      | the packaged app launched with `--smoke`                                                                                                                                                                                                                                                                                                                    | native modules, ASAR, fuses, helpers, signing (L29 §5.7)                                                                  | every push to `main` and the working branch, every shipped OS/arch (L29)                |
| Perf                | L27                                                                                                                                                                                                                                                                                                                                                         | counter gates and timing reports                                                                                          | Linux on every push to `main`/working branch; release runs on macOS and Windows (L27)   |
| Real smoke          | Vitest `node`, opt-in                                                                                                                                                                                                                                                                                                                                       | one cheap call per real provider (§5.8)                                                                                   | manual / `workflow_dispatch`                                                            |

The web suite exercises two confirmation flows through the mock transport
(R3302). In English and Brazilian Portuguese, use the keyboard to detect
a CLI, dismiss the notice, accept it and turn the runtime off. A later
activation must show the notice again. For PostgreSQL, open the connection
dialog with verified TLS selected. Choose the less restrictive mode,
review the destination and change the port. Require a new confirmation.
No database credentials or live installer are needed.

**The core flows (R5530).** `e2e/core-flows/` has its own configuration with two workers. A global
setup builds `W-small` once. Each worker copies it, starts a dev server and a Core for itself, and
adds a model that answers, an agent and a project through public procedures over dev attach, before
the page takes the one place of a client. A flow ends with what the page shows, and reads the
database next to it. A Core with `KODA_FAULTS=feed.<topic>:drop` shows that the page needs the
record of the change feed (AC 4).

**How a test client becomes `local-desktop` (round 8).** The headless and real-Core layers (and
§5.4 (b)) connect by dev attach (L01 §5.13); the Playwright suite selects the backend with the
`e2e/fixtures.ts` option `transport: 'mock' | 'attach'` (L30 §5.12), `attach` for `@core-flow`: the temp data dir holds the `.koda-dev` marker, the
client reads `dev-attach.token` and sends the `Origin` given with `--dev-origin`; one client per
Core; a second principal in a scenario (S10) is a paired device. The PWA mobile layer also runs
L27's B20 (warm open, marks recorded in the page).

Targets: unit + integration run in ≤ 6 min on `ci-linux`; the whole required pipeline ≤ 20 min.
Coverage (V8, lines/branches): `src/core` ≥ 80/70; `core/guardrails`, `core/secrets`,
`core/remote`, `core/hosts` host-key and quoting code ≥ 95/90; `src/contracts` schemas 100 %
exercised by the contract suite.

In the shell harness, advance the virtual timeout only after the consumer has read the first
output chunk. Advance the termination grace period after observing the actual first signal.
A wall-clock poll of a child list races workspace setup on a loaded runner.

The composed L06 AC 9 and L09 AC 32 tests interrupt a running command (R3307).
On Linux the supervisor can have a PID before the command starts. Require the
live row and a marker written by the shell after it starts its child, within
the same 15 seconds. Keep the three-second termination grace. Check that the
original PID disappears, the process row closes and the tool call is cancelled.
Stop leaves the run cancelled. The kill switch leaves it paused. A required
sandbox that refuses launch fails either test. Separately, interrupt a local
workspace launch before its handle is returned and check its exit and end time.

### 5.2 The deterministic fake language model

`FakeLanguageModel` implements the AI SDK 7 language-model provider interface of the pinned `ai`
version, so the native runtime (L05) runs unchanged against it. It is registered as provider brand
`fake` only in test builds.

Script format (`test/fake-model/schema.ts`, Zod):

```ts
type FakeScript = {
  strict: boolean; // unexpected call → test failure (default true)
  turns: FakeTurn[]; // consumed in order, or matched by `when`
};
type FakeTurn = {
  when?: {
    lastUserIncludes?: string;
    toolResultFor?: string;
    systemIncludes?: string;
    system?: RegExp;
  };
  // `system` (RegExp) is for in-process tests only; scripts loaded over RPC use `systemIncludes` (R115)
  delayMs?: number; // on the fake clock
  error?:
    | { kind: 'rate_limit'; retryAfterS: number }
    | { kind: 'auth' }
    | { kind: 'overloaded' }
    | { kind: 'context_length' }
    | { kind: 'network' }
    | { kind: 'timeout' }
    | { kind: 'billing' };
  stream?: Array<
    | { text: string; chunkSize?: number; tokensPerSecond?: number; delayMs?: number }
    | { reasoning: string; delayMs?: number }
    | { toolCall: { name: string; args: unknown; id?: string }; delayMs?: number }
    | { abortAfterChunks: number } // simulate a dropped stream
  >; // item `delayMs`: wait on the fake clock before the item (R115)
  usageOnAbort?: { input: number; output: number }; // reported when the call is cut (R115)
  usage?:
    | {
        input: number;
        output: number;
        cacheRead?: number;
        cacheWrite?: number;
        reasoning?: number;
        costUsd?: number;
      }
    | 'omit';
  finish?: 'stop' | 'tool-calls' | 'length' | 'content-filter';
};
```

Rules: chunk timing uses the fake clock (deterministic); `usage: 'omit'` exercises the `estimated`
ledger path (L21); every received request (instructions, messages, tools, provider options
including effort mapping) is recorded in full for assertions, for context-assembly snapshots (L07)
and for the canary scan (I2); `tokensPerSecond` feeds L27's `W-stream`. A **fake embedding model**
returns stable vectors (hash of text → unit vector, dimension configurable) so RAG ordering is
deterministic. A **fake computer-use model** variant emits `computer` actions with coordinates.

**In a headless test Core (R125).** A process the test cannot inject a model into (the real-Core
contract leg, headless e2e) uses the Core's own scripted player (`core/provider-net/scripted/`),
which reads the same JSON scripts (`loadFakeScript` form; `when.toolResultFor` matches the most
recent tool message). `test.fakeModel.load` binds a script to a provider connection: that
connection's model calls are then answered by the player instead of its vendor, and
`test.fakeModel.calls` returns the recorded requests. For native media, store
`{ bytes, sha256 }` over the exact byte range in place of the binary content.
Verify the digest against the uploaded source or model rendition (R508).
A host-injected fake model takes precedence.
The fixture tools of §5.3 (`test/fixtures/tools`) are registered in the same builds. Both live only
inside `__KODA_TEST_HOOKS__` branches; criterion 12's bundle test builds the compose steps with the
flag off and finds neither.

### 5.3 Fixtures

For composed scenarios that drive a run through file checkpoints, an isolated document
converter or a resumed tool, observe the committed run status after subscribing to feed
notifications. Check immediately too, since the final write may predate the listener.
An elapsed polling interval says nothing about whether I/O finished. Fail on an unexpected
terminal state and keep the suite's existing test deadline as the hang guard (R492).

A pending skill revision can appear before the model finishes its reply. In the
proposal fixture, observe the producing run through the commit feed and require
`completed` and one chat usage record per scripted turn before restarting to
review the draft. Keep the test deadline as the hang guard (R2275).

For discovery under a newly signed output root, subscribe to the native watcher's
change event before writing the file. Advance the injected clock only for near
timers so the 500 ms debounce can run. Observe the committed artifact row through
the feed without opening the gallery. A periodic rescan must not supply the proof
(R2274).

In the L06 §4.2 dwell scenarios, stop the offline run before replacing its connection's
script. A successful probe can otherwise resume it on the next send. The first tool
can wait for an agent storage recount. Observe its committed input request and verify
that the second turn is queued before simulating a hold. Measure the dwell only on
the injected clock (R2220).

Before exercising an MCP App action on a completed turn, await the producing
run's committed terminal transition and check its exact persisted state (R2264).
A frame may be available before the model finishes that turn. Keep separate
scenarios for a live run and a run waiting for user input.

| Fixture                      | What it provides                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Used by                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Fake clock                   | `kernel/clock` implementation with `set`, `advance`, and a time zone; drives timers, cron schedules (L18 §5.1, R4107), backoff, expiries; DST fixtures for `America/Sao_Paulo` (historical), `America/New_York`, `Europe/Berlin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | L06, L09, L18, L24, L24b |
| Fake IDs                     | ULIDs from a seeded counter                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | all                      |
| Temp data dir                | a fresh `userData` and data dir per test, removed after                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | all integration          |
| Fake vault backends          | `safeStorage` fake with `isEncryptionAvailable` and `getSelectedStorageBackend()` returning any value including `basic_text` (must fail closed)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | L03, L26                 |
| MCP test server              | stdio and Streamable HTTP servers exposing tools, resources, prompts, elicitation and an MCP App; can change its tool list or descriptions on command; fake OAuth 2.1 authorisation server with PKCE, Protected Resource Metadata, CIMD fetch, DCR, `resource` and `iss` checks, token expiry and refresh                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | L15, L16                 |
| Temp git repos               | builder for repositories with commits, branches, worktrees, conflicts, LFS-free binaries, and one Git LFS repository (`.gitattributes` `filter=lfs`) with a fake LFS endpoint recording uploaded objects (L08 §5.12, L20 §5.6); both `--object-format=sha1` and `sha256` (64-character SHAs; this repository itself uses SHA-256)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | L20, L17                 |
| Fake forge                   | HTTP server replaying recorded GitHub REST/GraphQL, GitLab REST and Bitbucket Cloud 2.0 exchanges (L20 §5.7), with a record mode (`FORGE_RECORD=1`, real token from env, scrubbed on save); supports PRs, checks, pipelines and logs, issues, review comments, device flow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | L20, L16                 |
| Fake ACP agent               | Node script speaking ACP over stdio: sessions, streamed updates, `requestPermission`, tool calls, crashes on command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | L05, L09                 |
| Fake CLI binaries            | `claude`, `codex` stand-ins printing scripted stream-json / app-server messages; the `claude` stand-in can call a permission hook over loopback HTTP or through the shipped helper, or report that neither is supported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L05                      |
| Child dump                   | a child process that writes its argv and environment to a temp file; any spawn path under test can be pointed at it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | L03, L05, L08, L15, L20  |
| SSH server                   | (a) in-process `ssh2` server: exec, SFTP, shell, stream-local forwarding, configurable host keys and auth, drop-connection hooks — runs on all OSes — plus a fixture `ssh-agent` socket holding the test key, used through `IdentityAgent` and `SSH_AUTH_SOCK`; (b) OpenSSH container of the job `ssh`, built from `debian:11-slim` pinned by digest with packages of a dated Debian snapshot (R4470), with `tmux`, `git`, `bwrap` and users whose login shells are `sh`, `bash`, `fish` and `csh`. It has no network: a listener of the test on 127.0.0.1 carries each connection in through `docker exec` and can cut, freeze or delay it (R4469). A small wrapper over the `docker` command starts it, and the job installs the real `koda-core` tarball in it (L29); (c) an Alpine 3.20 variant of (b) for the musl bundle (`ssh-musl`): `KODA_HOST_TARGET=linux-musl-x64` puts it where the Debian container would be, so the same tests run against both; (d) **Windows SSH leg** (`ssh-windows`, windows-2025 runner): the runner's own OpenSSH Server enabled by the job (`Add-WindowsCapability OpenSSH.Server`, `sshd` started, a test user with `pwsh` and with `powershell.exe` as default shell, `authorized_keys` with the test key), reached at `localhost`; runs the L24b Windows driver, `koda-winsup`, the `win32-x64` core zip and S16; a Constrained Language policy fixture (AppLocker rule set by the job) for `host.windows_policy`; the L08 §5.7 `Workspace` contract suite runs twice on this leg, once per L24b §5.30 tier with the driver forced (`winsup`, then `powershell` with no executable uploaded), each asserting that tier's `WindowsCaps` (R75, core4#17) | L24b                     |
| Host autonomy harness        | the SSH fixture plus a controllable desktop Core: `desktop.offline()` / `.online()`, fake clock shared by both Cores, a fake boot-service manager (systemd user, launchd, Task Scheduler) recording install/remove calls; used by S17                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | L24b, L18                |
| Fake CLIs on hosts           | the fake `claude`/`codex` binaries of this table installed on the SSH fixture, plus two sshd configurations: `AllowStreamLocalForwarding no` (the TCP fallback of L24b §5.31 item 4 is used) and both `AllowTcpForwarding no` and `AllowStreamLocalForwarding no` (forwarding refused) (L05 §5.14.2 item 6, L24b §5.31)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L05, L24b                |
| Fake vendors (L16)           | HTTP fakes for the native connectors (Google Gmail/Calendar/Drive/YouTube, Dropbox incl. longpoll, Trello, Zoom, Shopify GraphQL, Vercel, Bitbucket, Intercom regional), each with OAuth or token auth, identity, revocation and webhook signing; a Discord Gateway fake (WebSocket with resume) and a WhatsApp Cloud API fake; a real Postgres in Testcontainers or a private Linux namespace for the `postgres` connector (ADR 0147)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | L16, L18                 |
| Fake Sentry endpoint         | HTTP server accepting envelopes at `/api/<project>/envelope/`, recording them for the L29 §10 #20 canary check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | L29                      |
| Fake desktop portal          | a session-bus D-Bus service implementing the RemoteDesktop and ScreenCast portal methods L23 §5.4 calls, recording them; started with `dbus-run-session` on Linux CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | L23                      |
| Fake managed-runtime host    | HTTP server serving Node/`uv` archives and `SHASUMS256.txt` for L15 §5.17 and L29 §5.10 (good, wrong hash, wrong signature)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | L15, L24b, L29           |
| Fake input driver + capturer | records driver calls; capturer returns generated frames at a chosen size and scale                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | L23                      |
| Browser pages                | local HTTP server with fixture pages, cross-origin iframes and redirect chains to loopback; Playwright's Chromium (installed in CI)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | L23                      |
| Relay + push                 | the real `packages/relay` in-process; fake Web Push endpoint that decrypts payloads with the test subscription keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | L24                      |
| Fake main bridge             | the Core's main-bridge port implemented in memory (notifications, login item, badge, dialogs, power events, global shortcuts, window focus, driver kill)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | L01, L23, L25, L26       |
| Fake updater feed            | local HTTP server serving `latest*.yml` with `stagingPercentage`, artifacts, minisign signatures (valid, invalid, missing) whose trusted comment is `koda-feed <channel> <version> <feedSeq>` (current, replayed with an older `feedSeq`, older than 45 days) and a 404 mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | L29                      |
| Fake provider HTTP           | a loopback server with the model-list shapes of each catalogue brand, OpenAI-compatible `/models`, Ollama `/api/version` and the models.dev snapshot; scripted 200, 401, 429 with `retry-after`, and no answer; test builds read brand base URLs from `KODA_TEST_PROVIDER_BASE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | L04, L26                 |
| Egress guard                 | the test process fails any connection to a non-loopback address and records it (the "network spy" of other documents); on in every layer except real smoke and `[network]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | L11, L26, L27, L29       |
| Packet spy                   | for process-level tests (Electron e2e, Playwright browsers): on Linux CI the app runs in its own network namespace whose only resolver is a recording DNS stub and whose interfaces are captured (`tcpdump`-style recorder); reports every DNS query and every TCP/UDP packet leaving the app, plus a UDP listener on loopback and on a LAN fixture address (the "UDP fixture listener" of L23 criterion 30)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | L03, L23                 |
| Git config completeness      | the snapshot and registry of `test/fixtures/git-config/`: every key git's `config` documentation describes as running a command or redirecting transport, each mapped to its L08 §5.12 class (fixed, enumerated, not reachable); refreshed at M6 with the m6-verify evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | L08, L20                 |

Exercise PostgreSQL in two independent Linux namespaces (R3301). The driver
suite uses a private certificate authority only for selected connections.
The agent suite trusts the temporary certificate for one test process.
Connect through the normal secure form, account grants and tool dispatch.
In both runs use the same refusal cases. Verify no server statements were
sent for rejected queries. Confirm that the peer cancels a slow query and
that a subsequent read sees no writes from a read-only transaction.

Run agent commits in fresh SHA-1 and SHA-256 repositories for each selection
mode (R3294). Each approved call adds exactly one child to its starting commit.
Separate the staged and working copies of a tracked path and include a literal
bracketed filename with a similarly named neighbour. Verify the resulting tree,
index and working copy. Keep the normal test deadline for each operation.

### 5.4 Contract tests: mock Core versus real Core

The M6 rows use the Code procedure metadata and
`providers.subscriptionOptions` (R2934). On the web leg every row must
have a validated output or stream frame. On the headless leg the suite
checks the exact set of operations covered only by a typed refusal. The
other rows require a validated reply. An unread stream, empty iterator,
absent route or failed test earns no credit.

The test build can supply a directory picker and an echo process for this
scenario. The test client sets `KODA_TEST_CODE_PICKER=1` only for its own
headless Core with test hooks enabled. The Git fixture has no remote,
uses a private home and commits two initial files with a synthetic author.
Run it with SHA-1 and SHA-256 to check the object IDs in the commit log.
For review feedback in the browser, derive each note from a changed line in the
current checkout or pull diff. Use the staged flag from source control (R3296).
Each scenario moves the second checkout within the fixture to exercise
recovery. The terminal must echo the input with the test prefix before
it exits. Tests for unavailable operations use no vendor credentials,
external services or shell installers.
After recovering the worktree in each Git format, run two reviewed setup
commands in the primary checkout of the disposable repository. Use the real
PTY host and local shell. The first command exits with code 7. Verify its
terminal and failed setup state. The replacement exits with code 0. Before
approving it, reject both the former hash and an unapproved run without
launching another terminal. The new approval must result in a successful
setup. Both replies count in the headless contract matrix (R3304).

Use a trusted local checkout for desktop script and editor tests. Exercise
both Git object formats. Inject a PTY at the process boundary and record
desktop shell calls. Check the command, working directory and final terminal
state. A changed script must lose its approval. Check each reveal and open
operation, including the absence of a host call for a missing file. The
tests do not launch a real editor or run the setup command (R3300).

For runtime selection, use a temporary home with an isolated search path.
Observe the exact input sent to the installer terminal and the new detection
record after it exits. A POSIX fixture also checks that choosing an executable
by file grant keeps the runtime disabled. No installer runs.

A separate desktop composition test uses an in-memory GitLab peer with the
normal profile, project review and account paths. Repeat it with SHA-1 and
SHA-256. Read back the published thread after resolving it, verify that an
outdated line produces no write, then read an issue and its comments. Resume
a completed log at a multibyte line boundary and at the end. A cursor past
the end requests resynchronization. Start a failure explanation and a repair
using the assigned agent. Only the explanation uses a hidden plan session.
Repeat the request to verify that it reuses the same explanation. Both runs
must mark the external content as untrusted. Keep these observations separate
from the headless refusals in the contract matrix (R3299).

The opted-in headless fixture also supplies a path-only runtime host with an
empty search path and the temporary home. Validate a negative local installation
report and the offline-host refusal. Review the absolute Node test executable
without launching it. Require explicit trust for the current digest. Ordinary
test hosts keep discovery disabled (R3291).

Run the client against a good MCP list reply before and after removing `items`
from one copy. The changed reply must fail output validation for that exact
procedure (R787). Only the validated calls count as successes.

Open two distinct secure forms and cancel each independently. Keep the
folder-picker and conversation scenarios in the matrix after the
connection UI changes command frequency (R766).

Count the secure forms opened by the MCP editor and connection flows
when refreshing the ten busiest commands. Keep the memory and knowledge
regressions on both legs even when their rank changes (R764).

Report connection paths independently from M4 content paths. For each
milestone distinguish paths with a validated output on both transports
from those covered by a typed rejection on one or both. Use the ownership
metadata of the contract for M5, independently of what either test leg
advertises. Missing coverage stays visible during composition (R760).

The M5 matrix tags all 54 paths in connection metadata on each leg (R1070). A typed refusal proves only the checked rejection. Count a success only after the validating client parses the result or a stream frame. An unopened handler or an unsupported path never provides evidence.

A typed host refusal covers the headless boundary, but cannot demonstrate a successful
file selection. The composed desktop suite drives `knowledge.addFolder`, `skills.export`,
`skills.importStage` and `skills.importCommit` through the router, with native picker
responses supplied by the test host. Verify a second window cannot consume a grant or
review, a successful owner consumes it exactly once, and the selected content survives
restart (R496, `m4-library.test.ts`).

The output lifecycle case follows a single `write_file` result through the viewer,
search, rename, delete, restore and reboot (R498, `m4-output-lifecycle.test.ts`).
Check the scoped change in a second window between successive command receipts.
Distinguish the live file from the retained versions on recount. The desktop host
moves only the selected test file within its temporary home. This covers the
bridge request and Core behavior, leaving the actual OS trash to the platform check.

- One suite (`test/contract/*.contract.ts`) receives a `transport` factory and runs against
  (a) the in-memory mock Core used by the web build (L30 §5.2), wrapped in
  `test/contract/validating-client.ts`, which parses every input and output with the real Zod
  schemas (the mock imports no Zod), and (b) a real Core in a temp dir over the WS transport, connected by dev attach (§5.1).
- **Process contention.** Run the real contract files in a single worker. A crash scenario
  starts two Cores and inspects the first process's files before recovery. Independent
  launches in other files must not consume that scenario's deadline. Keep the normal
  test limit and the concurrency exercised inside a scenario (R431).
  For history, agent questions and background jobs, prepare a fresh team
  before each case on each leg. Charge process launch, onboarding, initial
  storage measurements and model setup to the normal setup hook. The test
  budget still covers scripting the provider, starting the run and all
  assertions. Always close that case's backend before starting another (R3319).
- **Starting state.** Shape and behaviour cases start from the same state on both legs, reached
  through public procedures only (`test/contract/seed.ts`): the mock starts with `?seed=empty`, the
  real Core with a fresh data dir, and both then run `onboarding.starterTeam` and
  `onboarding.createTeam` for the three preselected starters (L10 §5.10) under one fixed run key.
  Both legs await `agents.storage` for all three returned IDs without requesting a recount.
  This includes the first measurement in the seed. A subsequent feed comparison still checks
  every change in its window, including unexpected agent updates (R2345).
  Scenarios drive the first listed agent that is not the workspace lead (L10 §5.11). The real leg
  and crash scenarios share one launcher. It requests `--listen 127.0.0.1:0` (L01 §5.13), waits
  for `koda.lock.json` to identify its child by PID, start time and bound loopback port, then
  authenticates and checks `system.ping`. Reconnect waits for token rotation. A child exit ends
  the wait with its exit code. A failed factory stops only its own child and leaves another
  owner's token untouched. The spawned Core's `HOME`/`USERPROFILE` is a temp folder beside its data dir,
  so agent folders (`<home>/Koda/agents`, L10 §5.5) never land under the real home; the harness
  asserts it. Where the two legs disagree, the owning L-doc decides which side is fixed; where
  it is silent, the real Core is the reference unless its behaviour is clearly a bug, and the
  choice is recorded in that L-doc.
- **Mock scope** (core#43): the mock side runs only on the procedures listed in
  `mock-core/implemented.ts` (L30 §5.2); any other procedure must be absent from the mock's
  `hello.capabilities`. The real-Core side runs on every procedure of a shipped module.
- **Shape cases**, for every procedure in scope: input and output validated against the Zod schemas on both
  sides; a representative command sequence produces DTOs with the same shape (keys, types, enum
  values) and the same error codes; change-feed topics fire for the same commands.
- **Procedure coverage.** Run
  `pnpm test:contract:real --reporter=default --reporter=./test/contract/matrix-reporter.ts`.
  The reporter runs outside the Vitest projects. Load procedure metadata directly from
  the contract source so the report works without project aliases (R2258).
  The reporter emits one `RPC` JSON row per registered path, then a summary. Each leg identifies
  the test files that exercised the path. Calls through helpers count under the test that made
  them. Suite setup, skipped cases and failed cases are listed separately and grant no coverage.
  The check requires a validated result, a checked stream item or a catalogued rejection on each
  leg for every shipped path. What only a phone calls has no mock (`PHONE_ONLY` in
  `test/contract/matrix.ts`), so the real Core alone answers it. The CI job `contract` runs with
  this reporter and fails when a path has no answer (R5628). It reports the subset with validated
  outputs or frames on both legs separately. Opening an iterator alone and a transport or internal
  failure give no credit. The report contains paths, counts, file names and error codes only. The
  capabilities
  check requires the exact set of shipped procedures at their advertised versions on
  each test transport. During a freeze, assert the names and number of pending procedures
  separately. Their absence from capabilities is mandatory. Exercise a stub from each new
  namespace and replace these negative checks with served cases when wired (R733).
  The reporter checks all paths and breaks out the 90 context procedures plus
  `storage.importAgents` and `storage.recount` (R344). For all procedures, exclude
  `rpc.not_found` as standalone proof (R542), except from a backend whose own
  `system.hello` offers the procedure: then the answer is about the record (R4734). Keep the negative case. For `storage.restore`, also
  supply an existing disposable backup and require `core.no_host` on each leg before
  any replacement. The summary lists typed-only cases separately for each transport.
  Exercise native and CLI slash availability separately (R381). A CLI session
  delegates its context window to its runtime and cannot offer native compaction.
  Run the whole project for this check. A filtered run leaves other paths uncovered.
- **Local files.** Offer bytes and directories to the mock picker in process and redeem
  the selection over RPC. A second mock client cannot stage, commit or discard the first
  client's selection. The headless Core has no native dialog. Assert the exact refusal
  and exercise successful grants separately through composition and desktop tests.
  File writes for the real leg stay under the isolated agent output directory. Verify
  that changes to a tracked page reach the search projection through rename, deletion and
  restore. Neither the mock nor a headless refusal establishes OS integration.
- **Behaviour cases**, for the ten commands in `test/contract/behaviour.list.json` (the commands
  with the most renderer call sites, counted by `scripts/contract-top-commands.ts`): a scripted
  sequence per command asserts the state-machine path its owning document defines (states in
  order, the entity's fields that the owning document says change, the follow-up query results,
  the feed topics) on both backends. Values that are data (names, timestamps, IDs) may differ;
  states, transitions and counts may not.
  In M6, register a disposable project for `code.updateProject`. Assign both roles, reject a
  nonexistent agent without changing either role or publishing an update, and clear only the
  reviewer. Check the persisted roles and one repository change per successful command.
  Retain this case and `skills.export` as regressions when the ranking changes (R3293).
  The M4 list includes memory edits, confirmed clearing, skill export, repository
  validation, opening an existing direct conversation and upload cancellation (R516).
  After a partial append, cancelling twice must succeed without a feed entry. The next
  append must fail with `upload.not_found`. Keep the memory creation case as a separate
  regression when it leaves the list. Also retain `secrets.cancelRequested` even
  when it leaves the list (R544). Cancel a disposable form, check the result and
  require `secure_form.answered` on the second request. Setup calls do not count.
  Creating the same note twice must leave one note
  and no second change (R447). Native dialogs are
  tested per host. The headless transport must report its missing host, while the simulator
  uses its isolated filesystem. Neither may change the source record or settings (R425).
- **Cloud usage** (L21 §5.3, §5.8). Start each leg with an empty workspace and submit synthetic
  provider credentials through Secure Forms. The shared `connectFakeCloud` fixture installs a
  user price before the first model sync. The connected model and its catalogue entry must both
  expose that price. The CLI sends all provider traffic to the loopback fake server. Exercise
  an unpriced API model, a model with a known user price and an interrupted stream. Compare
  daily and per-model charges, unknown prices and estimates through both `usage.today` and
  `status.snapshot`. Read the real ledger without writing it to check the source, status and
  price version of each attempt. The scripted transport estimates its own matched prompt and
  delivered text or reasoning at four characters per token, rounded up. Its estimated token
  counts can differ from the CLI's, and each subtotal must match the price of its own counts.
- **Live shell output** (L08 §3.4). The contract client waits for `live.snapshot` before it sends
  a prompt and observes the stream through the run's terminal state. Each output frame must
  belong to the executed step, in order between `tool.started` and `tool.finished`. A completed
  run can also contain a denied call. Where the local sandbox cannot run and the local switch is
  off, first verify `sandbox_unavailable` and zero output. Only the disposable test Core may then
  acknowledge and enable the local switch for the fixed `echo hi` fixture, answer the shell
  approval once and turn the switch off on exit. With `KODA_REQUIRE_SANDBOX=1`, require an
  active sandbox and never take that path.
- **Bundle checks** after `build` and `build:web` (L30 §5.12, §10 #1): the desktop renderer and
  PWA bundles contain no `KODA_MOCK_CORE_SENTINEL` and no `ZodError`; the web bundle contains the
  sentinel and no `ZodError`.
- **Ratchet** (L30 §5.6, §10 #20): a test counts `useResource(` call sites and fails when the count
  exceeds the baseline in `src/renderer/src/services/use-resource.ratchet.json`
  (`{ "callSites": 95 }`, measured in 66 files at the M1 contract freeze); lowering the baseline is part of a migration commit.
- Exit gate of M1 (L00 §8) and required on every push afterwards.

- **`Workspace` contract suite** (L08 §5.7, R75): `core/workspace/contract.ts` runs against
  `LocalWorkspace` on every OS CI target, `SshWorkspace` (POSIX) against the in-process SSH server
  (§5.3 (a)) and the OpenSSH container (§5.3 (b)) — streaming spawns once per L24b §5.6 POSIX
  supervisor tier (`posix.supervisor` `hook` and `sh`) — and the Windows driver once per L24b §5.30 tier
  on the `ssh-windows` leg (§5.3 (d)), each asserting its `WindowsCaps` where a tier differs.

### 5.5 Headless end-to-end scenarios

Each runs a real `koda-core` process with the fake model and asserts on RPC results, events and
the database.

For S7, start with a priced response from the loopback HTTP server, then script chat and
summary calls separately on the same connection. Add one reported input token per repeated
single-token word in each new batch so calibration sees the growing transcript (R427).
Compare the number and price of the actual
summary requests with `usage_events` for purpose `compaction`. Switching to a smaller window
and restarting the Core must preserve the transcript, the compaction records and the charges.
Keep the S14 budget hold and resume scenario in the same real project.

For L06 §6.1, interrupt a real Core in `waiting_input` with `runs.autoResume` off.
Restart on the same data directory and verify that no further chat request precedes
an explicit resume. Let the loopback provider issue a fresh `ask_user` call. Reject the
cancelled ID and a duplicate answer. Check the two input states, a single `input.answered`
event and the new answer in exactly one tool result on the wire (R495).

| Id  | Scenario                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Runs in              |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| S1  | Create agent → DM → message → tool call `write_file` needing approval → approve → reply → ledger row with purpose `chat` and a title-generation row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | headless e2e, 3 OSes |
| S2  | As S1 with a `shell` call (class `execute`) in place of `write_file`; kill the Core (`SIGKILL`) during the call; restart; the run is `interrupted`, the call is `unknown` and its `outcome_unknown` approval asks "Did this happen?"; `runs.resume` is refused with `run.outcome_unknown`; answering `skip` leaves the command executed once (fixture counter) and the run resumes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | headless e2e, 3 OSes |
| S2a | The same kill during `write_file`: the call is `failed` with `run.interrupted`, no approval is raised, and with `runs.autoResume = safe` the run is re-queued once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | headless e2e, 3 OSes |
| S3  | Reload the renderer (drop the client) mid-stream; reconnect with `after: seq`; the rebuilt message equals the one produced without the reload                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | headless e2e, 3 OSes |
| S4  | Scheduled routine across a DST change with the fake clock; missed-run policy `run-once` after a simulated sleep of 3 h; exactly one run per `(automationId, scheduledAt)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | headless e2e, 3 OSes |
| S5  | Task assigned to an agent in a temp git repo → worktree → commit with the project's Git profile → fake forge PR → failing check → "Fix broken checks" run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | headless e2e, 3 OSes |
| S6  | Channel with lead + 2 workers; limits on assignments; cancel a worker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | headless e2e, 3 OSes |
| S7  | Context fills to the compaction threshold; compaction runs with purpose `compaction`; transcript unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | headless e2e, 3 OSes |
| S8  | MCP stdio server import starts disabled; enable; tool description changes → re-consent required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | headless e2e, 3 OSes |
| S9  | Provider fallback on scripted rate limit with `retry-after`; chat note; ledger rows for both models                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | headless e2e, 3 OSes |
| S10 | Pair a device over the relay (R32) with scope `approve`; the device answers a tool approval and the desktop's second answer is rejected; a `remote_call` approval from the same device is answerable only at `local-desktop` (R30)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | headless e2e, 3 OSes |
| S11 | Agentless run on the SSH container with the installed `koda-core` tarball; drop the connection; `held:offline`; restore; completes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `ssh` container job  |
| S12 | Remote-core run on the SSH container (M10 phase 2, R29); disconnect the desktop Core for 60 s; reconnect; mirrors converge                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `ssh` container job  |
| S13 | Browser use on fixture pages: vault fill on the right frame origin, refusal on the wrong one, take-over and "I'm done"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | headless e2e, 3 OSes |
| S14 | Cross the priced agent-day budget mid-run. Hold before a second call without approval. Raising that budget resumes the same run                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | headless e2e, 3 OSes |
| S15 | Webhook-triggered run with an injected instruction in the payload; sensitive actions ask; workspace memory write asks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | headless e2e, 3 OSes |
| S16 | Windows SSH host (`ssh-windows`): agentless run with file, shell and git tools through the PowerShell driver and `koda-winsup`; a durable job survives a link drop via `koda-winsup detach`; then the `win32-x64` remote-core bundle installs, runs S12's disconnect/reconnect, and the kill switch stops it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `ssh-windows`        |
| S17 | Host autonomy: enable "Run on its own" on the SSH container host, install a scheduled automation with a webhook trigger; `desktop.offline()`; the fake clock fires the schedule and a signed delivery reaches the host listener; both runs complete within the budget envelope; `desktop.online()`; the runs and mirrors sync back, the budget ledger counts them once; the lease stops the host after `autonomy_max_offline_days` (R83, L24b §2.1). **S17a, fenced hand-over:** with the host reachable, "Take over now" sends `desired: removed`, the desktop arms the trigger only after the host acknowledges that generation, and the fake clock advanced across the next occurrence produces exactly one run (on the desktop) and no `host-dup:` row. **S17b, forced take-over with the host unreachable:** `desktop.offline()` for the link only, "Take over now" with its stated risk acknowledged (`last_scheduled_at = now`; no occurrence before the take-over is caught up on the desktop); both sides fire the next occurrence; on reconnect the host's run syncs back with the same `occurrence_key` and is recorded as a duplicate (`trigger_ref = 'host-dup:…'`, shown as "Also ran on <host>"), the budget ledger counts both runs once each, and the automation stays on the desktop (L24b §4.8, §5.33.4; L18 §5.13) | `ssh` container job  |
| S18 | CLI runtime on an agentless host: the fake `claude` on the SSH fixture runs a turn whose permission hook reaches the desktop bridge through the remote forward; with only `AllowStreamLocalForwarding no` the TCP fallback of L24b §5.31 item 4 is used and the turn works; with both forwards refused the session shows `runtime.bridge_forward_refused`, the fake `claude` is offered `plan`, and `full-access` behind the R63 acknowledgement for that runtime and host, the fake `codex` keeps `ask` and `auto-edit`, and no runtime gets Koda tools (R72)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `ssh` container job  |
| S19 | Delegation from a host run (L24b §5.32), two cases. **S19a, `on: 'host'`:** a remote-core run delegates to another agent; the worker runs on the host and hands its result to the caller on the host; the caller goes on although every `hostlink.workers.result` call of the desktop is lost, because the host uses the result it has itself (R4988, R5326); the root's caps cover both. **S19b, `on: 'desktop'`:** the host run starts a desktop-side worker through `home.workers.start`; the link drops before the worker ends; the result is owed on the desktop (`host_delegations.state = 'result_owed'`) and delivered once by `hostlink.workers.result` after reconnect, the host's `worker_results` row making a repeat apply nothing (the call replayed by the link-fault injector is deduplicated by its idempotency key), and the caller's run sees it exactly once                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `ssh` container job  |

**Where each scenario is (R5525).** A scenario is one test in the place where its behaviour is tested
anyway. The fixture that starts the Cores asks for I1, I2 and I8 when a test ends, so a scenario
cannot leave them out. `m11-invariants.test.ts` reads this table: a row without its test, or a test
whose fixture does not ask, fails it. The column "Runs in" above is the plan, and this one is the job.

| Id  | File                                            | Job           |
| --- | ----------------------------------------------- | ------------- |
| S1  | `test/contract/m3-scenarios.contract.ts`        | `contract`    |
| S2  | `test/contract/m3-recovery.contract.ts`         | `contract`    |
| S2a | `test/contract/m3-recovery.contract.ts`         | `contract`    |
| S3  | `test/contract/m3-scenarios.contract.ts`        | `contract`    |
| S4  | `src/core/api/compose/m11-scenarios.test.ts`    | `check`       |
| S5  | `src/core/api/compose/m7-task-issues.test.ts`   | `check`       |
| S6  | `src/core/api/compose/m11-scenarios.test.ts`    | `check`       |
| S7  | `test/contract/m4-context.contract.ts`          | `contract`    |
| S8  | `src/core/api/compose/m5-s8-client.test.ts`     | `check`       |
| S9  | `src/core/api/compose/m11-scenarios.test.ts`    | `check`       |
| S10 | `src/core/api/compose/m11-scenarios.test.ts`    | `check`       |
| S11 | `src/core/api/compose/m10-host.ssh.ts`          | `ssh`         |
| S12 | `src/core/api/compose/m10-core.ssh.ts`          | `ssh`         |
| S13 | `src/core/api/compose/m11-s13.chromium.test.ts` | `check`       |
| S14 | `test/contract/m3-budget.contract.ts`           | `contract`    |
| S15 | `src/core/api/compose/m11-scenarios.test.ts`    | `check`       |
| S16 | `src/core/api/compose/m10-core.ssh-win.ts`      | `ssh-windows` |
| S17 | `src/core/api/compose/m10-s17.test.ts`          | `check`       |
| S17 | `src/core/api/compose/m10-alone.ssh.ts`         | `ssh`         |
| S18 | `src/core/api/compose/m10-host-cli.ssh.ts`      | `ssh`         |
| S19 | `src/core/api/compose/m10-delegate.ssh.ts`      | `ssh`         |

**S8 evidence (R1720).** Use a supervised SDK child imported from a temporary profile.
Check that consent alone never launches it, preview and approval share a live peer,
and a description-only change withdraws the approved definition until a new review.
Check stale hashes, the event and inbox item, redacted stderr and child exit. The
platform test covers discovery and the signed index. Count the headless scenario
only after a composed client also proves visibility and dispatch in model turns
on each named OS. This fixture does not certify OS confinement.

### 5.6 Electron end-to-end

**MCP drafts (R2302, L15 §5.13.1).** With an approved local SDK server, insert
a prompt after the existing text, then attach a resource in a new chat. Check
that the draft remains editable and the message history stays unchanged.
Edit the text and send once through the visible button. Check the user message
and the transfer from one pending upload to one attachment. After a reload
open that attachment and check its content. Exercise the same picker in the
browser preview.

**M3 desktop isolation and I2.** Each scenario owns a temporary tree for the Core, Electron
profile, home, workspace and temporary files. Preserve the platform's directory layout inside
that tree. In particular, `XDG_CONFIG_HOME` points to `HOME/.config` and `APPDATA` points to
`HOME/AppData/Roaming`. Pointing either at `HOME` would make the L09 application-profile
denylist include the agent workspace at `HOME/Koda`, blocking writes before an approval
could be requested. A second launch shares the scenario's profile and display authorization.

Only in an opted-in test build, commit an empty document in the initial application window
and let the driver match its Page to the native BrowserWindow by id. Release the original
navigation once, before users or tests can send commands. Keep the ordinary boot path for
production builds and subsequent windows. The diagnostic on a missed navigation reports only
document class, page count and lifecycle flags. Never emit the URL or document contents.

The launch environment contains only test settings, the synthetic parent marker and the
operating-system variables needed to start the desktop. After shutdown and before removal,
the fixture applies §7.2 to the whole tree, test-port RPC replies and every recorded fake
provider request. Provider setup also checks the isolated renderer's DOM, controls, history
and web storage after the credential form closes. The positive controls plant a provider
key in a synthetic request body and a passphrase in a UTF-16LE file under the temporary home.

**As it exists (M0).** One smoke test, `e2e/electron/core.electron.ts`, run by `pnpm e2e:electron`
(`electron-vite build`, then Playwright with `playwright.electron.config.ts`: `_electron`, one
worker, 60 s timeout, one retry on CI). It launches the built app (`out/`) with
`KODA_DATA_DIR=<temp>` (and `--no-sandbox` on Linux) and checks that the renderer, served from
`app://koda`, reaches the real Core in its `utilityProcess` and shows `system.info` in Settings →
About; that this still works after a renderer reload (same Core pid, epoch 1); and after the Core
process is killed, when the supervisor restarts it (new pid, epoch 2, state `running`). In CI the
suite is the job `e2e-electron` on Linux, macOS and Windows (R5666): first
`node node_modules/electron/install.js` (the Electron binary is downloaded on first use), then
`pnpm e2e:electron`, on Linux under `xvfb-run -a`. The rest of this section is what the suite covers.

- `pnpm e2e:electron` builds with `KODA_TEST_HOOKS=1`, launches with `KODA_DATA_DIR=<temp>`, and
  loads fake-model scripts through `test.fakeModel.load`.
- On Linux: `xvfb-run`; the job first sets `kernel.apparmor_restrict_unprivileged_userns=0` (the
  `ubuntu-24.04` runner restricts unprivileged user namespaces, which Electron's sandbox and
  bubblewrap need; L29 §5.7); native modules rebuilt for the Electron ABI (`@electron/rebuild`); a
  real `safeStorage` is not available — the run uses the `gnome-libsecret` backend in a D-Bus
  session started by the job (`dbus-run-session` + `gnome-keyring-daemon --unlock`); a separate
  test asserts fail-closed with `basic_text`.
- Scenarios: first run onboarding with a fake provider; chat with approval; reload the window
  during a run (the run continues and the transcript rebuilds); Core crash → supervisor restart →
  renderer resubscribes; quit with active runs shows the gate (`confirmClose`); deep link opens a
  conversation; tray keeps the app alive with the window closed; two windows stay in sync.
- In the interrupted-stream scenario, verify the recovered transcript before resuming. It
  retains the user's message, the stopped partial reply and the effort adjustment notice
  from the fake Ollama model (L04 §5.4, L06 §3.4).
- Exercise rewind in a disposable home. Change a generated file both before and after the
  overwrite prompt, verify each change survives until the user confirms the latest preview,
  then clear the session and reopen its messages after reloading the window (L06 §5.6).
  Check that both session and message links open the earlier history and that a search hit
  from the cleared session remains reachable from the current conversation (L06 §5.18).

**Frame isolation (M4, R432).** Run the real desktop with a temporary profile. Mint
artifact and widget addresses through the attached IPC client. Confirm that a frame
minted by another client cannot supply the document. Exercise a trusted drop on the
same renderer and reject replay. Neither this narrow IPC test surface nor the synthetic
widget may be available in a release build.

The allowed HTTPS fixture must send a real 302 response to a widget request (R476).
Map the unlisted destination to a separate loopback listener. Require one completed
redirect response, zero TCP accepts and zero requests at that destination. Reject
a timeout as evidence of a block. Keep the original widget document and verify that
it can still fetch the allowed resource after following the redirect fails.

For L03 AC 15 and 55 and L14 AC 14, repeat the desktop checks in a private Linux
network namespace with loopback only (R433, R503). Follow the
[frame lab](../../testing/frame-isolation.md). Calibrate and zero kernel counters for
the synthetic destinations before launching Electron. The build and Electron must
lack network administration privileges. Check both the endpoint results and the
outbound packet counts through shutdown. Report desktop startup separately. From
before the first frame until after revocation, require exactly the two control DNS
datagrams and no new connections to the closed proxy. Across both scenarios, require
only the UDP control on the STUN port and the known control connection on TCP 443.
The approved TLS port must receive its first traffic during the two widget requests
and no new connection attempts after them. The denied TLS port must see no packets,
including the redirect, wrong-port and IP-literal probes. Collect counters without
packet data.

The ordinary Electron run suppresses resolver hints and cannot establish DNS silence.
Check the shared CSP and first script separately for L03 AC 35. Exercise grant expiry
with the main-process clock and verify the platform-specific proxy during a live
mount and removal. Keep the broader §5.3 packet and LAN checks separate.

### 5.7 Invariants (run after every integration and e2e scenario)

| Id  | Invariant                    | Check                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I1  | Ledger reconciliation        | for every report query of L21 over the scenario's range: report totals = `SUM` over `usage_events`, per `purpose`, per provider, per agent; zero tolerance in micro-USD                                                                                                                                                                                                                        |
| I2  | No secrets outside the vault | §7.2 canary scan over every table and column of type TEXT/BLOB (except vault ciphertext), `logs/`, blobs, crash dumps, exported zips and diagnostics exports, the fake model's recorded request bodies and headers, the argv and environment captured by the child-dump fixture, git config files of temp repos, the SSH fixture's `ps` output and filesystem, and the relay's forwarded bytes |
| I3  | Projections equal replay     | rebuilding `messages` and run states from `session_events` produces identical rows                                                                                                                                                                                                                                                                                                             |
| I4  | Change feed completeness     | every command result's `changeSeq` and every system write to a table whose owner lists a topic (L00 §4.6) has a feed record with that topic                                                                                                                                                                                                                                                    |
| I5  | Principal enforcement        | every procedure called with every principal kind obeys its tag (L24 §3.3)                                                                                                                                                                                                                                                                                                                      |
| I6  | Idempotency                  | replaying every command whose metadata is `idempotent: true` with the same `idempotencyKey` returns the same result and writes nothing new                                                                                                                                                                                                                                                     |
| I7  | Database health              | `PRAGMA quick_check` = ok; `PRAGMA foreign_key_check` empty                                                                                                                                                                                                                                                                                                                                    |
| I8  | No orphan processes          | after the scenario and Core shutdown, the pid table has no open row of this computer (a program of an SSH host stays open until the next link, L24b §4.2) and no child process of the test survives                                                                                                                                                                                            |

**Migrations from any version:** for each `test/fixtures/db/v<N>.sqlite`, migrate to head; assert
I7; assert the resulting schema (`sqlite_schema` normalised) equals a fresh database's; open it
with the real Core and run S1. A newer-than-binary database must be refused (L01). Added by hand
at each release (`docs/release.md` step 17). The name `<N>` is the schema head. S1 leaves real rows
of a run in it, where the generated rows of `W-small` have no session events behind them (R5529).

### 5.8 Real-provider smoke tests

- Opt-in: `pnpm test:smoke`. Keys come from the vault of a dedicated smoke data dir, entered once
  through the app's Secure Form, or from `KODA_SMOKE_<BRAND>_KEY` locally. Never committed; in CI
  only from `smoke.yml`, which a person starts, with repository secrets. No other event starts it.
- One test per connected brand: list models, one generation with `maxOutputTokens: 16`, usage and
  cost recorded; one tool call round trip on providers that support tools. Budget ≤ US$0.05 per
  full run, asserted from the ledger.
- As built (M2, `test/smoke/providers.smoke.ts`): keys come from `KODA_SMOKE_<BRAND>_KEY` only (the
  smoke data-dir vault is not built); a brand without its key is skipped, so a run with no keys
  passes with every test skipped. Each brand runs on the Core's own `provider-net` (funnel, egress
  allow-list, key injected at send time, one-shot gateway) with the real clock and no test hooks,
  against the brand's default base URL. The model is `KODA_SMOKE_<BRAND>_MODEL`, else the cheapest
  current tool-capable model of the bundled catalogue that the vendor lists. The generation must
  write exactly one ledger row (`status: ok`, input tokens reported); the run's cost is priced from
  the rows' token counts (and the tool round trip's usage) at the bundled price, or at a ceiling of
  US$15 / US$75 per million tokens when the catalogue has no price. The ledger here is the
  recorder's rows in memory: the persisted, priced `usage_events` row is covered by the contract
  suite's fake provider (`providers-network.contract.ts`).
- CLI runtimes (`claude`, `codex`, `copilot`, ACP agents) are smoke-tested only by hand (§9 M16),
  with one checklist block per pinned CLI version (L05).

### 5.9 CI gates and `spec:coverage`

R779. Typecheck the Node, web and Core projects sequentially. The Core pass
includes the contract and test sources in the same strict program. Give that
compiler process up to 3 GiB of V8 old space. The macOS arm64 runner reached
the 2 GiB default before the test phase with Node 22.23.5. The bound is local
to that command and does not propagate to test workers or the application.

On Linux and macOS, the Node test project sets `KODA_REQUIRE_SANDBOX=1` in CI. An inactive
probe fails the suite and says why, so a skip never passes for a proof.
Windows runs the platform policy tests without requiring a POSIX sandbox (R174).
Exercise a real working directory replacement during a CLI turn with the
workspace watcher unavailable. Repeat with the watcher enabled. If Windows
refuses the rename under a live watcher, supply the identity of another real
directory for that root and require the same lease, journal and file checks.
Exercise that identity substitution independently on every platform (R3832).

| Gate                     | Jobs that must be green                                                                                                                                                                                                                                                                                                                                        | When                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Pull request             | the job `ci` of `ci.yml`: every gate that the change can break (L29 §5.7)                                                                                                                                                                                                                                                                                      | every pull request, also from a fork      |
| Branch health            | the same job with all gates, packaged smoke (every shipped OS/arch) included                                                                                                                                                                                                                                                                                   | every push to `main`, `workflow_dispatch` |
| Milestone close (L00 §8) | branch health green on the milestone commit; every acceptance criterion of the milestone's documents has a passing test or, if `[manual]`, evidence; `blocking` checklist items of the milestone have evidence; every verification marker of the milestone (§1) has its recorded check; `label-only` items without evidence are listed in the milestone report | coordinator                               |
| Release                  | milestone gates + release workflow (L29) + perf release run (L27) + every `blocking` checklist item with evidence for this release                                                                                                                                                                                                                             | tag                                       |

`ci` is the one check that the rule for `main` asks for (ADR 0206). It waits for every other job and
fails unless each one ended with success or was skipped because the change does not touch it. "Every
push" in §5.1 means a run of `ci.yml` that needs that suite. CodeQL (`codeql.yml`) is a gate next to it.

`pnpm spec:coverage` reads every `docs/spec/logic/L*.md` and fails on:

1. an acceptance criterion with no named test, no valid deferral, and no applicable checklist item;
2. an unknown environment tag;
3. an event name used in any document that is not in the L18 §2.6 catalogue;
4. an error code defined in more than one document (R17), or used but defined in none;
5. a setting key referenced but not in the L26 registry (L26 §10 #17);
6. a "range a–b" with no setting key, backticked column or "fixed" beside it (L26 §10 #21,
   edge3#25);
7. a verification marker (§1) of a closed milestone with no recorded check in
   `docs/testing/verify-log.md` (marker, document, line, evidence link, result).

The default gate covers the full spec, including the markers of future milestones. During implementation,
Run `pnpm contract:top-commands --check` in `pnpm check:static`, which is the first half of
`pnpm check` and the job `static` (R507). The action on pending agent notes adds a third `approvals.answer` call site,
alongside chat and the inbox. Check the ordering even when the ten scenarios stay
the same. After changing command usage, review `pnpm contract:top-commands`, refresh
the list with `--write` and run the scripted cases on both Cores.

`pnpm check` runs `pnpm spec:coverage --ratchet`. This compares gaps by id with `docs/testing/spec-coverage.json`, so an unrelated new test
cannot conceal a lost one. It still rejects malformed documents, bad references, invalid deferrals
and missing evidence for verification markers owned by a closed milestone. Use `--report` for a
non-gating inventory and `--json` for individual source and test locations. M11 requires the full
gate. See [the coverage guide](../../testing/spec-coverage.md) for the accepted forms and how to
tighten the ratchet.

A deferral in `docs/testing/ac-deferrals.json` names one criterion, its target milestone and
the reason. Only an existing target recorded as closed in the implementation plan counts.
Pending work in a future milestone remains a gap. A real-machine exception requires both a
`[manual]`, `[macos-ci]` or `[windows-ci]` tag and an explicit §9 checklist assignment. An
assignment does not imply that the check passed. L05 §10.1's eight CLI checks belong to M16 in
the checklist and are numbered independently from L05's 44 acceptance criteria.

Flaky tests: CI retries only e2e tests, once. A test that needed a retry twice in 7 days is
quarantined (tagged, still run, not gating) with an issue; quarantined tests must be fixed or
deleted within 14 days; ≤ 5 quarantined at a time, otherwise the next merge is blocked.

The runners of CI are several times slower than a desk machine, and now and then one stands still for half a
minute. There, no `expect.poll`, `vi.waitFor` or `vi.waitUntil` is shorter than half the limit of a test, also where
it names a time of its own, and `findBy…` has the same time; both are in `test/setup/patience.ts`. Elsewhere a wait
gives up after a second or the time that it names, so a slow test is still noticed. A test has 20
seconds on the computer of a contributor, and 30 (Linux) or 60 (macOS, Windows) in CI. A test or a `findBy…` that
names a time of its own names at least the one of CI. The time only bounds a hang: no test may depend on its length.

### 5.10 Property tests and harness pieces for other documents' criteria

Property tests (`fast-check`, ≥ 1,000 cases per property, seed printed on failure) for every parser
of untrusted bytes and every handshake state machine. Properties: never throws outside `KodaError`,
never loops, round-trips where a printer exists, and rejects inputs above the documented size
limits. The tests are in `test/property/`, and the title of each begins with the word of its row:

| Parser                                                                  | Owner            | File                     | Titles begin with |
| ----------------------------------------------------------------------- | ---------------- | ------------------------ | ----------------- |
| `ssh_config`                                                            | L24b §5.3        | `ssh-files.test.ts`      | `ssh_config`      |
| `known_hosts`                                                           | L24b §5.3        | `ssh-files.test.ts`      | `known_hosts`     |
| `git status --porcelain=v2 -z`                                          | L20 §5.5         | `git-output.test.ts`     | `git status`      |
| `git diff --numstat -z`, hunks of a patch, the patch of a forge         | L20 §5.5, §5.8   | `git-output.test.ts`     | `git diff`        |
| JSON-RPC messages, tool schemas and pages of MCP servers                | L15 §5.6, §5.14  | `mcp-messages.test.ts`   | `MCP`             |
| Frames of the relay, its control frames and its ingress frames          | L24 §5.8, §5.8.1 | `remote-link.test.ts`    | `relay`           |
| The handshake of a remote device (state machine)                        | L24 §4.4, §5.5   | `remote-link.test.ts`    | `handshake`       |
| Webhook bodies and their signatures                                     | L18 §5.5, §5.7   | `vendor-answers.test.ts` | `webhooks`        |
| Vendor responses of the native connectors                               | L16 §5.12        | `vendor-answers.test.ts` | `connectors`      |
| The workflow YAML of GitHub, for stage derivation                       | L20 §5.9         | `closed-lists.test.ts`   | `workflow`        |
| The crash envelope: no input reaches the output except catalogued codes | L29 §5.9.2       | `closed-lists.test.ts`   | `crash`           |
| Quoting for PowerShell                                                  | L24b §5.30       | `windows-lines.test.ts`  | `PowerShell`      |
| Quoting for `cmd.exe` and `CommandLineToArgvW`                          | L24b §5.30       | `windows-lines.test.ts`  | `cmd.exe`         |
| Frames of `koda-winsup` and the lines of a host's script                | L24b §5.6, §5.30 | `windows-lines.test.ts`  | `frames`          |

The library `ws` decodes the frames of a WebSocket; what is in them is tested here. The test in which
PowerShell itself reads the texts gives it 200 of them at a time.

Acceptance criteria that the 02 audits added are defined in their owning documents; this
document only provides the harness they need:

| Owning document                                                                                                                                      | Harness piece here                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L24 (device Secure Form refusal, Noise test vectors, pairing, relay rooms, WebAuthn registration windows)                                            | PWA mobile layer (§5.1); published vectors run as unit tests in L24; a relay process started with `--room` and a WebAuthn test authenticator                                                                            |
| L09 (a device cannot answer a `remote_call` approval)                                                                                                | S10 (§5.5)                                                                                                                                                                                                              |
| L24b (no secrets in the host process list; fish/csh shells; tarball install; stop during dispatch, tombstones, namespace check, kill switch offline) | SSH fixture (§5.3); I2 (§5.7); a link-fault injector that drops the host link after a chosen `hostlink.*` request is delivered and before its reply; fake clock on both Cores                                           |
| L20 (argument and URL injection vectors; credential host check)                                                                                      | temp git repos and fake forge (§5.3); child dump                                                                                                                                                                        |
| L05 (hook mediation detection; per-version CLI checklist)                                                                                            | fake CLI binaries (§5.3); §9 M16                                                                                                                                                                                        |
| L23 (proxy address guard, frame origin, self-target, approval panel, stale grants)                                                                   | browser pages and fake main bridge (§5.3); a rebinding DNS fixture (answers a public then a loopback address); a fake focus bridge reporting frontmost app and window focus; a fake capturer that returns a blank frame |
| L29 (staged rollout and `rollout.yml`, minisign, signed install-mode feed, downgrade under a newer version, feed 404, notify mode)                   | fake updater feed (§5.3) with signed feeds for staging 10 → 100 → 0 and an older signed AppImage                                                                                                                        |
| L26 (settings key names in the docs)                                                                                                                 | `spec:coverage` (§5.9)                                                                                                                                                                                                  |

## 6. Failure and recovery

| Failure                                                  | Handling                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Fake model receives an unexpected request in strict mode | test fails with the request diff                                               |
| Docker unavailable (SSH container)                       | the job fails on CI; locally those tests are skipped with a visible notice     |
| Recorded forge fixture outdated                          | record mode refreshes it; reviewed in the PR diff                              |
| Canary found                                             | test fails listing table/column/file and byte offset; the value is not printed |
| Property test finds a counterexample                     | test fails with the shrunk input and seed; the input is added as a unit case   |
| Migration fixture missing for a released version         | release workflow fails                                                         |

## 7. Security

### 7.1 Test hygiene

- Production builds omit the test namespace from the wire contract, router, capabilities,
  procedure metadata and renderer table. The type surface and test projects retain the
  test procedures. Both builds use the same application contract. Build the router and
  the renderer table in both modes to detect inert stubs or metadata left behind.
  The ordinary web mock builds its client from that table and has no test namespace.
- Test hooks are compiled out of production builds; the packaged smoke test asserts `test.*`
  procedures are absent.
- Recorded fixtures pass a scrubber (Authorization headers, tokens, emails replaced) before being
  written; CI fails if a fixture matches token patterns (`ghp_`, `glpat-`, `sk-`, `xox`).

### 7.2 Canary scan

- Each scenario creates canaries: `KODA-CANARY-<24 random base32>` stored as a provider key, an
  integration token, an MCP env secret, a host password, a vault `login` password, a Secure Form
  submission, a forge token used for a push, and an env var of the parent process.
- The in-process Core fixture seeds a unique parent environment marker for each lifetime.
  Its shutdown and crash paths scan the temporary data directory and in-memory logs before
  cleanup. A separate cross-platform process test captures the child's argv and environment
  under the real allow-list, with a control that passes a synthetic marker explicitly.
- The scanner searches for each canary as UTF-8, UTF-16LE and base64 (3 alignments) and for its
  SHA-256 hex in every location listed in I2.
- Vault ciphertext is allowed. Plaintext in a vault row fails. Only the synthetic provider
  key used for authentication may occur in the fake server's in-memory request headers.
  Compare the whole header value against the expected key for that fixture, with the
  `Bearer ` prefix for `Authorization` and without it for the native `x-api-key` and
  `x-goog-api-key` headers. Do not exempt any other bytes, path or header.
- The scanner takes only temporary test roots and synthetic inputs. A match in a model
  body, child argv or environment, Git config, host process list or diagnostic export
  fails without printing the matched value. Scan the decoded SQLite cells as well as
  database pages and log files. Stored ZIP exports are scanned byte for byte, including
  their entries. A test must run its scan before removing its fixture directory.

## 8. Performance

The required pipeline stays within 20 min (§5.1) by sharding Vitest by file across 4 jobs on Linux,
caching pnpm and Electron downloads, rebuilding native modules once per OS per lockfile hash, and
running the container, PWA, real-Core web e2e and perf jobs in parallel with the main matrix.

## 9. Manual checklist (`docs/testing/manual-checklist.md`)

Each item records platform, steps, expected result, evidence (screenshot or log excerpt), tester
and date per release. Every item is either **blocking** (a release needs evidence for it) or
**label-only** (the feature ships, but the Settings row, feature flag or release notes say "Not
verified on <platform>" until evidence exists, as L23 does for desktop use). The checklist is run by
the maintainer who publishes the release (L29 §4.2), who may delegate an item by name in the
evidence column.

| #   | Item                                                                                                                                                                                                                                                                                                                                                                                                                        | Platforms                              | Class      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------- |
| M1  | `safeStorage` with Keychain, DPAPI, libsecret and KWallet; `basic_text` refused (fail closed)                                                                                                                                                                                                                                                                                                                               | macOS, Windows, Linux GNOME, Linux KDE | blocking   |
| M2  | Vault restore on a new machine with the recovery passphrase (L03), including moving from an unsigned to a signed build on macOS                                                                                                                                                                                                                                                                                             | macOS → Windows; macOS                 | blocking   |
| M3  | First launch per track (L29 §5.4): unsigned — Gatekeeper "Open Anyway" and the quarantine step, SmartScreen "Run anyway", AppImage and `deb` on stock Ubuntu 24.04 with the AppArmor profile; signed — notarisation, stapling, Gatekeeper and SmartScreen                                                                                                                                                                   | macOS, Windows, Linux                  | blocking   |
| M4  | Updates per mode (L29 §5.5): notify mode shows the new version and opens the download page; install mode downloads, installs on quit, respects the quit gate; AppImage minisign check                                                                                                                                                                                                                                       | macOS, Windows, Linux AppImage         | blocking   |
| M5  | Login item starts hidden to the tray (SMAppService on signed macOS, LaunchAgent on unsigned macOS); removing it in OS settings is reflected                                                                                                                                                                                                                                                                                 | all                                    | blocking   |
| M6  | OS notifications, badge, DND window, deep links                                                                                                                                                                                                                                                                                                                                                                             | all                                    | label-only |
| M7  | Desktop computer use: Screen Recording + Accessibility prompts and relaunch; indicator excluded from capture; stop hotkey with the Core busy; mouse-movement pause; Retina scaling; approval answered in the non-activating panel leaves the controlled app frontmost (R54); after an update on the unsigned track the stale-grant state and reset steps appear and re-adding Koda clears them (L23 §5.4)                   | macOS                                  | label-only |
| M8  | Desktop computer use on Windows (UIPI elevated window refusal, scaling at 150 %, self-target refusal)                                                                                                                                                                                                                                                                                                                       | Windows                                | label-only |
| M9  | Desktop computer use on Wayland through the portals on GNOME and KDE (consent dialog, restore token, compositor indicator), the `uinput` opt-in on a compositor without RemoteDesktop; X11 (indicator visible in captures)                                                                                                                                                                                                  | Linux                                  | label-only |
| M10 | Playwright browser download inside the packaged app; `chrome`/`msedge` channels                                                                                                                                                                                                                                                                                                                                             | all                                    | blocking   |
| M11 | Terminals with ConPTY; Windows sandbox absence labelled; `.cmd` spawning, junctions and `Get-NetTCPConnection` port detection                                                                                                                                                                                                                                                                                               | Windows                                | blocking   |
| M12 | (automated: Seatbelt sandbox blocks writes outside scope runs as a `[macos-ci]` criterion of L09; kept as a number for history)                                                                                                                                                                                                                                                                                             | —                                      | —          |
| M13 | Remote access over Tailscale with a real cert (`tailscale serve` and `tailscale cert`); PWA install and Web Push on iOS and Android; self-signed fingerprint flow; iOS storage eviction of an uninstalled PWA                                                                                                                                                                                                               | iOS, Android                           | label-only |
| M14 | Relay self-hosted on a VPS; phone on cellular                                                                                                                                                                                                                                                                                                                                                                               | iOS or Android                         | label-only |
| M15 | SSH hosts: macOS host (process groups, `lsof`); macOS client with ssh-agent; Windows client with the OpenSSH agent and Pageant; jump host; host reboot behaviour; remote Core install on Linux arm64 (M10 phase 2); Windows 11 and Windows Server hosts with OpenSSH Server (agentless and remote-core, scheduled-task boot service, Windows arm64); Alpine host with the musl bundle; system OpenSSH transport (L24b §5.2) | all                                    | label-only |
| M16 | Agent CLIs with real logins (`claude`, `codex`, Copilot, one ACP agent), one block per pinned CLI version: permission mediation detected, prompts answered, `auth status`                                                                                                                                                                                                                                                   | macOS, Linux                           | label-only |
| M17 | Real provider smoke for every catalogue brand with a key                                                                                                                                                                                                                                                                                                                                                                    | any                                    | blocking   |
| M18 | Perf release run attached (L27 §5.4) with fix or reason for each timing miss                                                                                                                                                                                                                                                                                                                                                | macOS, Windows                         | blocking   |
| M19 | Screen reader pass (VoiceOver, NVDA) on onboarding, chat, approvals                                                                                                                                                                                                                                                                                                                                                         | macOS, Windows                         | blocking   |
| M20 | Export diagnostics: the zip contains logs and, only when chosen, crash dumps; paths replaced by `~`; nothing is sent over the network (L29 §5.9)                                                                                                                                                                                                                                                                            | any                                    | blocking   |
| M21 | Process sandbox on stock Ubuntu 24.04 (user namespaces restricted): the `sandbox_unavailable` message and the documented fix                                                                                                                                                                                                                                                                                                | Linux                                  | blocking   |
| M22 | Opt-in crash upload to a self-hosted GlitchTip and to Sentry: off by default, one envelope per forced crash, content matches L29 §5.9.2's list, nothing sent when off                                                                                                                                                                                                                                                       | all                                    | label-only |
| M23 | "Run on its own" with real boot services: reboot a Linux host (lingering on and off), a macOS host (launch agent at login) and a Windows host (scheduled task at logon and S4U) with the desktop off; installed automations fire and sync back                                                                                                                                                                              | Linux, macOS, Windows                  | label-only |
| M24 | Computer use on hosts: macOS host Screen Recording and Accessibility granted to `Koda Desk` alone; Windows host interactive session; host indicator visible; desktop kill switch stops it; headless host browser take-over live view                                                                                                                                                                                        | macOS, Windows, Linux                  | label-only |
| M25 | Native connectors with real vendor accounts (Google, Dropbox, Trello, Zoom, Shopify dev store, Vercel, Bitbucket, Discord bot, WhatsApp test number, Postgres over TLS): connect, one read and one write tool, disconnect revokes; recorded with the m5-verify evidence                                                                                                                                                     | all                                    | label-only |

For M25, record the account type and region, approved operation, observed outcome
and cleanup separately for each connector. Distinguish a vendor revocation from
local deletion or instructions to rotate a credential. A public probe, offline
replay or synthetic delivery cannot establish any of these account results.
Record unavailable checks with the reason and responsible milestone (R1610).

## 10. Acceptance criteria

Criteria without a tag run on `linux-ci`.

1. `pnpm spec:coverage` fails when an acceptance criterion of a closed milestone has no test, when
   a criterion has an unknown tag, when a document uses an event name missing from L18 §2.6, when
   an error code is defined twice, when a setting key is not in the L26 registry, and when a range
   names no key, column or "fixed" (one fixture document per case).
2. The contract suite runs against both the mock Core and the real Core in CI and fails on a shape
   difference injected into the mock.
3. A behaviour case fails when the mock is altered to skip one state of a listed command's state
   machine while keeping every shape.
4. The `@core-flow` Playwright tests pass against a headless real Core with `W-small`, and fail when
   the real Core is altered to stop emitting the change-feed record of one of those flows.
5. The fake model in strict mode fails a test when an unscripted request arrives.
6. Fake-model streams are deterministic: two runs of S1 produce byte-identical `session_events`.
7. S2 never executes the interrupted `execute` tool twice (fixture counts invocations).
8. I1 holds for every scenario in the job that runs it (§5.5 "Runs in"); S16 `[windows-ci]`.
9. The canary scan finds no canary after every scenario in the job that runs it (I2; S16
   `[windows-ci]`), and does find one planted in a fake-model
   request body, in a child-dump argv, in a temp repo's `.git/config` and in the SSH fixture's
   process list (positive controls).
10. Migrating every `test/fixtures/db/v<N>.sqlite` to head yields the fresh schema and passes S1; a
    database with a schema version newer than the binary is refused.
11. Git fixtures in SHA-256 format pass every L20 test that SHA-1 fixtures pass.
12. The production bundle contains no `test.` procedure names and no `FakeLanguageModel` symbol,
    and neither the Core's scripted player nor the fixture tools (R125).
13. CI runs for pushes to `main`, for every pull request and for `workflow_dispatch`, and for no other
    branch (asserted by a test that parses `.github/workflows/ci.yml`).
14. I8: after every headless scenario, in the job that runs it, no child process survives; S16
    `[windows-ci]`.
15. Every parser listed in §5.10 has a property test file; a test fails if a listed parser has none.
16. The PWA mobile layer pairs the real PWA bundle with a headless Core and answers an approval.
17. The `safeStorage` fake returning `basic_text` makes vault initialisation fail closed.
18. S2a: the `write_file` call interrupted by the kill is `failed` with `run.interrupted`, raises no
    approval, and the run is re-queued exactly once with `runs.autoResume = safe`.
19. The egress guard fails a test that opens a connection to a non-loopback address and records
    it; the fake provider HTTP server answers each scripted status (200, 401, 429 with
    `retry-after`, no answer) for every catalogue brand's model-list shape.
20. With both forwards refused on the SSH fixture (S18), `runtimes.list` for that host offers the
    fake `claude` `plan` and acknowledged `full-access` and the fake `codex` `ask` and `auto-edit`;
    with only stream-local refused, the permission hook reaches the bridge over TCP (`ssh`
    container job).
21. Two Playwright workers of the `@core-flow` suite run in parallel, each attached to its own
    headless Core by dev attach, and neither is refused.
22. `spec:coverage` accepts `[network]` and the job names of §5.5 as environments and rejects any
    other tag; it lists every `m<N>-verify` / "verify at M<N>" marker, and fails on a fixture
    document where a marker of a closed milestone has no `verify-log.md` entry.
23. The git config completeness fixture (§5.3) fails L08 criterion 41 when a fixture snapshot adds
    a command-running key that is absent from L08 §5.12's table (positive control).
    Compare every row of the independent reference to the production classification and add
    a synthetic row to a copy to prove the missing-key check runs.

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L30 §11 (contract suite on `mock-core/implemented.ts`, the validating wrapper, bundle
checks and the ratchet baseline, now `{ "callSites": 95 }`, §5.4). This document's request to L29 (CI
jobs `helpers`, `ssh-windows`, `ssh-musl`, L29 §5.7) is satisfied there. Round 6: L08 §11's
request (the `Workspace` contract suite on every implementation and both Windows tiers) is §5.3 (d)
and §5.4.

Round 8 requests, satisfied by their owners: L30 §5.12 `e2e/fixtures.ts` takes the option
`transport: 'mock' | 'attach'` (§5.1); L04 §10 and L26 §10 point their provider tests at the "Fake
provider HTTP" fixture and the "network spy" of L26 #19 is the "Egress guard" (§5.3); L08 criteria
41–42 use the git config completeness fixture and the LFS repository of the temp-git builder; L27
B20 runs in the PWA mobile layer. Round 8 closing pass: the `[network]` tag (L16 §10), the
verification markers (§1), the Bitbucket forge recordings (L20) and the packet spy (L03 #15, L23
#30) are defined here.

### Contracts (coordinator, at the owning milestone)

- (Round 6, edge4#21, R75, R78) S17a/S17b and S19a/S19b in §5.5; the `Workspace` contract suite on
  both Windows tiers in the `ssh-windows` leg (§5.3), requested by L08 §11.
- (round 8) env var `KODA_TEST_PROVIDER_BASE` read only by test builds; scenario S2a.
- `package.json`: dev dependency `fast-check` and a D-Bus test service for the fake portal. The
  containers of `ssh` and of the Postgres tests use a wrapper over the `docker` command instead of
  `testcontainers` (R4470); scripts `spec:coverage`, `test:contract`,
  `e2e:core-flows` (`e2e:electron` exists).

### Every L-document owner (standing rule)

- Tag each §10 criterion that cannot pass on the `linux-ci` runner with fakes with its environment
  tag (§1, core#42, edge#39); an untagged criterion is held to `linux-ci`.
