# 0049. Keep memory revision identities after history expires

## Context

A window may keep a revision number longer than the 30-day history. Selecting a new
number from the surviving rows alone let an old Restore action select unrelated text
after the last row expired. Storage limits require removing the text on schedule.

## Decision

Keep the last allocated number for each memory as a value in `kernel_meta`. Initialize
new and imported entries at zero. Allocate a positive safe integer greater than both
the stored counter and the largest retained number. Persist the increment with the
history write. When pruning old databases, preserve the largest removed number before
the transaction commits. Remove the counter with the memory, including on a hard
delete after rejection. The counter contains no text and grants no read access.

A legacy entry with neither a counter nor history uses its last update time in
milliseconds as the initial floor, with a minimum of one. It is impossible to
recover a number already discarded before this change. The floor avoids restarting
at one but cannot prove absence of earlier collisions. A malformed or exhausted
counter fails the edit instead of wrapping.

## Consequences

An expired selector returns `memory.not_found` and leaves the current text intact.
Kept history continues to use its existing numbers. Consumers must treat the numbers
as selectors and cannot assume a contiguous sequence. Each live entry incurs one
small metadata row and a history write also updates that row.

## Alternatives considered

Keeping a last revision forever violates retention. Deriving the next number from
timestamps alone fails for simultaneous edits or a clock correction. A dedicated
column would also preserve the counter but requires a schema change and a migration
for a fact already supported by transactional metadata.
