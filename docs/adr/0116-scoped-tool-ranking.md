# 0116. Reuse only the text index of an identical authorized tool list

## Context

The persistent trigger-maintained search index includes hidden tools and
can have another account's text for a shared name. Filtering results after
ranking still lets hidden documents alter BM25 frequencies. This also
affects sessions with only native tools visible.

## Decision

Build a contentless FTS5 index from the freshly authorized names and
unwrapped descriptions in registry name order. Map SQLite row IDs back to
positions in that same order. This preserves the name tie-break and keeps
descriptions, schema, loaded state and permission decisions out of the
stored rows. Keep at most one serialized index per search tool in memory,
up to 8 MiB. Reuse it only when the SHA-256 of the JSON array of ordered
name and text pairs matches. A changed scope with identical searchable
text can share token statistics. Every result uses the current projection.

## Consequences

Every search reads grants and overrides again. A change to any searchable
name or description rebuilds the entire index. Cold and oversized searches
pay the construction cost. Contentless indexes still contain token data.
The image stays inside the Core, never on disk, and is replaced on a change.
The application database and its triggers stay unchanged.

## Alternatives considered

Filtering global hits lets a private description select an authorized
name. Caching results or checking a definition hash alone misses changes
in scope, loaded tools or approved text. Rebuilding an identical private
index for every query repeats tokenization on the Core thread.
