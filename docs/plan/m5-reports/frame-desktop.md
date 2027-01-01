# M5 desktop MCP App evidence

The Electron scenarios in `e2e/electron/mcp-app.electron.ts` use the existing
desktop profile, native chat and loopback provider fixtures. They exercise the
built Core through the desktop RPC port and the chat renderer through the UI.
No production imports or new test hooks are required. The SDK server loads
`s8-app-desktop.mjs` only with the fixed `--desktop-fixture` argument.

- L15 AC 18. With Labs off, the model sees the fallback text and the conversation
  displays the localized notice. The SDK trace records one inspection and no read.
- L15 AC 17. Consent and reviewed tools precede the approved model call. The
  real widget has an opaque origin, no preload bridge or WebRTC, denied media
  permissions and the intersection of declared and approved connect origins.
  Electron prevents navigation. Reload issues a new origin. The host asks before
  opening a link and reports cancellation. A missing or reused gesture fails.
  A foreign tool fails with a generic bridge error. One approved save reaches
  the SDK. Stopping the server cancels a pending save and prevents remounting.

On macOS arm64, `m5-fd-first` passed Node typechecking, scoped ESLint with a
complexity limit of 10, the test build and both Electron cases with one worker,
tracing and retries off. `m5-fd-related` passed 12 tests across the composed SDK
client, Core frame policy, renderer bridge and block with a cap of eight workers.

This run used a projected integration checkout. Repeat on the merged branch
and in Linux CI with a working execution sandbox. Live paired transport, external
browser launch and third-party traffic were outside this desktop test.
