# M6 host and runtime checks

These checks exercise the boundary between the desktop and a CLI or
host. Each row counts the complete focused test selection at that topic
commit on macOS. The selections overlap. The links identify the cases for
that boundary. See the [integration history](integration-history.md) for
checks after merging them into Koda.

| Boundary and tests                                                                                                                                                                                                                          | Revision       | Files | Passed | Skipped | Observation                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----: | -----: | ------: | ----------------------------------------------------------------------------------------------------------------------------------- |
| Host admission [host-bundle](../../../src/core/runtimes/policy/host-bundle.test.ts), [host-bundle-authority](../../../src/core/runtimes/policy/host-bundle-authority.test.ts)                                                               | `27ca99ad8a77` |     3 |     27 |       0 | A grant for the desktop alone did not authorize the same mode on the host. A failed admission left the run and its event unchanged. |
| Process lifetime [posix](../../../src/core/workspace/streaming/posix.test.ts), [pipe](../../../src/core/workspace/streaming/pipe.test.ts)                                                                                                   | `d2392c752799` |     5 |     82 |       1 | EOF, a silent channel, interruption and a blocked pipe used real process groups on a simulated host.                                |
| Forwarded requests [forward-authority](../../../src/core/runtimes/policy/forward-authority.test.ts), [forward](../../../src/core/runtimes/policy/forward.test.ts), [forward](../../../src/core/provider-net/runtime-bridge/forward.test.ts) | `ac515667f6cf` |    19 |    138 |       0 | The hook and MCP calls used the reserved stream. A mismatched host or participant failed before dispatch.                           |
| Sign-in [host-signin](../../../src/core/runtimes/install/host-signin.test.ts), [host-signin-races](../../../src/core/runtimes/install/host-signin-races.test.ts)                                                                            | `6fc1216a1d0d` |    17 |    178 |       1 | The sign-in terminal kept its port only while the login was active. The client probed the result after exit.                        |
| ACP and Grok [m6-acp-client](../../../src/core/api/compose/m6-acp-client.test.ts), [m6-grok-client](../../../src/core/api/compose/m6-grok-client.test.ts)                                                                                   | `74985ee747a8` |    18 |    157 |       0 | The selected peer received two turns through the composed client. Revocation stopped further use.                                   |
| Codex and Copilot [m6-codex-client](../../../src/core/api/compose/m6-codex-client.test.ts), [m6-copilot-client](../../../src/core/api/compose/m6-copilot-client.test.ts), [resume](../../../src/core/engine/cli/resume.test.ts)             | `47760f931c7d` |    29 |    222 |       2 | Queued prompts stayed distinct. A disabled runtime refused the next turn. A failed resume prevented reuse of the old handle.        |

## Linux process lifetime

On Linux ARM64 at `60ae95d0`, the POSIX launcher reported exit 143 instead
of the child's exit 7 when the input closed. The two files had 31 passing
tests and one failure. The [watchdog](../../../src/core/workspace/streaming/posix.ts)
now closes its own copy of the FIFO writer for the rest of its lifetime. At
`d2392c752799`, the same Linux guest passed 35 tests in the two files
with one worker. The [decision](../../adr/0178-posix-runtime-pipes.md)
records the deadline and group lifetime.

## Scope

These tests use isolated databases, local protocol peers and simulated
accounts. The Linux supervisor uses real processes and pipes. No live
subscription, user login, hosted model turn or enrolled remote Core was
required. The production SSH connection and remote session mirror belong
to M10. A new host must supply its own installation and capabilities.
