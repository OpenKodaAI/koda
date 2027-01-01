# 0036. Review agent packages before publishing new identities

## Context

A folder can change after the user picks it. An archive holds other agents, device
preferences, unreviewed uploads and references to credentials. A message may embed
images that have no corresponding upload. Restoring this state as a new agent would
expose more than the person selected. The destination may also have a different
collection of built-in and global skills.

## Decision

Storage validates the selected archive again, opens its detached database read-only
and supplies verified blob streams to the agent importer. Only this internal call can
provide conversations. Construct a portable package from selected fields and pass
it through the same review as a folder. Publish a batch of reviews together.

Keep the reviewed data and the prepared skill writes in the originating Core process.
Bind the review to a local client and a one-hour deadline. Verify the staged tree,
the content digests, the model mapping and the original review row before accepting.
For each disabled skill name, obtain the matching active ID from the destination
library. Include missing names in the package warnings. Keep the reviewed mapping
private and compare it again in the transaction before creating the agent (R520).
A temporary blob owner protects the bytes against collection. A reviewed text file
has a separate readable reference. A restart invalidates every open review.

The commit transaction allocates a new agent, applies restricted defaults and invokes
the skill, knowledge, memory and session owners. The engine remaps all selected
conversation, session and message ids before replay. Import only passive history and
retain its origin through later forks. The upload module binds an image to the exact
message and block in the same transaction that projects it. It also releases media
during message deletion and conversation purge. Each module retains its own rules
for visibility, review, quota and cleanup.

## Consequences

A failed batch publishes no reviews. A rejected commit leaves its original review
available for another choice until the deadline. A changed staging tree invalidates
the review. Staged files are disposable. Committed routine definitions remain inert
until the scheduler can adopt them with new ids and require local activation.
Exports and restores clear temporary state only on their detached copies.
An unavailable skill does not prevent importing the agent. A replacement under
the same name requires a new review. Direct edits still reject unknown names.

## Alternatives considered

A direct database merge could retain authority from the old installation and link
foreign rows to unrelated live ids. Reopening the user's original folder at commit
would allow edits between review and acceptance. Persisting executable drafts across
restart would require a separate integrity boundary and contradict the boot cleanup
of temporary data. Strictly replaying every disabled name would make the source
library a prerequisite for importing an agent. Resolving names only at commit would
let a newly installed skill change the result after the person accepted the review.
