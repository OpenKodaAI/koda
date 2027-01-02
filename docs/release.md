# Making a release

For the owner of the repository. The steps are in their order. What a release contains and why is in
[L29](spec/logic/L29-packaging-release.md) §4.2, §5.4 to §5.8.

Everything up to a draft on GitHub is a workflow. A person decides four things: the accounts, the
tag, whether the draft is good, and how many people get it. Nothing is published before step 15.

**The least that works:** steps 1 to 5 and 11 to 17. Koda then has a key of its own, and its packages for
macOS and Windows have `-unsigned` in their name. Steps 6 to 10 can come with a later version.

## Once, before the first release

1. **Make the release key**, on a computer that you trust, with minisign 0.11 or later. Choose a long
   password.

   ```bash
   minisign -G -E -p koda.pub -s koda.key
   ```

   `-E` keeps the form that the GitHub runner reads. Newer versions of minisign use another one without it.
   Keep `koda.key` and the password in two safe places outside this repository, and never in a chat or a
   mail.
   _Without it:_ no release. The first job stops and says so. _If you lose it:_ no installed Koda accepts a
   later version from you, and every person has to install by hand.

2. **Make the environment `release`** in Settings > Environments. Add yourself under "Required reviewers",
   and under "Deployment branches and tags" allow the branch `main` and the tags `v*`. Every secret below
   belongs in this environment, not in the repository.
   _Without the reviewer:_ whoever can push a tag can use your keys.

3. **Put the key there.** Two secrets of the environment:
   - `RELEASE_SIGNING_KEY`: the whole text of `koda.key`, both lines.
   - `RELEASE_SIGNING_PASSWORD`: its password.

   And one variable **of the repository** (Settings > Secrets and variables > Actions > Variables), because
   jobs without the environment read it too:
   - `KODA_RELEASE_PUBLIC_KEY`: the second line of `koda.pub`, which starts with `RW`.

4. **Write the public key into `README.md`**, under a heading such as "Check a download", with this command
   for people, and commit it to `main`:

   ```bash
   minisign -Vm <file> -P <your public key>
   ```

   _Without it:_ the first job stops. A key that stands only on the page of a release would be changed
   together with the files.

5. **Settings of the repository.**
   - Settings > Actions > General: "Read repository contents" as the default for workflows.
   - Settings > General > Releases: leave "Enable release immutability" off. A rollout changes the feeds of a
     published release. _With it on:_ no rollout can move or stop.
   - Settings > Rules: a rule for the tags `v*` that only you can go past, and one for `main` with the one
     required check `ci` and with "Require code scanning results" of `CodeQL` for high security alerts. The
     protection under Settings > Branches already asks for a pull request. _Without the rule:_ a red check
     tells, and stops nobody.
   - Settings > Advanced Security: "Dependabot security updates" on. `.github/dependabot.yml` has the weekly
     ones. Leave the default setup of code scanning off, because `codeql.yml` does its work.

6. **Signature of Apple** (optional, 99 USD a year). Join the Apple Developer Program. Make a certificate of the
   kind "Developer ID Application" and export it as a `.p12` file with a password without `"` and `\`. In App
   Store Connect, under Users and Access > Integrations, make a team key with the role "Developer". Then
   five secrets of the environment:

   | Secret                | What it is                                    |
   | --------------------- | --------------------------------------------- |
   | `MAC_CERT_P12_BASE64` | the `.p12` file, as `base64 -i file.p12` says |
   | `MAC_CERT_PASSWORD`   | its password                                  |
   | `APPLE_API_KEY_P8`    | the whole text of the `.p8` file              |
   | `APPLE_API_KEY_ID`    | the id of that key                            |
   | `APPLE_API_ISSUER`    | the issuer id, above the list of keys         |

   _Without it:_ macOS refuses the first start, and a person has to allow Koda in Privacy & Security. Koda only
   tells about a new version and cannot install it. macOS asks again for its permissions after each one.

7. **Signature for Windows** (optional, about 10 USD a month). In Azure make an account of
   [Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) (Trusted Signing
   before), pass its check of your identity, and make a certificate profile of the kind "Public Trust". Make an
   app registration with a client secret, and give it the role "Artifact Signing Certificate Profile Signer" on
   the account. Then:

   | Name                      | Kind                       | What it is                                                                |
   | ------------------------- | -------------------------- | ------------------------------------------------------------------------- |
   | `AZURE_TENANT_ID`         | secret                     | the directory id                                                          |
   | `AZURE_CLIENT_ID`         | secret                     | the application id                                                        |
   | `AZURE_CLIENT_SECRET`     | secret                     | the value of the client secret. It has an end date: note it               |
   | `AZURE_SIGNING_ENDPOINT`  | variable of the repository | such as `https://weu.codesigning.azure.net`, by the region of the account |
   | `AZURE_SIGNING_ACCOUNT`   | variable                   | the name of the account                                                   |
   | `AZURE_SIGNING_PROFILE`   | variable                   | the name of the profile                                                   |
   | `AZURE_SIGNING_PUBLISHER` | variable                   | the name on the certificate (CN), letter by letter                        |

   _Without it:_ SmartScreen warns at the first start, and Koda only tells about a new version. _With another
   publisher name later:_ installed copies refuse the update.

   For steps 6 and 7 a set is complete or empty. With half of one, the first job stops and names what is absent.

8. **Homebrew** (optional). Make a public repository `homebrew-koda` in the same account, with a file `README.md`
   on `main`. Make a fine-grained token for this repository alone, with "Contents" and "Pull requests" on read
   and write. Its secret in the environment is `HOMEBREW_TAP_TOKEN`.
   _Without it:_ that job says that there is no tap and ends well. `brew` does not know Koda.

9. **Crash reports** (optional). `KODA_CRASH_DEFAULT_DSN`, a variable of the repository: the address of a
   project of a Sentry server. Koda sends nothing until a person switches "Send crash reports" on and has seen what
   goes out.
   _Without it:_ the field for the address is empty, and reports stay in a folder of that computer.

10. **The site for sign-in** (optional). Some servers let Koda sign in by a document at an `https` address
    (L16 §5.3). It needs a domain, `KODA_CIMD_URL` in `src/contracts/oauth.ts`, the same document in
    `site/oauth/client.json`, and Settings > Pages with "GitHub Actions" as the source.
    _Without it:_ Koda registers itself at each server, and a server that does not allow this asks the person
    for a client id.

## Every release

11. **Check what a workflow cannot.** On `main` with green CI:

    ```bash
    pnpm check:integrations --release --live --candidate=/tmp/integrations.json
    node --experimental-strip-types --no-warnings scripts/check-integration-packages.ts
    ```

    The first compares 39 vendors with the catalogue. When it names one, read what changed, correct the evidence
    in `docs/research/integrations/`, and take the candidate over `resources/catalogue/integrations.json` after
    a review. The second downloads the packages of the local servers and compares their hashes. Then go
    through [the checks on real computers](testing/manual-checklist.md). A blocking one without evidence stops
    the release.
    _Without them:_ a connection that a vendor changed fails for people, and what only a real screen, keychain or
    phone shows stays unseen.

    Before the first release and after each change of a pinned runtime, start the pinned Node and uv on a plain
    Debian. It needs Docker, and the archives of their vendors in one folder:

    ```bash
    mkdir /tmp/koda-runtimes && cd /tmp/koda-runtimes
    jq -r '.. | objects | select(.os? == "linux" and .arch? == "x64") | .url' \
      <repository>/resources/managed-runtimes.json | xargs -n 1 curl -fLO
    cd <repository>
    KODA_RUNTIME_ARCHIVES=/tmp/koda-runtimes pnpm test:ssh src/core/hosts/install/managed-runtimes
    ```

12. **Set the version** in `package.json` (`1.2.3`, or `1.2.3-beta.1` for the beta channel) and commit it to
    `main`. Then tag that commit:

    ```bash
    git tag v1.2.3 && git push origin v1.2.3
    ```

    A tag that is not the version of `package.json` stops the first job.

13. **Approve the run** in the Actions tab. GitHub asks once for each group of jobs that needs a key: the start,
    the helpers, the packages and the end. Look at the commit before the first one.
    A job that fails can be started again. When a package fails its own start (`package:smoke`), the release goes
    on without it, and its page says so.

14. **Read the draft** under Releases. Look at the list of packages that are missing or a preview, edit the notes,
    and download one package for each system that you have. Check it as step 4 tells people to, and install
    it over the version before. For an unsigned one this is M3 of the checklist, for a signed one M4.
    To do it again, delete the draft **and** the tag, and go back to step 12.

15. **Publish the draft.** A run of `rollout` starts and waits for your approval. It signs the feeds with the date
    of now, puts the image of the relay on `ghcr.io` and proposes the cask. A tenth of the installed copies see
    the version from then on.
    The first time only: open Packages > `koda-relay` > Package settings and make it public. _Without it:_ nobody
    else can load the image.

16. **Give it to everybody** after 48 hours without a bad report: Actions > `rollout` > Run workflow, on `main`,
    with the version and `100`. For a security fix do it at once.
    **To stop:** the same with `0`. Copies that have the version keep it, and nobody else gets it. Then make a
    higher version. A version is never replaced, and a feed never goes back.

17. **Keep the database of this version**, so that later versions are tested against it. At the tag:

    ```bash
    node scripts/db-fixture.mjs
    ```

    Commit the file that it writes, `test/fixtures/db/v<schema>.sqlite`. It holds one conversation with an
    approval, a file and a cost, all made up. When the file is there already, the schema did not change since
    the last version and there is nothing to do. _Without it:_ nothing tests the update from this version.

## Between releases

- **Once a month** `rollout` waits for your approval to sign the feeds again. _Without it:_ after 45 days Koda
  tells people that its information about updates may be out of date.
- **Once a week** `integrations` compares the vendors with the catalogue and opens an issue when one changed.
- **Dates:** the Apple certificate, the client secret of Azure and the token of the tap all end. The run of
  a release fails when one has.

## What nobody has done yet

The workflows ran in tests with files made for them, and not on GitHub. So the first release is also their first
real run. Start with a beta such as `v0.1.0-beta.1`. These need a real account, certificate or computer:

- the signature and notarisation of Apple, Artifact Signing, and the checks of both on their own system;
- the statement of GitHub about the files. It may refuse a repository with SHA-256 object ids. The release then
  goes on without it, and its page does not mention it;
- the comparison of speed on the reference computers (L27 §5.4), which the project does not have;
- the relay as a package of npm, because the project has no account there. It is a file of the release and an
  image.
