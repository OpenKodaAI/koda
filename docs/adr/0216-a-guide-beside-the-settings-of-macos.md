# 0216. A guide beside the settings of macOS

## Context

Koda needs permissions that only the person can give, in System Settings. It opened the
page and left the person alone there. The page for Accessibility does not list an app
that never asked, its name changed twice in a year, and the permission for the screen
counts only after a restart that nobody mentioned. A person who pressed the microphone
in a chat was led to the settings of Koda, where nothing was about it.

macOS has two kinds of page. Accessibility and Screen Recording take an app that the
person brings: by a drag until macOS 27.2, and since 27.3 only with the button +. The
others list only apps that asked before.

Options:

1. **Instructions in the settings page of Koda.** Simple, and it covers what the person
   has to look at, or is covered by it.
2. **Let macOS ask, and nothing else.** Its question for Accessibility opens the page and
   says nothing more. Since 27.3 it does not come at all for some requests.
3. **Draw over System Settings.** A frame around the right switch needs the position of
   that switch, which means to read the window of another app: a permission that is
   missing at that moment.
4. **A small window beside System Settings** that follows it, says one thing at a time and
   has the app in it, ready to be dragged.

## Decision

Option 4, on macOS only. Windows and Linux have a button that opens the right page, or
nothing to ask.

**Main has the logic, free of Electron.** The sequence, the watch, the place and the
choice of the page are plain modules with an injected system and clock
(`src/main/permissions`). The window, the addon and the calls of Electron are thin.

**The position comes from a small addon of Koda.** `CGWindowListCopyWindowInfo` gives the
bounds and the owner of each window without a permission. Its title needs one, so it is not
read. Electron has no such call, and a script or a helper program would be one more process
that macOS lists under its own name. Without the addon the guide stands at the edge of the
screen.

**The page is part of the UI and has no power.** It is the second page of the renderer, so
it has the tokens, the mascot and the two languages. It runs in a session of its own in
memory, with a preload of three functions. It gets words and pictures and answers with one
word of a fixed list. The file that a drag carries is the bundle of the running app, which
main decides. The main preload and the port of the Core are not there.

**The system is asked before the person is.** Where macOS can ask by itself, it does, and
the guide comes only after a refusal.

**What nobody can know is said.** No page of Apple says how to read the state of three of
the permissions. They are "Unknown", with a test.

## Consequences

- The addresses, the names and the ways of System Settings are in one file (`panes.ts`)
  with the version they count for. A new macOS can change them, and a wrong address opens
  System Settings at another place. The sentence names the page for that reason.
- The guide was built and tested without a Mac: its logic with a fake system, its page in
  a browser. What only a Mac shows is in `docs/testing/manual-checklist.md`.
- While the guide is open, a short process starts every two seconds to ask about the
  screen, because macOS answers the running one with the state of its start.
- The package has one more native file, signed with the app.
- From macOS 27.3 on there is one click more, and the person also chooses which apps Koda
  may use. Koda cannot make that choice for them.
