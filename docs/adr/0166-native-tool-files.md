# 0166. Own native file results by tool step

## Context

A connector can return a file apart from the JSON result. Reconciliation must
distinguish a completed download from an abandoned write. A digest can also be
shared with a different user-visible object.

## Decision

Track the step and blob in `native_tool_files` alongside the normal private
`tool_result` reference. Attach only during execution. Keep this metadata
separate from image associations and remove it on a failed or uncertain call.
Release this step's reference when its last claim expires. The association
confers no permission to render the file or reuse it in another session.

## Consequences

Existing results need no backfill. Storage reconciliation can restore the
reference and count retained bytes. A deletion marks the owning agent's
last usage count as stale, including during a cascade. Producers must check current authority
and call state before attaching a file and after asynchronous work.

## Alternatives considered

A reference alone would also retain interrupted writes. Reusing image rows
would make binary retention part of the rendering policy and introduce a
five-image limit unrelated to files.
