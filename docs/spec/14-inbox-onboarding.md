# 14 — Inbox, onboarding and feedback

## Inbox (`/inbox`) — owner `features/inbox`

Everything that happened while you were away, most urgent first.

- Header: title, unread count, "Mark all as read" (an icon on a phone), filter tabs: **All** · **Needs you** ·
  **Mentions** · **Finished** · **Failed**.
- Two-pane on wide windows: list (420px) + preview. On narrow, list only.
- Items, counts, read marks and snoozes are the Core's (L25). The list loads a page at a time.
- Rows stand under short headings, one per stretch: **Needs you** (unread decisions), **Failed**,
  **New** and **Earlier** (read). The order is the Core's (L25 §5.4).
- Row (60px): agent avatar (`md`; a kind glyph when there is no agent), title (bold when unread; two
  lines when there is no body),
  `×N` when the same thing happened more than once, a one-line body led by a small kind glyph
  coloured by meaning (decision amber, finished green, failed red, others muted; a notice is an
  information glyph), time; hover actions: mark read, snooze, open.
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

A short, friendly first run (R5786). One centred column (max 600px) straight on the frame, without
a card. The ground is still and neutral: light from above and a fine grid that fades out. The bar at
the top has Back on the left, four thin segments in the middle (a visited one takes you there) and
Skip on the right.

Every step has the same shape: something to see, a title, at most one line, one thing to do and one
wide button. The button keeps its place from step to step; a quiet way on stands under it.

1. **Welcome** — the logo among the six starters, standing on one floor and smaller towards the
   edges (the two nearest on a phone), "Meet your team", one line, and small controls for language
   and theme that apply at once. "Get started".
2. **Connect a model** — a row of provider marks (Anthropic, OpenAI, Google, xAI, Ollama, Other).
   Picking one dims the others and opens one field under them, with "Where do I find my key?" to the
   page of that vendor; a sign-in button where a subscription is ready. A **pasted** key is tested
   at once; a typed one waits for the arrow in the field or Enter. Picking Ollama looks for it at
   once. "I'll do this later".
3. **Who starts with you?** — six faces in a grid, name and role under each (multi-select, 3
   preselected). A picked one is awake and in colour, the others sleep in grey; each toggles with a
   little hop. They come from onboarding's own starter team
   (`services.onboarding.starterTeam()`, `StarterAgent`, copy under `onboarding:team.starters`);
   they are not templates and never appear in the Templates tab.
4. **Ready** — the chosen ones stand together, the first in the middle; "More to set up" (search by
   meaning, MCP servers of other apps) is folded; "Open Koda" → navigates to the first chat with a
   fade.

Transitions between steps: slide + fade 240ms; Back is always available.

## Toasts and feedback (design-system `Toast`)

- Bottom right, above the status bar. Tones: neutral, success, warning, danger, info. Optional
  action ("Undo", "View"). Auto-dismiss 4s (danger 8s), pause on hover.
- Destructive confirmations use `ConfirmDialog` and name the thing being destroyed.
- Long operations show inline progress where they happen, not a global spinner.
