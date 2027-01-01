# PTY and CLI package observations

2026-12-17 · [L20 §5.13](../../spec/logic/L20-code.md) · [L05 §5](../../spec/logic/L05-agent-runtimes.md)

## Direct process checks

With pnpm 10.28.0 and node-pty 1.1.0, the supplied darwin-arm64
`prebuilds/darwin-arm64/spawn-helper` had mode 0644 after installation.
Calling `spawn` failed with `posix_spawnp failed`. An executable copy (0755)
succeeded in Node 24.21.0 and in Electron 45.7.0. On Debian 12 arm64 the native
module required the build toolchain. Use the packaged dependency's own build
step when no prebuilt module is present.

On macOS and Linux the direct Electron utility process ran a 60-column,
10-row `/bin/sh` PTY, wrote a fixed marker and ran `stty size`. Feed the output
to [xterm](https://github.com/xtermjs/xterm.js) headless 6.0.0, then read the screen
with addon-serialize 0.14.0 inside the write callback. Each parent saw the
marker and the expected dimensions, and the worker exited with code zero.
A first macOS test attempted to close Electron's parent port like a Node port.
That API was absent. The passing worker sent a final message and waited for
receipt before exiting.

## Unsigned macOS fixture

Package a minimal main entry, utility worker and the M6 dependency set with
electron-builder 26.18.0, Electron 45.7.0 and the arm64 directory target.
Use a private application directory, disable publishing and automatic signing
and unpack the native module and helper. Run from a canonical path. Use a real
temporary working directory for the PTY. In a first fixture, the working
directory resolved inside the ASAR and the child exited 1 even after the mode
correction.

1. Inspect the archive and its unpacked directory. With the eight optional
   Microsoft Copilot runtime packages excluded at dependency resolution, the
   ASAR contained the SDK (74 paths inside the SDK directory), no scoped
   runtime packages and no GitHub CLI package. Both macOS helper architectures
   were present in this test fixture. This observation covers only the tested
   dependency set.
2. With a real cwd and the original 0644 mode, spawning failed again. Change
   only the staged darwin-arm64 helper to 0755. Keep the installation and
   package store untouched.
3. Relaunch the same application. The utility process received 11 output bytes,
   serialized the expected 10-by-60 screen and exited zero. Running again via
   the physical path also avoided a system warning about the temporary path.

On a fresh offline install the project postinstall prepared the active helper
at mode 0755. A direct Node process printed the marker and reported 10 rows
and 60 columns. Rebuild the fixture from the original dependency set, with
the project's named `afterPack` hook loaded by electron-builder. With no
manual permission change the staged helper was 0755, the SDK path count was
74 with zero runtime distributions, and the Electron process again observed
11 bytes, a matching screen and exit zero. A separate hard-link test retained
0644 on the original file after preparing the staged copy.

This was an unsigned fixture with a single terminal. Verify the actual Koda
archive separately, including the platform-specific helper, absence of CLI
packages, ConPTY, signing, release fuses, host supervision, crash recovery
and terminal replay. A worker must never rely on the Electron RunAsNode fuse.

## Load controls

The macOS reference process used an isolated Node child with node-pty and
headless xterm. A fixed ASCII producer wrote 65,536 bytes eighty times per
second for 30 seconds. The host coalesced for up to 16 ms, capped frames at
64 KiB, tracked outstanding receipts and xterm callbacks, and drained both
queues before exiting. The parent only received and acknowledged frames.

- The writer targeted 157,286,400 bytes. All bytes reached both parser and
  parent in 2,635 frames. Peak pending data was 131,072 bytes. Total wall
  time was 32.073 seconds including setup and drain. The parent's event loop
  p99 was 6.36 ms with a 5 ms sampling resolution.
- In a separate eight-second run the parent delayed receipts for the first
  4 MiB by 900 ms. At the 2 MiB threshold the child paused twice. It resumed
  below 512 KiB and delivered all 41,943,040 bytes in 687 frames.

These are control measurements for [B24](../../spec/logic/L27-performance.md).
The Koda path still needs a full application run, byte comparisons across
multibyte boundaries, a deliberately slow subscriber and a disconnect test.
