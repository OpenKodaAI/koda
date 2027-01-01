# 0041. Bind each result image to a call and a position

## Context

A step can retain several blobs. A reference keeps a blob alive but cannot distinguish
an image sent to a model from a file containing arguments or a textual result.

## Decision

Record the exact derivative in a STRICT relation keyed by call and ordinal (0–4).
Require both the association and the reference for replay. On deletion, release a
reference only when no other position or payload of this call still needs the blob.

## Consequences

Recount can reconstruct ownership from the call and association. Earlier results keep
their text and cannot gain images from ambiguous historical references.

## Alternatives considered

Using the result blob would displace the textual envelope. Inferring the image by MIME
or by insertion order would allow a retained, unrelated blob to become model input.
