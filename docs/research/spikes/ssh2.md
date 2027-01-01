# Spike: `ssh2` as the built-in transport (M10, package B1)

Library: `ssh2` 1.17.0, pure JavaScript, no optional native part. Checked with the server inside the
tests (`test/fake-ssh`), with 3,000 generated keys, and with OpenSSH in the container of
`pnpm test:ssh` (`src/core/hosts/ssh/openssh.ssh.ts`). Each line was seen, not read in a manual.

## Login

| Fact                                                                                                                                              | What Koda does with it                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| The first request is `none`. Its refusal carries the methods that the server accepts.                                                             | The order of the login follows that list (R4632).                           |
| A public key is offered without a signature first, and signed when the server knows it.                                                           | A refused key shows as a refusal, not as an error.                          |
| `hostVerifier` runs before any login request, and runs again at each new key exchange.                                                            | A key that changes in the middle of a connection ends it.                   |
| A refusal of the verifier ends the connection with the level `handshake`. A missing agent is the level `agent`, a silent server `client-timeout`. | Each has its own event in the table of §4.1.                                |
| `readyTimeout` also covers the time in which a person answers a question.                                                                         | It is 0. Koda has a timer for each phase and none while a question is open. |
| The password is not in the output of `debug`.                                                                                                     | `debug` stays off all the same.                                             |
| The certificate of a host (`*-cert-v01`) is never asked for. A key `sk-*` of an agent is skipped without a word.                                  | Both are in `unsupported`, and the system transport is the way (§5.2).      |

## Algorithms

The key exchanges of the library have no SHA-1. The list of host keys drops `ssh-rsa` (SHA-1), and
`rsa-sha2-256` and `rsa-sha2-512` stay.

## Channels

| Fact                                                                                       | What Koda does with it                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenSSH refuses a session above `MaxSessions` with `open failed`. The connection stays.    | The pool learns the limit from the first refusal and opens another connection. With `MaxSessions 2`, six long commands ran on four connections. |
| A channel reports its exit only after its output was read to the end.                      | `exited` says so in its contract, and nobody waits for it with unread output.                                                                   |
| `exec` listeners have to be attached in the callback. A tick later the first data is lost. | Only `ssh/link.ts` opens channels.                                                                                                              |
| With `RekeyLimit 1M`, 8 MiB through one channel come back unchanged and the link stays up. | No code of Koda's own.                                                                                                                          |
| There is no public `rekey()` and no public name of the server software.                    | The name comes from the private `_remoteVer`, behind a check for a string. An upgrade of the library runs `library.test.ts`.                    |

## Keys that the library makes

`utils.generateKeyPairSync('ed25519')` made a malformed key in 8 of 3,000 cases (a key that starts with
a zero byte loses it), and `ecdsa` in 0 of 1,500. Koda makes no key for a user. It makes one for the
file transfer over the user's own `ssh`, which runs through a connection in memory. That key and the
keys of the tests are read back and made again when they are malformed (R5358).

## Not verified

- An agent of Windows or macOS, Pageant, and a security key.
- A certificate of a user or of a host against a server that accepts nothing else.
- OpenSSH for Windows: the hosted job `ssh-windows` covers it (R4470).
