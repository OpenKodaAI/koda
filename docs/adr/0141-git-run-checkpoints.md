# 0141. Hold the checkout through the final checkpoint

Accepted · [L06 §5.13](../spec/logic/L06-sessions-runs.md) · [L20 §5.15](../spec/logic/L20-code.md)

## Context

A run can be terminal in SQLite while a cancelled file operation is still
settling. A second session may already be eligible to write the same
checkout. If it writes before the first session captures its final tree,
a later rewind could treat the second session's changes as its own.

## Decision

Keep run state in SQLite. Reserve the checkout independently from the model
slot. Revalidate the session target before dispatch, then create one start
checkpoint per write-capable run. At an interruption or terminal transition,
reserve the checkout from commit until the driver has settled and the end
snapshot is recorded. Take the panel's writer position synchronously at
the transition, before waiting for the driver. Let the driver's in-flight
operation finish on its independent index queue. Let plan runs read while
a writer waits.

For a restore, acquire an exclusive checkout writer after any pending end.
Select the target start and latest available end in message order, scoped
to the same checkout. The project service rechecks the conflict review and
writes only the selected paths. Commit the transcript change under the
reservation. The private start commit carries a versioned list of path
fingerprints for ignored files, ignored directories and omitted large files.
Keep it with the ref so it survives restart and ages out with that checkpoint.
A commit from before this change has no historical fingerprints. Current
exclusions still apply to it. Check them using the real index before the
private end index can treat an untracked file as tracked.

During this interval the conversation also retains its active
session and messages. Every operation that could detach them checks the
same maintenance state, including the conversation lifecycle service.
A fork takes the tree at the selected point or snapshots the
current checkout when the source has no retained checkpoint.

## Consequences

Start and end refs can be pruned together. The two-second capture budget
can leave a run without a usable restore point. That run remains readable.
A transition to a new session cannot confer trust on a deleted or untrusted
checkout. The reservation coordinates Koda writes. Unrelated programs may
still edit files and the final content check remains necessary.

## Alternatives considered

A lock around the whole agent run would also block approved Git operations
inside that run. Taking the final snapshot immediately on a stop request
would race a tool still closing. Reusing the ordinary file preimages would
miss edits performed by shell commands. Reading just the current ignore
rules loses the distinction between a previously hidden file and a new
one. Including ignored files in the saved tree would retain private data.
A separate database record would need its own retention and lookup rules.
