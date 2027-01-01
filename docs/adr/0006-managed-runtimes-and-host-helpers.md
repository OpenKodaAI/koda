# ADR 0006 — Managed runtimes and helper executables on SSH hosts

Date: 2026-12-11 · Status: accepted

Context: `docs/spec/logic/L15-mcp.md` §5.17, `L24b-remote-hosts-ssh.md` §2.6, §5.7, §5.13, §5.30,
§5.31, §5.34, `L29-packaging-release.md` §5.2, §5.4, §5.6, §5.10, `L23-computer-use.md` §5.11 and
`RECONCILIATION.md` R31, R59, R60, R66. R58 forbids closing "npm/PyPI MCP servers need an
interpreter the machine lacks" or "Windows, musl or headless hosts" by leaving them unsupported, so
Koda has to put executables it did not build into the user's machine and onto hosts it reaches
over SSH. This ADR records how, and how each byte is trusted.

## Decisions

1. **Managed runtimes are downloaded on demand, never bundled.** When an npm or PyPI MCP server
   needs Node.js or `uv` and the system has none new enough (or setting
   `mcp.runtime.preferManaged` is on), Koda offers to download the pinned build into its own
   directory, `<MCP root>/runtime/<kind>-<version>/` on the desktop and
   `~/.koda/runtime/<kind>-<version>/` on a host. Nothing is installed system-wide, no
   administrator or root right is used, and no other process gets it on its `PATH`. Python for
   `uv` environments is fetched by the managed `uv` itself, verified by the hashes embedded in
   that pinned `uv`.
2. **Small helper executables are shipped inside every desktop build and uploaded to hosts.**
   `resources/host-helpers/<os>-<arch>/` carries, for every host platform L24b supports (Linux
   x64/arm64 glibc and musl, macOS x64/arm64, Windows x64/arm64): `koda-hook` (CLI permission
   mediation, L05 §5.6), the git credential helper (L20 §5.6), `koda-desk` (host computer use,
   L23 §5.11), `koda-winsup` (Windows supervisor, L24b §5.30) and `koda-netbridge` (Linux sandbox
   egress relay, L24b §5.7). They are small C (or POSIX `sh`, Objective-C for `koda-desk` on macOS)
   programs with no runtime dependency, cross-built in CI's `helpers` job. L24b uploads one over
   SFTP to `~/.koda/bin/<sha256>/` only when a feature on that host needs it.
3. **Host Core bundles are per platform, plus an opt-in portable bundle.** `koda-core-<version>-
<os>-<arch>` archives carry their own Node and natives for Linux glibc, Linux musl, macOS and
   Windows (L29 §5.6); the `portable` bundle runs on a host's own Node of the pinned major and is
   offered only after the user confirms that Koda does not pin that Node (L24b §5.29). The host
   fetches the archive from GitHub Releases, or the desktop uploads it over SFTP.
4. **One integrity chain for every artifact:** release key → build manifest → artifact hash.
   - The release key is the project's minisign Ed25519 key. It signs `SHA256SUMS` (every
     installer and update file) and `SHA256SUMS-core` (the host Core bundles); its public key is
     embedded in the build manifest as `releasePublicKey` and published in the README. On the
     signed track the OS code signature additionally covers the app, its helpers and natives
     (L29 §5.4).
   - The build manifest (`resources/build-manifest.json`, inside the installed app) pins, for each
     artifact Koda will later place on a machine, its URL, size and SHA-256: `coreBundles` for the
     host Core, `hostHelpers` for the helpers, `managedRuntimes` for Node and `uv`. Because the pin
     travels inside the app the user already installed and verified, it holds on the unsigned
     track too (R31).
   - Before anything is executed, Koda checks size and SHA-256 against the pin: in a
     `.tmp-<ulid>` directory followed by an atomic rename (runtimes and Core bundles), or in the
     content-addressed `bin/<sha256>/` directory (helpers). Managed runtimes must also print the
     pinned version (`node --version`, `uv --version`). A mismatch deletes the download, is
     reported (`mcp.runtime_verify_failed`, `host.install_failed`) and is never retried with the
     same pin. The mirror copy on Koda's GitHub Release is checked against the same SHA-256.
   - For third-party runtimes CI closes the chain upstream of the pin: the release workflow
     downloads every pinned archive and checks Node's `SHASUMS256.txt` and its OpenPGP signature
     against the Node.js release keys committed in `resources/keys/nodejs/`, and `uv`'s published
     checksums and its GitHub artifact attestation, failing if any SHA-256 differs from the pin
     (L29 §5.10). Musl Node builds from the Node.js unofficial-builds site have no signature; the
     reviewed pin is what Koda trusts for them.
5. **Where the pins live.** No version number is written in the L-documents or here. The exact
   Node and `uv` versions, the Python minor and the per-platform URLs, sizes and hashes are in
   `resources/managed-runtimes.json`; the helpers' hashes are computed by the `helpers` job; the
   host Core's Node major is the one L29 §5.6 builds with. All of them reach the app as the build
   manifest fields above. Changing a pin is a pull request like any dependency change (a weekly
   update job proposes them); a new Node major is called out in the release notes.
6. **Consent.**
   - Managed runtimes: a dialog per kind (`mcp.installRuntime`, local-only; on hosts
     `hosts.installRuntime`) names what is downloaded, from where, the size read from the
     manifest, the directory, and that Koda updates it with app releases. Consent is recorded
     (`mcp_runtimes`, `hosts.managed_runtimes`) and covers updates within the same major version;
     a new major asks again.
   - Host helpers and the host Core: adding a host (`hosts.create`, local-only) and choosing
     remote-core mode (`hosts.installCore`) are the user's consent to Koda writing under
     `~/.koda/` on that host. Helpers are uploaded only when a feature that needs them is used
     there. A boot service, the host vault and the `portable` bundle each have their own explicit
     opt-in (L24b §5.29, §5.33).
7. **Update.** A new Koda release carries new pins. Managed runtimes are replaced at their next
   use within the consented major; servers restart on the new version at their next start and
   the old directory is deleted once nothing uses it. A host namespace always runs exactly the
   desktop's app version (L24b §5.13): the new Core bundle and the helpers with new hashes are
   uploaded at the next connect, and older versions stay only while another namespace on that
   host names them.
8. **Removal.** `mcp.removeRuntime` stops the servers using a runtime and deletes it; "Delete all
   data" and the uninstaller's wipe remove the MCP root with its runtimes (L02). `hosts.forget`
   and `hosts.archive` delete the namespace directory and every Core version, helper and managed
   runtime no other namespace on that host names; an unreachable host is cleaned at its next
   connect, and Settings shows what to delete by hand until then (L24b §5.23).

## Alternatives rejected

- **Bundle Node and `uv` in the installer.** Every user would download them, whether or not they
  ever add an npm or PyPI MCP server, and every security release of either would force a Koda
  release. On-demand download keeps the installer small and lets a pin change ship on Koda's own
  cadence.
- **Run MCP servers with Electron as Node (`ELECTRON_RUN_AS_NODE`).** It needs the `RunAsNode`
  fuse on, which L29 §5.3 turns off because it lets any process with the app's path run arbitrary
  code with the app's identity, and it gives no `npm` and no Python.
- **Ask the user to install Node, `uv` or a Core on each host themselves.** Leaves servers and
  hosts unusable for most users (R58) and makes the version Koda runs against unknowable.
- **Use the system package manager (`apt`, `brew`, `winget`).** Needs administrator rights on
  most systems, changes the machine for every other program, and gives Koda no pin to verify.
- **Build helpers on the host** (compile from source over SSH). Needs a compiler on the host,
  makes the binary differ per host and unverifiable against a pin.
- **Trust the vendor URL over TLS alone.** A moved or compromised download would run on the user's
  machine; the SHA-256 pin inside the app is what makes the mirror and the vendor URL equally
  safe.
- **Fetch pins from the network at run time.** The pin would then be only as trustworthy as that
  fetch; pins inside the installed app follow the app's own verification.

## Consequences

- Release CI builds and verifies more artifacts (`helpers`, `ssh-windows`, `ssh-musl` jobs, the
  runtime verification step) and fails the release if any pin is missing or differs.
- `THIRD_PARTY_NOTICES.txt` carries the Node.js and `uv` notices because Koda redistributes them
  through its release mirror.
- The coordinator adds the build-manifest fields `hostHelpers` and `managedRuntimes`, the build
  inputs `helpers/`, `resources/managed-runtimes.json` and `resources/keys/nodejs/`, and the CI
  jobs (L29 §11, L24b §11).
- Tests use a fake managed-runtime host serving good, wrong-hash and wrong-signature archives, and
  the SSH fixtures for each host platform (L28 §5.3).
