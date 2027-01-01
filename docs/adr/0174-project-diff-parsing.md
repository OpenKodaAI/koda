# 0174. Decode project patches as Git produces them

## Context

The source-control viewer asks for one file. The same query supplies excerpts
for review notes. A patch can approach the 32 MiB Git output limit even when
only its first few lines fit the viewer. Retaining Git's output chunks, joining
them into a second buffer and splitting the decoded patch into an array uses
memory for data that the caller cannot display.

A process read can split a UTF-8 character, a hunk header or a protected value.
The live redactor in L03 §5.6 holds an unfinished pattern for up to 16 KiB.
In a synthetic multiline test, the opening and closing delimiters arrived in
different reads with 18,000 characters between them. Whole-value redaction
recognized the block. Streaming redaction gave a different result.

## Decision

Use a private synchronous byte consumer only for the project's primary
`git diff` invocation. Keep version and configuration reads, agent tools and
other commands on their usual output path. Keep the same Git policy, raw byte
limit, timeout, cancellation and child cleanup.

Decode strict UTF-8 across reads. Finish the decoder after a successful exit
and redact the entire bounded value once before parsing. Scan safe lines on
demand. A binary marker anywhere in the patch takes precedence. Return only
a validated `DiffFile` after checking the working file and cancellation.

## Consequences

The Core still needs one complete decoded patch for redaction. It can stop
constructing lines at the display limit and never needs a second contiguous
copy of Git's byte stream. A failed read or rejected result exposes no partial
hunks. The in-process timing includes the complete reply. The first byte in
the UI also depends on the desktop transport.

## Alternatives considered

Cutting input at the display limit can split a protected value and hide a
later failure. Redacting individual lines loses multiline matches. Sending
unverified chunks to a client would change the query contract and expose
data before Git exits.
