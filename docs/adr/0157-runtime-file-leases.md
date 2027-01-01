# 0157. Own CLI files for a process and observe writes for a turn

## Context

A CLI process can serve several turns, and two processes can use the same working
directory. Files can outlive either process. A stored path, a matching folder
name or even identical contents cannot establish ownership of a directory
after a crash. The user may have replaced it.

## Decision

Keep the existing physical skill family and its reference counts. At publication
bind an ownership receipt to the purpose, skill, version, canonical family and
destination, tree hash and physical identities of the working root, family and
installed directory. Give a preserved external edit a separate receipt.
The vault authenticates these receipts. Require current root authority as well as
the receipt before reusing, moving or removing a checkout or accepting an edit.
A directory replaced with identical bytes belongs to its new owner.

Take the command inventory once per turn. A CLI can idle between messages
while another session uses the same output folder. Delay passive scans until
the last overlapping inventory finishes, then compare the observed versions
before giving a run credit for a file. Retain the existing instruction review
and hash-based marks. Reuse the original artifact rules on scope and depth.

A local CLI input has the shorter lifetime of one turn. Reuse the per-model
attachment adaptation, including compaction and exposure checks. Give its
temporary files a separate, authenticated receipt. Record the expected
digest before writing, verify it again on cleanup and never delete by prefix.
The local journal survives a restart. It carries no portable file authority.

## Consequences

Missing or unverifiable receipts withhold authority. A locked vault can postpone
cleanup. A successful local review still imports the exact observed files as an
untrusted, tainted revision. The receipt does not approve instruction content.
No receipt or file contents go into a session event.

## Alternatives considered

Deleting by name and hash loses a user's replacement. An in-memory registry
cannot prove ownership after a crash. A sidecar inside the checkout would add
a file to the set the CLI discovers and could be copied with the checkout.
