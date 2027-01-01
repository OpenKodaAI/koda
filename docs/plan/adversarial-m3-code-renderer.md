# Adversarial review of the M3 code: context, numbers and renderer

Fable 5.2 (low), read-only. Verbatim report.

Audit of M3 slice "context, numbers and renderer", by reading only. No builds or suites were run. Line numbers marked ≈ are approximate.

## Blockers

1. **[BLOCKER] Agent screens show an invented "Context usage 0%" and never show the working count on desktop**
   - Where: `/home/user/koda/src/core/agents/view.ts:109-110`; `/home/user/koda/src/renderer/src/app/data/AgentsLiveFeed.tsx` (`applyAgentLiveItems`); `/home/user/koda/src/renderer/src/features/agents/sections/ModelSection.tsx:32,89-96`; `/home/user/koda/src/renderer/src/features/agents/editor/EditorPreviewPanel.tsx:75-87`. Spec: L10 §5.6, L30 §5.9 row 28, AGENTS rule 12.
   - What: the Core's agent view hard-codes `workingCount: 0, contextUsage: 0`; the contract comment says both come from `agents.live` at M3. The renderer's only writer of live facts keeps `mood` and `activity` and drops `workingCount` and `contextUsage`. An agent whose session is at 60% of its window shows "0 of 200K" and an empty meter. `CurrentActivity` never shows "N working".
   - Fix: keep `workingCount` and `contextUsage` in the live store and read them in the agent views. Make `contextUsage` nullable in the view and render "—" when the Core has no snapshot. Remove the hard-coded zeros from `view.ts`.

2. **[BLOCKER] Failed model steps are priced as if the whole prompt was billed**
   - Where: `/home/user/koda/src/core/provider-net/stream-step.ts` (catch and finally of `streamStep`, ≈220-232); `/home/user/koda/src/core/context/tokens/step-estimates.ts` (`usageEstimator`); `/home/user/koda/src/core/provider-net/one-shot.ts` (catch, `usage: {}`); `/home/user/koda/src/core/engine/runner/model-step.ts:197-213`. Spec: L21 §5.8.
   - What: a step that fails records `usage: null`, so the estimator fills `inputTokens` with the full assembled prompt and the ledger computes a cost. The estimator ignores `event.status`. A 100k-token prompt that gets three 429s writes three rows of about 100k input tokens each, with money the vendor never charged. That inflates Today, `status.todayCostUsd` and L09 budgets.
   - The one-shot path does the opposite: `usage: {}` with the comment "vendors do not bill a rejected request". That in turn records a timed-out title call as a computed $0 with `estimated = 0`, against §5.8 "aborted, no usage → estimated".
   - A stream aborted after `finish-step` delivered real usage throws that usage away and estimates, against §5.8 row 1.
   - Fix: one rule in both paths. `status = error` before the first stream part gets zero counts and no estimate. `aborted` after the first part gets the estimate, or the real usage if `finish-step` was seen. Never record a computed 0 for an aborted one-shot. Add a test per case.

3. **[BLOCKER] An approval answered in its last 5 seconds is silently lost**
   - Where: `/home/user/koda/src/renderer/src/shared/lib/deferred-answers.ts` (`holdAnswer`, fixed `UNDO_WINDOW_MS`); `/home/user/koda/src/renderer/src/features/chat/components/pending/use-pending-requests.ts:44-52`; `/home/user/koda/src/renderer/src/features/inbox/store.ts` (`decide`). Spec: L06 §5.11.1, L09 §5.8.
   - What: the hold window is always 5 s and ignores `approval.expiresAt`. The card shows a live countdown; the person clicks Allow with 3 s left; the UI shows it answered; the Core expires the approval; the next `approvals.list` refetch calls `dropHeldAnswer` with no toast. The Core records an expiry and the run goes `held(approval-expired)`.
   - L06 §5.11.1 says "an answer is never dropped" and, two lines later, that the held answer "is forgotten" on expiry.
   - Fix: pass the expiry into `holdAnswer` and clamp the window to `min(5 s, expiresAt − now − margin)`, sending at once when under about 6 s. When a held answer is dropped because the request closed, show a notice. Fix the spec sentence.

## Major

4. **[MAJOR] Token estimate of a growing agent message is cached at its first size**
   - Where: `/home/user/koda/src/core/context/tokens/estimates.ts` (`message`); `/home/user/koda/src/core/context/assembly/history.ts` (`count(entry.text, entry.messageId)`); `/home/user/koda/src/core/engine/runner/driver.ts:172-218`. Spec: L07 §5.3, AC 6.
   - What: a run writes all its steps into one agent message. The assembler caches that message's count by id on step 2 and returns the same number for every later step and run; nothing updates or deletes the row. Multi-step runs are under-counted, so `context.window_exceeded` fires late. `recordReported` then sees reported > estimated and pushes the per-model ratio toward 2.0 for every conversation on that model.
   - Fix: cache only messages whose status is terminal, or key the row by `(message_id, sha256(text))`. Add a three-step run test asserting estimate equals a fresh count.

5. **[MAJOR] History flattens a multi-step run into one assistant message**
   - Where: `/home/user/koda/src/core/api/compose/runner-context.ts` (`messages.history`, `callRows`, ≈255-275); `/home/user/koda/src/core/context/assembly/history.ts`; `/home/user/koda/src/core/context/assembly/cache.ts`. Spec: L07 §5.1 section 12, §5.9.
   - What: step N sees `assistant[text of all steps concatenated, call1..callK]` then `tool[r1..rK]`. Text written after a tool result appears before the call. The message content also changes every step, so the last-message breakpoint written on step N cannot be read on step N+1; with explicit caching each step pays a cache write on the run's tail and gets no read.
   - Fix: build one assistant/tool pair per model step, ordered by step, so earlier pairs are byte-stable.

6. **[MAJOR] After a restart, or past 2,048 calls, history sends the 2,000-character preview instead of the tool result**
   - Where: `/home/user/koda/src/core/api/compose/runner-context.ts` (`resultCache`, and `modelResult: deps.results.get(step_id) ?? row.result_preview`).
   - What: the full model-visible result lives only in an in-process map. After a Core restart, or eviction, every earlier tool result in the session is replaced by its preview with no marker. The cached prefix is invalidated and the snapshot categories shift.
   - Fix: read the model-visible result from the result store (`result_blob`), or persist exactly what was sent. If only a preview exists, append a fixed "truncated after restart" marker.

7. **[MAJOR] Status bar shows "0 running" and hides "Needs you" while the Core says otherwise**
   - Where: `/home/user/koda/src/renderer/src/features/statusbar/hooks/use-status-model.ts:31-46,48-76`; `components/AgentsItem.tsx` (`count = list.length`); `components/NeedsYouItem.tsx` (`count = pending.length`); `components/status-items.tsx` (`centerEntries`). Spec: L22 §5.1, §9.
   - What: the running count is rebuilt from `status.running` joined to the agent list, and rows whose agent is not in the list are dropped. Until `agents.list` resolves, or for an agent missing from it, the bar shows "0 running" while `status.runningAgents` is N. `status.runningAgents` and `status.needsYou` are never rendered.
   - The Needs-you number is the length of the first page of `needsYou.list` (default 50): it shows 50 for 51 or more, and the chip is absent while the query loads or fails.
   - Fix: render the two counts from the snapshot. Use the joined lists only for popover rows. Show an unnamed row for an agent the list lacks.

8. **[MAJOR] The bell says "no notifications" on desktop while the Core counts unread items**
   - Where: `/home/user/koda/src/renderer/src/features/statusbar/hooks/use-status-data.ts` (`services.inbox.list()`); `components/NotificationsItem.tsx`; `/home/user/koda/src/core/status/snapshot.ts` (`notificationsUnread`).
   - What: the bell reads the legacy fixture service, which serves nothing on desktop, so the dot is off and the popover says empty. `status.notificationsUnread` (fed by the M3 producers) is never read.
   - Fix: drive the dot and count from `status.notificationsUnread` and the rows from `inbox.latest`. Until the rows are wired, show the count with a Coming soon body.

9. **[MAJOR] Today's cost in the bar is a partial sum with no mark; estimates are never marked**
   - Where: `/home/user/koda/src/core/usage/today.ts` (`moneyOf`); `/home/user/koda/src/renderer/src/features/statusbar/components/TodayItem.tsx`; `components/TodayPopover.tsx`.
   - What: `billedMicro` is null only when every `api` row is unpriced. With one priced and nine unpriced calls the chip shows the cost of one as today's spend. The "partial" line exists only in the popover. `estimatedRequests` is rendered nowhere. Rows with unknown counts add 0 tokens to a plain total.
   - Fix: prefix the chip with "≥" (or a partial glyph with accessible text) when `today.unpricedRequests > 0`, and with "~" when `estimatedRequests > 0`. Add the estimated count to the popover.

10. **[MAJOR] "Today" does not roll over at local midnight**
    - Where: `/home/user/koda/src/core/status/service.ts` (`sources.today`, `dirty`); `TodayPopover.tsx` (`useQuery('usage.today')`).
    - What: the snapshot is recomputed only on `feed.appended`, `usage.recorded` or a client becoming visible. A window left visible on an idle Core keeps showing yesterday's tokens and cost as today's until some unrelated write. The popover cache has the same problem. No test covers a day change.
    - Fix: while a subscriber exists, arm one `clock.setTimer` for the next local-day boundary that marks usage dirty, dispatches and appends a `usage` feed row. Test with the fake clock.

11. **[MAJOR] A window past its reset reads "0% used"**
    - Where: `/home/user/koda/src/renderer/src/features/statusbar/lib/usage.ts` (`withCountdown`, `{ ...window, used: 0, resetsInSeconds: 0 }`).
    - What: when the countdown reaches zero the renderer writes `used: 0` until the Core reports again. The real figure is unknown.
    - Fix: set `used: null` (dropped by `knownWindows`) and trigger a refetch.

12. **[MAJOR] `agents.live` has no subscriber cap and no principal filter**
    - Where: `/home/user/koda/src/core/agents/live/live.ts` (`watch`); `/home/user/koda/src/core/api/routes/live.ts`; `/home/user/koda/src/contracts/rpc/live.ts:119` (`remote-allowed`). Compare `forPrincipal` in `/home/user/koda/src/core/status/snapshot.ts`.
    - What: `status.watch` strips activity params for remote principals; `agents.live` sends the same activity lines with params (conversation titles, tool activity params) to any paired device. It also accepts any number of streams, each forcing a full evaluation of every agent on open.
    - Separately, the 16-subscriber status cap is global, so one paired device holding 16 `status.watch` streams makes the desktop's reconnect fail with `status.too_many_subscribers`.
    - Fix: pass the principal into `agentLive.watch` and strip params for remote. Cap `agents.live` subscribers. Make the status cap per principal with a reserved local slot.

13. **[MAJOR] Stream items pile up without bound in a hidden window**
    - Where: `/home/user/koda/src/renderer/src/features/chat/store/chat-stream.ts`.
    - What: the batcher picks `requestAnimationFrame` whenever the function exists. The comment claims a timer fallback for "a hidden page", but rAF does not fire in a hidden or minimised window. During a long run every item is appended with `[...old, ...items]`, which is quadratic copying, until the window is shown. Phase, pending card and queue stay stale meanwhile.
    - Fix: when `document.hidden`, flush on a timer; flush on `visibilitychange`; push into the existing array.

14. **[MAJOR] An inbox or needs-you event whose handler throws is skipped for good**
    - Where: `/home/user/koda/src/core/inbox/producers/consumers.ts` (`guarded`, `step`).
    - What: on any exception the savepoint is rolled back, a warning is logged and the cursor still advances. A transient failure on `approval.requested` means the row and inbox item never exist. `rebuild()` runs only when the cursor meta key is missing.
    - Fix: on a handler error, stop the batch without advancing and retry with a bounded count, or run a rebuild for that run or approval. Add a consistency rebuild at boot. Test a throwing source followed by recovery.

15. **[MAJOR] Acceptance criteria with no test or only a weak one**
    - No test file exists for `/home/user/koda/src/renderer/src/shared/lib/deferred-answers.ts` (flush on unload and navigation, replace-while-held, drop on expiry); `pagehide` is exercised only in `DecisionBlock.test.tsx`.
    - `/home/user/koda/src/core/usage/today.ts` has no unit test for the null-money rule or the zone and day boundary. `/home/user/koda/test/contract/m3-status.contract.ts` asserts only a zero day.
    - No test found for: the principal view of `agents.live`, a multi-step message estimate, error-row cost. The hidden-client 5 s rule and the 16 cap are not in the contract suite (they may be in `status/service.test.ts`; not verified).
    - Fix: add those tests. Run the contract tests on both legs with a priced call, an unpriced call and an aborted call.

## Minor

16. **[MINOR] A recorder exception on a successful call loses the ledger row and the reply** — `stream-step.ts`: `recordOnce` sets `recorded = true` before `record()`; if it throws, the catch rethrows without a row. Fix: set the flag after success and retry once with `usage: null`.
17. **[MINOR] Failed and cancelled steps close with `usageEventId: null`** although a row was written — `model-step.ts` `close('failed', null, …)`. Fix: carry the id on the thrown error.
18. **[MINOR] Title calls have no `agentId` or `rootRunId`** — `/home/user/koda/src/core/api/compose/runner-title.ts`; agent-day and run spend never include them. Fix: add both.
19. **[MINOR] Live store is never cleared** — `/home/user/koda/src/renderer/src/shared/agents/live-store.ts`; a "working" mood persists through a dead Core, and archived agents stay. Fix: `reset()` on link close and epoch change.
20. **[MINOR] `status.watch` always opens with `visible: true, focused: true`** — `use-status-watch.ts`; a reconnect while hidden resets the Core to visible. The `clients` map evicts live clients at 64 back to visible. Fix: send real state on open; delete the client entry on close.
21. **[MINOR] Pending card lists every pending approval before the session id is known** — `use-pending-requests.ts`; `sessionId` is undefined until the transcript loads, so the query is unfiltered and other conversations' approvals appear here. A held answer is then dropped when the filter narrows. Fix: `enabled: sessionId !== undefined`.
22. **[MINOR] Held answers live only in memory** — a renderer crash or a Core restart inside the window drops the click (the request stays pending). `sent` entries are never pruned. Fix: prune on resolve; document the crash case.
23. **[MINOR] Markdown images are not overridden** — `markdown-components.tsx`; the desktop CSP blocks them, so the user sees a broken image, not the L03 §5.10 click-to-load placeholder. Fix: add an `img` component.
24. **[MINOR] Link URLs have no scheme check at the contract** — `LinkPreview.url`, `BlockAction.href`, source `url` in `/home/user/koda/src/contracts/entities/message-blocks.ts`; safety rests on React 19 and main's `isOpenableExternalUrl`. Fix: restrict to `https?:` and `mailto:` in the schema.
25. **[MINOR] Pending card accessibility** — `PendingRequestCard.tsx`: `aria-label` on a `div` with no role; the expiry countdown and the held state are not announced. Fix: `role="region"` and a polite live text.
26. **[MINOR] Inbox store on the web build** — `features/inbox/store.ts`: Approve always sends `allow-once`, which is not an option of budget or outcome-unknown approvals. L30 row 16 says undo of a decision is removed, but it exists. Fix: map by the approval's options; align L30.
27. **[MINOR] Mock and real Core differ** — `mock-core/handlers/live.ts` and `status.ts`: needs-you keys are always `apr:` (Core uses `run:` for blocking ones), title is `target ?? toolName` (Core: `tool_name ?? target`), `limit` and `cursor` are ignored, no `?message=` in href, status coalesce is 1,000 ms (Core: 250 ms). Fix: align the mock; add a parity test.
28. **[MINOR] Documents disagree** — L01 §5.12 says status coalesces at 1,000 ms, L22 §3.2 says 250 ms. The header of `/home/user/koda/src/core/api/compose/context.ts` says the estimator is not wired; `compose.ts:219` wires it. Fix both.
29. **[MINOR] Determinism rule 4** — `randomBytes`, `hostname()` in `runner-context.ts`; `Intl.DateTimeFormat().resolvedOptions()` in `turn-context.ts`. Fix: inject them.
30. **[MINOR] Reply-to quote is not wrapped and `</turn_context>` is not escaped** — `turn-context.ts`. Fix: wrap when the quoted message or session is tainted; escape the delimiter.
31. **[MINOR] `hostsOnline: 1, hostsTotal: 1` and `terminals: 0` are literals** — `status/snapshot.ts`; the desktop popover shows "1/1" above an empty list. Fix: hide the item until a source exists.
32. **[MINOR] Estimator keeps up to 512 steps' full streamed text and never frees finished ones** — `step-estimates.ts`. Fix: delete on step close.

## Counts

- Blocker: 3
- Major: 12
- Minor: 17

## Could not verify by reading

1. Whether a held answer flushed from `pagehide`/`beforeunload` reaches the Core before the port or socket is torn down (window close, quit, reload), given the promise hops in `CommandRunner.run` and the lazy transport.
2. What the provider receives and caches for the flattened history, and whether `result_preview` carries the untrusted envelope.
3. Whether provider usage windows are non-null on desktop at M3 (which decides if finding 11 is visible today), and whether the suites pass on the tree as it stands under the closing-pass edits.
