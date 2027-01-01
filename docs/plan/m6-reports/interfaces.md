# M6 interfaces and storage

The initial inventory compares `60df5345921a` with `c86d1053987c`.
After review, the list and detail outputs for a pipeline also include an
optional `attemptKey` (R4005). This leaves the procedure count unchanged.
The [wire contract](../m6-work-breakdown.md#21-contract-inventory)
adds 88 procedures. Keep the [capability checks](../m6-contract-evidence.md)
separate from the internal interfaces below.

## Core interfaces

The table covers the 29 changed files named `ports.ts` under Core.
[Composition](../../../src/core/api/compose.ts) joins the modules. A new port
does not by itself publish a procedure.

| Area                           | Modules                                                                                                                                                                                                                                                                                       | Change                                                                                                                                                                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects                       | [code](../../../src/core/code/ports.ts), [code/projects](../../../src/core/code/projects/ports.ts), [search](../../../src/core/search/ports.ts)                                                                                                                                               | Connect projects, Git operations and checkout identity with repository and pull search results. The public types also include [working copy and command plans](../../../src/core/code/project-ports.ts).                                 |
| Desktop and host               | [workspace](../../../src/core/workspace/ports.ts), [terminals](../../../src/core/terminals/ports.ts), [processes](../../../src/core/processes/ports.ts)                                                                                                                                       | Route a terminal to an explicitly requested PTY. Carry size, screen snapshots, owned listeners and sign-in callbacks. Scope child environment keys to the launch.                                                                        |
| Runtime selection              | [runtimes](../../../src/core/runtimes/ports.ts), [runtimes/install](../../../src/core/runtimes/install/ports.ts), [providers](../../../src/core/providers/ports.ts), [model-policy](../../../src/core/model-policy/ports.ts)                                                                  | Carry the selected installation, model and login through discovery, subscription setup, role selection and launch. Keep the [external turn and one-shot interfaces](../../../src/core/runtimes/external-ports.ts) in the runtime module. |
| Execution                      | [runtimes/adapters](../../../src/core/runtimes/adapters/ports.ts), [runtimes/policy](../../../src/core/runtimes/policy/ports.ts), [engine/cli](../../../src/core/engine/cli/ports.ts), [engine](../../../src/core/engine/ports.ts), [engine/runner](../../../src/core/engine/runner/ports.ts) | Keep the selected route, run, session and worktree together across the adapter, policy decision, turn and subsequent recovery.                                                                                                           |
| Context and outputs            | [context](../../../src/core/context/ports.ts), [skills](../../../src/core/skills/ports.ts), [memory](../../../src/core/memory/ports.ts), [artifacts](../../../src/core/artifacts/ports.ts)                                                                                                    | Track session-specific skill materialization, role calls and the changed paths that qualify as outputs of a CLI turn.                                                                                                                    |
| Policy and persistence         | [guardrails](../../../src/core/guardrails/ports.ts), [tools](../../../src/core/tools/ports.ts), [db](../../../src/core/db/ports.ts), [secrets](../../../src/core/secrets/ports.ts)                                                                                                            | Carry runtime enforcement, classify dynamic tool calls, update settings within a write transaction and deliver an answer to one waiting invocation.                                                                                      |
| Forge and integration accounts | [forge](../../../src/core/forge/ports.ts), [integrations](../../../src/core/integrations/ports.ts), [integrations/accounts](../../../src/core/integrations/accounts/ports.ts), [integrations/native](../../../src/core/integrations/native/ports.ts)                                          | Bind repository operations to an account and revision. Select available catalogue entries and route a native tool call to its scoped implementation.                                                                                     |
| PostgreSQL                     | [integrations/postgres](../../../src/core/integrations/postgres/ports.ts), [provider-net/postgres](../../../src/core/provider-net/postgres/ports.ts)                                                                                                                                          | Keep connection and query approval separate from the driver and local transport.                                                                                                                                                         |

## Upgrade from M5

All 46 earlier migrations are byte-identical to M5. The 14 new entries
create 19 tables. A dash means a migration added no table. The
[upgrade test](../../../src/core/db/migrations/m6-schema.test.ts)
compares the two inventories, reads SQLite's strict flag for every new table
and repeats the upgrade. See [storage rules](../../spec/logic/L02-storage.md)
and [the schema decision](../../adr/0135-code-runtime-storage.md).

| Migration in registration order                                                                                 | New tables                                                                                              |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [20261224000000_runtimes_init](../../../src/core/db/migrations/20261224000000_runtimes_init.ts)                 | `runtime_installs`, `acp_agents`, `runtime_disclosures`, `runtime_full_access_acks`, `runtime_sessions` |
| [20261224000100_code_projects](../../../src/core/db/migrations/20261224000100_code_projects.ts)                 | `git_profiles`, `repos`, `worktrees`                                                                    |
| [20261224000200_engine_worktree](../../../src/core/db/migrations/20261224000200_engine_worktree.ts)             | –                                                                                                       |
| [20261224000300_forge_init](../../../src/core/db/migrations/20261224000300_forge_init.ts)                       | `review_notes`, `pipeline_explanations`, `koda_pulls`, `forge_objects`, `forge_sync`                    |
| [20261224000400_terminals_init](../../../src/core/db/migrations/20261224000400_terminals_init.ts)               | `terminals`                                                                                             |
| [20261224000500_integrations_postgres](../../../src/core/db/migrations/20261224000500_integrations_postgres.ts) | `integration_postgres`                                                                                  |
| [20261224000600_code_retention](../../../src/core/db/migrations/20261224000600_code_retention.ts)               | –                                                                                                       |
| [20261224000700_runtime_authority](../../../src/core/db/migrations/20261224000700_runtime_authority.ts)         | `runtime_authorizations`                                                                                |
| [20261224000800_code_review](../../../src/core/db/migrations/20261224000800_code_review.ts)                     | –                                                                                                       |
| [20261224000900_code_purpose](../../../src/core/db/migrations/20261224000900_code_purpose.ts)                   | –                                                                                                       |
| [20261224001000_skill_proofs](../../../src/core/db/migrations/20261224001000_skill_proofs.ts)                   | –                                                                                                       |
| [20261224001100_channel_members](../../../src/core/db/migrations/20261224001100_channel_members.ts)             | `conversation_members`                                                                                  |
| [20261224001200_cli_copies](../../../src/core/db/migrations/20261224001200_cli_copies.ts)                       | `cli_attachment_copies`                                                                                 |
| [20261224001300_native_tool_files](../../../src/core/db/migrations/20261224001300_native_tool_files.ts)         | `native_tool_files`                                                                                     |

## Runtime packages

These packages entered the [runtime dependency list](../../../package.json).
The [terminal and adapter decision](../../adr/0136-terminal-and-adapter-dependencies.md)
distinguishes packaged libraries from external CLI installations. Release
packaging and signed builds have separate M11 checks.

| Package                        | Version  | Change                              |
| ------------------------------ | -------- | ----------------------------------- |
| `@agentclientprotocol/sdk`     | `2.15.0` | Added                               |
| `@microsoft/copilot-sdk`       | `2.0.15` | Added                               |
| `@modelcontextprotocol/server` | `2.5.0`  | Moved from development dependencies |
| `@xterm/addon-fit`             | `0.11.0` | Added                               |
| `@xterm/addon-serialize`       | `0.14.0` | Added                               |
| `@xterm/headless`              | `6.0.0`  | Added                               |
| `@xterm/xterm`                 | `6.0.0`  | Added                               |
| `ignore`                       | `7.0.17` | Added                               |
| `node-pty`                     | `1.1.0`  | Added                               |

## Architectural decisions

The 47 entries below include the pipeline explanation change from the first review.

- [0134 · Keep Code and runtime discovery separate from execution](../../adr/0134-code-runtime-contract.md)
- [0135 · Preserve project history and renew execution authority](../../adr/0135-code-runtime-storage.md)
- [0136 · Separate the terminal host and runtime adapters from user CLIs](../../adr/0136-terminal-and-adapter-dependencies.md)
- [0137 · Separate project Git execution from private object import](../../adr/0137-project-git.md)
- [0138 · Separate worktree ownership from index serialization](../../adr/0138-project-writers.md)
- [0139 · Keep terminal ownership with the PTY process](../../adr/0139-terminal-channels.md)
- [0140 · Bind project execution to the reviewed folder](../../adr/0140-signed-project-trust.md)
- [0141 · Hold the checkout through the final checkpoint](../../adr/0141-git-run-checkpoints.md)
- [0142 · Bind CLI authority to a machine and a reviewed installation](../../adr/0142-runtime-installation-authority.md)
- [0143 · Bind external sessions to supervised processes](../../adr/0143-runtime-processes.md)
- [0144 · Derive CLI permissions from the execution target](../../adr/0144-runtime-authority.md)
- [0145 · Derive repository egress from the active checkout review](../../adr/0145-code-session-authority.md)
- [0146 · Bind Code forge operations to the reviewed remote and account](../../adr/0146-forge-transport.md)
- [0147 · Keep PostgreSQL authorization and transport separate](../../adr/0147-postgres.md)
- [0148 · Scope native capabilities to an account and call](../../adr/0148-native-account-dispatch.md)
- [0149 · Bind agent Git decisions to the active checkout](../../adr/0149-agent-git.md)
- [0150 · Read project and forge state from the shared Core cache](../../adr/0150-code-renderer.md)
- [0151 · Keep Code simulations inside each browser Core](../../adr/0151-browser-code-state.md)
- [0152 · Bind runtime controls to the selected Core identity](../../adr/0152-runtime-controls.md)
- [0153 · Bind an agent's forge call to its checkout and account](../../adr/0153-agent-forge.md)
- [0154 · Bind a CLI process to a session and a turn](../../adr/0154-runtime-turn-ownership.md)
- [0155 · Preserve the purpose of an ephemeral code run](../../adr/0155-code-run-purpose.md)
- [0156 · Bind tool access to a runtime process and its current turn](../../adr/0156-runtime-bridge.md)
- [0157 · Own CLI files for a process and observe writes for a turn](../../adr/0157-runtime-file-leases.md)
- [0158 · Keep the ownership proof with the CLI skill record](../../adr/0158-cli-skill-proof-storage.md)
- [0159 · Validate runtime access against channel membership](../../adr/0159-channel-runtime-membership.md)
- [0160 · Keep temporary CLI file receipts local](../../adr/0160-local-runtime-file-receipts.md)
- [0161 · Compose code operations around the signed checkout](../../adr/0161-composed-code-authority.md)
- [0163 · Bind native side effects and answers to a single invocation](../../adr/0163-bind-native-invocations.md)
- [0164 · Share connection field metadata](../../adr/0164-connection-method-fields.md)
- [0165 · Bind a one-shot role to its selected login](../../adr/0165-one-shot-role-authority.md)
- [0166 · Own native file results by tool step](../../adr/0166-native-tool-files.md)
- [0167 · Resolve the local permission helper from the application](../../adr/0167-local-runtime-helper.md)
- [0168 · Share CLI authority with the active session](../../adr/0168-runtime-session-authority.md)
- [0169 · Tie remote input to a live terminal process](../../adr/0169-terminal-input-grants.md)
- [0170 · ADR 0170 — Prevent a CLI fallback from repeating an action](../../adr/0170-cli-quota-handoff.md)
- [0172 · Recover a terminal on the same host](../../adr/0172-host-terminal-recovery.md)
- [0173 · Bind project Git to the execution host](../../adr/0173-host-project-git.md)
- [0174 · Decode project patches as Git produces them](../../adr/0174-project-diff-parsing.md)
- [0175 · Evaluate confinement at the executor](../../adr/0175-command-confinement.md)
- [0177 · Check CLI authority again on the receiving host](../../adr/0177-host-runtime-dispatch.md)
- [0178 · Bound the lifetime of a CLI without a host helper](../../adr/0178-posix-runtime-pipes.md)
- [0179 · Admit agentless runtime calls on the reserved forward](../../adr/0179-agentless-runtime-forward.md)
- [0180 · Bind a browser callback to one host login](../../adr/0180-host-sign-in-callbacks.md)
- [0183 · Keep callback port notices with the running login](../../adr/0183-live-login-port-notices.md)
- [0184 · Keep web issue assignments in their originating simulator](../../adr/0184-web-issue-tasks.md)
- [0185 · Share the pipeline attempt identity with the explanation view](../../adr/0185-pipeline-explanation-identity.md)
