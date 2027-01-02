# 14 — Inbox, onboarding and feedback

## Inbox (`/inbox`) — owner `features/inbox`

What waits for you, what failed and needs a look, who mentioned you, and the results of work you did
not watch, most urgent first. What you decided is not here: it stays in the chat and in the log of
decisions (ADR 0213).

- Header: title, unread count, "Mark all as read" (an icon on a phone), filter tabs: **All** · **Needs you** ·
  **Mentions** · **Finished** · **Failed**.
- Two-pane on wide windows: list (420px) + preview. On narrow, list only.
- Items, counts, read marks and snoozes are the Core's (L25). The list loads a page at a time.
- Rows stand under short headings, one per stretch: **Needs you** (unread decisions), **Failed**,
  **New** and **Earlier** (read). The order is the Core's (L25 §5.4). "Earlier" is short: 7 days and at
  most 50 rows. "Clear" beside its heading takes them all away.
- A request says what the agent wants to do ("Iris wants to run pnpm test", with the folder under it),
  never the name of a tool (L25 §5.2.2). Several of one agent in one conversation are one row, "Iris has 3
  requests for you", which opens the conversation where they are answered.
- A request leaves the list when it was answered anywhere, when it expired or when its run ended. The
  preview stays on it until you pick another row, so no other request comes under the pointer.
- A request whose conversation is in front of you is not listed, and a result is read once you open its
  conversation (L25 §5.10).
- The number of a tab is the number of unread rows under it.
- Row (60px): agent avatar (`md`; a kind glyph when there is no agent), title (medium when unread; two
  lines when there is no body),
  `×N` when the same thing happened more than once, a one-line body led by a small kind glyph
  coloured by meaning (decision amber, finished green, failed red, others muted; a notice is an
  information glyph), time; hover actions: mark read, snooze, open.
  Under a finger the row is pulled aside instead (`SwipeRow`): to the right it is marked read or unread,
  to the left it is snoozed. The same buttons are over the opened item.
- Snooze runs until 9:00 of the next day, or until the request ends when that is sooner. The toast
  names the time the Core answered and offers Undo.
- A decision that waits stays unread until it is answered, so it has no "Mark as read", and
  "Mark all as read" is off while nothing else is unread.
- Preview: the item's content, then what can be done about it.
  - A decision renders the decision box (same component style as chat): what will happen, why it
    asks, the host when it is about one, its target and details, when it ends, and one button per
    option of the approval. The answer
    is held for the undo window (L06 §5.11.1). A device that may not answer sees a sentence instead of
    the buttons.
  - Something that was changed outside Koda says so and opens the group of the safety settings where it is
    listed and confirmed. That ends the item.
  - A failure shows the error output; a finished task its summary; a mention the quoted message.
  - The other buttons are the actions of L25 §5.2.1 (Retry, Continue without it, Resume, Stop, Send
    all, Discard all, Open budgets). An action that this version cannot run is left out. "Open …"
    is always there and names where it goes.
- A new item is a toast while the window is in use (L25 §5.10), with "Open".
- A failed read shows the reason and "Retry"; a Core without the inbox shows "Coming soon".
- Keyboard: `J`/`K` move, `E` mark read, `Enter` open, `1`–`5` answer a
  decision.
- Empty: a `success` mascot, "You're all caught up".

## Onboarding (`/welcome`, fullscreen, no shell) — owner `features/onboarding`

A short, friendly first run (R5786): three steps, and each can be done with one press. One centred
column (max 600px) straight on the quiet ground, without a card. The bar at the top has Back on the
left, three dots in the middle (a visited one takes you there) and Skip on the right.

Every step has the same shape: something to see, a title, at most one line, one thing to do and one
wide button. The button keeps its place from step to step; a quiet way on stands under it.

1. **Meet your team** — six faces in a grid, name and role under each (multi-select, 3 preselected). A
   picked one is awake and in colour, the others sleep in grey; each toggles with a little hop. The
   button counts them ("Start with 3 teammates"). They come from onboarding's own starter team
   (`services.onboarding.starterTeam()`, `StarterAgent`, copy under `onboarding:team.starters`);
   they are not templates and never appear in the Templates tab.
2. **Connect a model** — what Koda found on this computer comes first (the CLI of a vendor, a local server),
   and one press uses it. Pressing the mark of a vendor puts its program in this list too, with "Install and sign
   in" when it is not here. Else one field takes a key or an address; it is not there for a vendor that has only
   its program. Koda knows whose key it is and tries
   it at once; only when several makers use its shape does it ask whose it is. "I'll do this later".
   When the system has no keychain, the passphrase is asked for here, where the key needs it.
3. **Your team is ready** — the chosen ones stand together, the first in the middle; "Optional" (search
   by meaning, MCP servers of other apps) is folded; "Open Koda" → navigates to the first chat with a
   fade.

The language and the theme come from the system and are changed in Settings.

Transitions between steps: slide + fade 240ms; Back is always available.

## Toasts and feedback (design-system `Toast`)

- Bottom right, above the status bar. Tones: neutral, success, warning, danger, info. Optional
  action ("Undo", "View"). Auto-dismiss 4s (danger 8s), pause on hover.
- Destructive confirmations use `ConfirmDialog` and name the thing being destroyed.
- Long operations show inline progress where they happen, not a global spinner.
