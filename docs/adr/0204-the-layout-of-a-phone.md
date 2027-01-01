# 0204. The layout of a phone

## Context

The app of the phone is the same renderer as the desktop (ADR 0196). It was the
desktop in a narrow window: a title bar over the header of the page, so the name,
the arrow and the search stood there twice; buttons of 24 to 32 px; fields under
16 px, which Safari zooms into; the conversations behind a button in the far
corner; an approval once in the transcript and once in a card that covered half of
its answers; a board of which one column fits.

## Decision

**Size is a token and not a class.** `design-system/tokens/touch.css` gives the same
tokens other values: controls of 32 to 48 px where the main pointer is a finger, and
words two steps larger on a phone. A component keeps its name for a size. What must
look small (`touch-target`) still takes a tap 44 px wide. The variants `touch` and
`phone` exist for the few cases that no token covers. The text size that a person
chooses scales the steps of the phone.

**One bar.** Below 700 px the shell gives its bar to the page (`PageBarProvider`).
`PageHeader` and the header of a conversation put their name, their arrow and their
buttons there through a portal; what they leave empty the shell fills. A page is
written once: without the provider the same component draws its own header. Search
and tabs are lines on the page under the bar.

**Five places with their names at the thumb:** Home, Chats, Inbox, Tasks, and More
for the rest and the settings. The conversations are a page there and not a sheet
from the side, and the arrow of a conversation opened from it leads back to it. A
conversation and a form have the whole window.

**What floats comes from below.** `Dialog` and `Drawer` are one sheet on a phone, as
wide as the window, and go when they are pulled down. The side panel is a page whose
arrow closes it.

**A request is asked once.** The card over the composer says that an agent waits and
leads to the request. While the answers of the request are in sight, the card is gone.

**A list where a grid does not fit.** Tasks are the list, with the whole title and no
columns. The settings are first the list of their pages, then one page. A phone does
not list what only the computer has: its shortcuts, the start with the system, the
key that sends, the folders.

**Nothing waits for a mouse.** A button that a desk shows on hover is always there under a finger
(`touch:opacity-100`). Where that would be too many, a tap on a message shows its buttons, and a row of
the inbox is pulled aside (`SwipeRow`); what a pull does is also a button on the opened item.

**The account is under More,** with what only a phone has: notifications, the face or the finger, and
"Sign out".

## Consequences

- The narrow window on a desk has the same layout, with the sizes of a mouse.
- The board is not on a phone. The list has every state as a group that folds.
- The overview panels (reports, agents, tasks) are not on a phone: they repeat the page.
- `e2e/phone.spec.ts` holds the rules: one name and one arrow per page, 44 px in the
  bar and in the navigation, 16 px in a field, one request at a time.
- The keyboard of iOS covers a page instead of making it smaller. The shell measures
  it (`use-keyboard-height.ts`), and Chrome is asked to resize the page. Both are
  tested with a stand-in for the keyboard; a real phone is in the manual checklist.
