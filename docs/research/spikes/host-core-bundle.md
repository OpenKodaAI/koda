# Spike: the Core bundle for a Linux host (M10, package H)

Question (M10 breakdown, R4475): does the headless Core run from one archive on the oldest system it
serves, how large is it, and which native code does it need? Built with `pnpm bundle:host linux-x64`
from a release build, measured on 29 December 2026 in containers on a shared x64 machine with 4 CPUs.

| Question                | Answer                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Does it start?          | Yes: `debian:11-slim` (glibc 2.31), a user without rights, a read-only system and no network. `version`, `info` (all migrations), better-sqlite3 and node-pty work |
| Archive                 | 156 MB as `.tar.gz`, 456 MB unpacked, about 10,000 files. The budget of L29 §5.1 is 200 MB                                                                         |
| Largest parts           | Node 127 MB, onnxruntime 46 MB, officeparser 36 MB, canvas 36 MB, libvips 19 MB, playwright-core 11 MB                                                             |
| Unpacking               | 2.7 s to a memory disk                                                                                                                                             |
| Start                   | `version` 1.1 s, `info` with a new database 1.7 s. Most of it is loading the program                                                                               |
| Native modules          | better-sqlite3 and node-pty are compiled on Debian 11. sharp, canvas, onnxruntime, sqlite-vec and koffi bring builds that ask for glibc 2.28 or older              |
| Newest glibc symbol     | 2.29 in our two modules. Their published builds ask for 2.34 and more, so they cannot be used                                                                      |
| Same commit, same bytes | Yes, two builds gave one SHA-256. The time in the archive is that of the commit                                                                                    |

What was learned:

- The security archive of Debian 11 has ended. The build image takes its packages from a dated
  snapshot, and the date has to be one before the end (1 September 2026).
- `node-pty` keeps a local build in `build/`. It is a second file of the same name in the archive and
  asks for the glibc of the machine that built it. The bundle leaves `build/` out, and its check
  refuses a path that comes twice and any symbol newer than 2.31.
- The bundle for Windows needs the packages of Windows, so it is built on a Windows runner. On Linux
  the check stops with the name of the missing file.
- A host without a way to the release gets the 156 MB through the desktop.

Not measured: arm64, musl, macOS and Windows bundles, and a slow disk or a slow link.
