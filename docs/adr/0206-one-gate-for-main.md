# 0206. One gate for `main`, and jobs that a change can break

## Context

The workflow of the checks grew with the product, one job at a time. A green run took 460 minutes of
runners and almost two hours, and each commit on a working branch with a pull request ran it twice. All
unit tests, the lint and the types ran on three systems, two jobs ran the same suites of the jobs next to
them, and nineteen jobs had the same twenty lines to get the code. They were written by hand for a
repository with SHA-256 ids, which this one is not.

It also let things through. No check was required, so `main` stayed red for days and nobody had to
look. `pnpm audit:prod` stood in the spec and ran nowhere. Actions came by a tag that their owner can
move. No tool read the code for security holes. One suite of the hosts ran in no job.

The project is public. People who do not know it send changes, and they wait for these checks and read
what they say.

## Options

1. **Leave the jobs, and only make the slow ones faster.** The smallest change. A wrong word in the README
   still starts six package builds on the next push.
2. **Filters on paths in the workflow.** GitHub has them for a whole workflow. A workflow that did not
   start reports nothing, and a required check that reports nothing blocks the pull request forever.
3. **Everything at night, and little in a pull request.** Fast. The Core differs between systems, in its
   processes, paths and sandbox, so the faults would be on `main` before anybody sees them.
4. **One workflow. A first job says what the change touches, each job asks it, and a last job reads how
   all of them ended.**

## Decision

Option 4. `scripts/ci/changes.ts` reads the files of a pull request and names the areas that they touch. A
path that no rule knows counts as the Core, and a change of the CI itself as everything. `main` and a run
by hand leave nothing out, so a rule that is wrong shows there.

**One check is required: `ci`.** It is green when every gate ended with success or was not needed. Jobs can
come, go and change their names without a change of the settings.

**Each suite runs once.** The static checks run on Linux alone, because their answer is the same
everywhere, and so do the tests of the screens in jsdom. The Core is tested on the three systems, each in
three parts. `ssh` has the Core for hosts with it and runs all tests of hosts, where two jobs each ran a
part. The mock Core is asked once, next to the real one.

**Only pull requests and `main` start it.** A branch without a pull request starts nothing.

**Security has gates of its own.** Every action comes by its commit. No workflow has a right that a job did
not ask for, and no workflow that a pull request starts reads a secret. CodeQL reads the app, the C
programs and the workflows. A change of the packages is stopped by a known high or critical advisory in
what Koda ships, and `main` looks each time. Dependabot brings new versions once a week in groups, a week
after they came out. A test holds these rules for every workflow (`test/lint/ci-workflow.test.ts`).

**The calls to real vendors have a workflow of their own** (`smoke.yml`), which a person starts. It was a
skipped job in every run.

## Consequences

- A change of documents runs in a few minutes, a change of screens leaves out the other systems of the
  Core, and a change of the Core takes about as long as its slowest part.
- Who wants the checks opens a pull request. A draft is enough.
- The screens in jsdom no longer run on macOS and Windows. The app itself does, in `e2e-electron`.
- The packages are built in a pull request only when something that goes into them changed. A fault that
  comes another way shows on `main`.
- An advisory of today does not stop a change that touches no package. It makes `main` red.
- The rule of `main` is a setting of the repository, so the owner has to turn it on (`docs/release.md`
  step 5). Until then the gate tells and does not stop.
