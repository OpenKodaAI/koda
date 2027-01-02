# 0215. Vendor CLIs by one table

## Context

People pay for a plan and want to use it in Koda. Koda knew four programs of vendors by name, and each
was written into some thirty places: lists of kinds, switches, a check in the database, logos, tests.
Everything else was "another ACP agent", with a form that asks for an executable and its arguments.
Meanwhile many vendors ship a CLI that speaks the Agent Client Protocol (ACP), sign in to it with their own
plan and allow other apps to start it.

Starting these programs over ACP is easy. Starting them safely is not. Of seven programs that were
measured, four begin in a mode that acts without asking, and the protocol does not say so.
`docs/research/runtimes/vendor-clis.md` has the measurements, the terms and the sources.

Options:

1. **Read the public registry of ACP and offer all of it.** The longest list for the least work. But the
   registry has no word about how a program asks before it acts or whether its terms allow Koda. Koda would
   also start what a file on a server says, or carry a copy that is old after a week.
2. **Write an adapter for each vendor.** Full control, and ten adapters that differ in a few values.
3. **One table of programs, and one adapter for all that speak ACP.** What differs is data: the command,
   the sign-in, the places of the installer, the mode that asks.

## Decision

Option 3. `src/contracts/providers/agent-clis.ts` names the programs, with the provider and the switch of each.
`resources/runtimes.json` says, by the same key, how each is installed, started and signed in to, and
under `session` which mode, options and variables make it ask. The Core, the screens and the mock Core
read these two files. The database checks the form of a kind and no longer a list of names, so a new program needs
no migration. The switches stay written out in the settings registry, because a settings key must not change with a
table.

**A program gets a row when three things are true.** Its vendor lets another program start it. The command,
the install command and the sign-in are in the vendor's own pages. And somebody saw the real program ask
before it acts, in the mode that Koda sets.

**Koda always picks the mode that asks most.** Koda's own rules then decide: "Edit files" allows an edit when
the program asks for it, and not before. A Koda mode that a program cannot keep is not offered. MiniMax Code
changes files without asking, so it has no "Ask".

**The program owns its login.** Koda opens the vendor's sign-in in a terminal and asks the program whether it
is signed in. It never reads, copies or uses the token (ADR 0003). A plan that has a key for other
programs is a normal API key with the address filled in, and only where the vendor allows it in writing.

**No registry.** Koda neither fetches the registry nor ships a copy. For agents that are documented but not
measured, "Add ACP agent" fills in the command, and the person reviews it like any other.

## Consequences

- A new program that speaks ACP is a row in two files, a logo, a switch, two strings per
  language, and its recorded answers in `test/fixtures/vendor-cli.ts`.
- A vendor can change its modes. Koda starts no session when the mode is gone, or when the program reports
  another one after it was set. A mode that keeps its name and asks less would not be noticed.
- Google is no longer limited to a key: its plan works through the Antigravity CLI. The Gemini CLI stays out.
- What a person allowed inside a program stays allowed in Koda. The notice before the first start says it.
- Nothing here was tried with an account of a vendor. The manual checklist has the steps.
