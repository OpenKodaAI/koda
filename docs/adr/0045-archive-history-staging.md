# 0045. Stream history into private agent reviews

## Context

[ADR 0036](0036-agent-transfer.md) ties an import to one client, one deadline and one
verified package. An archive may exceed the JavaScript heap. A single conversation can
also exceed the runtime's maximum string size. The review needs the conversation count
and exact byte total. Commit needs new ids for forward references and an atomic result.

## Decision

Read the detached archive in order. Validate and sanitize each record through the
engine's import rules. Count the encoded JSON fragments and referenced blobs as they
arrive. Reserve space before each bounded batch and write to the checked private file
for that conversation. A large individual message is bounded by the block and event
limits. The work yields between writes.

Use an anonymous temporary SQLite database with a bounded page cache for the id map,
ordered record coordinates and SHA-256 digests. Keep message bodies in the staged
files. Verify the tree at commit and read each indexed record through a checked
descriptor. Check its digest and copied media owners again. The engine appends events
and projects the conversation in the same transaction as the new agent. When a
conversation has no listeners or pending deltas, later readers use the durable log.

Close the index with the review on every terminal path. A process exit releases the
anonymous database. Boot removes temporary packages and expires previous reviews.

## Consequences

The payload working set scales with the batch and the largest permitted record.
The index consumes temporary disk space. The inventory of distinct media digests
still scales with the number of referenced files. Staging and verification permit
other clients to run between file operations. The final synchronous write holds the
writer until replay completes. Its statements use a fixed number of parameters.

## Alternatives considered

A smaller archive limit would exclude valid exports. Splitting commit across visible
transactions would allow partial agents or conversations after failure. Retaining
message arrays or live event payloads until commit would consume memory in proportion
to the complete transcript.
