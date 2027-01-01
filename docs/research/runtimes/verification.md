# External runtime verification

Reviewed 2026-12-17 for [runtime guarantees](../../spec/logic/L05-agent-runtimes.md), [skill discovery](../../spec/logic/L12-skills.md) and [subscription access](../../adr/0003-vendor-terms.md).

| Runtime                             | Direct observation on Debian ARM64                                                                                                                                                             | Still unverified                                                                   |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Codex CLI 0.178.0                   | Five policy and sandbox combinations completed a turn with simulated responses. A second process resumed all five threads. A separate command was declined before the requested file appeared. | Authenticated service behavior, other actions, long approval waits and confinement |
| Claude Code 2.1.351                 | Version, help and option parsing                                                                                                                                                               | Prompt loading, actual turns, hooks, approvals and account isolation               |
| Copilot CLI 1.0.128 with SDK 2.0.15 | The SDK started the supplied CLI over stdio, received a ping response, reported the version and returned signed out. Shutdown reported zero errors.                                            | Sign-in methods, signed-in status, sessions and permissions                        |
| ACP and Grok                        | In-process SDK simulation and public documentation                                                                                                                                             | Grok binary, real ACP agent and per-version capabilities                           |

These results apply to the individual operations below. They establish neither a compatible version range nor an end-to-end enforcement level. No vendor account or live inference service participated.

## Reproducing the local checks

Prepare the pinned Linux ARM64 distributions before isolating the test process. For downloads, check package identity and version and compare the archive with the registry's SHA-512 integrity metadata. Run as an unprivileged user in a fresh bubblewrap namespace with no external network, an empty temporary home, separate writable work and configuration directories, read-only executables and a cleared environment. Pass only the required environment entries. Keep the same temporary configuration directory across the two processes in the resume test. Use loopback inside the namespace for the simulated service.

The namespace protects the test environment. It does not measure the sandbox a product installation can provide. Repeat on each target OS and architecture before attributing platform-specific guarantees to that target.

## Codex app-server

### Policy negotiation and persistence

The [0.178.0 release](https://github.com/openai/codex/releases/tag/rust-v0.178.0) exposes [an app-server approval type that includes `untrusted`](https://raw.githubusercontent.com/openai/codex/rust-v0.178.0/codex-rs/app-server-protocol/schema/typescript/v2/AskForApproval.ts). The [configuration reference](https://developers.openai.com/codex/config-reference/) retires explicit `approval_policy = "untrusted"` in TOML. The [migration guidance](https://learn.chatgpt.com/docs/agent-approvals-security) explains why `on-request` can allow commands without prompting. Keep the configuration and RPC checks separate.

1. Point a temporary Codex configuration at a loopback provider using the Responses wire format. Disable request and stream retries. Serve a deterministic text response as server-sent events on `/v1/responses`. Keep a count of requests.
2. Launch `codex app-server` over stdio and follow the [initialization sequence](https://developers.openai.com/codex/app-server/). For each row, call `thread/start` with `ephemeral` false, the test working directory and the two fields shown. Check the returned policy, sandbox type, provider and thread ID.
3. Submit one text input through `turn/start`. Wait for `turn/completed` on the same thread. Require completed status and one new fixture request per turn.
4. Stop the process, start another with the same configuration and initialize it. Pass each saved ID and the same policy, sandbox and working directory to `thread/resume`. Check the returned ID and settings. The request count remained five. Resume was checked before sending any further turn.

| `approvalPolicy` | `sandbox`         | Turn      | Resume with original ID and requested settings |
| ---------------- | ----------------- | --------- | ---------------------------------------------- |
| `on-request`     | `read-only`       | Completed | Matched                                        |
| `untrusted`      | `read-only`       | Completed | Matched                                        |
| `untrusted`      | `workspace-write` | Completed | Matched                                        |
| `on-request`     | `workspace-write` | Completed | Matched                                        |
| `never`          | `workspace-write` | Completed | Matched                                        |

**Negative controls.** Two initial creation-only runs returned the requested settings for four combinations, omitting `on-request` with `workspace-write`. Two subsequent runs tried immediate resume before any turn, once with ephemeral threads and once with persistent threads. All five attempts in each run returned error `-32600` for a missing rollout. Treat a new thread ID alone as insufficient evidence of resumability. The successful run also used a new process and explicit fixture configuration, so it does not isolate which change enabled resume.

**Shutdown.** The initial run exceeded both the two-second wait after stdin closed and the two-second wait after the termination signal. Three repeats with a five-second wait before termination and a further five-second grace period exited with status zero about 5.01–5.02 seconds after stdin closed. That timing does not establish an unassisted exit or an approval deadline. The turn and resume processes also exited with status zero.

### One command refusal

Use a fresh ephemeral thread with `untrusted` and `workspace-write`. Have the first simulated response request a command to create a sample file in the empty working directory. Confirm the file is absent when `item/commandExecution/requestApproval` arrives and match the thread ID. Answer the request with `decline`. Return a normal text response on the second provider request.

The server sent one approval request. The command item completed as declined, the file remained absent and the overall turn completed after two simulated responses. Track command outcomes separately from turn status. This verifies the single refusal through the real CLI protocol. Other commands, file-change requests, the Koda approval UI, timeout behavior and tool-free one-shot calls need independent checks.

### Account and model information

The [app-server reference](https://developers.openai.com/codex/app-server/) describes managed ChatGPT login, `account/read`, `model/list`, reasoning efforts, steering, interruption and usage notifications. Keep the vendor responsible for authentication and use per-request decisions. The [external token integration](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) requires the host to handle renewal and falls outside this design. The simulated turns establish no entitlement, price, quota or live usage figure. [Skill discovery](https://developers.openai.com/codex/skills/) can include parent directories up to the repository root. Check the effective inventory when validating isolation. [Installation instructions](https://github.com/openai/codex).

## Claude Code

With [2.1.351](https://github.com/anthropics/claude-code/releases/tag/v2.1.351), run `claude --version`, `claude --help` and `claude auth status --help` with closed stdin. All three exited successfully. Help listed stream input and output, partial messages, effort, permission mode, the permission prompt tool, settings, strict MCP configuration and resume. The auth command's help listed JSON output. No login state was queried.

Two [documented flags](https://code.claude.com/docs/en/cli-reference) were absent from top-level help. Repeat `claude -p` with one option at a time and no value or prompt. An unknown control flag received an unknown-option diagnostic. Both `--append-system-prompt-file` and `--max-turns` produced a missing-argument diagnostic, as did `--permission-prompt-tool`, `--settings` and `--mcp-config`. With `--no-session-persistence` the parser instead requested input. Each probe exited with status one. These distinctions show recognition only. Use the file option for a path and `--append-system-prompt` for literal text.

The [hook reference](https://code.claude.com/docs/en/hooks) documents failure blocking through `onFailure` set to `block` from 2.1.295 and a configurable 600-second default for HTTP, command and MCP tool hooks. Verify that a disconnected bridge blocks an action and that a pending decision stays open through the intended approval window. The hook default gives no upper bound for the complete permission exchange.

[Anthropic's product conditions](https://code.claude.com/docs/en/legal-and-compliance) address commercial terms, preservation of built-in authentication methods, individual billing and restrictions on handling subscription credentials. Use the unmodified official client and keep authentication there. Recheck applicability before enabling an integration. [Configuration directories](https://code.claude.com/docs/en/env-vars), [project skills under `.claude/skills`](https://code.claude.com/docs/en/skills) and [installation](https://code.claude.com/docs/en/setup) are documented separately.

## GitHub Copilot

The [Node SDK 2.0.15](https://github.com/microsoft/copilot-sdk/releases/tag/v2.0.15) identifies [CLI 1.0.128](https://github.com/microsoft/copilot-sdk/blob/v2.0.15/nodejs/src/cliVersion.ts). Run `copilot --version`, `copilot --help` and `copilot login --help`. All returned success. Top-level help omitted the strings `--headless`, `--server`, `--stdio`, `--port` and `--config-dir`. The SDK could still communicate over stdio.

For the [tagged SDK interface](https://github.com/microsoft/copilot-sdk/blob/v2.0.15/nodejs/README.md), omit all eight optional platform runtime packages. Create a client in `coding-agent` mode with `RuntimeConnection.forSpawnedStdio`. Supply the explicit executable path, a replacement environment containing only home, search path and locale, a working directory and a separate base directory. Call `start`, `ping`, `getStatus` and `getAuthStatus`, then `stop` in cleanup. The ping succeeded, the reported version matched and `isAuthenticated` was false. This establishes signed-out startup without the optional runtime packages. Inspect the final application bundle separately.

[GitHub's authentication guide](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate) and [CLI login reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) describe vendor-owned sign-in. No login option was exercised. Verify actual session creation and resume with `permissions.onRequest`, explicit `mcp.servers`, approved skill roots and configuration discovery disabled. [Project skills](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills) include `.agents/skills`. [Installation instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli).

## ACP, Grok and Google

The [TypeScript SDK release](https://github.com/agentclientprotocol/typescript-sdk/releases/tag/v2.15.0) and the [negotiated protocol version](https://agentclientprotocol.com/protocol/initialization) are independent. Check [session setup](https://agentclientprotocol.com/protocol/session-setup) and [model, mode and reasoning options](https://agentclientprotocol.com/protocol/session-config-options) per implementation. [Permission requests](https://agentclientprotocol.com/protocol/tool-calls) are optional. Choose the offered one-time option by kind and return its actual option ID. Return the cancelled outcome when a turn is cancelled. ACP alone gives no universal approval coverage or skill directory.

Using SDK 2.15.0, connect two local peers over newline-delimited JSON.
Offer no client file or terminal capability. The fixture negotiated v1, created
and loaded a session, selected the offered `reject_once` identifier, delivered
one rejection message, ended the turn, returned -32601 for an unknown method
and closed. This tests the SDK with a simulated counterpart. No installed agent
or user configuration participated.

[Grok's terminal overview](https://docs.grok.com/build/overview) documents use over ACP. The [CLI reference](https://docs.grok.com/build/cli/reference) lists `grok version`, `grok agent stdio` and `grok login`. The [skill comparison](https://docs.grok.com/build/agents-window/skills) distinguishes the terminal project's `.grok/skills` from the graphical project's `.agents/skills`. Verify actual ACP discovery before choosing a materialization path. No specific Grok binary, subscription entitlement or general third-party license was verified.

[Google's Gemini CLI FAQ](https://geminicli.com/docs/resources/faq/) prohibits third-party reuse of Gemini CLI OAuth. Koda's API-key-only policy excludes personal Google sign-in through ACP. Confirm that a pre-existing personal login cannot be silently selected.

## Remaining release checks

For each supported version, login configuration and platform, verify account separation, model discovery, actual denial and cancellation, the effective MCP inventory, credential isolation, skill cleanup, usage reports, resume and sandbox behavior. Test the bridge admission deadline separately from the [approval expiry window](../../spec/logic/L09-guardrails.md), including 24-hour attended and 30-minute unattended tool requests. Record any shorter runtime deadline and treat a lost request as interrupted. Verify remote supervision and forwarding separately. A local result cannot certify a remote execution target.
