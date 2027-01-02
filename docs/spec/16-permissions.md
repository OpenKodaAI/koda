# 16 — Permissions of the system

What the system of this computer has to allow for a feature of Koda, and how Koda asks for it. The
list is part of Settings (`features/settings/permissions`). The guide is a small window beside the
settings of macOS (`src/main/permissions`, page `app/permission-guide`). The logic is in L26 §5.14,
the decision in [ADR 0216](../adr/0216-a-guide-beside-the-settings-of-macos.md).

## 1. Principles

- **Nothing is asked before it is needed.** The first run asks for nothing. A feature asks when the
  person uses it: the microphone with the first press, the screen with the control of this computer.
- **One button.** The person presses one button in Koda. Koda finds out whether the system can ask
  by itself, and opens its settings only when it cannot.
- **Two kinds of page.** Accessibility and Screen Recording take an app that the person brings. The
  microphone, notifications, folders and the local network list only apps that asked before, and have
  no place to drop one. For those the system asks first. Only after a refusal the page opens, and the
  guide points at the switch.
- **No invented state.** What a system does not tell is "Unknown", with a way to test it.

## 2. The list in Settings

Settings → **This computer** → "System permissions", above the control of this computer.
`/settings/permissions` leads there. A paired phone does not see it.

| Row                              | What it is for                                     | How its state is known                                           | The button for "Unknown" |
| -------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------- | ------------------------ |
| Microphone                       | dictation                                          | macOS and Windows tell it                                        |                          |
| Screen recording                 | agents see the apps they use                       | macOS tells it, and the self-test of L23 §5.4                    |                          |
| Accessibility                    | agents click and type                              | macOS tells it, and the same self-test                           |                          |
| Notifications                    | an agent needs the person or is done               | only a refusal is known, when a notification did not show (L25)  | sends a test             |
| Desktop, Documents and Downloads | projects that the person keeps there               | reading the names in the folders, which is the question too      | reads them               |
| Local network                    | the phone, hosts and models on the network         | macOS has no question for it, so it is always "Unknown" (TN3179) | makes macOS ask          |
| Login item                       | only with "Launch at login", else "Not needed now" | macOS tells it                                                   |                          |

Each row has its reason in sight, a state (Allowed, Not allowed, Not asked yet, Blocked on this
computer, Not working, Ready after a restart, Unknown, Not needed now) and at most one button: Allow,
Repair, Restart Koda, Check or Send a test. What happens after the press is said under the row in a
`role="status"`. The list reads again when the window gets the focus.

macOS has all seven. Windows has the microphone and the notifications, and the button opens its
settings. A Wayland desktop has what its portal says about the screen and the input (L23 §5.4). Where
nothing is asked there is no group.

On macOS one line says that Koda needs neither Full Disk Access nor Input Monitoring. Automation is
not in the list: no feature of Koda sends events to other apps.

The notice in Settings → Notifications that the system refused one has the same button.

## 3. The guide

A card, 340 px wide, beside System Settings. It holds from top to bottom: where the person is when
there are several steps (dots, and "Step 1 of 2" for a screen reader), the mascot and what Koda is to
be allowed, the reason in one sentence, what to do in one sentence with the name of the page as macOS
writes it, the hint, and the buttons.

| Scene   | What it shows                                                                                                                          | Buttons                                                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| drag    | the icon of Koda, which can be dragged, and an arrow to the settings. A picture of the drag repeats                                    | Show in Finder · Open System Settings · Skip or Not now |
| add     | from macOS 27.3 on: the page in Privacy & Security, its + and Koda. The icon can be dragged as before, also to the window that + opens | the same                                                |
| switch  | the name of Koda beside a switch that goes on                                                                                          | Open System Settings · Skip or Not now                  |
| stale   | as drag or add, with the sentence that an older Koda has to leave the list first                                                       | the same and Done                                       |
| given   | the mascot is glad for 1.6 s. Then the next permission that is missing, or the end                                                     |                                                         |
| restart | the screen counts only after a restart. Chats and tasks stay                                                                           | Restart Koda · Later                                    |
| move    | Koda runs from its disk image, or macOS runs a hidden copy. A permission would be lost, so Koda goes to Applications first             | Move to Applications · Not now                          |

A cross closes the guide in every scene. "Skip" goes to the next step, and at the last one there is "Not now" in its place. "Done" is there where nobody can look whether it worked
(notifications, local network, a stale grant). Then nothing is celebrated.

- **A sequence.** The control of this computer needs Accessibility and Screen Recording. Whichever
  the person presses, both come in one sequence, and the screen is last because of its restart. What
  is there already is no step.
- **The end.** The guide goes away when the last permission is there, when the person closes it, and
  when System Settings is closed. If something was given, Koda comes to the front.
- **The names.** The page for clicks and keys is "Accessibility" up to macOS 26, "Device Control and
  Data Access" from 27.0 to 27.2 and "System & App Protection Override" from 27.3 on. In Portuguese
  the second one has no name here, because no page of Apple confirmed it, and the sentence says "the
  list that opened". From 27.3 on macOS asks which apps Koda may use. The guide says to choose them
  and never to let Koda past every protection.
- **Two lists on macOS 27.3.** Apple split the page: every app that had the permission is under "System &
  App Protection Override", and a new "Accessibility" has only tools with a designation of Apple, where no
  app can be added. The address `Privacy_Accessibility` belongs to the first one, and the second one has
  `Privacy_AccessibilityApps` (§7). The question of macOS (`AXIsProcessTrustedWithOptions`) shows nothing
  there any more. It puts Koda under "Recently Requested" behind the +. So the guide asks it first and then
  opens the page itself. Its sentence starts with "In Privacy & Security", because some people saw the
  address do nothing.
- **Screen & System Audio Recording** has two lists, and the second is for sound alone. The sentence says
  the first +.
- **The drag stays.** The icon can be dragged in both scenes, and no sentence says that a list takes no
  drag. Where a list does take it, the guide sees the permission as with the +.
- **A development build** is called Electron in the lists of macOS, and a line says so.

**Motion.** The icon goes along the arrow and back with the durations of `styles/tokens.css`. With
"Reduce motion" of macOS or of Koda the icon, the arrow and the list are one still picture.

**Without a mouse.** Every drag has two buttons beside it: "Show in Finder" and "Open System
Settings". The guide takes no focus when it appears. Control-F6 of macOS moves the keyboard to it,
and Escape closes it. A screen reader hears the title and the sentence of each new scene.

## 4. Where Koda runs from

macOS keeps a permission for an app at its place. `bundle.ts` reads the path of the running app:

- on a disk image (`/Volumes/…`) or in a hidden copy of macOS (`/AppTranslocation/`) the guide starts
  with the scene "move" when a step needs the app in a list;
- "Move to Applications" ends Koda as a quit does and moves it; macOS starts it from there.

## 5. The window

- Frameless, see-through around the card, always on top of normal windows, not in the Dock or the
  window list. On macOS it is a panel, so a click in it does not bring Koda to the front. It is shown
  without the focus.
- It follows System Settings: on its right, else on its left, else over its sidebar, on the screen
  that has the largest part of it. It looks every 100 ms. Three misses are nothing, four hide the
  guide, twelve mean that the settings are closed. Without an answer after 1.5 s it stands at the
  right edge of the screen with Koda. A person who moves it by its card keeps it there until the next
  step. A full-screen Koda stays as it is; System Settings opens on another desktop and the guide is
  there too.
- The bounds come from `koda-guide`, an addon with two functions (`helpers/guide`): where the window of
  System Settings is, and whether macOS lets this process see the screen. Neither needs a permission or
  asks for one, and it reads no title and no picture. Without the addon the guide stands at the edge and
  the person says "Done".
- Koda comes under "Recently Requested" through Electron, not through the addon: with
  `systemPreferences.isTrustedAccessibilityClient(true)` for Accessibility, and with a picture of one pixel
  for the screen, which nobody gets. That happens only in the scene "add".
- **Hardening** as for the indicator of L23 §5.7: a sandboxed page with its own preload, no Node and no
  navigation. It has a session of its own in memory that reaches only the files of the UI, and every
  permission is refused. It has no port to the Core. It sends one word of a fixed list (`drag`,
  `finder`, `settings`, `skip`, `done`, `restart`, `move`, `close`) or its height, each checked with
  Zod. **The path of the app is decided in main** and is not in any message.

## 6. After a permission

Main looks every 0.7 s, and every 2 s for the screen. macOS tells a running process the state of the
screen from its start, so a short process of Koda asks anew (`screen-check`). A change reaches the Core as
`os.permissionsChanged`. It runs the self-test of L23 §5.4, and the list reads again.

"Restart Koda" goes through the quit gate (L01 §5.5): it asks when agents work, saves what is open and
installs no update.

## 7. Sources

Read on 2 January 2027.

- Pages and their names: Apple, macOS User Guide, [Screen Recording on macOS 13](https://support.apple.com/guide/mac-help/mchld6aa7d23/13.0/mac/13.0),
  [Screen & System Audio Recording on macOS 14](https://support.apple.com/guide/mac-help/mchld6aa7d23/14.0/mac/14.0),
  [Privacy & Security in Portuguese](https://support.apple.com/pt-br/guide/mac-help/mchl211c911f/15.0/mac/15.0).
- macOS 27.3: [release notes](https://developer.apple.com/documentation/macos-release-notes/macos-27_3-release-notes),
  [the page of Apple about System & App Protection Override](https://support.apple.com/149699).
- The two lists: [TidBITS](https://talk.tidbits.com/t/macos-27-3-makes-app-permissions-scarier-and-more-confusing/34940).
  Their addresses, from the texts of System Settings in a test version of 27.3:
  [EnviousWispr 4922](https://github.com/saurabhav88/EnviousWispr/issues/4922).
- `com.apple.preference.security?Privacy_Accessibility` was seen to open System & App Protection Override
  on 27.3 ([unified-mac 21](https://github.com/mathbook3948/unified-mac/pull/21)) and on 27.3.1
  ([dexterity 156](https://github.com/OlehDemishev/dexterity/issues/156)). On 27.3 (26C62) "anchors like
  Privacy_Accessibility and Privacy_FilesAndFolders still open their lists"
  ([Apple Developer Forums 858112](https://developer.apple.com/forums/thread/858112)). Against it: with
  `com.apple.settings.PrivacySecurity.extension` in place of the older name nothing happened up to the
  release candidate ([857997](https://developer.apple.com/forums/thread/857997)), and a button of another
  app does nothing on 27.3 ([RustDesk 17746](https://github.com/rustdesk/rustdesk/issues/17746)). Nobody
  reports that the address opens the other list. So the older name is the first address.
- The question of macOS shows nothing on 27.3 and leads to "Recently Requested": unified-mac 21, dexterity
  156 and [Jeff Johnson](https://lapcatsoftware.com/articles/2026/12/2.html) on a test version.
- No drag from macOS 27.3 on. Accessibility: [nsgo 5336](https://github.com/nsgo-dev/nsgo/issues/5336) and
  [WheelClick](https://wheelclick.app/learn/system-app-protection-override); TidBITS says it of Full Disk
  Access. **Screen Recording**: nsgo 5336 names it in a list. Two others tried it by hand,
  [MacTools 588](https://github.com/mactools-app/MacTools/pull/588) on 27.3 and
  [Keetra 170](https://github.com/marksamuelku/keetra/issues/170) on 27.3.1, and both name its two lists.
  [Nuphos 7229](https://github.com/nuphos/nuphos/pull/7229) only repeats what others said. Apple says
  nothing about a drag.
- "Choose Apps" makes macOS answer that Koda is trusted, also with no app chosen
  ([Switcher3way 156](https://github.com/WhisKeySwitch/Switcher3way/pull/156), measured on 27.3). So
  "Allowed" does not say which apps an agent can use.
- Local network: [Apple TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy).
- The state of the screen: [Apple Developer Forums 839069](https://developer.apple.com/forums/thread/839069).

Not confirmed by any page, so a person looks (`docs/testing/manual-checklist.md`, "Permissions of
macOS"): the address `Privacy_LocalNetwork`, which opens the top of Privacy & Security if macOS does not
know it, the address of the override list on the Mac of the person, and the drop on the window that + opens.

## Acceptance

1. Each row of §2 shows its reason, a state and at most one button. A state that the system does not
   tell is "Unknown".
2. The microphone that macOS never asked for brings its question and opens no settings. After a
   refusal the guide opens on the page with the switch.
3. Accessibility and Screen Recording come as one sequence with the screen last. What is there is no step.
4. The guide follows the window of System Settings over several screens, hides with it, and closes with it.
5. A permission that arrives is seen without a press. The next one follows or Koda comes to the front.
6. On macOS 27.3 and later the guide says where the page is and to press its +, before that it says drag.
   The icon can be dragged in both. Every name is that of the version.
7. An app on its disk image or in a hidden copy is moved first.
8. No message of the page names a file. Another word than those of §5 does nothing.
9. Under "Reduce motion" nothing repeats. Each scene passes axe in both themes and both languages.
