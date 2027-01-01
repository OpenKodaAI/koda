# M9 and M10 contract evidence

At `8e709863`, 570 tests passed and 5 were skipped. Contract 0.10 (M9) and 0.11 (M10) are
the two milestones of this record. Reproduce the run with one worker.

```sh
VITEST_MAX_WORKERS=1 pnpm test:contract:real --reporter=default --reporter=./test/contract/matrix-reporter.ts
```

The [reporter](../../test/contract/matrix-reporter.ts) counts each path once and fails the run when a
path has no answer on a side that serves it. Six procedures are called only by a phone, and the mock is
the window of the computer, so it does not serve them: `remote.verify`, `remote.pairing.claim`,
`remote.pairing.registerWebauthn`, `remote.devices.registerWebauthn` and `remote.push.subscribe` with
`unsubscribe`. An answer is a validated result or a refusal of the domain. A missing
route, an unavailable Core and an internal error do not count. The
[M6 record](m6-contract-evidence.md) explains the rules. The
[capability test](../../test/contract/m3-coverage.contract.ts) compares the list that each Core
announces with all 627 declarations and their versions.

| Scope                 | Paths | Output on both | Output on Core only | Output on mock only | Refusal only on both |
| --------------------- | ----: | -------------: | ------------------: | ------------------: | -------------------: |
| Production            |   624 |            469 |                   3 |                  72 |                   80 |
| M9 within production  |    17 |             10 |                   0 |                   1 |                    6 |
| M10 within production |    54 |             35 |                   3 |                   0 |                   16 |
| Test hooks            |     3 |              3 |                   0 |                   0 |                    0 |
| All registered        |   627 |            472 |                   3 |                  72 |                   80 |

The production count of 624 excludes the three [test procedures](../adr/0024-release-procedures.md).

## What the headless Core refuses

The real leg is a headless Core without a desktop, a screen or a Koda on a host. An SSH server and a phone
of the tests do answer it. The composed tests in `src/core/api/compose/m9-*.test.ts` and `m10-*.test.ts` drive the same procedures with a
browser, a driver, phones, a relay, SSH servers of the tests and a second Core with its own database.
They are separate evidence and add nothing to the Core column. The calls between two Cores have their
own contract in `src/contracts/link`, which `m10-host-core.contract.ts` and the composed tests run.

| Procedure                         | Refusal of the Core                    |
| --------------------------------- | -------------------------------------- |
| `computer.browser.install`        | `computer.install_failed`              |
| `computer.live`                   | `computer.not_found`                   |
| `computer.resume`                 | `computer.not_found`                   |
| `computer.sessions.frames`        | `computer.not_found`                   |
| `computer.takeover.done`          | `computer.not_found`                   |
| `computer.takeover.input`         | `computer.not_found`                   |
| `computer.takeover.view`          | `computer.not_found`                   |
| `automations.hostCopies`          | `automation.host_not_autonomous`       |
| `code.cloneOnHost`                | `code.path_denied`, `host.not_found`   |
| `hosts.abandon`                   | `host.abandon_unneeded`                |
| `hosts.confirmProxyCommand`       | `host.proxy_command_unconfirmed`       |
| `hosts.installCore`               | `host.mode_unavailable`                |
| `hosts.installRuntime`            | `host.not_found`, `host.untrusted_key` |
| `hosts.job`                       | `rpc.not_found`                        |
| `hosts.reattachMirror`            | `conversation.not_found`               |
| `hosts.resolveDeferred`           | `host.deferred_not_found`              |
| `hosts.setAutonomy`               | `host.autonomy_requires_core`          |
| `hosts.takeOverAutomation`        | `automation.not_installed`             |
| `hosts.updateCore`                | `host.mode_unavailable`                |
| `remote.devices.registerWebauthn` | `remote.webauthn_invalid`              |
| `remote.push.subscribe`           | `remote.push_invalid`                  |
| `remote.verify`                   | `remote.verification_failed`           |
| `secrets.setAllowOnHosts`         | `secret.kind_not_host_allowed`         |

## Files

1. [m1-shapes.contract.ts](../../test/contract/m1-shapes.contract.ts)
2. [m10-hosts.contract.ts](../../test/contract/m10-hosts.contract.ts)
3. [m10-remote.contract.ts](../../test/contract/m10-remote.contract.ts)
4. [m9-computer.contract.ts](../../test/contract/m9-computer.contract.ts)

## M9

A number counts validated results of passing cases, and a frame of a stream is counted in
parentheses. A procedure can return data in one case and a typed error in another. The files are
numbered in the list above, first those of the Core and then those of the mock.

| Procedure                      | Core | Core errors                                             | Files                                            | Mock | Mock errors                                             | Files                                            |
| ------------------------------ | ---: | ------------------------------------------------------- | ------------------------------------------------ | ---: | ------------------------------------------------------- | ------------------------------------------------ |
| `browser.profiles.clearData`   |    1 | `browser.profile_not_found`                             | [4](../../test/contract/m9-computer.contract.ts) |    1 | `browser.profile_not_found`                             | [4](../../test/contract/m9-computer.contract.ts) |
| `browser.profiles.create`      |    3 | `browser.profile_name_taken`                            | [4](../../test/contract/m9-computer.contract.ts) |    3 | `browser.profile_name_taken`                            | [4](../../test/contract/m9-computer.contract.ts) |
| `browser.profiles.delete`      |    3 | `browser.profile_builtin`, `browser.profile_not_found`  | [4](../../test/contract/m9-computer.contract.ts) |    3 | `browser.profile_builtin`, `browser.profile_not_found`  | [4](../../test/contract/m9-computer.contract.ts) |
| `browser.profiles.list`        |    2 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |    2 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |
| `browser.profiles.rename`      |    1 | `browser.profile_builtin`, `browser.profile_name_taken` | [4](../../test/contract/m9-computer.contract.ts) |    1 | `browser.profile_builtin`, `browser.profile_name_taken` | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.browser.install`     |    0 | `computer.install_failed`                               | [4](../../test/contract/m9-computer.contract.ts) |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.live`                |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.permissions.check`   |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.permissions.request` |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.resume`              |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.sessions.frames`     |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.sessions.list`       |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |    1 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.status`              |    4 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |    4 | –                                                       | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.stop`                |    1 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    1 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.takeover.done`       |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.takeover.input`      |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |
| `computer.takeover.view`       |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |    0 | `computer.not_found`                                    | [4](../../test/contract/m9-computer.contract.ts) |

## M10

| Procedure                                  |         Core | Core errors                                          | Files                                           |         Mock | Mock errors                                          | Files                                           |
| ------------------------------------------ | -----------: | ---------------------------------------------------- | ----------------------------------------------- | -----------: | ---------------------------------------------------- | ----------------------------------------------- |
| `automations.hostCopies`                   |            0 | `automation.host_not_autonomous`                     | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `automation.host_not_autonomous`                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `code.cloneOnHost`                         |            0 | `code.path_denied`, `host.not_found`                 | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `code.path_denied`, `host.not_found`                 | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.abandon`                            |            0 | `host.abandon_unneeded`                              | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.abandon_unneeded`                              | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.archive`                            |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.autonomyStatus`                     |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.browse`                             |            2 | `host.path_denied`                                   | [2](../../test/contract/m10-hosts.contract.ts)  |            2 | `host.path_denied`                                   | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.confirmProxyCommand`                |            0 | `host.proxy_command_unconfirmed`                     | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.proxy_command_unconfirmed`                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.connect`                            |            1 | `host.not_found`, `host.untrusted_key`               | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | `host.not_found`, `host.untrusted_key`               | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.create`                             |            7 | `host.invalid`, `host.name_taken`                    | [2](../../test/contract/m10-hosts.contract.ts)  |            7 | `host.invalid`, `host.name_taken`                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.disconnect`                         |            2 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            2 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.forget`                             |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.forwards.close`                     |            1 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.forwards.list`                      |            3 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |            3 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.forwards.open`                      |            2 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            2 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.get`                                |           22 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |           87 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.installCore`                        |            0 | `host.mode_unavailable`                              | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.mode_unavailable`                              | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.installRuntime`                     |            0 | `host.not_found`, `host.untrusted_key`               | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.not_found`, `host.untrusted_key`               | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.job`                                |            0 | `rpc.not_found`                                      | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `rpc.not_found`                                      | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.list`                               |            4 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |            4 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.metrics`                            |  1 (1 frame) | `host.offline`                                       | [2](../../test/contract/m10-hosts.contract.ts)  |  1 (1 frame) | `host.offline`                                       | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.owed`                               |            2 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |            2 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.probe`                              |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.reattachMirror`                     |            0 | `conversation.not_found`                             | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `conversation.not_found`                             | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.resolveDeferred`                    |            0 | `host.deferred_not_found`                            | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.deferred_not_found`                            | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.setAutonomy`                        |            0 | `host.autonomy_requires_core`                        | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.autonomy_requires_core`                        | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.sshConfigAliases`                   |            1 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.takeOverAutomation`                 |            0 | `automation.not_installed`                           | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `automation.not_installed`                           | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.test`                               |            2 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |            2 | –                                                    | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.trustKey`                           |            5 | `host.key_mismatch_unconfirmed`                      | [2](../../test/contract/m10-hosts.contract.ts)  |            5 | `host.key_mismatch_unconfirmed`                      | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.update`                             |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |            1 | `host.not_found`                                     | [2](../../test/contract/m10-hosts.contract.ts)  |
| `hosts.updateCore`                         |            0 | `host.mode_unavailable`                              | [2](../../test/contract/m10-hosts.contract.ts)  |            0 | `host.mode_unavailable`                              | [2](../../test/contract/m10-hosts.contract.ts)  |
| `remote.configure`                         |            2 | `remote.tls_required`                                | [3](../../test/contract/m10-remote.contract.ts) |            2 | `remote.tls_required`                                | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.devices.allowWebauthnRegistration` |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.devices.clearWebauthn`             |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.devices.list`                      |            2 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            2 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.devices.registerWebauthn`          |            0 | `remote.webauthn_invalid`                            | [3](../../test/contract/m10-remote.contract.ts) |            0 | –                                                    | –                                               |
| `remote.devices.renew`                     |            1 | `remote.device_not_found`, `remote.device_revoked`   | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.device_not_found`, `remote.device_revoked`   | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.devices.revoke`                    |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.devices.update`                    |            1 | `remote.device_not_found`, `remote.webauthn_missing` | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.device_not_found`, `remote.webauthn_missing` | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.disable`                           |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.enable`                            |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.endInputGrant`                     |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.pairing.approve`                   |            1 | `remote.pairing_invalid`                             | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.pairing_invalid`                             | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.pairing.claim`                     |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            0 | –                                                    | –                                               |
| `remote.pairing.registerWebauthn`          |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            0 | –                                                    | –                                               |
| `remote.pairing.reject`                    |            1 | `remote.pairing_invalid`                             | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.pairing_invalid`                             | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.pairing.result`                    | 2 (2 frames) | –                                                    | [3](../../test/contract/m10-remote.contract.ts) | 2 (2 frames) | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.pairing.start`                     |            2 | `remote.disabled`                                    | [3](../../test/contract/m10-remote.contract.ts) |            2 | `remote.disabled`                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.push.subscribe`                    |            0 | `remote.push_invalid`                                | [3](../../test/contract/m10-remote.contract.ts) |            0 | –                                                    | –                                               |
| `remote.push.test`                         |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |            1 | `remote.device_not_found`                            | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.push.unsubscribe`                  |            1 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            0 | –                                                    | –                                               |
| `remote.status`                            |            2 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |            2 | –                                                    | [3](../../test/contract/m10-remote.contract.ts) |
| `remote.verify`                            |            0 | `remote.verification_failed`                         | [3](../../test/contract/m10-remote.contract.ts) |            0 | –                                                    | –                                               |
| `secrets.setAllowOnHosts`                  |            0 | `secret.kind_not_host_allowed`                       | [1](../../test/contract/m1-shapes.contract.ts)  |            0 | `secret.kind_not_host_allowed`                       | [1](../../test/contract/m1-shapes.contract.ts)  |
