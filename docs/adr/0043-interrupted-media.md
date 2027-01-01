# ADR 0043 — Recover interrupted knowledge media calls

## Context

The knowledge worker can lose a response after the provider accepted a page or audio segment.
It can also stop after the usage ledger committed but before it saved the transcript. Retrying
the job automatically in either window can charge twice. A provider may omit usage, and its
billing records cannot be inferred from the local queue.

## Decision

Write one outstanding part digest per item before handing a billable operation to the provider.
Reuse the existing checkpoint identity, including the model, purpose, bytes and position.
An in-memory receipt tracks a possible charge after request transmission. A provider rejection
or failure before transmission releases the marker for normal failure handling. A successful
call replaces it with a redacted result in a single SQLite transaction.

An interrupted call pauses the item for fresh local confirmation. A queued job cannot grant
this confirmation, even if the owner previously accepted a large scan. Preserve completed parts
and real usage records, recheck policy and budget on each attempt, and keep unreported costs
unknown. Detached copies remove the temporary data and require confirmation before repeating work.

## Consequences

A crash after admission but before transmission can cause an extra confirmation. No request body,
credential, vendor detail or unredacted transcript is needed to recover. The provider remains the
only authority on whether a lost request incurred a charge.

## Alternatives considered

Keeping a database writer open across HTTP would block other work and still could not roll back a
provider charge. Reusing a local ledger key could hide a duplicate charge without preventing a
second request. Treating every network error as a rejection would repeat requests with lost replies.
