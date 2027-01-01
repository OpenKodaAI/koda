# 0047. Authorize attachment readers separately from transcription choices

## Context

A device can steer a run started on the desktop. A later run may read messages
created by either principal. A transcription choice is valid for one sender,
run, message, attachment position, blob and destination.

## Decision

Read the sender from the matching `message.created` event and the reader from
`runs.initiating_principal`. Validate both against the principal schema. Where
an older projection has no matching event, use the initiating principal. The
upload module checks both actors' access to the conversation and blob whenever
they differ. It attributes transcription to the sender and verifies any one-use
choice against that sender. The model receives only the adapted attachment.

## Consequences

Steering retains the caller's choice. A later reader must still be authorized
when reusing a cached transcript. Copies and imports receive no live choice.
Existing agent and conversation cost attribution remains unchanged.

## Alternatives considered

Using the run initiator alone loses the choice on a steer. Checking only the
message sender could allow a later reader to use another caller's access.
