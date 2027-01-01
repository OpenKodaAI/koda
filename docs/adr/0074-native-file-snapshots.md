# 0074. Reconcile native file membership before publishing changes

## Context

Drive changes apply to an account, including files outside the selected folder.
Dropbox deletions can identify a path without the file ID used by the index.
L13 can apply explicit removals to a previous snapshot or replace a complete
snapshot. It cannot safely infer missing files from an incomplete response.

## Decision

Issue a scope-bound cursor after completing all pages. An unchanged continuation
returns empty files and removals. Rebuild the scoped snapshot on reported changes
to resolve moves and path-only deletion. Reject partial or cyclic pagination and
bound the number of records. Obtain the Drive start token before enumeration.
Use the existing validated archive reader to extract the HTML from a Google Docs
export and reject ambiguous archives.

## Consequences

Reconciliation can increase request counts after a change. L13 can retain
unchanged content by hash. The strict download cap and the existing account
gate still apply. Sheets CSV covers the first worksheet. Graph redirects
remain outside the Graph-only host policy.

## Alternatives considered

Applying account-wide changes directly could ingest unrelated files. A second
persistent membership map would need its own transaction and migration.
Trusting redirect hosts for downloads could disclose an account credential.
