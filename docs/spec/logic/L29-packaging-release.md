# L29 — Packaging, signing, updates and CI

## 1. Purpose and scope

Covers how Koda becomes installable software: electron-builder configuration, native modules,
helper executables and ASAR, Electron fuses, the two release tracks (unsigned by default, signed
when signing accounts exist), code signing and notarisation, updates from GitHub Releases in
install or notify mode, recovery from a bad release, the headless `koda-core` bundles for remote
hosts (Linux glibc and musl, macOS, Windows) and the host helpers, the pinned managed runtimes for
MCP servers (R66), the CI workflows and matrix (including triggers on the working branch and a
packaged smoke build of every shipped architecture), versioning, local crash reports and their
opt-in upload to a Sentry-compatible endpoint (R65), and what the uninstallers remove.

Not covered: what the tests check (L28), performance budgets (L27), the Core supervisor, safe mode
and quit gate used by updates (L01), the settings rows for updates (L26), remote Core installation
on hosts (L24b), the vault's behaviour when an OS keychain item no longer accepts the app (L03).

Screens served: Settings → About (version, track, update states), Settings → Privacy (diagnostics
export, crash reporting), the quit/restart-to-update gate, the safe-mode and "database is newer" screens, the
splash during first-launch migration.

## 2. Data model

No tables. Persistent state:

| Item                | Where                                                                                 | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Update state        | in memory in main; settings keys `updates.auto`, `updates.channel` (L26)              | downloaded update cached by electron-updater in `<cache>/koda-updater/` (install mode only): `~/Library/Caches/koda-updater` (macOS), `%LOCALAPPDATA%\koda-updater` (Windows), `~/.cache/koda-updater` (Linux); deleted by "Delete all data" (L02 §5.11)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Rollout bucket      | `userData/update-bucket` (an integer 0–99 drawn once from the injected random source) | compared with the feed's `stagingPercentage` (§5.5)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Build manifest      | `resources/build-manifest.json` inside the app                                        | `{ version, commit, buildDate, channel, signingTrack: 'signed' \| 'unsigned', updateMode: 'install' \| 'notify' \| 'off', platform, arch, contractVersion, schemaVersion, coreBundles: { "<os>-<arch>": { url, sha256, size } }, hostHelpers: { "<os>-<arch>": { kodaHook, gitCredentialHelper, kodaDesk?, kodaWinsup?, kodaNetbridge? } } (each { sha256, size }), managedRuntimes: [{ kind, os, arch, version, url, mirrorUrl?, bytes, sha256, compatibility? }], browserBuilds?, releasePublicKey?, crashDefaultDsn?, missingParts: [{ part, reason }] }` (§5.6, §5.10). One schema in `contracts/build-manifest.ts` for the script that writes it and the app that reads it (R5262) |
| Crash dumps         | `userData/Crashpad` (Electron default)                                                | never uploaded as-is; listed by "Open crash reports folder"; included in a diagnostics export only when the user ticks it (§5.9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Crash outbox        | `userData/crash/outbox/<ulid>.json`                                                   | scrubbed crash envelopes (§5.9.2), written only while `diagnostics.crashUpload.enabled` is on; at most 50 files, 30 days; the only thing ever sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Managed runtimes    | `<MCP root>/runtime/` (L15 §5.17)                                                     | downloaded after consent from the pins in the build manifest (§5.10); deleted by "Delete all data"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Third-party notices | `resources/THIRD_PARTY_NOTICES.txt`                                                   | generated at build from the production dependency tree                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

`signingTrack` and `updateMode` are fixed per artifact at build time (§5.4): macOS and Windows
artifacts are `signed`/`install` only when that platform's signing secrets were present; `deb` and
portable builds are `notify`; dev builds are `off`. The AppImage and the `deb` hold the same files, so
their manifest is one: a Koda that was installed by a package manager reads `install` as `notify`.

`missingParts` names what a build was allowed to go without, from a closed list with a reason each
(`scripts/package/gaps.ts`). A missing part that is not on the list stops the build, and so does a part
that is there and still on the list. The smoke run compares again. A signed build has no gap.

## 3. Contract

| Name                       | Shape   | Input → Output                                                                                                                                                                                                                                                                                                                                                            | Principal                    | Errors                                                                                |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------- |
| `updates.status`           | stream  | `{ streamId? }` → `UpdateState` (below) now and on each change                                                                                                                                                                                                                                                                                                            | remote-allowed, scope `read` | —                                                                                     |
| `updates.check`            | command | `{ installAnyway?: boolean }` → `UpdateState`. `installAnyway` clears the rolled-back marker of §4.1 first                                                                                                                                                                                                                                                                | local-only                   | `update.off`, `update.network`, `update.verify_failed`                                |
| `updates.download`         | command | `{}` → `UpdateState`, when the download began (install mode, when `updates.auto` is off)                                                                                                                                                                                                                                                                                  | local-only                   | `update.network`, `update.verify_failed`, `update.wrong_mode`, `update.not_available` |
| `updates.install`          | command | `{ force?: boolean }` → `{ ok }` — quits and installs; runs the L01 active-runs gate unless `force` after the user confirmed in the gate                                                                                                                                                                                                                                  | local-only                   | `update.not_ready`, `app.runs_active`, `update.wrong_mode`                            |
| `updates.openDownloadPage` | command | `{}` → `{ ok }` — main opens the release page of the offered version in the default browser (notify mode)                                                                                                                                                                                                                                                                 | local-only                   | `update.not_available`                                                                |
| `updates.recovery`         | query   | `{}` → `{ recovery: UpdateRecovery \| null }`: what "Go back" of §5.5 would do. `null` when there is no copy from before the update                                                                                                                                                                                                                                       | local-only                   | —                                                                                     |
| `updates.goBack`           | command | `{ version }` → `{ ok }` — `version` is the `previousVersion` that the screen showed. Asks in a dialog of the system, then does §5.5 and quits (R5289)                                                                                                                                                                                                                    | local-only                   | `update.no_recovery`                                                                  |
| `app.exportDiagnostics`    | command | `{ destination: PathGrant \| { pick: true }, includeCrashDumps: boolean = false }` → `{ path, files: string[] }` (§5.9)                                                                                                                                                                                                                                                   | local-only                   | `app.export_failed`                                                                   |
| `app.crashUploadStatus`    | query   | `{}` → `{ enabled, endpointHost?, queued, lastSentAt?, lastError?: { status } }` (§5.9.2). `status: null` means that nobody answered                                                                                                                                                                                                                                      | local-only                   | —                                                                                     |
| `app.previewCrashEnvelope` | query   | `{}` → `{ envelope }`: the text of an example built from a synthetic error by the same builder (§5.9.2)                                                                                                                                                                                                                                                                   | local-only                   | —                                                                                     |
| `app.prepareRemoval`       | command | `{ wipeData: boolean, forgetHosts: boolean }` → `{ steps: { key, ok }[] }` with the keys `wake-timers`, `login-item`, `hosts`, `secrets`, `data` in this order — cancels wake timers, removes the login item, optionally forgets hosts (L24b §5.23) and runs the L02 wipe (§5.11). A window is asked first, and the client without a window of `--prepare-removal` is not | local-only                   | `app.runs_active`                                                                     |

```ts
type UpdateState =
  | { state: 'idle' | 'checking' | 'up-to-date'; mode: UpdateMode; checkedAt?: ISODate }
  | {
      state: 'available';
      mode: UpdateMode;
      version: string;
      notesUrl: string;
      pageUrl: string;
      sizeBytes?: number;
    }
  | { state: 'downloading'; mode: 'install'; version: string; pct: number }
  | { state: 'ready'; mode: 'install'; version: string }
  | { state: 'error'; mode: UpdateMode; error: KodaError }
  | { state: 'off'; reason: 'dev-build' };
type UpdateMode = 'install' | 'notify';

type UpdateRecovery = {
  version: string; // the one that would be left
  previousVersion: string;
  updatedAt: ISODate; // everything written later is lost
  backupBytes: number;
};
```

Every state but `off` can also have `stale: true` (the feed is genuine and more than 45 days old, §5.5)
and `rolledBack: <version>` (§4.1: somebody went back from it and the feed still has it).

| Error                   | Retryable | When                                                                                                                          |
| ----------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `update.off`            | no        | a build of the source code                                                                                                    |
| `update.network`        | yes       | the feed or the file did not answer, 404 aside (§4.1)                                                                         |
| `update.install_failed` | yes       | the checked version could not replace this one: rights, a full disk, or a file that another program holds; this version stays |
| `update.verify_failed`  | no        | a wrong signature, hash, version or channel, or a feed older than an accepted one                                             |
| `update.wrong_mode`     | no        | a notify-mode build was asked to download or to install                                                                       |
| `update.not_available`  | no        | there is no offer                                                                                                             |
| `update.not_ready`      | no        | the offer is not downloaded                                                                                                   |
| `update.no_recovery`    | no        | there is no copy from before the update, or it is not of the version in the question                                          |
| `app.runs_active`       | no        | runs would be stopped (`count`)                                                                                               |
| `app.export_failed`     | yes       | the folder could not be written; nothing half-made stays                                                                      |

Events, none of them stored: `update.available { version, mode }`, `update.downloaded { version }`,
`update.failed { code }`, `app.started { version, previousVersion? }` (first launch after an update
triggers the "What's new" toast, L25).

These procedures are served by main through the Core's main bridge (L01 `update.*`): main owns
`electron-updater` and the notify-mode checker; the Core relays state to clients. The sender of the
crash reports is in main too, so `app.crashUploadStatus` asks it (`crash.uploadStatus`, R5290).
`app.exportDiagnostics` is a Core procedure that reads the paths main reports.

## 4. State machines

### 4.1 Update

| State \ Event | check      | none found / outside staging / feed 404 | found newer                                                                    | download start               | progress      | downloaded + verified | verify fails | network error | install                    | app quits                                                | user dismisses                             |
| ------------- | ---------- | --------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------- | ------------- | --------------------- | ------------ | ------------- | -------------------------- | -------------------------------------------------------- | ------------------------------------------ |
| `idle`        | `checking` | —                                       | —                                                                              | —                            | —             | —                     | —            | —             | —                          | —                                                        | —                                          |
| `checking`    | —          | `up-to-date`                            | notify mode or auto off: `available`; install mode with auto on: `downloading` | —                            | —             | —                     | `error`      | `error`       | —                          | —                                                        | —                                          |
| `up-to-date`  | `checking` | —                                       | —                                                                              | —                            | —             | —                     | —            | —             | —                          | —                                                        | —                                          |
| `available`   | `checking` | —                                       | `available` (newer version replaces the offer)                                 | `downloading` (install mode) | —             | —                     | —            | —             | —                          | —                                                        | `available` (no prompt until next version) |
| `downloading` | —          | —                                       | —                                                                              | —                            | `downloading` | `ready`               | `error`      | `error`       | —                          | partial download discarded; next launch starts at `idle` | —                                          |
| `ready`       | `checking` | `ready`                                 | `downloading` (the newer version; the ready one is discarded)                  | —                            | —             | —                     | —            | —             | quit gate → installer runs | installer runs if `updates.auto`                         | —                                          |
| `error`       | `checking` | —                                       | —                                                                              | —                            | —             | —                     | —            | —             | —                          | —                                                        | —                                          |
| `off`         | —          | —                                       | —                                                                              | —                            | —             | —                     | —            | —             | —                          | —                                                        | —                                          |

With `updates.auto` off Koda still looks, and only offers. While the settings are unknown (the Core has
not answered yet) it looks and fetches nothing (R5456).

Triggers: `check` — main at launch + 30 s, then every 6 h, and the user (`updates.check`);
`install` — the user, or app quit when `ready` and `updates.auto` is on. A feed that answers 404
(no release yet, or a feed removed) counts as "none found" and is logged; it is not an error shown
to the user. `off` is chosen at launch for dev builds and never left. **Rolled-back version
(round 8):** in every mode, a feed whose newest version equals the `rolledBackFrom` marker of
`userData/update-state.json` (§5.5 guided recovery) is treated as "none found" (`up-to-date`, no
download, no `available`); About shows "vX+1 was rolled back on this computer · Install anyway".
"Install anyway" or a feed offering any newer version clears the marker.

### 4.2 Release

| State                      | Entered by                                                                                | Next                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `draft`                    | `release.yml` finished: artifacts built, signed per track, smoke-tested per arch          | `verified`                                                                                              |
| `verified`                 | the maintainer publishing the release recorded the `blocking` checklist evidence (L28 §9) | `published`                                                                                             |
| `published`                | the maintainer made the GitHub Release public; feeds live with `stagingPercentage` 10     | `rolled-out` (`rollout.yml` with percentage 100 after ≥ 48 h with no `release-blocker` issue), `halted` |
| `halted`                   | the maintainer ran `rollout.yml` with percentage 0 (§5.7)                                 | `superseded` by a fixed release                                                                         |
| `rolled-out`, `superseded` | —                                                                                         | terminal                                                                                                |

Publishing, raising the staging percentage and halting are manual actions by the maintainer who
publishes; the percentage is changed only through `rollout.yml` (§5.7), never by editing a feed by
hand, because feeds are signed (edge3#24). The maintainer is the project owner or someone the owner names in the release checklist. Halting stops
new installs only; users already on the bad version get a fixed version (roll forward) or use the
guided restore (§5.5).

## 5. Rules and limits

### 5.1 electron-builder

- Versions: `electron-builder` 26.18.0, `electron-updater` 6.8.11, `@electron/fuses` 2.1.3,
  `@electron/notarize` 3.1.2, `@electron/rebuild` 4.2.1, Electron 45.x (pinned exact in the
  lockfile).
- The configuration is `electron-builder.config.ts`, which `pnpm package` names with `--config`;
  electron-builder does not look for a `.ts` file itself. `appId` stays
  `dev.koda.app`, `productName` `Koda`. What it does around the packing is in `scripts/package/`.
- One processor for each build, on a machine with that processor. pnpm installs the native packages of
  its own system only, so a cross build would come without them (R5263).
- Names: `Koda-<v>-mac-<arch>[-unsigned].{dmg,zip}`, `Koda-Setup-<v>-<arch>[-unsigned].exe`,
  `Koda-<v>-<arch>.{AppImage,deb}`, where Linux says `x86_64` and `amd64` as each format does.

| Platform                                                       | Targets                     | Architectures, one build job per OS     | Notes                                                                                                                                                     |
| -------------------------------------------------------------- | --------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS 13+                                                      | `dmg`, `zip`                | `arm64`, `x64`                          | `zip` is what the updater and the Homebrew cask use. Separate arches instead of universal: native modules are per arch and each download is ~45 % smaller |
| Windows 10 22H2+                                               | `nsis` (per-user, no admin) | `x64`, `arm64` (one installer per arch) | `oneClick: false`, allows choosing the folder; `differentialPackage: true`                                                                                |
| Linux with the libraries of Ubuntu 22.04 or newer (glibc 2.35) | `AppImage`, `deb`           | `x64`, `arm64`                          | the `deb` installs the AppArmor profile (below); AppImage installs in install mode (§5.5), `deb` in notify mode                                           |

- An architecture ships only if `package-smoke` ran on a native runner of that architecture for
  the release commit (§5.7); otherwise the release workflow leaves it out of the release and its
  feed entries.
- Installer size budget: ≤ 200 MB per platform/arch artifact; the CI job fails above it.
- `afterPack` prune step: reads the header of every file (ELF, PE and Mach-O, also universal ones) and
  removes each program or library that this system and processor cannot run. The name decides nothing.
  A library for musl is foreign, because Electron is a glibc program. The build fails when a foreign
  one is left, or one that is neither unpacked nor a helper, also inside the archive. The smoke script
  checks the same again and lists the largest files. It also names each program that asks for a newer C
  library than Ubuntu 22.04 has: a module compiled on a newer runner would not load there (R5621).
- Packages that only the renderer uses, builds of a package for other loaders, and its sources and
  manuals stay out of the archive (`scripts/package/left-out.ts`). A test compares the list with the imports of the processes.
  The AppImage is compressed with zstd, which needs `toolsets.appimage`: the default tool of
  electron-builder takes gzip without a word. The first AppImage had 256 MB, and 218 MB without those
  packages (R5265).
- Two packages have no build for one of the six systems: `sqlite-vec` for ARM Windows, where search
  finds words and no meanings, and `onnxruntime-node` for Intel Macs, where no local embedding model
  runs. The smoke run says "not available" there and fails everywhere else (R5266).
- Protocol `koda://` registered (deep links, L01); file associations: none. The in-app schemes
  (`app`, `koda-blob`, `koda-img`, `koda-frame`) are registered by main at runtime (L01, L03) and
  need no packaging entry. The build declares only the `koda` URL scheme. Only a packaged
  production app may request default registration, and only if the OS reports no handler.
  An existing association or a failed lookup prevents the request (R213, ADR 0022).
- The icon is two PNG pictures of 1,024 px in `scripts/package/icon`, which electron-builder turns into
  the form of each system. They are not drawn by hand: `pnpm icon` writes them from `scripts/icon.ts`,
  and a test compares them with the drawing (R5410).
- `extraResources`: `build-manifest.json`, `THIRD_PARTY_NOTICES.txt`, the helper executables (§5.2).
  The pictures of the tray are no files: main draws them for each scale of a display (L01 §5.5, R5622).
- macOS `Info.plist` usage strings: `NSMicrophoneUsageDescription` (voice input) and
  `NSLocalNetworkUsageDescription` (LAN remote access, L24, and SSH hosts on the local network,
  L24b; required by macOS 15 for local-network connections). Screen Recording and Accessibility
  have no plist key; L23 handles the prompts.
- Linux AppArmor: on Ubuntu 24.04 and later, unprivileged user namespaces are restricted, and both
  Electron's sandbox and bubblewrap (L09 §5.10) need them. The `deb` installs
  `/etc/apparmor.d/dev.koda.app` granting `userns` to the installed binary and reloads it in
  `postinst`. It recommends `bubblewrap` and `socat` too, so `apt` installs the sandbox of commands
  with Koda (R5782). The AppImage cannot install a profile. The launcher that electron-builder writes into it
  used to add `--no-sandbox` when a test of user namespaces failed, so the renderer ran without the
  sandbox of Chromium and nobody was told. Koda changes that script (`patches/`, R5659). It asks
  `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` and whether its own process has a profile;
  on other systems it tries `unshare -Ur true`. Without namespaces it starts Koda with
  `--koda-no-sandbox`, and main shows one native dialog (`src/main/no-sandbox.ts`): what is missing,
  the page with the ways out, and **Quit**. No data is opened and no page is shown. A person who types
  `--no-sandbox` gets Koda without it. The page is `docs/linux-sandbox.md` in the repository: the `deb`,
  a profile for the file, and the sysctl `kernel.apparmor_restrict_unprivileged_userns=0` with its
  system-wide trade-off stated. The release notes link to it, and so does the row of the sandbox in
  Settings when L09's notice `guardrails.sandbox.ubuntu_userns` or the reason `userns_restricted`
  stands there. L15's `mcp.sandbox_unavailable` shows the same words.
  The smoke run of the installed `deb` asks as the Core does and then runs one command as every command of
  an agent runs, with the bundled ripgrep and the bridges of the library, while the restriction of Ubuntu is
  on. It has to say `active` on Ubuntu 24.04 and on 26.04. There Ubuntu has a profile of its own for
  `/usr/bin/bwrap` that takes the capabilities away from its children, and the Core uses a copy of
  bubblewrap (L09 §5.10, R5671). If the nested probe fails with the copy too, the status stays
  `userns_restricted`, and the page recommends the `deb`. Never change a system-wide sysctl
  automatically.
- Playwright browsers are **not** packaged (L23 §5.1 downloads them on first use).

### 5.2 Native modules, helpers and ASAR

| Module or file                                                   | Why                                                 | Packaging                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `better-sqlite3` 13.x (or `node:sqlite`, per the M0 spike)       | database                                            | rebuilt for the Electron ABI; `asarUnpack`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `sqlite-vec` 0.1.9                                               | vector search extension loaded with `loadExtension` | the platform `.dylib/.so/.dll` in `asarUnpack`; path resolved via `process.resourcesPath` + `app.asar.unpacked`; signed with the app (signed track) or covered by the ad-hoc bundle signature (unsigned macOS)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `sharp` and `@img/sharp-wasm32` 0.35.6                           | upload and artifact images                          | ship the worker, JavaScript loader and matching Wasm file together on Linux. Smoke-test a decoded avatar and artifact without a Core restart (R550).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `node-pty` 1.1.0                                                 | terminals (PTY host process, L20)                   | rebuilt; `asarUnpack` including `spawn-helper` (macOS) and `conpty` binaries (Windows)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `robotjs` 0.9.1                                                  | desktop input (L23)                                 | rebuilt; `asarUnpack`; loaded only by the driver utility process                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `onnxruntime-node` (via `@huggingface/transformers`)             | local embeddings                                    | `asarUnpack`; other platforms' binaries pruned (§5.1); model weights downloaded after consent (L11), not packaged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `koda-keychain` (macOS only, Koda code)                          | guardrail anchor in the Keychain (L03 §5.14)        | minimal N-API addon of `helpers/keychain/`: it reads, writes and removes items of the one service `dev.koda.guardrail-anchor.<instance.id>`, nothing else. N-API needs no build for the version of Electron. It is in `resources/addons/`, not beside the helpers, so the signature of the app covers it (R5627) and the Keychain ACL admits only Koda. Serves L01 §3.6 `vault.anchorRead`, `vault.anchorWrite` and `vault.anchorDelete`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| read-only LevelDB worker with `crc-32` and `snappyjs` (ADR 0029) | legacy `localStorage` import (L30 §5.10.1)          | production dependency of main (pure JS, no native code); bundled with main; opens the old `Local Storage` leveldb read-only and is never given a write path                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Git credential helper (L20 §5.6)                                 | gives git a forge token per call                    | macOS/Linux, the desktop and a host alike: a POSIX `sh` script that Koda writes for each call, so nothing ships and a `noexec` home does not matter (R4646); Windows: `koda-git-credential.exe` per arch from `helpers/git/` (C, no runtime dependency), signed on the signed track and shipped in `resources/helpers/`, outside the ASAR                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Local runtime helper `koda-hook` (L05 §5.6)                      | stdio MCP and file-authenticated permission hooks   | native helper in `resources/helpers/` outside the ASAR, matching the current platform’s `hostHelpers` pin (R3431). Ship it even when a CLI supports direct HTTP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Host helpers (L24b §2.6, §5.30, §5.7; L05 §5.14.2)               | the same helpers for every host platform            | every desktop build carries, in `resources/host-helpers/<os>-<arch>/`, `koda-hook` for linux-x64/arm64 (one static program for glibc and musl; a musl host finds it under the same entry), darwin-x64/arm64 and win32-x64/arm64, the git credential helper for win32-x64/arm64 (R4646), plus `koda-desk` (host computer use, L23 §5.11; from `helpers/desk/`: macOS Objective-C built as a minimal app bundle `Koda Desk.app` with the fixed bundle id `dev.koda.desk`, Developer-ID signed on the signed track and ad-hoc signed otherwise, shipped as one file whose hash covers the whole bundle, so it changes only when its own code does (edge4#16, L24b §2.6, R5382); Windows C on x64 and arm64; Linux C that speaks X11 and XTEST itself, on x64 and arm64), `koda-disclaim` for macOS (C from `helpers/disclaim/`, in the bundle of the Core beside its Node, L23 §5.11 item 4), `koda-winsup.exe` (win32, C from `helpers/winsup/`, tier 1 of L24b §5.30 including the `proc` and `selftest` subcommands, R75) and `koda-netbridge` (linux, static C from `helpers/netbridge/`, linked with musl so one binary serves glibc and musl hosts); all cross-built in the `helpers` job, SHA-256 and size in `hostHelpers` of the build manifest; L24b uploads and verifies them |

`scripts/helpers.mjs` builds the C programs: on x64 with `musl-gcc` for Linux and with mingw-w64 for
Windows, and for both on arm64 with Zig, which the script fetches with its pinned hash (R5280). A release takes
all of them from one Linux build (R4647) and those of macOS from a Mac. The files hold no path and no date, so
one commit gives one hash. `pnpm test:helpers` builds them for this machine and runs `test/helpers/`; `--sanitize` does the
same with the address and undefined-behaviour sanitizers.

The signature of `Koda.app` leaves these programs out, because it would change bytes whose hashes are in
the manifest. On the signed track the release signs each of them before its hash is written (R5559).

The headless Core runs its own Node executable with the compiled
`out/main/koda-hook.js` entry. For Electron development and test builds,
only the main bundle receives the absolute build interpreter path.
Production uses `resources/helpers/koda-hook` (`koda-hook.exe` on Windows)
relative to Electron's resources directory. Verify the size and SHA-256
against `hostHelpers[<os>-<arch>].kodaHook` in `resources/build-manifest.json`
before use. Missing, redirected or mismatched files make the helper
unavailable. M11 supplies the external binaries and manifest and signs
them on the signed track ([ADR 0167](../../adr/0167-local-runtime-helper.md)).

M6 unpacks node-pty prebuilds and the native release directory. On Darwin
normalize the active `spawn-helper` to mode 0755 during installation and after
packing, before signing. Replace the helper with a private copy if necessary so
a linked pnpm store entry remains unchanged. Check for the addon and its
matching helper at the target architecture (R2353).

- `asar: true`; `asarUnpack` has every `.node` file and what those packages load or start besides it:
  sqlite-vec, node-pty, onnxruntime-node, robotjs, sharp, ripgrep, the programs of sandbox-runtime and
  the Pageant program of `ssh2`. The list is in `electron-builder.config.ts`.
- Whatever another program opens (SQLite, bubblewrap, Java, Windows) goes through `unpackedPath` of
  `core/kernel`: only Node can read inside the archive (R5260).
- `npmRebuild: false`. Every native module is an N-API one, which Electron takes as it is, and the smoke
  run loads each of them (R5264).
- `pnpm.onlyBuiltDependencies` gains `better-sqlite3`, `node-pty`, `robotjs`, `onnxruntime-node`.
- Main, preload, Core and utility code are ESM bundles produced by electron-vite (AI SDK,
  sandbox-runtime and others are ESM-only); the Core is a separate entry (`out/main/core.js`)
  started with `utilityProcess.fork`. The oRPC-over-`utilityProcess` choice is recorded by the M0
  spike in `docs/research/spikes/orpc-utility-process.md` and exercised by `--smoke`.
- Development: `pnpm dev:core` (L30) runs `scripts/dev-core.mjs`, which builds and starts the
  headless Core from `out/main/core-cli.js` with its data
  in `.koda-dev-data/` (R48); `.gitignore` lists `.koda-dev-data/`, and electron-builder's `files`
  never includes it.
- No helper relies on Electron-as-Node: the `RunAsNode` fuse is off (§5.3) and Koda ships no Node
  binary in the desktop app.
- `node-pty` breaks that rule on Windows: ending a ConPTY session forks its console-list agent with
  `process.execPath`, which starts a second Koda with the fuse off and ends only the shell after
  5 seconds. Before turning the fuse off, make the PTY host read the console process list in its own
  process, which has no console (`core/host/console-list.ts`). The packaged `windows-ci` check ends a terminal that runs a
  background job, then confirms that both processes are gone and no window took focus (R4085).
- The packaged smoke check (§5.7) proves every native module loads from the unpacked path and runs
  each helper once.

### 5.3 Fuses and DevTools

Applied with `@electron/fuses` in electron-builder's `afterPack`, before signing, and read back at once.
The table is `src/main/smoke/fuses.ts`. A fuse that a new Electron adds stops the build until this table
has it.

| Fuse                                    | Value | Reason                                                                                          |
| --------------------------------------- | ----- | ----------------------------------------------------------------------------------------------- |
| `RunAsNode`                             | off   | blocks `ELECTRON_RUN_AS_NODE` abuse; Koda never needs it (utility processes are forked by main) |
| `EnableCookieEncryption`                | on    | cookies of the app session encrypted at rest                                                    |
| `EnableNodeOptionsEnvironmentVariable`  | off   | blocks `NODE_OPTIONS` injection                                                                 |
| `EnableNodeCliInspectArguments`         | off   | blocks `--inspect` attach in production                                                         |
| `EnableEmbeddedAsarIntegrityValidation` | on    | ASAR tampering detected (macOS, Windows)                                                        |
| `OnlyLoadAppFromAsar`                   | on    | no loading from a side-by-side `app/` folder                                                    |
| `LoadBrowserProcessSpecificV8Snapshot`  | off   | not used                                                                                        |
| `WasmTrapHandlers`                      | on    | the default of Electron: how V8 catches a WebAssembly read that is out of bounds (R5267)        |
| `GrantFileProtocolExtraPrivileges`      | off   | the renderer is served from `app://` (L03)                                                      |

DevTools: packaged builds create every window with `devTools: false` unless the app was launched
with `KODA_DEVTOOLS=1` (L03 T7 residual risk). Dev builds (`pnpm dev`) apply no fuses and keep
DevTools.

### 5.4 Release tracks and code signing

**Decision (R31, edge#3).** Paid, eligibility-gated signing accounts (Apple Developer Program for a
Developer ID certificate and notarisation; Azure Trusted Signing, or SignPath's open-source
programme as the documented fallback, for Windows) are obtained only by the project owner, under
the owner's legal identity, when the owner chooses. Until then every macOS and Windows release is
on the **unsigned track**, which is a complete, supported way to ship. The **signed track** turns on
per platform by itself when that platform's secrets exist in the `release` environment; no code
or document change is needed. The minisign release key is free, needs no account, and is required
for every public release on both tracks.

| Platform | Unsigned track (default)                                                                                                                                                   | Signed track (when secrets exist)                                                                                                                                                                                                                                                                                                                                                | Secrets (GitHub Actions `release` environment)                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| macOS    | ad-hoc signature over the whole bundle (`codesign --force --deep --sign -`), no hardened runtime, no notarisation; artifacts `Koda-<v>-mac-<arch>-unsigned.zip` and `.dmg` | Developer ID Application certificate; hardened runtime; entitlements `com.apple.security.cs.allow-jit`, `com.apple.security.device.audio-input` (voice); **no** `disable-library-validation` (all loaded code, including `sqlite-vec` and native modules, is signed with the same team); notarised with `@electron/notarize` (notarytool, App Store Connect API key) and stapled | `MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` |
| Windows  | no signature; artifact `Koda-Setup-<v>-<arch>-unsigned.exe`; the helper `.exe` unsigned                                                                                    | Azure Trusted Signing through electron-builder's `win.azureSignOptions` (signs the app, NSIS installer and uninstaller, native `.node` and `.dll` files, the helper `.exe`)                                                                                                                                                                                                      | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`; account and profile names as variables    |
| Linux    | no OS signing exists; the minisign signatures below are Linux's signing, so AppImage builds are `signed`/`install` whenever the release key is present                     | same                                                                                                                                                                                                                                                                                                                                                                             | `RELEASE_SIGNING_KEY` (minisign Ed25519 secret key) and `RELEASE_SIGNING_PASSWORD`                     |

- Track detection: the step `tracks` of `scripts/release` reads which secrets are set and writes `mac` and
  `windows` as `true|false` for the later jobs. Half a set stops the release. A build of a fork or of a
  pull request never sees a secret and is always unsigned. A package is signed when the variables of
  `scripts/package/track.ts` are there. For Linux that is a flag and the public key, because the job that
  packs for Linux holds no secret (R5480).
- macOS (R5478): `scripts/release` puts the certificate into a keychain of its own. Neither its password nor
  the one of the keychain is ever an argument of a program. The helpers for macOS are signed with that
  certificate, the hardened runtime and a time stamp **before** their hashes are taken. The app is signed
  after that and leaves them out. On Windows the order is the same. A step then asks the system about each
  signature (`verify-mac.sh`, `verify-windows.ps1`) and stops the release when it says no.
- The release key is in two jobs only: the one that checks the start of a release and the one that signs its
  finished files, and in `rollout.yml`. None of them builds anything or runs an install script of a package
  (R5479). `scripts/release` gives the key to the program `minisign` in a file that only its user can read,
  and the password through a pipe. After each signature it reads it back with the code of the app.
- Checksums and signatures on both tracks: `SHA256SUMS` lists every artifact of the release
  (installers, zips, AppImages, `deb`s, core bundles) **except the feed files**, which change during
  a rollout and are covered by their own `.minisig` (edge3#24); `SHA256SUMS.minisig`, one
  `<file>.minisig` per AppImage and per `latest*.yml`, and `SHA256SUMS-core.minisig` are made with
  `RELEASE_SIGNING_KEY`. The public key is embedded in the build manifest (`releasePublicKey`) and
  published in the README. A release without the key is refused (§6).
- First launch on the unsigned track, documented on the release page and the website, and linked
  from the notify-mode "Download" card:

  | OS      | Steps                                                                                                                                                                                                                                                           |
  | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | macOS   | verify the checksum (`shasum -a 256 -c`, optional `minisign -V`); move Koda to Applications; open it once — macOS refuses; open System Settings → Privacy & Security and choose **Open Anyway**; or run `xattr -dr com.apple.quarantine /Applications/Koda.app` |
  | Windows | verify the checksum (`Get-FileHash`); run the installer; on "Windows protected your PC" choose **More info → Run anyway**                                                                                                                                       |
  | Linux   | AppImage: `chmod +x`, run; on Ubuntu 24.04+ install the AppArmor profile snippet or use the `deb`. `deb`: `sudo apt install ./Koda-<v>-<arch>.deb`                                                                                                              |

- Homebrew: when a stable version is published, `rollout.yml` opens a pull request updating the cask in the
  project tap `<owner>/homebrew-koda` (version and SHA-256 of both zips) if `HOMEBREW_TAP_TOKEN`
  exists; the caveats of an unsigned version print the quarantine step. Without the token the step is skipped.
- Moving a platform to the signed track: the first signed release is a normal release. Users on the
  unsigned macOS or Windows build see it in notify mode and install it by hand once; from then on
  they are in install mode. On macOS the code signature changes, so a keychain item bound to the
  old signature may prompt or refuse; L03 defines the vault's recovery path. Nothing else (data
  directory, settings, login item, L26 §5.7) depends on the signature.
- Consequences of the unsigned macOS track, listed on the release page next to the first-launch
  steps: (1) the first launch needs the Gatekeeper override above; (2) updates arrive in notify
  mode and are installed by hand; (3) the ad-hoc code identity changes with every build, so macOS
  privacy grants bound to it — Screen Recording and Accessibility for desktop use — go stale after
  each update: Koda detects this and shows the reset steps (L23 §5.4, state `stale`); (4) keychain
  items may prompt again (L03).

### 5.5 Updates

- Feeds: GitHub Releases of the repository in `package.json#repository`; files `latest-mac.yml`,
  `latest.yml`, `latest-linux.yml`, `latest-linux-arm64.yml` (+ blockmaps for differential
  downloads). One feed file per OS lists every architecture: each architecture is packed on its own runner, and
  `scripts/release/feeds.ts` puts the feeds of both into one. It fails when a file that a feed names is
  absent or has another hash, and when a shipped architecture has no file in it.
  Feed files carry `stagingPercentage` (§4.2).
- Where main looks (R5453). `stable`: `releases/latest/download/<feed>` and its `.minisig`. `beta`:
  `releases/download/beta-feed/<feed>`. `beta-feed` is one lasting pre-release that holds feeds only.
  It gets each beta version and each stable one, signed again with the channel `beta`, so a person on
  `beta` also gets a stable version that is newer. When it does not exist yet the answer is 404: there
  is no beta version. That is "none found" (`up-to-date`), it goes to the log only, and no person sees
  an error every six hours. A person on `stable` never asks that address. The files of a version are
  always at `releases/download/v<version>/<name>`. A name has the form of §5.1 and no path, `-preview`
  is allowed, and `-unsigned` only in `notify`. A feed without a file for the system that asks is
  `update.verify_failed`.
- Mode per artifact (build manifest `updateMode`):

  | Mode      | Artifacts                                                             | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                |
  | --------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `install` | signed macOS zip/dmg installs, signed Windows NSIS installs, AppImage | `electron-updater` fed only main's verified copy of the feed through a provider that reads it (the updater never fetches the feed itself): `autoDownload = updates.auto`; `autoInstallOnAppQuit = updates.auto` except AppImage, where it is off and main arms the install only after its checks below pass; `allowDowngrade = false`; `allowPrerelease = (updates.channel === 'beta')`; staging honoured by the updater |
  | `notify`  | unsigned macOS and Windows builds, `deb`, portable runs               | main's own checker fetches the same feed file and its `.minisig`, verifies the signature against `releasePublicKey`, applies `stagingPercentage` with the rollout bucket and the channel rule, and offers `available` with `pageUrl` = the release page; nothing is downloaded or installed                                                                                                                              |
  | `off`     | dev builds                                                            | no checks                                                                                                                                                                                                                                                                                                                                                                                                                |

- Check at launch + 30 s, then every 6 h (fixed, not user-visible); beta tags
  `vX.Y.Z-beta.N` are offered only with `updates.channel = 'beta'`.
- Verification in install mode: electron-updater checks the SHA-512 from the feed; on macOS and
  Windows it also checks that the code signature matches the running app's publisher (Squirrel.Mac;
  `publisherName` on Windows). In every mode (edge3#23, edge4#19) main first fetches the feed file
  and its `.minisig` and verifies the signature and its freshness (below) against
  `releasePublicKey` before the updater or the notify checker may use the feed (an unsigned,
  wrongly signed or replayed feed ends in `error`, `update.verify_failed`). The updater and the
  checker consume exactly the bytes main verified: in install mode a custom provider hands
  `electron-updater` main's verified copy and the updater issues no feed request of its own, so a
  server that answers a second request with a different feed changes nothing (round 8). For AppImage, in
  addition, after the
  download main requires the file's SHA-512 to equal the one in that verified feed **and** the
  AppImage's own minisign signature to verify, and its trusted comment
  (`koda <version> <arch|all> <file name>`, the form of §5.7, written by `release.yml`) to name the
  feed's version and the downloaded file's name; then main arms the install (AppImage has
  `autoInstallOnAppQuit` off, so nothing installs before these checks pass). Any mismatch discards the file
  (`update.verify_failed`). This binds the version: an older genuine AppImage offered under a newer
  version number is refused.
- Three guards around the library (R5457). On Windows `electron-updater` takes an installer that nobody
  signed when the package has no `publisherName`, so such a package installs nothing
  (`update.verify_failed`). Koda never sets the library's `channel`, because that allows an older
  version. An AppImage is replaced by Koda, never by the library, which deletes the running file before
  it moves the new one: Koda puts the new file beside the old one, checks it, writes it through and gives
  it the name in one step.
- **Feed freshness (edge4#19).** Every feed `.minisig` carries the trusted comment
  `koda-feed <channel> <version> <feedSeq>` (`channel` = `stable` | `beta`). `feedSeq` is the
  signing time in Unix seconds (UTC), so it is also the feed's `signedAt`; nothing else stores it,
  and no release asset carries it (edge5#12: a replaceable asset could be swapped for an older signed
  one and make the next legitimate feed carry a lower value). It is strictly increasing per channel
  across every feed ever signed (release, each rollout step, halts and re-signs): `rollout.yml` reads the trusted comment of the feed they are replacing (its `.minisig` verified)
  and refuses to sign when the new value is not above that feed's `feedSeq` (also for a second signing within
  the same second). The client accepts a feed
  only when the trusted comment parses, its `channel` and `version` match the feed's content, and
  `feedSeq` is **≥** the highest value it has accepted for that channel (stored by main in
  `userData/update-state.json`, written after acceptance; equal is allowed so a re-fetch of the same
  feed works); a lower `feedSeq` is `update.verify_failed` and the feed is not used. So a 10 % or
  100 % feed re-uploaded after a halt at 0, or an older version's feed, is refused by every client
  that has seen the newer one. A verified feed whose `feedSeq` (its signing time) is more than 45
  days before now is still used, but About shows "Update information may be out of date";
  `rollout.yml` runs on a monthly schedule that re-signs the latest feed of each channel with a new
  `feedSeq`, so this notice appears only when the project has stopped signing.
- Install: `quitAndInstall` only through the L01 quit gate: with active runs the user sees "N
  agents are working — Stop agents and update / Restart when idle". "When idle" installs as soon as no
  run is active: the window keeps the wish and asks again when the number of working agents changes and
  every 15 s. The wish ends with the window or when a newer version takes the place of this one. The
  Core checks for active runs, and main checks once more, where an unknown activity counts as active.
- Data: the first launch of a new version backs up the database before migrating (L02,
  `backups/pre-update-<fromVersion>-<ts>`); a database from a newer version is refused (L01). A version
  without a migration has no copy and no "Go back": the version before it only has to be installed again
  (L02 §5.8).
- **Guided recovery from a bad release** ("Restore the pre-update backup and reinstall vX"), offered
  by the L01 safe-mode screen after a crash loop and by the "database is newer" screen:
  1. Koda states what is lost: everything written since the update (messages, runs, tasks,
     settings changes), with the update time and the backup's size.
  2. On confirmation the Core restores the pre-update backup (L02 `storage.restore`), keeping the
     current database as `backups/rolled-back-<version>-<ts>` (not deleted), and main writes
     `rolledBackFrom: <version>` to `userData/update-state.json` (main's file, outside the database,
     so the restore keeps it); §4.1 then never offers that version again automatically.
  3. Main opens the release page of the previous version (`pageUrl` of `previousVersion`) and shows
     the per-OS reinstall steps; in install mode the user installs it by hand, because
     `allowDowngrade` stays false for automatic updates.
  4. The older version starts on the restored database (schema ≤ its own).

  The swap happens at the start of a Core, before any database is open, because the Core of the bad
  version may never come further (R5289). Main leaves `restore-request.json` with
  `{ op: 'go-back', backup, leaving }` in the data folder and starts the Core once. The Core keeps the
  database, puts the backup in its place and, since its own migrations would change that backup again,
  ends with exit code 76 instead of opening it. Main then opens the page, shows the steps and quits. The
  same steps stand there when the version that was left is started again, with "Keep this version" as the
  other way. The marker is written before the request. It goes when the request cannot be written, when
  the person keeps this version, and when a version newer than the marker runs. A
  Core whose newest migration is the one of the backup has nothing to change and goes on.

### 5.6 `koda-core` bundles for remote hosts

| Bundle                                          | Node                                                                                                                                                                                                                                | Natives                                                                                                                                                                                                                | Archive                                 |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `linux-x64`, `linux-arm64` (glibc)              | Node 24.x official binary                                                                                                                                                                                                           | `linux-x64`: compiled inside a Debian 11 container (glibc 2.31). `linux-arm64`: compiled by Zig against the headers of glibc 2.31 (R5283). A file that asks for a newer symbol fails the build                         | `.tar.gz`                               |
| `linux-musl-x64`, `linux-musl-arm64` (Alpine …) | Node 24.x for musl: x64 from nodejs.org, arm64 from the project's unofficial-builds site, which signs nothing (§5.10). `lib/` brings `libgcc_s` and `libstdc++` of Alpine, and only this Node finds them (R5284)                    | compiled by Zig, `sqlite-vec` too (R5283); no `onnxruntime`, which nobody publishes for musl, so no local embeddings                                                                                                   | `.tar.gz`                               |
| `darwin-x64`, `darwin-arm64`                    | Node 24.x official binary; `koda-disclaim` lies beside it, and without it there is no bundle (R5062)                                                                                                                                | the published ones of each package (R5283); `darwin-x64` has no `onnxruntime`                                                                                                                                          | `.tar.gz`                               |
| `win32-x64`, `win32-arm64`                      | Node 24.x official `node.exe`; `koda-winsup.exe` lies beside it (R5282)                                                                                                                                                             | the published ones of each package (R5283); nobody publishes `sqlite-vec` for arm64, so that one searches by words only                                                                                                | `.zip` (unpacked with `Expand-Archive`) |
| `portable` (any other host, opt-in)             | none: runs on the host's own Node of the pinned major, which the user installed (FreeBSD `pkg`, …) and which has to know `serialize` of `node:sqlite`; L24b offers it only after the user confirms that Koda does not pin that Node | none: `node:sqlite` stands behind the interface of `better-sqlite3`, the host's `script(1)` behind `node-pty`, and `sharp` runs as WebAssembly (R5285). It has no search by meaning, no local embeddings and no canvas | `.tar.gz`                               |

- Each bundle = Node (except `portable`) + the Core ESM bundle + its natives →
  `koda-core-<version>-<os>-<arch>.<ext>`. The repository's `engines.node` stays `>=22` (R16): the
  bundle ships its own Node 24, tests and headless development run on Node 22+.
- `pnpm bundle:host <target> …` builds them and gives the same bytes for the same commit. One Linux computer
  with Docker builds all eight. macOS and Windows need the helper of their system from its job. The check at the end reads the archive itself: the
  system and processor in the header of every program, the newest glibc symbol, no link, no path that
  is there twice, no hook of the test build and no folder of the build computer. A program for another system
  is left out while the bundle is made, and one that is still there fails it.
- The `ssh` CI job builds `linux-x64` twice and starts it on Debian 11 as a plain user without a
  network (R4656). Then a desktop installs it over OpenSSH, runs an agent on it, restarts the host and
  updates it. `ssh-musl` does the same with `linux-musl-x64` and Alpine. `host-bundles` builds the other
  six, and `host-bundles-start` starts those files on their own system (R5286).
- `SHA256SUMS-core` lists them and is signed (§5.4); the desktop's build manifest pins each
  file's SHA-256 and size (L24b verifies before unpacking).
- The official Node binaries inside `koda-core` bundles are verified as in §5.10 (`SHASUMS256.txt`
  and its OpenPGP signature against the committed Node.js release keys) before pinning.
- On a signed track the helpers in a bundle have the signature of the project (§5.4). `node.exe` keeps the one
  of the Node.js project. The natives of a bundle are covered by the pinned SHA-256 on both tracks (R31).
- The same bundle serves the headless mode used for development (`pnpm core:headless`).
- The `ssh` CI job installs the real tarball in the OpenSSH container and runs S11 (and S12 once
  M10 phase 2 starts, R29); the `ssh-windows` job does the same with the `win32-x64` zip against
  the runner's own OpenSSH Server (L28 §5.3 SSH server fixture (d), scenario S16); `ssh-musl` runs S11 against an
  Alpine container.

### 5.7 CI workflows

ADR 0206 has the reasons. `ci.yml` runs for a push to `main`, for a pull request and for a person. A
pull request is checked on its merge ref (`refs/pull/N/merge`), because the branch of a fork is not in
this repository, or is another one with the same name (R5714). A new commit there ends the run of the one
before it. A run of `main` is never stopped.

**What a change touches.** The job `changes` reads the files of a pull request and names areas
(`scripts/ci/changes.ts`). Each other job asks for one. `main` and a run by hand have all of them.

| Area           | Touched by                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| none           | documents in the root, `docs/` but for the folders of the next row                                                        |
| `unit`         | `docs/spec`, `docs/research`, `docs/testing` and the other workflows, which unit tests read; and everything below         |
| `app`          | the screens (`src/renderer`, `e2e`); and everything below                                                                 |
| `core`         | every other path, also one that no rule knows                                                                             |
| `package`      | the lockfile, `package.json`, patches, helpers, resources, the scripts of the packages and of the bundles, the smoke mode |
| `dependencies` | the lockfile, every `package.json`, the audit and its exceptions                                                          |
| all            | `ci.yml`, `.github/actions`, `scripts/ci`                                                                                 |

**`.github/workflows/ci.yml`**

| Job                  | Runs on                                                 | What it does                                                                                                                                                                                         | Area      |
| -------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `static`             | Linux                                                   | `format:check`, `check:static` (types, lint, spec coverage), the production build; `audit:prod` for `dependencies`                                                                                   | always    |
| `unit`               | Linux, in 3 parts                                       | every unit, property and headless test, with the sandbox and a browser                                                                                                                               | `unit`    |
| `unit-systems`       | macOS and Windows, in 3 parts each                      | the same for the Core and the relay. The screens run in jsdom, which is the same everywhere                                                                                                          | `core`    |
| `contract`           | Linux                                                   | the contract suite on the mock Core and the real one, and the bundle checks (L30 §10 #1)                                                                                                             | `app`     |
| `e2e-web`            | Linux                                                   | Playwright and a11y on the mock Core, `@core-flow` tests on a real one, the app of the phone (L28 §5.1)                                                                                              | `app`     |
| `e2e-electron`       | Linux (xvfb), macOS, Windows                            | the real app (L28 §5.6), with `--no-sandbox` on Linux. What needs an X server or a POSIX shell is skipped where there is none                                                                        | `app`     |
| `perf`               | ubuntu-24.04                                            | L27 suite: counter gate, timing report. `perf-trend` writes the alarms, on `main` only                                                                                                               | `app`     |
| `helpers`            | Linux                                                   | builds the programs for Linux and Windows hosts of both processors (§5.2) and tests them, also with the sanitizers                                                                                   | `core`    |
| `helpers-systems`    | ubuntu-24.04-arm, Windows x64 and arm64                 | tests those very files on the real system                                                                                                                                                            | `core`    |
| `helpers-macos`      | macOS                                                   | builds and tests `koda-disclaim` and the others for a Mac                                                                                                                                            | `core`    |
| `ssh`                | Linux                                                   | checks the pins of Node, builds the `linux-x64` bundle twice, starts it on a plain Debian 11, then runs every test of hosts against the OpenSSH container, with and without the installed Core (L28) | `core`    |
| `ssh-musl`           | Linux                                                   | the `linux-musl-x64` bundle on a plain Alpine, then the Alpine OpenSSH container: S11 with and without the installed Core, a restart of the host and an update                                       | `core`    |
| `ssh-windows`        | Windows, for PowerShell 5 and 7                         | the OpenSSH Server of the runner, the `win32-x64` bundle, the Windows SSH leg (L28) against `localhost`                                                                                              | `core`    |
| `host-bundles`       | Linux                                                   | builds the other six bundles with the helpers of their jobs; starts `portable` on Debian 11 with Node 24                                                                                             | `core`    |
| `host-bundles-start` | ubuntu-24.04-arm, macOS arm64 and x64, windows-11-arm   | unpacks and starts the others where they belong (R5286)                                                                                                                                              | `core`    |
| `package-smoke`      | macOS, Windows and ubuntu-24.04, each for x64 and arm64 | `pnpm package` for the processor of the runner, then starts the packaged app with `--smoke`, installs it and takes it away                                                                           | `package` |
| `deb-newest-ubuntu`  | the newest Ubuntu                                       | the `deb` of ubuntu-24.04 with the restriction of user namespaces on (R5671)                                                                                                                         | `package` |
| `ci`                 | Linux                                                   | fails unless each job above ended with success or was not needed. The one required check                                                                                                             | always    |

**The other workflows.** `codeql.yml` reads the app, the C programs and the workflows for security holes, in
every pull request, on `main` and once a week. `smoke.yml` calls real vendors (L28 §5.8). `soak.yml` runs
`W-soak` once a week (L27, B27). `integrations.yml` asks the vendors of the catalogue once a week (L16).

**Rules for every workflow**, which `test/lint/ci-workflow.test.ts` holds: an action of others comes by its
commit, with its version next to it; a workflow has no right by itself, and each job names its own and a
time limit; a checkout leaves no token behind; a workflow that a pull request starts reads no secret, and
writes nothing but the result of CodeQL.

The runner labels are GitHub-hosted labels published at the time of writing; the M0 CI spike
confirms each is available to the repository. If an architecture's native runner is not
available, that architecture is still built (cross-compiled: electron-builder targets it, natives
are prebuilt or cross-compiled) and its smoke runs under emulation where one exists (Linux arm64
with `qemu-user` on x64, macOS x64 under Rosetta on arm64; Windows arm64 has no emulation on x64
runners, so its smoke runs the x64-emulated parts only). Such an artifact is published with
`-preview` in its name and a line on the release page ("built and tested under emulation"), so
users can choose it knowingly; the next release with a native runner drops the suffix.

A job that makes a package installs without the cache of pnpm, which also keeps what another job
compiled. A terminal module compiled on a newer Ubuntu does not load on an older one (R5619).

Common steps:

- **Checkout:** `actions/checkout`, without its token in the files. `release.yml` takes the whole history with
  the tags, because the release notes need what came since the tag before.
- **Set up:** `.github/actions/setup` has pnpm, Node 22 (the promise of `engines.node`, R16) and the
  packages of the lockfile, with Chromium or Electron where a job asks for it. `host-bundles` starts `portable`
  on Node 24. A job that may write lets no package run a script.
- **Sandbox:** every Linux job that starts Electron or bubblewrap first uses `.github/actions/sandbox`. It
  sets `kernel.apparmor_restrict_unprivileged_userns=0` (Ubuntu runners restrict unprivileged user
  namespaces) and unloads the profile of a newer Ubuntu for `bwrap`. The run of the installed `deb` turns it on again.

`--smoke` mode (main process flag, `src/main/smoke/`, test of the real packaged artifact) runs these
steps one after the other, also after a failure, and prints one JSON report. A step that hangs or a
module that ends its process is named. The run has 60 s and exits 0 or 1.

1. The build manifest is of this build, and it is no test build. The fuses are read back, with ASAR
   integrity on. A window does not open DevTools.
2. The Core starts with an empty data directory, runs every migration and answers a call.
3. A process of its own loads each native module and each package that the build trims, and uses it
   once: a KNN query of `sqlite-vec`, a decoded picture, a table. It also starts the probe of the
   sandbox (L09 §5.10), and where that is active it runs one command in it, which may write nothing.
   `unavailable: userns_restricted` is an answer of the system and passes, but not for the installed `deb`
   (`--confined`). A sandbox whose own files do not start fails.
4. A terminal of the PTY host echoes, and its end takes a background job along (R4085).
5. The driver process answers and moves nothing. On Linux it also starts as on Wayland, with a socket
   of the smoke run as the session bus, and speaks to it (R5408). On macOS main loads the Keychain addon
   and asks for an item that nobody has. The bundled `rg` starts.
6. The parts of the package are compared with `missingParts`. Each helper for this system has the size
   and hash of the manifest and runs its `selftest`.

It uses temporary folders and a mock keychain, sends every request to a closed port of this computer
and deletes what it made. `--smoke-report=<file>` also writes the report to a file, because a program
with windows has no output on Windows. `pnpm package:smoke` (`scripts/package/smoke.ts`) is what CI
starts. It gives the app a home folder of its own, checks that the app leaves nothing in it, and adds the
checks from outside: binaries, fuses and the size of each installer (R5268). On
Linux it runs a second time on the installed `deb` (`--installed /opt/Koda --confined`), on the Ubuntu that
built it and on the newest one (job `deb-newest-ubuntu`, R5671). Not yet: the signature checks of the signed
track (`codesign`, `spctl`, `signtool`).

**`.github/workflows/release.yml`** — on tag `v*.*.*` (betas `v*.*.*-beta.*` too). Every step that decides
something is a line of `scripts/release` or `scripts/package/publish`. One test reads the workflow and runs all
of it in one process on fixtures, up to the draft (`test/vite/release/dry-run.test.ts`). `docs/release.md`
tells the owner what to set and what to do.

1. `check` (environment `release`): full clone with tags. The tag equals `package.json#version`, the release
   key is there, it signs, and the public key in `KODA_RELEASE_PUBLIC_KEY` is its pair and stands in the
   README. The tracks are found (§5.4). Nothing is built before this.
2. The helpers of every host (§5.2), signed where there is a track for it. Then one Linux job checks the pins
   of Node, fetches and verifies the managed runtimes and Chromium (§5.10), and builds the bundles (§5.6)
   and the relay with its phone app (L24 §5.8, R51). It hands their hashes to the packing jobs.
3. One packing job for each system and architecture on its native runner. It signs per track, starts the
   package with `package:smoke` and hands over its files, its manifest and the outcome.
4. `release` (environment `release`, the only job that writes to the repository): a package whose smoke run
   **failed** is left out, the job reports it, and the page of the release says so. A job that hands over
   nothing stops the release. One that was started under emulation gets `-preview`. The feeds are merged
   (§5.5) with `stagingPercentage: 10`.
5. `SHA256SUMS`, `SHA256SUMS-core` and the signatures (§5.4). Then `scripts/package/publish check` compares every
   file with the manifests, and `feeds` reads every feed as an installed Koda does.
6. A statement of GitHub about where the files come from (`actions/attest` over `SHA256SUMS`), so that
   `gh attestation verify` works. It comes on top of our own signature. The release goes on without it, and
   its page then does not mention it (R5482).
7. A **draft** GitHub Release with installers, block maps, feeds, core bundles, the relay, the mirror archives
   (§5.10), the build manifests, checksums and signatures. Its page has the changes grouped by area, the
   packages that are missing or a preview, the first-launch steps for each unsigned platform and how to check
   a download. A person edits and publishes it.

The release notes come from `scripts/release/notes.ts`, which reads `git log` since the tag before. `git-cliff`
cannot open a repository with SHA-256 object ids (R5475).

Two steps of the plan are done by hand (R5483). The migration fixture `test/fixtures/db/v<schema>.sqlite`
(L28 §5.7, written by `node scripts/db-fixture.mjs`, R5529) needs a pull request from a job that could
then write to branches. The performance run on `ref-mac` and `ref-win` (L27 §5.1) needs two computers that
the project does not have. The job `perf` runs the same suite on hosted runners, and its table is indicative
only (R5510).

Minisign trusted comments: every `.minisig` except a feed's carries
`koda <version> <arch|all> <file name>`; feeds carry the `koda-feed` comment of §5.5. So a
signature cannot be reused for another version.

**`.github/workflows/rollout.yml`** (edge3#24) — in the `release` environment (required reviewer). It changes
feeds and their signatures and no other file of a release. It has three ways in:

- `workflow_dispatch` with `version` and `percentage` (0–100). It refuses a version that is not the latest
  published one on its channel, sets `stagingPercentage` and signs again. Percentage 0 halts (§4.2) and 100
  completes the rollout.
- `release: published`. A draft can be days old, so its feeds are signed again with the date of now. This is
  also when the feeds of the beta channel get the version, the image of the relay goes to `ghcr.io` with the
  archive of this release inside, and the cask is proposed (§5.4). The relay is on no npm registry, because
  the project has no account there (R5483).
- A monthly `schedule`, which signs the feeds of both channels again unchanged (edge4#19). It waits for the
  approval of the environment like every other run.

A feed goes to two places (R5481): the release of the version, and `beta-feed` when no newer version of any
channel exists. Before it signs a feed again, the job checks the signature of the old one, and it writes a
`feedSeq` (the signing time) only when it is above the old one (edge5#12). `beta-feed` is made on the first use.

The rules of all four workflows have a test (`test/vite/release/rules.test.ts`): an action is taken by its
commit, no right is given at the top, a secret is only in the environment of one step of a job of the
environment `release`, no text of a person becomes part of a script, no cache is read, no pull request
starts one, and a run is never cancelled half way.

**`.github/workflows/integrations.yml`** — every Monday and by hand: the packages of the local servers and what
the vendors say in public (L16 AC 14). A difference opens one issue, and later ones are comments in it while it
is open (R5485). It holds no key and changes no file.

**`.github/workflows/pages.yml`** — publishes `site/` (including `site/oauth/client.json`, L16) to
the project's Pages site on pushes to `main` that touch `site/**`, after it compared the document with
`KODA_CIMD_URL`; a test in `check` fails if
`client.json`'s `redirect_uris` contain anything but loopback URIs (L16).

### 5.8 Versioning

- App version: SemVer in `package.json`; tags `vX.Y.Z`; betas `vX.Y.Z-beta.N`. Before 1.0, a minor
  bump may carry breaking changes to data handled by migrations.
- `CONTRACT_VERSION` (L00 §4.3) is separate SemVer: major = incompatible RPC change (remote
  clients and remote Cores refuse to connect, except the frozen `system.*` subset L01 defines),
  minor = additive.
- Schema version = the latest applied migration id (timestamped, L02); stored in the database and
  the build manifest.
- `koda-core` version = app version; the desktop installs exactly its own version on hosts (L24b
  owns skew and rollback rules).
- The subject of a commit is `area: what changed` (`core/db: add migration runner`), as `AGENTS.md` asks. The
  release notes group by that area. A subject without one goes under "other" (R5475).
- Build-time constants injected by electron-vite `define`: `__KODA_VERSION__`, `__KODA_COMMIT__`,
  `__KODA_BUILD_DATE__`, `__KODA_CHANNEL__`, `__KODA_TEST_HOOKS__`. Track and update mode are read
  from the build manifest, which the packaging step writes after track detection.

### 5.9 Crash reports and diagnostics

#### 5.9.1 Local

- Electron's Crashpad writes minidumps to `userData/Crashpad` with Crashpad's own upload disabled
  (`uploadToServer: false`) in every build: a minidump can hold memory fragments, including
  conversation text, so it never leaves the machine except in an export the user asks for. The
  Core and utility processes log uncaught errors to the local log (L01). The line of the Core has
  the type, the code and Koda's own frames, and not the message (R5364).
- `app.exportDiagnostics` writes `koda-diagnostics-<ts>.zip` to the chosen folder: `app.about`
  output, the last 3 days of logs passed through the L03 secret redactor with the home folder
  replaced by `~` (in each file the values are cleaned before they are written as JSON, because a
  quote or a line break in a secret has another form in the text of JSON, R5728; the home folder
  of Windows also with its short name, `ANASOU~1`, and as Git Bash, WSL and Cygwin write it,
  `/mnt/c/Users/…`, R5729), `perf.slow` with the marks and samples (L27), and, only with
  `includeCrashDumps` and after a system dialog, the minidumps of the last 7 days (R5365).
  Minidumps are copied as-is and are **not redacted**: the option's text (message key
  `privacy.export_dumps_risk`) says dumps "can contain passwords, API keys and conversation text
  and are not redacted", and the option is off by default.
- Crash dumps older than 30 days are deleted at launch.
- "Open crash reports folder" shows `userData/crash` through `app.revealPath` (L26 §3).

#### 5.9.2 Opt-in crash upload (R65)

Off by default in every build. Settings › Privacy › "Send crash reports" (`diagnostics.crashUpload.enabled`,
local-only) with an endpoint field (`diagnostics.crashUpload.endpoint`, a Sentry DSN). The project
may publish a default DSN in a release's build manifest (`crashDefaultDsn`); the field shows it,
and the user can replace it with their own Sentry or Sentry-compatible server (GlitchTip, a
self-hosted Sentry). Turning it on shows exactly what is sent (the list below) and an example
envelope.

**What is sent** — one Sentry envelope per crash or uncaught Core error, built by Koda (not the
Sentry SDK's default integrations, which collect more):

| Field                    | Content                                                                                                                                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `event_id`, `timestamp`  | new ULID-derived id, time of the crash                                                                                                                                                                                                                        |
| `release`, `environment` | app version, track and channel                                                                                                                                                                                                                                |
| `contexts`               | OS name and major version, architecture, Electron and Node versions, process kind (`main`, `core`, `renderer`, utility name), uptime bucket                                                                                                                   |
| `exception`              | error type, the catalogued `KodaError` code if any, and a stack trace of **Koda's own frames** (function, module path inside the app, line, column); message text is dropped unless it is a catalogued code; third-party frames keep only module and function |
| native crashes           | from the minidump, Koda builds only the crashing thread's symbolicated stack (module names and offsets) on the machine; the minidump itself, registers and memory are never sent                                                                              |
| `tags`                   | `contractVersion`, `schemaVersion`, safe-mode flag                                                                                                                                                                                                            |

**Never sent:** message, prompt, tool, file or memory content; paths outside the app; user,
agent, project or host names; ids of rows; IP-derived data Koda controls (Koda sends no user id,
and the envelope sets `user` to none; the receiving server still sees the connection's IP, which
the Privacy text says). Breadcrumbs, request bodies, screenshots and the SDK's default
integrations are off.

**Path.** On crash, main (for native crashes at next launch) or the Core writes the scrubbed
envelope to `crash/outbox/` — the scrubber is an allow-list builder, not a redactor, and a canary
test proves content cannot reach it. A sender in main sends **only** the sanitised envelopes in
`crash/outbox/`: it never reads `Crashpad/`, minidumps, logs or any other file, so nothing that did
not pass the scrubber can leave the machine. It posts each outbox file to the DSN's envelope
endpoint over HTTPS (proxy per L03), at most 10 per hour, and deletes each after a 2xx;
failures retry with backoff for 30 days, then the file is dropped. Turning the setting off deletes
the outbox. The endpoint must be `https:` (a loopback `http:` endpoint is allowed for local
testing).

**Details** (R5369–R5371). The outbox holds at most 50 files, each written under another name first
and readable only by its person; when it is full, the first reports stay. The sender looks at a file
only when it has the form that the builder writes, follows no redirect, waits after a failure from
one minute up to six hours (or as `Retry-After` says), and does not hold the other reports back for
one that is refused. `crash/state.json` exists while the setting is on: since when, the last runs
with their versions and the numbers of their Cores, the dumps that were read, and the last sends. A
crash from before the switch was turned on is never read. Without an address the reports wait.
Turning the setting off ends a send that is on its way and deletes the outbox and this file.

### 5.10 Managed runtimes (R66)

The managed Node.js and `uv` that L15 §5.17 installs after consent (and L24b §5.34 on hosts) are
not packaged in the installer; the app carries only their pins.

- **Pins.** `resources/managed-runtimes.json` (input to the build manifest's `managedRuntimes`):
  for `node`, the current LTS line's exact version, except on Linux with glibc, where it is the
  version of the host Core (§5.6), because Node 26 needs `libatomic.so.1` there and a plain server
  lacks it (R5096); for `uv`, an exact release; per `<os>-<arch>`
  (the desktop platforms plus every host platform of §5.6, musl included) the vendor URL, size and
  SHA-256. Updated by a pull request like any dependency (Dependabot-style job weekly); a major
  version change of `node` is called out in the release notes because users re-consent (L15).
  The two additional macOS 13.0–13.4 records have `compatibility: 'macos-13.0-13.4'`.
  They use the supported Node 22 line because both newer lines require 13.5. Include
  these archives in release checks and review compatibility before the end of support.
- **Verification in CI.** `scripts/package/publish` holds the steps, and its test runs them on a release of
  fixtures (R5287). The `release.yml` step 2 downloads every pinned archive, checks Node's
  `SHASUMS256.txt` and its OpenPGP signature against the Node.js release keys committed in
  `resources/keys/nodejs/` (from `nodejs/release-keys`; `SOURCE.txt` there names the commit) with `gpgv`,
  which asks no key server, checks `uv`'s published `.sha256` files and its GitHub artifact
  attestation (`gh attestation verify`), and fails if any SHA-256 differs from the
  pin. Musl Node archives come from unofficial-builds and are checked against that site's
  `SHASUMS256.txt` (no signature exists; the pin is what the desktop trusts). The two archives for
  Linux x64 are then installed on a plain Debian 11 and started:
  `src/core/hosts/install/managed-runtimes.ssh.ts` with their folder in `KODA_RUNTIME_ARCHIVES`.
- **Mirror.** The same step writes the addresses of the copies into `managed-runtimes.json` before the app is
  built, because the Core has that file inside. The verified archives are attached to the GitHub Release as
  `runtime-<kind>-<version>-<os>-<arch>.<ext>` (`mirrorUrl`), so an install still works if the
  vendor URL moves; both URLs are checked against the same SHA-256.
- **Python.** `uv` downloads its own python-build-standalone builds; the managed `uv`'s embedded
  hashes are what verify them (L15 §5.17). Koda pins the Python minor in
  `managed-runtimes.json` (`uv python install <pin>`).
- **Licences.** Node.js (MIT plus bundled licences) and `uv` (MIT/Apache-2.0) notices are added to
  `THIRD_PARTY_NOTICES.txt` because Koda redistributes them through the mirror.
- **Browser builds (edge4#18).** The Chromium archives L23 §5.1 installs are pinned the same way:
  `release.yml` step 2 downloads Playwright's Chromium archive for every desktop and host platform
  (§5.6) at the revision pinned by the bundled `playwright-core`, records `{ platform, revision,
url, mirrorUrl, size, sha256 }` in the build manifest's `browserBuilds`, and attaches each archive
  to the release as `browser-chromium-<revision>-<os>-<arch>.zip` (`mirrorUrl`). Playwright
  publishes no checksums, so the pin is the hash CI saw over HTTPS at release time, and a later
  download that differs from it is refused (L23 §5.1, `computer.install_failed`). Windows on ARM gets
  the x64 build, as Playwright itself installs it there (R5288). A platform for
  which Playwright publishes no build has no entry, and L23 offers only the `chrome`/`msedge`
  channels there. Chromium's licence notices are added to `THIRD_PARTY_NOTICES.txt` because the
  mirror redistributes it.

### 5.11 Uninstall

| Installer             | What the uninstaller removes                                                                                                                                                                                                                                                                                   | What stays                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Windows NSIS          | the app; the login item; the Task Scheduler tasks under `\Koda\` (the L18 wake task); the `koda://` protocol registration                                                                                                                                                                                      | the data directory (removed only when the user ticks "Also delete my Koda data"; see below) |
| macOS (drag to Trash) | macOS runs no uninstall hook. The L18 wake entry is one-shot (`pmset schedule wake` at one time), so at most one stale wake remains and expires by itself; Settings › Privacy & data › "Remove Koda from this Mac" cancels it, removes the login item and offers the data wipe before the user deletes the app | data directory unless wiped                                                                 |
| Linux `deb`           | `prerm` removes the desktop entry and the protocol handler; there is no wake timer on Linux (R4271)                                                                                                                                                                                                            | data directory                                                                              |
| AppImage              | nothing to run; the same in-app "Remove Koda from this computer" does the clean-up above                                                                                                                                                                                                                       | data directory unless wiped                                                                 |

**How an installer reaches the Core (round 8).** An NSIS script cannot run Core procedures, and
after the files are removed nothing can. So the uninstaller, before removing files, runs the
installed binary as `Koda.exe --prepare-removal [--wipe-data]`: a main flag that starts one
Core in safe mode without a window (with the main bridge, so wake, login-item and anchor steps work; L01 §3.6), calls `app.prepareRemoval` with the user's choice (`wipeData` runs `revokeAll` and then
the L02 wipe), prints the steps and exits within 60 s. When `revokeAll` could not take everything
back, the data stays for a second try (R5366). On failure or timeout the uninstaller says
the data folder was left in place and where it is. The same flag (without `--wipe-data`) serves the
`deb` `prerm` to remove the login item.

The question of the Windows uninstaller is a page of its own with the folder and an unticked box.
The helpers of Koda are the same `Koda.exe` and end a little after it, and Windows deletes no program that
runs. So the script tries for up to 20 s until the program is gone, and ends what is left of Koda after 5 s,
before it goes on to the data and the other files.
Without a window (`/S`) the data stays unless `--wipe-data` is given, and exit code 2 says that the
clean-up was not whole. The script also takes the task, the login item and the `koda://` entry
itself, for a Koda that could not; that entry only while it opens this very program. An update runs
the old uninstaller and changes nothing of this (R5374). The `prerm` runs the flag as each person
who has the login item, and never keeps the package from going (R5375).

Remote hosts are not touched by uninstalling the desktop; their autonomous automations keep
running until their lease ends (`autonomy_max_offline_days`, L24b §5.33.8), and "Remove Koda from
this computer" lists them with what is still owed to each (`hosts.owed`, `HostOwedView`: vault
entries, installs, uninstalls, deferred calls, revocations; L24b §3.1) and offers "Forget all
hosts" first (L24b §5.23), which is part of deleting the data, because nothing else remembers them
(R5377); a host that cannot be reached is listed with `hosts.abandon` and the
orphan timer that will clean it up on its own (L24b §5.23).

### 5.12 Third-party notices (R5476)

`scripts/package/notices` writes `THIRD_PARTY_NOTICES.txt` when a package is made: the packages of the
production tree as the lockfile installed them, and what no `package.json` names (Electron, Chromium,
Node.js, `uv`, the C libraries of the helpers, the list of models, the style reset). Each has its
version, its licence and the text. Software with the same text shares it. The text is sorted and has
no date and no folder of the build computer, so one lockfile gives the same bytes on the same system.

- The licences that may go in are a written list (`licences.ts`). One that is not on it stops the build,
  and so does a package without the text of its licence. The error names the package. A person reads
  the licence and adds the entry, or takes the package out.
- A package that brings no text gets the file of its own repository, kept in `notices/texts/`
  (`texts.ts`). The licence stands beside the name, so a version with another licence stops the build.
- Chromium's notices are long, and Electron writes them: `LICENSES.chromium.html` lies beside the program
  on Windows and Linux and in `Contents/Resources` on macOS. The packing stops without it.
- The bundle of a host and the relay each have a text of their own, about what is in them. The relay
  also hands out the app of the phone, so its text names what the screens are made of.
- The file is a part of the package (`PackagePartSchema`): the build, the package test and `--smoke`
  ask for it. "Third-party notices" in About opens it (L26 §5.10).

## 6. Failure and recovery

| Failure                                          | User sees                                                                                                  | Recovery                                                            |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Update feed unreachable                          | About shows "Couldn't check for updates"                                                                   | next scheduled check                                                |
| Feed answers 404                                 | nothing (logged)                                                                                           | next scheduled check                                                |
| Feed or download signature mismatch              | "Update failed verification"                                                                               | download discarded; retried at next check                           |
| Feed with a lower `feedSeq` than already seen    | "Update failed verification"                                                                               | feed ignored; the next check fetches again (edge4#19)               |
| Feed signed more than 45 days ago (`feedSeq`)    | About: "Update information may be out of date"                                                             | monthly re-sign by `rollout.yml`                                    |
| Chromium archive does not match `browserBuilds`  | "Browser download failed verification" (L23)                                                               | not retried with that pin; next app update brings a new pin         |
| Quit during download                             | nothing                                                                                                    | partial file discarded; next launch checks again                    |
| Install fails (permissions, AV lock on Windows)  | `error` with `update.install_failed` in About; the version that runs stays                                 | "Try again" in About, or the release page                           |
| Crash loop or newer database after an update     | safe mode / "database is newer" screen (L01) with the guided recovery                                      | §5.5 guided recovery                                                |
| Bad release published                            | —                                                                                                          | maintainer halts it (`rollout.yml` with 0) and rolls forward (§4.2) |
| AppImage without user namespaces (Ubuntu 23.10+) | "Koda cannot start safely here" with the page of the ways out (R5659)                                      | the `deb`, a profile for the file, or the sysctl                    |
| Native module fails to load in a packaged build  | caught by `package-smoke` before release                                                                   | —                                                                   |
| Architecture without a native smoke runner       | artifact published with `-preview` and the emulation note (§5.7)                                           | next release with a native runner                                   |
| Managed-runtime archive does not match its pin   | release job fails at step 2                                                                                | fix the pin or wait for the vendor; never shipped with a mismatch   |
| Crash upload endpoint unreachable or rejects     | Privacy row shows "Last send failed" with the HTTP status                                                  | retried with backoff for 30 days, then the envelope is dropped      |
| Musl Node build missing upstream for a release   | the pins in `scripts/host-bundle/node.json` stay at the last version that has every build, for all targets | —                                                                   |
| Notarisation rejected (signed track)             | release job fails with the notary log                                                                      | fix and re-tag                                                      |
| Signing secrets missing for a platform           | that platform's artifacts are built on the unsigned track and published                                    | — (default, R31)                                                    |
| `RELEASE_SIGNING_KEY` missing                    | release job refuses to start                                                                               | add the key                                                         |

## 7. Security

| Threat                                      | Control                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tampered installer or update (signed track) | code signing on macOS/Windows; SHA-512 in feeds; publisher check                                                                                                                                                                                                                                                                                                                                                 |
| Tampered installer (unsigned track)         | HTTPS from GitHub Releases; `SHA256SUMS` signed with minisign and documented verification commands; the user's first-launch override is a deliberate, documented step                                                                                                                                                                                                                                            |
| Spoofed "new version" notice                | notify-mode feeds are accepted only with a valid minisign signature; the download page URL is built from the repository constant, not taken from the feed                                                                                                                                                                                                                                                        |
| Tampered Linux update                       | feed signature verified before use; downloaded SHA-512 must equal the signed feed's; AppImage signature and its trusted comment's version checked (§5.5)                                                                                                                                                                                                                                                         |
| Tampered app files after install            | ASAR integrity fuse; `OnlyLoadAppFromAsar`; on the unsigned macOS track the ad-hoc signature detects modification but not replacement                                                                                                                                                                                                                                                                            |
| Local code injection via env/CLI            | fuses `RunAsNode`, `NODE_OPTIONS`, `--inspect` off; DevTools off in packaged builds                                                                                                                                                                                                                                                                                                                              |
| Supply chain                                | frozen lockfile; `onlyBuiltDependencies` allow-list for install scripts; Dependabot for new versions and security updates, actions by their commit, CodeQL over the code and the workflows; `pnpm audit:prod` in `static`, on `main` and when a change touches a package: a high or critical advisory in a production dependency fails, except one of the list in `scripts/audit-exceptions.json` (criterion 22) |
| Release secrets leak                        | secrets only in the `release` environment with required reviewer; not exposed to PR workflows                                                                                                                                                                                                                                                                                                                    |
| Crash data leaving the machine              | upload only after the user turns it on; an allow-list envelope builder (never a redactor) with a canary test; minidumps never uploaded; export is explicit, logs redacted; dumps opt-in and unredacted (§5.9)                                                                                                                                                                                                    |
| Crash endpoint spoofing                     | the endpoint is a setting changed only from the local desktop; `https:` required; the envelope holds nothing worth stealing by design                                                                                                                                                                                                                                                                            |
| Tampered managed runtime or host helper     | pinned SHA-256 in the build manifest inside the app; CI verifies the vendor's signed checksums before pinning; mirror checked against the same pin (§5.10)                                                                                                                                                                                                                                                       |
| `Koda Desk.app` on a Mac host is changed    | one hash over its files, modes and signature; the Core compares it before each start of the app and starts no other one (L24b §2.6); on the signed track macOS checks the signature as well, on the unsigned one a changed app loses the permissions of the person                                                                                                                                               |
| Remote host runs a tampered core            | pinned SHA-256 + signature verification (L24b)                                                                                                                                                                                                                                                                                                                                                                   |
| OAuth client document altered               | `pages.yml` publishes only from `main`; CI check on `redirect_uris` (L16 owns the document and its review rules)                                                                                                                                                                                                                                                                                                 |

## 8. Performance

- Installer ≤ 200 MB (§5.1); installed app start budgets per L27 (B1–B3).
- V8 snapshot/code cache for the renderer; the Core bundle is a single ESM file (tree-shaken) to
  cut module resolution time.
- Differential updates via blockmaps keep typical update downloads ≤ 30 % of the full size
  (install mode).

## 9. UI mapping

| UI                                              | Change                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings → About                                | `updates.status` drives the "Check for updates" row (replaces the simulated 1.4 s timer); install mode: "Restart to update"; notify mode: "Download" (`updates.openDownloadPage`) with the first-launch note; track shown next to the version; channel and auto-update rows (L26)   |
| Settings → Privacy                              | "Koda sends no usage data. Crash reports are sent only if you turn them on"; "Send crash reports" switch with the endpoint field, "What is sent" and an example envelope (§5.9.2); Export diagnostics (`app.exportDiagnostics`, L26 §5.6); "Remove Koda from this computer" (§5.11) |
| Quit gate dialog (L01)                          | variant for "Restart to update"                                                                                                                                                                                                                                                     |
| Toast after update                              | "Updated to vX.Y.Z — What's new" linking to the release notes. The window compares with the version that it saw last (R5458); a first start and a way back say nothing                                                                                                              |
| Toast in notify mode (L01)                      | "Version X is available · Download"                                                                                                                                                                                                                                                 |
| Safe mode and "database is newer" screens (L01) | "Go back to vX" guided recovery (§5.5) with the loss statement                                                                                                                                                                                                                      |

View type changes (R18): `UpdateState` as in §3 (adds `mode` and `pageUrl`, replaces
`unsupported` by `off`).

## 10. Acceptance criteria

Criteria without a tag run on `linux-ci` (L28 §1).

1. `ci.yml` triggers on pushes to `main`, on pull requests and on `workflow_dispatch` (parsed by a
   test, L28 AC13).
2. `package-smoke` passes on each of the six runner/architecture pairs: Core boots, `sqlite-vec`
   KNN returns a row, `node-pty` echoes, driver process loads, each helper answers its stub, report
   exits 0 in ≤ 60 s `[macos-ci]` `[windows-ci]`.
3. Fuse read-back on each packaged artifact matches §5.3, and a packaged window reports DevTools
   disabled without `KODA_DEVTOOLS`.
4. Every `.node`, `.dylib`, `.so` and `.dll` in the package lives under `app.asar.unpacked` or
   `resources/helpers`, and none belongs to another platform or architecture (prune check).
5. With the fake updater feed in install mode: a newer version moves `checking → downloading →
ready`; a feed with a wrong SHA-512 ends in `error` and nothing is installed; a newer version
   found while `ready` moves to `downloading` of the newer one.
6. In notify mode with the fake feed: a validly signed newer version produces `available` with
   `pageUrl`; an unsigned or wrongly signed feed produces `error` (`update.verify_failed`); no file
   is downloaded.
7. A feed answering 404 leaves the state `up-to-date`; a feed with `stagingPercentage: 10` is
   offered to rollout buckets 0–9 only.
8. An AppImage update whose minisign signature does not verify is discarded before install; a
   Linux feed whose `.minisig` does not verify ends in `error` without download; an older validly
   signed AppImage offered by a validly signed feed under a newer version number (SHA-512 or
   trusted-comment version mismatch) is discarded (edge3#23). With a fake server that serves a
   different feed on a second request, the updater issues no second feed request (the server
   records exactly one per check) and downloads only the verified feed's version; an AppImage is
   never installed on quit before main's checks pass.
9. `updates.install` with an active run returns `app.runs_active` unless the gate was confirmed.
10. An older version in the feed is never offered (`allowDowngrade=false`); a beta is offered only
    with `updates.channel='beta'`.
11. The release workflow refuses to start when the tag and `package.json#version` differ or when
    `RELEASE_SIGNING_KEY` is absent; with Apple and Azure secrets absent it still produces a draft
    with `-unsigned` macOS and Windows artifacts whose build manifests say `unsigned`/`notify`
    (workflow test with `act` or a dry-run script).
12. The merged macOS and Windows feed files each list both architectures; the merge script fails on
    a fixture where one artifact is missing.
13. Each `koda-core` tarball's SHA-256 equals the build manifest's entry and the signature verifies
    with the embedded public key; no Linux `.node` file in it requires a glibc symbol newer than
    2.31.
14. The guided recovery, with a fake newer database and a pre-update backup, restores the backup,
    keeps the replaced database under `backups/rolled-back-*`, and opens the previous version's
    page (fake main); afterwards the fake feed still offering the rolled-back version produces no
    download and no `available` in every mode, About shows the rolled-back notice, and a newer
    version is offered and clears the marker.
15. `app.exportDiagnostics` without `includeCrashDumps` produces a zip with no minidump; a canary
    planted in a log line does not appear in the zip; no network request is made (L28 §5.3 egress
    guard). With `includeCrashDumps` the confirmation shown uses `privacy.export_dumps_risk`.
16. With `diagnostics.crashUpload.enabled` off (the default), a forced Core crash and a forced
    renderer crash produce no outbox file and no network request (network spy). With it on and a
    fake Sentry endpoint: one envelope arrives per crash; it contains Koda frames and the
    `KodaError` code; a canary planted in a message, a tool input, a file path under the home
    directory and the error message is absent from the envelope and from the outbox; no minidump
    bytes are sent; turning the setting off deletes the outbox.
17. The release dry-run fails when a managed-runtime archive's SHA-256 differs from
    `managed-runtimes.json` or Node's `SHASUMS256.txt` signature does not verify; the build
    manifest lists `managedRuntimes` and `hostHelpers` for every platform of §5.6 and §5.2.
18. Each `koda-core` bundle of §5.6 (`linux-musl-x64` and `win32-x64` included) passes S11 in its
    CI job (`ssh`, `ssh-musl`, `ssh-windows`) or, where CI has no host behind SSH, starts on its
    own system (`host-bundles-start`, R5286) `[windows-ci]`; the `portable` bundle starts on Node
    24 with no native module present.
19. A release dry-run without a native runner for one architecture publishes that artifact with
    `-preview` after an emulated smoke; a failing smoke removes it.
20. `app.prepareRemoval` cancels the fake wake timer, removes the login item and, with
    `wipeData`, calls `revokeAll` before the L02 wipe; the NSIS uninstaller script removes the
    `\Koda\` tasks (script test) and runs `Koda.exe --prepare-removal --wipe-data` before
    removing files; the flag run against a temp data dir calls `app.prepareRemoval` with
    `wipeData: true`, prints its steps and exits within 60 s, and a forced timeout makes the script
    report the data folder left in place `[windows-ci]`.
21. Installer artifacts above 200 MB fail the job.
22. `pnpm audit:prod` with a high or critical advisory fails `static`. A registry that does not answer
    three times fails it too, with another message (R5269). An exception names one advisory, one
    package, one dependency path, the reason and a last day at most 90 days away. The same advisory on
    another path fails, and so does an exception that is over or matches nothing (R5270).
23. `rollout.yml` (dry-run with fixture feeds and a test key): 10 → 100 produces feeds with
    `stagingPercentage: 100` whose new `.minisig` verifies, and a notify-mode client with bucket 50
    is offered the version; → 0 produces a verifying feed that no bucket is offered; `SHA256SUMS`
    lists no feed file and still verifies after both runs (edge3#24). Each step's feed carries a
    `koda-feed` trusted comment whose `feedSeq` (its signing time in Unix seconds) is above the
    step before's; the dry-run refuses to sign when the fake clock is not past the replaced feed's
    `feedSeq`, and no `feed-seq-*` asset exists in the release (edge5#12); a client that accepted the
    halted (0) feed refuses the 10 % feed replayed afterwards with `update.verify_failed`; a feed
    whose `feedSeq` is 46 days before the fake clock is used and sets the "may be out of date"
    notice (edge4#19).
24. Real first launch of unsigned artifacts per OS and real updates per mode are covered by L28
    manual items M3 and M4 `[manual]`.
25. The build manifest's `browserBuilds` lists every desktop and host platform with a SHA-256
    that matches the attached mirror archive (fixture release, script test); `Koda Desk.app` is
    listed in `hostHelpers` as one entry whose hash covers the bundle, and on the signed track
    `codesign --verify --deep --strict` passes on it `[macos-ci]` (edge4#16, #18).

## 11. Open contract additions

Everything below is in the code since the freeze of M11 (checked name by name on 31 December 2026). The
list stays as the record of where each part came from. What could not be verified against a vendor or a
real machine is in `docs/testing/verify-log.md`. A new request goes here until its owner has taken it.

Applied: L05 §11 item 6 (`koda-hook` for every host platform, §5.2 host helpers), L02 §11 (updater
cache per OS, §2; the crash upload sends only the sanitised envelopes in `crash/outbox/`, §5.9.2),
L18 §11 (uninstall removes the wake task, §5.11), L30 §11 (renderer bundle checks in `e2e-web`,
`out/main/core.js`, `.koda-dev-data/`). The requests this document made of L26
(`diagnostics.crashUpload.*`), L01 (`power.cancelAllWakes`, `loginItem.remove`, native crash
envelopes, L01 §3.6), L02 (wipe and backup exclusions of `crash/outbox/` and `<MCP root>/runtime/`)
and L28 (M22 GlitchTip item, `ssh-windows`/`ssh-musl` legs) are satisfied there. Round 6: L03 §11
item 1 (`koda-keychain`) and L30 §11 (the read-only leveldb reader) are in §5.2.

Round 8: L01 §3.6 now defines the main flag `--prepare-removal [--wipe-data]` (§5.11) and the
`rolledBackFrom` field of `userData/update-state.json` (§5.5), with L01 criterion coverage; open
(coordinator): the strings `privacy.export_dumps_risk` and the rolled-back About notice in
`en.json`/`pt-BR.json`.

### Contracts (coordinator, at the owning milestone)

- `package.json#repository` set to the canonical GitHub URL (used by the updater, About and the
  download page); `.koda-dev-data/` in
  `.gitignore`.
- (Round 6, edge4#16, #18, #19) build-manifest field `browserBuilds`; `hostHelpers` entry for the
  `Koda Desk.app` bundle; the `koda-feed` trusted-comment format (round 7, edge5#12: `feedSeq` = signing time; no
  `feed-seq-<channel>` asset);
  `userData/update-state.json` (main) for the highest accepted `feedSeq` (round 8: and
  `rolledBackFrom`); main flag `--prepare-removal [--wipe-data]`; error
  `update.verify_failed` reused for a replayed feed.
- (R65, R66, R60) build-manifest fields `hostHelpers`, `managedRuntimes`, `crashDefaultDsn`;
  procedures `app.crashUploadStatus`, `app.previewCrashEnvelope`, `app.prepareRemoval`; build
  inputs `helpers/win/` (C, with the MSVC toolchain step), `helpers/linux/` (static C, musl),
  `helpers/desk/`, `resources/managed-runtimes.json`, `resources/keys/nodejs/`; CI jobs `helpers`,
  `ssh-windows`, `ssh-musl`. Round 6: the `koda-keychain` addon (Koda code) and the read-only
  leveldb reader as a production dependency of main (§5.2). No other new runtime dependency: the envelope builder and sender are Koda
  code (no Sentry SDK). ADR 0006 records the managed-runtime and host-helper decision.

### Project owner

- The project domain and organization gate publication and activation of the public
  OAuth client (R553, R2259). Keep the URL and deployable document absent until the
  owner supplies them. L16 §5.3 defines local generation and validation. Pages
  publication and the scheduled catalogue check require separate deployment evidence.
