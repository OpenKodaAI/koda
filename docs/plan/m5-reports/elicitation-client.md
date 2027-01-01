# M5 elicitation through the desktop Core

The L15 §5.11 tests use `openTestCore` and `createInProcessClient` from
`src/core/api/testing`. The ordinary desktop router handles consent, server
preview, tool approval and response. A scripted model selects the tool. The
supervised stdio fixture in `test/fixtures/mcp-launch/s8-elicitation.mjs`
uses the SDK's `McpServer` and reports only a verdict to a temporary trace.
The peer compares the full answer before acknowledging the call.

- AC 16 covers the agent-scoped tool, a second agent's inventory, the
  read-only device and agent principal refusals, required fields, the
  `waiting_input` state, one accepted answer, replay, cancel, ten-minute
  expiry and a sensitive field. The outer tool timeout is eleven minutes.
  The tests inspect model requests, session events, messages and the
  elicitation audit row for the fixture's private markers.
- AC 38 covers immediate refusal of a file URL and explicit acceptance of
  an HTTPS decision. The tests exclude the tool approval by its exact ID.
  The fake OS bridge records the destination and the URL policy requested
  by the Core. The decision exposes the origin only.

This suite exercises the RPC action behind the button. It does not drive
the renderer, open a browser or make a vendor request.
The no-run case (AC 40) remains in the supervised transport tests.

## Verification

On the staged M5 composition, `m5-elicit-client2` passed five of six cases.
The accepted HTTPS URL reached the fake OS bridge with source `link`.
L03 §5.12 requires the second check to retain the stricter `server` policy
for MCP elicitations. The URL itself was correct.

With the composition passing `server`, `m5-elicit-client3` passed 43 tests
across five files, including all six client scenarios, the supervised peer,
elicitation, external URL and main bridge suites. Vitest reported eight
workers as the ceiling. Core type checking, scoped ESLint with complexity
limited to ten and formatting checks also passed on the projection.

## Restart recovery

The restart client test takes a SQLite snapshot during a live SDK question,
drains the child and reopens the same temporary profile on that snapshot.
This simulates the database state left by a crash without killing a process.
A separate case reopens after an ordinary shutdown. With automatic resume
off, the unlocked Core reports the abandoned run as interrupted. It rejects
the old answer both before and during a later question in the same chat.
The SDK verifies the new response. The test checks that a stale form marker
reaches neither the database nor the scripted model.

The frame bridge writes a message update in the same transaction that
expires the audit record. It matches the original session, run, agent and
question on the current branch. The transcript keeps its question and
records the closing time and reason without inventing a submitted form or
a selected option. Boot recovery still owns the run transition.

Both forms and URL decisions kept their original future deadlines in
`m5-elicit-restart2`. With the new contract, `m5-elicit-restart3` also
caught missing closure reasons on timeout and cancellation.

After the recovery change, `m5-elicit-restart5` passed 89 tests in seven
files with eight workers as the ceiling, including all nine SDK client
cases. The Linux-only process reaper case was skipped on macOS. Core type
checking, formatting and scoped ESLint passed. The complexity limit was
12 except for the existing frame dispatcher file, checked at 15.
