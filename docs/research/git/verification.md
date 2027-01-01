# Git execution and configuration

Reviewed on 2026-12-17 for [L08 §5.12](../../spec/logic/L08-tools.md), [L20 §§5.1 and 5.7](../../spec/logic/L20-code.md) and [L28 §5.3](../../spec/logic/L28-testing-quality.md).

Six local repository cases established which commands accept the submodule option. All three Git builds rejected `worktree add --no-recurse-submodules`. All six cases created the linked worktree successfully with `-c submodule.recurse=false` instead. A separate test on Git 2.56.1 showed that pointing `core.hooksPath` at an empty directory still allowed a configured named hook to run.

These checks exercised Git directly. The results below distinguish observed behavior, upstream documentation and the checks still needed in the application.

## Local results

| System       | Git                       | Lines from `git help --config` | SHA-1             | SHA-256           |
| ------------ | ------------------------- | -----------------------------: | ----------------- | ----------------- |
| macOS        | 2.54.0 (Apple Git-157)    |                            995 | 40 digits, passed | 64 digits, passed |
| Debian Linux | 2.39.5                    |                            845 | 40 digits, passed | 64 digits, passed |
| Debian Linux | 2.56.1, built from source |                          1,013 | 40 digits, passed | 64 digits, passed |

“Passed” includes the expected rejection with exit code 129 and an unknown-option diagnostic. The lengths are hexadecimal digits in the initial commit ID. Each successful worktree pointed to the same commit as its source. Neither the linked checkout nor the clone initialized the fixture submodule. Push, fetch, fast-forward-only pull and clone succeeded against local paths. A conflicting stash pop produced conflict markers and retained the stash.

The [Git release page](https://git-scm.com/) and [source archive](https://www.kernel.org/pub/software/scm/git/) both listed 2.56.1 as the latest stable release examined. The [2.56.1 source archive](https://www.kernel.org/pub/software/scm/git/git-2.56.1.tar.xz) used for the Linux build had SHA-256 `f0b0bf89264b9bd2e1c640363e7529643989da76281600473c50745cd34a607f`. The build used the following make variables with a private installation prefix.

```text
NO_RUST=YesPlease NO_CURL=YesPlease NO_EXPAT=YesPlease NO_OPENSSL=YesPlease
NO_GETTEXT=YesPlease NO_TCLTK=YesPlease NO_PERL=YesPlease NO_PYTHON=YesPlease NO_ICONV=YesPlease
```

This build lists HTTP configuration names even though it lacks curl. None of the six cases exercised HTTP, TLS, SSH or a live forge. A configuration name alone cannot prove transport support.

### Reproduce the six cases

1. For each binary, record `git --version` and the line count of `git help --config` under the C locale. Use a fresh temporary home, no system or global Git configuration, no terminal prompts and a local fixture identity. Run the following sequence in separate disposable directories for `git init --initial-branch=main --object-format=sha1` and `--object-format=sha256`.
2. Commit a text file containing a single line and a `.gitattributes` entry assigning it the merge driver `koda`. Save the output of `git rev-parse HEAD`. Add a gitlink at `dep` with mode 160000 pointing to this commit and a matching `.gitmodules` entry with an unused relative URL. Commit those changes and set repository-local `submodule.recurse=true`.
3. Prefix each command in the next block with `git -c protocol.file.allow=user -c submodule.recurse=false`. Use distinct disposable paths. The first command is a negative control. After the second command, compare the two HEAD values and verify that `dep/.git` is absent. Before pushing, initialize an empty local bare repository with the same object format and name that remote `origin`. After cloning, check `dep/.git` there too. Local paths here are fixture inputs only.

```text
worktree add --no-recurse-submodules --detach --end-of-options <probe> HEAD
worktree add -b fixture --end-of-options <linked> HEAD
push --no-recurse-submodules --end-of-options origin HEAD:refs/heads/main
fetch --no-recurse-submodules --end-of-options origin main
pull --ff-only --no-recurse-submodules --end-of-options origin main
clone --no-recurse-submodules --end-of-options <source> <clone>
```

4. Set local `submodule.recurse=false`. Replace the text line, stash just that file, then commit a different replacement for the same line. Run the following command. Check for nonzero exit, the opening, separating and closing conflict markers, and an entry in `git stash list`.

```sh
git -c 'merge.koda.driver=git merge-file --marker-size=%L %A %O %B' stash pop --index 'stash@{0}'
```

[Git attributes](https://git-scm.com/docs/gitattributes) defines the placeholders. [Git merge-file](https://git-scm.com/docs/git-merge-file) takes the current file, base and other file in that order and writes to the current file. The conflict observation covers the resulting file and stash state. It does not identify the executing driver independently or verify clean merges, binary files or custom marker widths.

The [worktree manual](https://git-scm.com/docs/git-worktree) omits the recursion flag. Keep the negative option on [clone](https://git-scm.com/docs/git-clone), [fetch](https://git-scm.com/docs/git-fetch), [pull](https://git-scm.com/docs/git-pull) and [push](https://git-scm.com/docs/git-push) as exercised above. Preserve `--ignore-submodules=all` for [status](https://git-scm.com/docs/git-status) and [diff](https://git-scm.com/docs/git-diff). The fixture never initialized a nested repository, so it cannot establish which settings reach nested processes.

### Named hook control

On Linux with Git 2.56.1 and SHA-256, register a repository-local `hook.fixture.command` that appends one marker to a disposable file and set `hook.fixture.event=pre-commit`. Make five empty commits, counting newly appended markers after each commit. Apply each override with a command-local `-c`. Verify the event registration still reads `pre-commit` afterward.

| Overrides                                           | New markers |
| --------------------------------------------------- | ----------: |
| None, positive control                              |           1 |
| `core.hooksPath` pointing to an empty directory     |           1 |
| Empty directory and `hook.fixture.enabled=false`    |           0 |
| Empty directory and `hook.pre-commit.enabled=false` |           0 |
| Empty directory and both switches set to false      |           0 |

[Git 2.56.1 configuration](https://git-scm.com/docs/git-config/2.56.1) defines separate switches for a registered name and an event. Keep configured hook declarations in the review and hash alongside filesystem hooks. This experiment covers one name and one event on one build. It leaves other events, platforms and the explicitly approved hook path for application tests.

## Configuration reference

The [2.39.0 manual](https://git-scm.com/docs/git-config/2.39.0) supplies the minimum-version reference. The [2.56.1 manual](https://git-scm.com/docs/git-config/2.56.1) and the executable's help inventory supply the current reference. The local minimum-series run used 2.39.5.

To refresh, capture `LC_ALL=C git help --config` from the pinned release. The captured output had 1,013 lines and SHA-256 `3fb4b344a8048a9b696c5130d362e6697c8274c6448ef5a1ff5451fd809f9130`. Removing the blank line and help footer leaves 1,011 distinct names and templates. Review changes against the manuals, including other commands that document configuration. Track the reference separately from the implementation.

The reference classifies 261 names and patterns. Of these, 240 match the help inventory literally. Nine more are family rules for browser tools, credentials, diff tools, HTTP, merge tools, promisor remotes, mail, submodules and URL rewrites. Eight specialize the templates for URL-specific credential helpers, two repository extensions, three signing programs and two protocols. The remaining four documented by [attributes](https://git-scm.com/docs/gitattributes) and [archive](https://git-scm.com/docs/git-archive) are `filter.<driver>.process`, `filter.<driver>.required`, `merge.default` and `tar.<format>.command`. The trailer placeholder follows the help spelling `<key-alias>`. The counts include associated controls and whole families. They do not count distinct external programs.

| Reference class | Count | Expected control                                                                                               |
| --------------- | ----: | -------------------------------------------------------------------------------------------------------------- |
| Fixed           |    39 | Supply an explicit setting, environment entry or equivalent fixed command option for the applicable operation. |
| Enumerated      |   132 | Inspect actual names, values, scopes and included files before deciding overrides, consent or refusal.         |
| Not reachable   |    90 | Assert that the owning command, option or implicit action cannot run in the supported operation set.           |

Prefer specific entries over families, preserve subsection identity and handle repeated values. A fixed override can still require disclosure and hashing of the original value. Read local and worktree settings with includes. Review sensitive values only in redacted form.

### Program selection and transport

- **Process launch.** `core.fsmonitor`, `core.hooksPath`, `core.alternateRefsCommand`, `core.sshCommand`, `core.askPass`, editor and pager keys select programs. `hook.<friendly-name>.command` supplies the named hook program. Its event and enabled settings control dispatch, while parallel and jobs affect scheduling. Check Windows `core.unsetenvvars` when constructing child environments. Keep templates and automatic maintenance under explicit control.
- **Drivers and signatures.** External diff, driver commands, text conversion and filter clean, smudge and process settings select executables. Merge driver, recursive driver and default driver settings select merge behavior. Signing format, program, SSH key lookup and sign or verify switches govern signature processes. Keep the approved user-level LFS configuration separate from repository-local overrides.
- **Destination and service.** Remote URL, push URL, URL rewrites, branch remote selections and remote groups affect destinations. Remote upload-pack, receive-pack and VCS settings select service programs or helpers. Protocol rules can enable helpers. Branch merge options and pull strategies affect the merge operation. Submodule URLs, update commands and recursion settings affect additional operations. Inspect bundle URIs, partial-clone and promisor settings for secondary transfers. Includes and worktree configuration can change the effective values.
- **Credentials and HTTP.** Clear the generic credential helper and enumerate URL-specific helpers before selecting the approved account. Inspect HTTP and remote proxy settings, redirects, TLS trust, headers and resolution entries. The broader HTTP family also contains timing and throughput controls. The family classification conservatively includes these alongside destination-changing keys.
- **Excluded operations.** Assert that command construction excludes aliases, trailer commands and options, interactive diff filtering, external diff and merge tool UIs, GUI tools, browser and manual viewers, mail and IMAP transport, archive filters and server-side receive and upload commands. `gc.recentObjectsHook` requires excluding implicit collection as well as direct maintenance commands. Revisit these classifications whenever the command set grows.

[Git remote](https://git-scm.com/docs/git-remote) exposes expanded push destinations through `remote get-url --push --all`. Validate every destination independently of the fetch lookup in [ls-remote](https://git-scm.com/docs/git-ls-remote). The configuration manuals document that HTTP follows the initial redirect by default. Disable redirects for pinned requests and account for URL-specific settings. An empty `http.curloptResolve` resets previous mappings before adding the checked host, port and address.

For the native Git protocol, [2.39.0 source](https://github.com/git/git/blob/v2.39.0/connect.c#L854-L907) and [2.56.1 source](https://github.com/git/git/blob/v2.56.1/connect.c#L942-L995) read `GIT_PROXY_COMMAND` before configuration. A present empty value prevents selection of a configured proxy command and leaves the final nonempty check false. This source reading is separate from HTTP proxy behavior and from verifying the environment passed by the application.

## Argument controls

Run the six cases again with a disposable remote with two push URLs. Pass
`--end-of-options` after the fixed options and before the repository,
object or branch argument in each of `ls-remote --get-url`,
`remote get-url --push --all`, `rev-parse --verify`, `show`, `rev-list`,
`log`, `merge-base`, `branch` and `switch`. All 54 combinations returned
the expected output. Both push URLs survived expansion. A detached worktree
could be added and removed with the same separator. In each POSIX fixture
`git --literal-pathspecs add -- 'file*.txt'` staged the literal name alone
alongside a second matching file, and `restore --staged` with the same options
restored the index.

See the [reference files](../../../test/fixtures/git-config/README.md) for the
classification and the source of each inventory. The [Bitbucket review](../integrations/bitbucket-code.md)
covers Git credential selection and REST limitations.

### Git LFS transfer and hook isolation

Debian 12 arm64, Git 2.39.5, [Git LFS 3.3.0](https://packages.debian.org/bookworm/git-lfs)
(Debian 3.3.0-1+deb12u2) and [3.8.1](https://github.com/git-lfs/git-lfs/releases/tag/v3.8.1),
each with SHA-1 and SHA-256. The Linux arm64 release archive had SHA-256
`67895dd77b63329796bc5efdd47b57f218e1f7b98717ebaf936a8238dbcaec0f`.
These are direct CLI results inside an isolated Linux namespace. The receiving
HTTP server simulated the [LFS batch protocol](https://github.com/git-lfs/git-lfs/blob/v3.8.1/docs/api/batch.md).

| Experiment                                                                                     | Observed                                                                                                                         |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `git lfs push --end-of-options origin refs/heads/main`                                         | 4/4 exited 127 for unknown flag. No object transfer.                                                                             |
| `git lfs push -- origin refs/heads/main` to a bare local repository                            | 4/4 stored the expected bytes while the destination ref still did not exist.                                                     |
| Same separator with a loopback batch server and a fresh hooks directory for the final Git push | 4/4 staged a pointer, reported a clean checkout, delivered the object once and then updated the ref.                             |
| A writable empty hooks directory shared across calls                                           | A clean filter run populated four hooks on 3.3.0, including pre-push. The duplicate transfer failed the single-upload assertion. |
| Unwritable hooks directory, empty regular file or `/dev/null` as the hook path throughout      | Each variant passed 4/4 against the same receiver with exactly one upload.                                                       |

To reproduce, use disposable homes and an empty bare `origin`. Set
`GIT_CONFIG_NOSYSTEM=1`, install global filters with `git lfs install --skip-repo` and
set `lfs.url` to an unauthenticated loopback endpoint in the HTTP run. Track a
single `*.dat` file through `filter=lfs diff=lfs merge=lfs -text`. Compare the
committed pointer with the SHA-256 digest of the original bytes and check
`git status --porcelain`. Serve a basic upload action for each object in each
batch, capture the PUT body and count requests. Before the ref update, check both
the exact bytes and the absence of `refs/heads/main` at the receiver. Then run
`git push --no-recurse-submodules --end-of-options origin HEAD:refs/heads/main`
and check the ref and request count again. Use a fresh repository for each variant.

The [LFS settings](https://github.com/git-lfs/git-lfs/blob/v3.8.1/docs/man/git-lfs-config.adoc)
include transport configuration outside the Git key inventory. Inspect project,
index and HEAD configuration as applicable, including `.lfsconfig`, transfer
programs, headers and separate push URLs. Validate the actual endpoint and
credential scope. The experiment did not authenticate, test external storage or
exercise Windows permissions. Never reuse a writable hooks directory as the
disabled-hook target. Disabling named Git hooks remains a separate requirement.

## Acceptance evidence still required

- **L08 AC 23, 29, 41 and 42.** Exercise individual keys and the actual argument builder, trust decisions, sandbox, merge and LFS paths. Include a curl-enabled build for HTTP.
- **L20 AC 1–3, 21, 25, 40, 44 and 45.** Exercise both object formats through the application, trust changes, fake Bitbucket operations and fork drift, LFS and exact credential authority matching. The direct Git checks do not establish these end-to-end outcomes.
- **L28 AC 23.** Independently add a synthetic command key to a copy of the reference and require the coverage check to fail until a corresponding policy exists. Keep synthetic HTTP cases distinguishable from scrubbed live recordings. No vendor account was used.

## Checkpoint control

On macOS, a SHA-256 fixture with 100,000 files of 10,000 bytes each contained
2,000 edits, 200 new small files and three untracked 20 MiB files. Direct Git
with a temporary index captured all 2,200 eligible changes and skipped all
three large files. HEAD and the original index remained unchanged. The first
measurement following status took 1,924 ms. Ten subsequent runs took 731–815 ms
with a nearest-rank p95 of 815 ms. The application needs its own end-to-end
[B25 measurement](../../spec/logic/L27-performance.md), including recording
the skipped paths, root checks and cleanup.
