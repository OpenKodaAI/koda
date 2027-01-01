# ADR 0170 — Prevent a CLI fallback from repeating an action

Accepted on 2026-12-17. Implements L04 §5.9, L05 §3.2 and L06 §5.8.

## Context

A subscription runtime can report an exhausted window and still finish the request. Conversely,
it can refuse a turn without reporting a reset time. The native driver waits for a completed
model call before executing its requested tools. A CLI may already have run a command or sent
a message when the refusal arrives.

The [Codex 0.178.0 error codes](https://raw.githubusercontent.com/openai/codex/rust-v0.178.0/codex-rs/app-server-protocol/schema/typescript/v2/CodexErrorInfo.ts)
distinguish an exhausted allowance from rate limiting. The [Claude SDK rate limit event](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent)
can report a rejection without a utilization figure.

## Decision

Require a structured refusal confirmed by the failed turn. Carry only the catalogued error and
any reported reset into the existing [fallback policy](0013-native-fallback-routing.md).
Keep window measurements and cooldowns with the login pinned to the executing host. The local
selection can reference a different login. Check the saved grant before a crossing and again
when committing a handoff.

Use the failed model step's position in the run to locate its own tool calls, including those
recorded through permission callbacks. Preserve a pending outcome approval. When a non-read
action could have executed or the runtime reported a file change, stop with `run.interrupted`
before a handoff or a timed retry. A file notification can prevent a replay without attesting
a change to the workspace. The leased workspace scan still owns that determination.

## Consequences

The original error and usage stay on the failed attempt. The credential can cool down even
when the run stops. A user can inspect the partial answer and decide how to continue. A denied
action, a read or a tool from an earlier step leaves the normal fallback path open.

## Alternatives considered

- Routing from percentages or diagnostic text risks a billed request after a successful turn.
- Checking only streamed tools misses calls recorded through mediation.
- Holding every failure until the reset can repeat an action. Blocking every run with any
  prior tool call would also prevent safe retries after unrelated work.
