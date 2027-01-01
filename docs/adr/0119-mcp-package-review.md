# 0119. Persist the reviewed package dependency count

## Context

Two entries can select different executables from the same package. A version
and a lock digest alone do not tell the person approving a launch which
executable they are selecting or how many other packages will be installed.
The launcher reads configuration summaries synchronously, including on startup.
Lock blobs are asynchronous and may be large.

## Decision

Count locked package entries when validating a reviewed npm or PyPI lock.
Exclude the selected package and the npm project root. Store the resulting
nonnegative count alongside the lock hash. Include it in the consent hash when
known. Keep older rows readable with a null count and their original digest.
A new package review produces a count even when there are no dependencies.
Expose the selected entry point and package manager in the command summary.
Project the previously approved authorization origins separately.

## Consequences

Startup and list operations retain their current storage access pattern.
A changed count cannot be substituted under an existing consent hash.
A detached profile preserves the recorded count and discards the old approval.
Legacy summaries can identify an unknown count without presenting a fabricated
zero. This adds one nullable column to the existing strict table.

## Alternatives considered

Opening and parsing lock blobs for every row would make account and tool
discovery depend on package installation data. Encoding the count in a file
entry would change the meaning of the reviewed file list and interfere with
verification on launch.
