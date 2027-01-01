# Requested link previews keep temporary blob references

## Context

A user can request a link preview outside the lifetime of a tool call. The image protocol
serves only referenced blobs. Keeping a synthetic tool owner would extend access indefinitely
and imply that a model produced the image.

## Decision

A requested preview uses the existing blob store with a `link_preview` reference. Its owner
id hashes the optional message id and page URL. Another request refreshes the reference.
The collector releases the reference after 24 hours, then uses the normal zero-reference
grace period and backup protection. Automatic agent previews keep their tool owner.

## Consequences

The owner id reveals no query string. Removing a preview reference leaves other owners intact.
A requested image can be collected after the cache lifetime. A later request rechecks network
and image permissions. The schema already supports registered owner kinds.

## Alternatives considered

An unreferenced blob cannot be resolved by the desktop. Saving page metadata back into a
message would modify history when a person merely views a link. Serving remote URLs from the
renderer would bypass the Core's media policy.
