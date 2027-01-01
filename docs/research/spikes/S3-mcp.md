# S3. Local MCP transport and package feasibility

Measured on macOS arm64 on 2026-12-16 with Node 26.10.0 and npm 11.19.1.
These are isolated feasibility measurements. Production composition, third-party
accounts, managed runtime downloads and cross-platform results are separate gates.

## Protocol

Used the official [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk),
the [2026-07-28 lifecycle](https://modelcontextprotocol.io/specification/2026-07-28/basic/lifecycle)
and the [authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).
Connected a 2.5.0 client to an echo fixture with two simultaneous requests. Cancelled
one slow request with an abort signal and sent another request on the same session.
Observed the following results.

| Test                                             | Observed result                                                                                                                                                                                                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SDK stdio with automatic negotiation             | Modern protocol selected, two child starts. In addition to the requested variables the child inherited HOME, LOGNAME, SHELL, TERM and USER.                                                                                                                          |
| Supervised-pipe prototype with SDK serialization | One start in each run. Both modern 2026-07-28 discovery and legacy 2025-11-25 initialization passed the concurrency, abort and reuse checks. The child's environment keys matched the standalone Node baseline, including the variable added by the platform itself. |
| Streamable HTTP through supplied fetch           | Legacy negotiation against the SDK Node server transport, nine fetch invocations including setup and teardown. Concurrent calls, abort and subsequent call succeeded.                                                                                                |
| Apps 2.0.4                                       | Reported 2026-01-26 and accepted the size-change notification. Full frame isolation and interaction need a real Electron test.                                                                                                                                       |

The prototype did not exercise production sandboxing, credential injection or the
2025-06-18 branch. Do not enable the SDK's process launcher. Use the SDK to encode
and validate messages on a single supervised transport. See [ADR 0056](../../adr/0056-mcp-ownership.md).

## Install and archive probes

Used private home, cache and temporary directories, a loopback HTTP registry and
synthetic packages. No global installation or account was required.

- Installed an exact npm package and dependency with separate empty user and global
  configs, scripts disabled and `--save-exact`. The lock recorded both SHA-512
  digests. Changing the published dependency from 1.0.0 to 1.1.0 and replaying
  `npm ci` in a fresh directory retained 1.0.0 and the same lock bytes. A one-byte
  lock change changed the SHA-256. A modified tarball failed integrity. The registry
  received two requests despite retries being disabled. No install script ran.
  Using the same config file twice failed and omitting the exact-save flag wrote
  a version range.
- Built a local wheel. With uv 0.11.7, offline mode and no index, cache or Python
  downloads, binary-only compile and installation succeeded with a generated hash.
  Changing a valid ZIP comment then caused a hash failure in a new virtual environment.
- Served a 176-byte ZIP and 149-byte tar.gz. Exact size and SHA-256 rejected equal-size
  mutations. The system archive reader listed both and read their files. A public
  Ed25519 test vector verified and a changed signature failed. This does not establish
  the provenance of a vendor release.
- A simulated npm shim resolved to its direct Node target. Six arguments including
  empty and shell-significant strings survived direct arguments and numbered variables.
  Actual Windows parsing remains a Windows gate. A Seatbelt test allowed one owned
  file and denied a sibling write. Linux namespaces and the production policy have
  separate tests.
