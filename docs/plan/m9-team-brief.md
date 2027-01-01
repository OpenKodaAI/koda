# M9 team brief

Read the [work breakdown](m9-work-breakdown.md), decisions R4440 to R4457 and R4492 to R4497, then
[L23](../spec/logic/L23-computer-use.md). The work of one wave starts from the same commit, after
the freeze of contract 0.10.0, migration `computer_init` and the ports of §3.3.

The coordinator owns `src/contracts`, the migration, `core/api/compose.ts`, the router, build
entries, dependencies, `Kernel` and the evidence index. Ask before you need a change there. Two
exceptions: K3 adds the build entry `computer-driver` and K2 the one of its frame worker.

## Rules

1. **The person can always stop.** The stop path lives in main and works while the Core and the
   driver are blocked. No code may delay it, ask first or need the network.
2. **A page is untrusted.** Its text, titles, file names, dialogs and accessible names are data. None
   of them picks an action class, a domain or an approval text alone.
3. **The page never gets the credentials of Koda.** A filled value goes from the vault to one field
   of one approved origin. It reaches no log, frame, snapshot, event, model or driver process.
4. **Every connection passes the listener of its context.** Test each new way out with a real
   Chromium: redirect, worker, WebSocket, WebRTC, download and preconnect.
5. **What was approved is what happens.** Resolve the target again after the answer (R4449) and
   refuse an old reference (R4450).
6. **Say what is not proven.** Desktop control keeps its Experimental label. A test with a fake
   driver never counts as proof of a real screen.
7. Nothing runs without a session: no driver process, listener, timer or browser.

## What the freeze holds

- Views, block, procedures: `src/contracts/{views,entities,rpc}/computer.ts`. A method that is not
  built answers `rpc.not_found` through `core/api/routes/computer.ts`.
- Messages with main: `src/contracts/computer-bridge.ts`. Main refuses the calls that it does not serve
  yet in `src/main/bridge-handlers.ts`. Replace each line there.
- Messages with the driver process: `src/contracts/computer-driver.ts`.
- Ports: `src/core/computer/ports.ts` and `BrowserEgress` in `src/core/egress-proxy/ports.ts`. Add
  methods to your own port. Do not rename or remove one.
- Tables: `browser_profiles`, `computer_sessions`. The checks of the table follow the states of L23
  §4.1. Pictures are blobs of the owner kind `computer_frame` with the id of the session.
- Vendors: `playwright-core` only in `core/computer`, `robotjs` and `@homebridge/dbus-native` only in
  `src/driver`. The lint configuration enforces it.

## Wave 1

Merge K1, K2, then K3. Begin K1 and K3 with their spike and write what you saw in
`docs/research/spikes/` before the module.

| Owner      | Folder                                                | Cases                                                              |
| ---------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| K1 browser | `core/computer/browser`, `core/egress-proxy` listener | L23 AC 11, 13, 20, 21, 24, 30. L09 AC 54                           |
| K2 session | `core/computer/session`, `core/computer/frames`       | L23 AC 1, 2, 3, 6, 12, 14, 16, 18, 19, 26, 27, 34. AC 40 in part   |
| K3 main    | `src/main/computer`, `src/driver`                     | L23 AC 4, 5, 17, 23, 25, 36 and 39, main half. L01 AC 27 and AC 35 |

- **K1.** Find, install and start a browser; contexts, leases, idle close; one listener for each
  context with the address rule at connect time. Write the WebRTC preference only in a closed
  profile (R4457). Tests start the Chromium of the test setup with a throwaway profile and local
  servers. They never download a browser and never open a public address.
- **K2.** The state machine of L23 §4.1 is the only way to act. Keep the rules for own observation,
  last input, limits and pauses in pure functions and drive them with the fake clock. Encode frames
  in a worker, store them through L14 and thin them at the limit. Give the declaration of each vendor
  from the catalogue.
- **K3.** Main owns capture, the driver process, the indicator, the panel, the hotkey and the
  self-test. Write against the bridge messages and `computer.windows`. Prove the stop with a Core
  whose loop is blocked and with a driver that does not answer. `robotjs` runs only in the driver
  process and only on a virtual display in tests.

## Wave 2

Start after K1 and K2 merge. Merge K4, K5, then V2.

| Owner      | Folder                                                        | Cases                                                             |
| ---------- | ------------------------------------------------------------- | ----------------------------------------------------------------- |
| K4 tools   | `core/computer/tools`, take-over, vault fill                  | L23 AC 7 to 10, 33, 35 and 37. AC 40 in part. L08 AC 30 and AC 45 |
| K5 Wayland | `src/driver/wayland`, `uinput`                                | L23 AC 15. L03 AC 34. AC 40 in part                               |
| V2 client  | chat block, take-over view, settings, agent editor, mock Core | Screen half of L23 AC 36, 37 and 40. L23 §9                       |

- **K4.** Classify each action from the resolved element, in both languages, and give the facts to
  the decision service. The class goes up when the element changed or cannot be named. A take-over
  goes to one local client, and its frames reach no store. Test with canaries in the page, storage,
  cookies and clipboard.
- **K5.** Test against a private session bus with a fake portal. A refused portal, an ended session
  and a compositor without the interface each have a state that the person can read. Never fall back
  to X11 input without saying so.
- **V2.** Use the primitives and both languages. The live view has a text alternative, a visible stop
  and no autoplay sound. A second viewer sees the time of the last frame. Missing permissions name
  the setting to open. Check the three accessibility passes.

## Platform notes

| System  | In CI and in this container                       | Only on a real machine                                            |
| ------- | ------------------------------------------------- | ----------------------------------------------------------------- |
| Linux   | X11 on a virtual display, fake portal, Chromium   | Real GNOME and KDE portals, several displays, scaled displays     |
| macOS   | Driver start, refused permissions, bridge replies | Screen and accessibility permissions, signed build, Secure Input  |
| Windows | Driver start, bounds, focus, hotkey               | Windows of a higher integrity level, display scaling, lock screen |

Put what a real machine must show in the manual checklist with exact steps. Do not turn it into a
skipped test.

## Evidence

Name each test after its criterion (`L23 AC 11: …`) and count a criterion only at the level that
the breakdown §4 names. Write the failing test first when you correct shipped code. Report commands
with counts, versions of the browser and the driver, files over 250 lines, departures from the L-doc
with the changed text, and what you could not verify.

Limits: one worker for your tests and one heavy command on the machine. Tests that start Chromium or
Electron take the global lock. Do not push, do not stash and stay in your worktree.
