# ADR 0034 — Local audio extraction

## Context

Knowledge documents include audio and video up to four hours long. Transcription needs
bounded audio clips and their positions in the original recording. Parsing arbitrary
containers in the Core would put job scheduling and memory at risk.

## Decision

Use [Mediabunny 1.66.8](https://registry.npmjs.org/mediabunny/1.66.8) inside a disposable
worker. Keep its compressed packets in their original codec and put the selected audio
in a fresh single-track container. Construct input from a bounded byte buffer and permit
only local file formats. Limit each response and request the next clip only after consuming
the previous one. Leave billing, cancellation and authorization with the Core.

## Consequences

The package archive measured 2,457,117 bytes and contained the MPL-2.0 license. Its
SHA-512 matched the registry integrity value. Retain the license and access to the
corresponding unmodified source in distributed builds. No platform codec is required
for packet extraction. Unsupported streams return a typed failure. The transcription
provider must accept the resulting audio format.

## Alternatives considered

Shipping a native transcoder adds a separate executable, platform builds and a broader
file and protocol interface. The platform media decoder would couple ingestion to an
open Chromium window. A full decode into a single PCM buffer can exceed a worker's
memory allowance on long recordings.

## Verification

An offline smoke test on macOS arm64 sent six 3.1 second, synthetic 440 Hz recordings to
the built worker. MP4 and WebM contained a video track as well. The other inputs were MP3,
FLAC, Ogg Opus and PCM WAV. FFprobe reported one audio stream and no original title in all
six outputs. FFmpeg decoded each without an error. MP4, WebM, MP3, FLAC, Ogg and WAV ended
at 3100, 3101, 3110, 3100, 3114 and 3100 ms respectively. The Ogg input became WebM Opus.
No provider or user recordings were used. Unit tests cover rebasing, the ten-minute cut,
the four-hour limit, unsupported input, cancellation and timeout.
