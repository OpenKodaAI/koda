# M3 renderer, round 2

The fourth patch series was applied to `46815ffd`, in order, from `b4891871` to `ed94e701`.
The earlier context and cost decisions are R155–R166. The engine report covers the remaining
history and ledger work. No review round was spent on these regressions.

## Findings

| Finding                     | Reproduction and resolution                                                                                                                                                                                                                                     | Evidence                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| N6                          | A permanent host grant did not load the image. The UI now observes grant changes, reloads the original image, and asks for the exact host that blocked a redirect. A tainted session still needs a click.                                                       | `828e9b66`, `7c7aa445`, `a57d17ad`, `3cdc12f0`, R203, R209                    |
| N10 and earlier renderer 3  | A refused or thrown send could silently disappear. A deadline shortens the undo window. Closing a window with pending answers now waits for their outcomes. If delivery cannot be confirmed, the user may keep the window open.                                 | `468cd091`, `ea6b4df6`, `537add9e`, `3dd9242f`, `b2a4d9c1`, ADR 0018          |
| N11 and earlier renderer 15 | The original contract missed null context, session taint and live shell output. The test now checks all three, distinguishes the actual transports and records the exact result or refusal.                                                                     | `380b4743`, `761110cb`, `test/contract/m3-renderer-numbers.contract.ts`, R218 |
| N12                         | A maximum output or a loop was described as a generic stop. Preserve the specific reason in both locales.                                                                                                                                                       | `1ba50d98`                                                                    |
| N15 and earlier renderer 1  | A new draft showed zero context and the editor showed a made-up memory count. Three more desktop regressions reproduced false weekly figures, an incomplete team sum and empty collections. Missing data has no graph, cost or count. Known zero still renders. | `b4891871`, `ed94e701`, `77a2ec1d`, `counts.desktop.test.tsx`                 |
| Earlier renderer 5 and 15   | The engine stores model steps separately. New visibility and unknown-session tests fail without the production behavior. Historical requests never reappear on an active card.                                                                                  | `7f59e2e7`, `0d90b1bf`, R156, R198, R224                                      |

## Additional acceptance work

- Automated image fetches use the same live policy on each hop. Before `dc4ef992` a real
  composed Core sent both tracking queries and returned an allowed image for a tainted session.
  The TLS fixture now sees neither query and also checks taint raised during the response.
  User host grants still keep queries. A page request is separate from an image grant.
  Explicitly requested images retain a reference for 24 hours. See ADRs 0017, 0019 and 0021.
- A forgotten approval after a pause or reboot and the UI's stale request list both have
  regressions. A refusal is preserved on the original step, and retry may produce one new step.
  The headless suite crashes a separate Core and moves only a temporary approval's expiry
  while the database is closed. It verifies both the step history and the file effect.
- The restore UI binds explicit consent to all conflicts, including files after the twentieth.
  Two external edits in the Electron scenario require renewed confirmation. The current client
  supplies a digest. Older clients can still force a restore without one. Multiple file restores
  do not have filesystem-wide atomicity. Another process may race the last check before rename.
- The chat shows closed sessions on demand and preserves drafts across active session changes.
  Searching older sessions and copying a message link use canonical ids. The OS, Markdown and
  renderer share a parser. User-visible link labels cannot silently disguise a different host.
- A fresh chat window and a second launch use the existing Core. Window shutdown tests cover
  running work and a held usage reset. The tray and a remote listener belong to M7 and M10.
- A save followed by re-entry into agent creation exposed a cached null. Another test observed
  an older queued save. The new form waits for the private draft queue and only reports the
  acknowledged revision. Creating an agent while the save reply is pending consumes its id.

## Evidence and limits

1. Applying the regression cases to pre-patch behavior gave 16 failed web tests and one failed
   contract test. The immediate post-patch web run passed 126. The contract's mock project
   passed two and skipped five before the complete transport matrix.
2. The fourth integration `c1e03ca9` passed the separate type check, formatting and
   `pnpm check` on macOS with 4,684 passes and 13 skips. CI passed macOS and Windows.
   Linux contract execution in a sandbox-unavailable environment denied the shell job.
   That job did not prove live output. It needs verification on a later revision.
3. With `82aee6ee` the local production build passed, then the full matrix passed 294 tests
   across 34 files, skipping three. Each transport exercised 214 of 216 declared procedures,
   with 201 validated successes on both. The two M4 procedures were intentionally unserved.
   R218 counts rejections separately. Server-side grants and native bridge actions still require
   their own composed tests. The partial matrix correctly fails when a procedure is absent.
4. At that same point browser tests passed 148 of 149 and Linux Electron passed 25 of 26.
   The draft regression above and the Xvfb handoff each failed before correction. The isolated
   draft flow now passes four repeats and the second instance test passes three repeats.
   These runs do not replace the milestone gate.
5. A forced termination may lose an answer not yet handed off. Browser unload remains best effort.
   Actual provider chat, signed packages, and OS scheme installation were not exercised here.
6. At `8dcf5641` type checking, formatting and the macOS check passed with 4,750 passes
   and 13 skips. The remaining two differences from remote CI at `c1e03ca9` are covered
   separately. The failed second launch ran without the Xvfb authorization environment.
   The updated test passes its display environment to that process. A second match for a
   message was the sidebar preview. The assertion now checks the transcript. At `7409604b`
   two Linux repetitions of launch, external links and deep links passed all six cases.
7. At `9ee8121b` the shell contract waits for the actual sandbox status and a live snapshot.
   Where unavailable, the test first proves the denial and absence of output. It then uses
   the public confirmation in a disposable test profile for a single `echo hi`, and restores
   the preference. Mandatory mode rejects that fallback. The three contract suites passed
   21/21 each on macOS and on Linux with and without sandbox support. Mandatory Linux
   passed all 34 composed tool cases. The negative control failed as expected on Linux
   without support. The remote runner still needs confirmation.
