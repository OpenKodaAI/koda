# ADR 0053 — Isolate Linux desktop image decoding from Electron's GLib

## Context

A selected PNG caused the desktop Core to restart on Ubuntu 26.04.1 with
GLib 2.88.0. A JPEG sent through the byte upload path lost the connection at
commit. A standalone worker with the same Sharp 0.35.6 and libvips 8.18.8
succeeded in Node and terminated with signal 11 in Electron 45.7.0. On Debian
12 with GLib 2.74.6 the same Electron run completed with GObject assertions.
[Sharp documents the conflict](https://sharp.pixelplumbing.com/install/#electron-and-linux).
A worker thread shares its process's loaded native libraries.

## Decision

Load the matching [Sharp WebAssembly package](https://sharp.pixelplumbing.com/install/#webassembly)
in the upload and artifact workers on Linux under Electron. Use a synchronous
[resolution hook](https://nodejs.org/api/module.html#moduleregisterhooksoptions)
only while importing Sharp in that worker. Direct its Linux binding requests
to the installed Wasm package and remove the hook even on failure. Resolve the
package before installing the hook so a missing dependency fails closed.
Keep native Sharp for standalone Node and the other desktop platforms.

The Wasm build preserved outlines but rendered no glyphs from the test SVGs.
Use the already pinned `@napi-rs/canvas` inside Linux Electron image workers
to render SVG bytes at the checked dimensions. Pass only binary input.
Keep the artifact reference checks ahead of rendering. Feed the in-memory
PNG to Sharp. Leave the source untouched (R551).

## Consequences

Pin both packages together. The Linux desktop needs the matching JavaScript,
Wasm and worker files. Exercise the packaged build in M11. Maintain the input
pixel budget, per-request deadline, worker heap limits, orientation, metadata
removal and artifact preview checks. Recheck codecs and the loading boundary
when either the Electron runtime or Sharp is upgraded. The release notice
inventory must include the Wasm distribution and its bundled libraries.
SVG fidelity depends on local font availability. Check visible labels and
inline images, and compare the output with and without a referenced local file.
Run these checks with the installed package and reference fonts as well.

## Alternatives considered

Converting text to paths preserved letter shapes but dropped an embedded PNG
in a comparison of the two renderers. Changing timeouts cannot recover a crashed process. A second Electron process
still loads GLib. A local test of deep binding aborted at startup. A private
libvips build would require per-architecture packaging and updates. A separate
Node executable would add another runtime to every Linux desktop installation.
