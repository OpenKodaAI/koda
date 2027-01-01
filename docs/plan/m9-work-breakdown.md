# M9: browser and computer use

Planning baseline `ed47db10` with contract 0.8.0 frozen for M7. See the [handoff](handoff.md), the
[M7 breakdown](m7-work-breakdown.md) and the [M8 breakdown](m8-work-breakdown.md) for inherited
work. [L23](../spec/logic/L23-computer-use.md) owns the detailed behavior. Decisions R4440 to R4457
below, and R4492 to R4497 of the freeze, are in the [reconciliation log](../spec/logic/RECONCILIATION.md). All exit
checks are open.

## 1. Baseline and risk

| Measure    | State before M9                                                                                                                     | M9 target                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Contract   | 0.9.0 after M8 with 552 production paths. Topic `computer`, 13 bridge messages, 12 settings and the hotkey id exist without a body. | 0.10.0 with 569. Seventeen additions, one persisted event type replaced by seven. |
| Guardrails | Class `computer`, step 14 with `computerOwnObservationOnly`, and `clickAt` in `approvals.answer`. No caller sets them.              | Real facts from a live session, grants by domain and the injected input check.    |
| Proxy      | One listener for each sandbox. None for a browser.                                                                                  | A listener for each browser context with the address rule at connect time.        |
| Main       | No driver process, indicator, panel or hotkey.                                                                                      | A stop path that works while the Core is blocked.                                 |
| Criteria   | 45 assigned to M9. Five need a host (R4440).                                                                                        | 40 with a test. L23 AC 22 stays manual.                                           |

| Risk                                                       | Response                                                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A page reads a filled secret or reaches the local network. | Prove it in a real Chromium with canaries, a rebinding name, a worker, a WebSocket and WebRTC.                       |
| The person cannot stop the agent.                          | Main owns the stop. Test it with the Core loop and the driver both blocked.                                          |
| An injected click answers an approval.                     | Compare the time of the click with the events of the driver on every platform, also where window bounds are unknown. |
| A desktop session looks verified and is not.               | Keep the Experimental label in the build. Record what only a real machine shows as not verified.                     |

## 2. Decisions

| #     | Topic                    | Decision                                                                                                                                                                                                                                                                                          |
| ----- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R4440 | Host criteria            | L23 AC 28, 29, 31, 32 and 38 move to M10. They need an SSH host, a host Core and `koda-desk`, which M10 adds. M9 keeps 40 criteria and M10 gets 215. The ports of M9 take a host id from the start.                                                                                               |
| R4441 | Library                  | Use `playwright-core` instead of `playwright`. The Core needs only the browser client, and the revision marker is compared with that package. Pin it and `@playwright/test` to one version, so that CI tests the revision that users download.                                                    |
| R4442 | Browser download         | The build manifest gets the `browserBuilds` schema now. The release workflow of M11 fills it. A build without an entry offers Chrome and Edge only, as L23 §5.1 says. Tests install a fixture archive that holds a real Chromium.                                                                 |
| R4443 | Desktop driver           | Keep `robotjs` 0.9.1. It has N-API prebuilds for the six targets and needs no compiler. It enters `asarUnpack`, the native module inventory and the signature check of L29.                                                                                                                       |
| R4444 | Last input               | Main reads `powerMonitor.getSystemIdleTime()` for each platform through `os.idleTime`, which M7 added. A second native binding would only improve the resolution. The check has a resolution of one second, so an input in the same second as an injected event is noticed before a later action. |
| R4445 | Image work               | Scale and encode with `sharp`, which M4 ships for uploads, in a worker of `core/computer`. L23 §8 excluded it before that decision. Three more WebAssembly codecs would duplicate it. Lanczos, WebP and PNG are the same calls.                                                                   |
| R4446 | Wayland client           | Write the portal calls over `@homebridge/dbus-native` in the driver process. It is maintained, and `dbus-next` had its last release in 2022. The driver uses one session for screen and input, which needs no file descriptor.                                                                    |
| R4447 | Session events           | Replace the placeholder `computer.event` with the seven types of L23 §2.3. No code has written it, so version 1 can change. An old row with that name still reads as an unknown event.                                                                                                            |
| R4448 | Browser grants           | A grant holds the action class and the registrable domain. A public suffix list decides the domain. An address without one uses its exact host. A grant dies with the session.                                                                                                                    |
| R4449 | Decision before the call | The target is resolved before the approval and again after it. When the element, its frame origin or its accessible name changed, the approval is void and the tool returns the new snapshot.                                                                                                     |
| R4450 | Element references       | A reference belongs to one snapshot of one page. A navigation or a newer snapshot makes it invalid with `browser.stale_ref`. Without it, a click can reach another element than the one approved.                                                                                                 |
| R4451 | Text output              | Every `observe` result passes the redactor and the truncation of L08 §5.4 before it is stored. The snapshot of a large page is cut at whole nodes and says how many it left out.                                                                                                                  |
| R4452 | Take-over streams        | Frames and input of a take-over go to one local client at a time. The first viewer gets it. A second gets the last frame time and no picture. Input needs that same client.                                                                                                                       |
| R4453 | Kill switch              | The kill switch of L09 ends browser and desktop sessions through the same path as `computer.stop`. Main also runs its own stop when the tray starts it.                                                                                                                                           |
| R4454 | Window titles            | Do not write `[Koda · agent]` into the page title. A page can read its own title and learn the name. A headed window gets the mark from the `--window-name` switch of Chromium, and the spike records which channels honor it. The chat card stays the main sign.                                 |
| R4455 | Unattended runs          | An automation from M7 declares that it is unattended, so L23 AC 12 uses a real scheduled run. The browser stays available with one question for each action.                                                                                                                                      |
| R4456 | Secrets in the driver    | The driver process receives no secret. A vault fill exists only for the browser, inside the Core. A desktop `type` action accepts no `secret://` reference and says so.                                                                                                                           |
| R4457 | Preferences file         | The WebRTC preference goes into the profile before every start, only while the profile is closed. The Core parses the file, changes the two keys and replaces the file. A file that does not parse stops the start.                                                                               |

## 3. Freeze

### 3.1 Contract 0.10.0

- `computer.status`, `computer.sessions.list`, `computer.sessions.frames`, `computer.live`,
  `computer.stop`, `computer.resume`, `computer.takeover.view`, `computer.takeover.input`,
  `computer.takeover.done`, `computer.permissions.check`, `computer.permissions.request` and
  `computer.browser.install`.
- `browser.profiles.list`, `create`, `rename`, `clearData` and `delete`.
- Block type `computer`, the 28th. Views `ComputerSessionView` and `BrowserProfileView`.
- `agents.permissions.browserProfile` exists and accepts a named profile. The Core now checks that the
  profile exists. Vault entries gain the kind `token` with owner `computer`.
- `browserBuilds` in the build manifest.

Streams: `computer.live`, `computer.takeover.view`. Topic `computer` invalidates status, sessions and
profiles. The access of each procedure is that of L23 §3.1. Take-over streams stay `local-only`.

Domain events: the seven of L23 §3.3. Errors: the `computer.*` and `browser.*` codes of L23, plus
`browser.stale_ref`, `browser.filled_page_copy`, `browser.download_too_large` and
`approval.injected_input`.

Bridge: bodies for the 13 `computer.*` messages. One addition, `computer.windows` from main to the
driver, carries bounds and focus and never passes through the Core.

### 3.2 Storage

One migration, `computer_init`: `browser_profiles` and `computer_sessions` with their indexes and the
shared profile, which the Core creates when it starts (R4492). `host_id` stays plain text without a foreign key, as in the earlier tables.
The restore inventory keeps the profile rows and marks their folders as missing. Sessions that were
open become `ended` with `failed`. A Core migration removes no profile folder.

### 3.3 Ports

| Port               | Owner            | Consumer        | Contract                                                                                 |
| ------------------ | ---------------- | --------------- | ---------------------------------------------------------------------------------------- |
| `ComputerSessions` | computer/session | tools, status   | The state machine of L23 §4.1. Every action passes `act(sessionId, action)`.             |
| `BrowserEngine`    | computer/browser | session         | Contexts, pages, leases per run and the idle close.                                      |
| `BrowserListener`  | egress-proxy     | browser         | Opens and closes a listener with the rules of one context.                               |
| `InputDriver`      | computer         | session         | L23 §5.4. The robot, the portal, `uinput` and the fake implement it.                     |
| `DesktopHost`      | main             | session         | Capture, driver process, indicator, panel, self-test and window facts behind the bridge. |
| `ActionFacts`      | computer         | guardrails      | Action class, domain, escalation, `askEveryAction` and own observation for one call.     |
| `FrameStore`       | computer         | session, replay | Encodes, stores, thins and releases frames through L14.                                  |
| `VaultFill`        | secrets          | browser         | Resolves one field for one approved fill and gives the redactor the value.               |

## 4. Work packages

| Owner | Wave | Folder                                                        | Criteria                                                              |
| ----- | ---: | ------------------------------------------------------------- | --------------------------------------------------------------------- |
| K1    |    1 | `core/computer/browser`, `core/egress-proxy` listener         | L23 AC 11, 13, 20, 21, 24, 30. L09 AC 54.                             |
| K2    |    1 | `core/computer/session`, `core/computer/frames`               | L23 AC 1, 2, 3, 6, 12, 14, 16, 18, 19, 26, 27, 34. L23 AC 40 in part. |
| K3    |    1 | `src/main/computer`, `src/driver`                             | L23 AC 4, 5, 17, 23, 25, 36, 39. L01 AC 27 and 35.                    |
| K4    |    2 | `core/computer/tools`, take-over and vault fill               | L23 AC 7, 8, 9, 10, 33, 35, 37. L23 AC 40 in part. L08 AC 30 and 45.  |
| K5    |    2 | `src/driver/wayland`, `uinput`                                | L23 AC 15. L03 AC 34. L23 AC 40 in part.                              |
| V2    |    2 | Chat block, take-over view, settings, agent editor, mock Core | The screen half of L23 AC 36, 37 and 40. L23 §9.                      |

The coordinator owns contracts, the migration, dependencies, the build entries, composition and the
router. Wave 2 starts after K1 and K2 merge.

| Criterion            | Test level     | Evidence                                                                                                |
| -------------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| L23 AC 1, 2          | unit           | A table of displays, scales and models, with the error of 2 % at each edge                              |
| L23 AC 3, 12, 18, 34 | composed       | The real decision service with a scheduled run and three taint sources                                  |
| L23 AC 4             | main and Core  | The real registration port with a refused accelerator                                                   |
| L23 AC 5, 39         | process        | A Core with a blocked loop, a blocked driver and real process exits                                     |
| L23 AC 6, 27         | module         | Cursor and last input on the fake clock, before and after an approval, a resume and a take-over         |
| L23 AC 7, 8          | real Chromium  | Two origins, canaries in every store and the clipboard of the context                                   |
| L23 AC 9, 26         | module         | Expiry, limits and idle close on the fake clock                                                         |
| L23 AC 10            | real Chromium  | Names in two languages, a renamed button after the question                                             |
| L23 AC 11, 24, 30    | real Chromium  | Redirect, link, rebinding name, worker, subresource, WebSocket and a UDP listener that receives nothing |
| L23 AC 13, 20        | real Chromium  | Three contexts and a fourth run. Cookies of two agents                                                  |
| L23 AC 14            | module         | Thinning at 500 MB and retention with unchanged event rows                                              |
| L23 AC 15            | process, Linux | A private session bus with a fake portal                                                                |
| L23 AC 16            | module         | The declaration for each vendor from the catalogue                                                      |
| L23 AC 17, 23, 36    | Electron, main | Window bounds, focus, panel and click times, with and without bounds                                    |
| L23 AC 19            | module         | Calls recorded by the driver and a stop between two of them                                             |
| L23 AC 21            | process        | A wrong marker, one changed byte and a real archive                                                     |
| L23 AC 25            | main           | A blank frame with granted flags after a version change                                                 |
| L23 AC 33            | module         | The schema and a cookie of the shared profile                                                           |
| L23 AC 35            | real Chromium  | Two agents on one profile, an external run, a script click and a large file                             |
| L23 AC 37            | real Chromium  | The same page and cookie after a take-over, and no frame in any store                                   |
| L23 AC 40            | composed       | One case for each guarantee                                                                             |
| L01 AC 27, 35        | main           | Bridge calls in order, no activation, 100 and 150 ms, and `--prepare-removal`                           |
| L03 AC 34            | module         | Listing, refused reveal and removal by owner                                                            |
| L08 AC 30, 45        | module         | Registry rows, plan mode and the extra argument                                                         |
| L09 AC 54            | module         | The proxy listener without a browser                                                                    |

Retests: the kill switch of L09 with live sessions, L10 with the profile setting, L14 with
the artifacts of a download, L22 with the text of a controlling agent, L25 with the needs-you items
of a take-over and of a missing permission.

## 5. Merge, verification and exit

Merge K1, K2, K3, then K4, K5, V2. Follow the rules of the [M7 breakdown](m7-work-breakdown.md) §5.1.
Tests that start Chromium run with one worker. They use the installed browser of the test setup and
never download one.

| Workload      | Required observation                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------- |
| L27 B29       | Capture, scale and encode at 2560×1600. Report only. M11 fixes the number on release hardware. |
| Browser proxy | Time added for each request, p95. Report only.                                                 |
| Stop path     | Input stops ≤200 ms after the hotkey and browser pages close ≤1 s with the Core blocked.       |
| Idle          | No driver process, no timer and no proxy listener without a session.                           |

Exit gate, closed with the [exit record](m10-reports/exit.md):

- [x] Publish the 0.10.0 inventory, the migration, ADRs for the engine, the driver and the stop path,
      and the port changes.
- [x] Account for the 40 assignments, the five moved to M10, the retests and the verification
      references of L23.
- [x] Prove production routes and both contract legs.
- [x] Record three spikes in `docs/research/spikes`: Chromium channels and WebRTC, the driver under
      X11, and the Wayland portal. Name what no available machine can show.
- [x] Close findings with regression evidence and severity counts by round.
- [x] Record serial `pnpm check`, `pnpm format:check`, `pnpm build`, `pnpm test:contract:real`,
      `pnpm e2e --trace off` and Electron smoke. Include coverage and conflict checks.
- [x] Verify Linux, macOS, Windows and contract jobs at the cited revision. Name the browser and the
      driver that each job used.
- [x] Keep the Experimental label and update the [handoff](handoff.md), the checklist items M7 to M10
      and the [phase plan](logic-phase.pt-BR.md).

Later owners: M10 adds host profiles, `koda-desk`, the live view over the link and fills on a host.
M11 fills `browserBuilds`, signs the driver and measures B29.
