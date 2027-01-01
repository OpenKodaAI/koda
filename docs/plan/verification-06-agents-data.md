# Verification of review 06 — agents-data

Summary: 28 findings — 26 closed, 2 partly, 0 open (blockers/majors not closed: #4, #5; both are one-sentence leftovers)

Checked against the current text of L04, L10, L11, L12, L13, L14 and the seams in L01, L02, L03,
L05, L06, L07, L08, L09. Not a new review: only the 28 findings were followed.

| #   | Severity | Title (short)                                             | Status | Where fixed (doc §)                                                                                                                               | What remains (if not closed)                                                                                                                                           |
| --- | -------- | --------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | MAJOR    | Imported knowledge indexed as vouched for                 | closed | L10 §5.9 "Imported knowledge", `ImportReview` text, §7, AC 19; L13 §7 table row, AC 31                                                            |                                                                                                                                                                        |
| 2   | MAJOR    | CLI-written files get no `tainted_files` mark             | closed | L09 §5.15 effect 5, AC 80; L14 §5.6 "Taint mark"; L05 AC 42; L13 AC 26                                                                            | (note only: L09 cites "L14 §5.6 step 5", the paragraph sits under step 4)                                                                                              |
| 3   | MAJOR    | `artifacts.open` hands scripts and pages to the OS        | closed | L14 §5.10, §7, AC 31; L01 §3.6 `os.openPath` row and its AC                                                                                       |                                                                                                                                                                        |
| 4   | MAJOR    | One-shot role calls and transcription cross providers     | partly | L04 §3 (`resolveRole`, `isReachable`, `setDefault` access), §5.8 "Boundary for one-shot calls", §7, AC 38; L06 §5.8/§5.10; L11 §5.7, AC; L14 §5.4 | L04 §5.8 last paragraph: removing a connection re-resolves `fast`/`title` "by this chain" into a stored value, which rule 1 then treats as the user's explicit consent |
| 5   | MAJOR    | Skills readable by an external-instruction run undefined  | partly | L12 §3.3, §5.3, §5.6, AC 21; L07 §5.1, §5.11; L09 §5.6.1 table, §7                                                                                | L09 AC 77 states a different failure ("fails as outside its roots") from L12 §3.3 / L09 §5.6.1 (`skill.not_available`)                                                 |
| 6   | MAJOR    | Unbounded artifact version copies, 24 h grace             | closed | L14 §5.6 step 5, §5.7 "Version rate", AC (600 rewrites); L02 §4 blob table, §5.6, AC 37                                                           |                                                                                                                                                                        |
| 7   | MINOR    | `usage-limit` hold with unknown reset                     | closed | L06 §4 rows 30a, §4.2 hold table; L04 §5.9, AC 39                                                                                                 |                                                                                                                                                                        |
| 8   | MINOR    | Device can change where conversations go / billing        | closed | L04 §3 `setDefault` `accessFor`, §7, AC 41; L10 §3.2 `agents.update`, AC 31                                                                       |                                                                                                                                                                        |
| 9   | MINOR    | Removing a credential leaves pins and default undefined   | closed | L04 §3 `removeCredential`, §5.2, AC 40; L10 §2 `credential_id`                                                                                    |                                                                                                                                                                        |
| 10  | MINOR    | Zero-priced model escapes both caps                       | closed | L09 §5.13 "Unpriced calls"; L04 §7                                                                                                                |                                                                                                                                                                        |
| 11  | MINOR    | L10 agent-written instructions vs L08 "no tool"           | closed | L10 §2, §7, AC 34; L09 §5.8.1 `instructions.write` row                                                                                            |                                                                                                                                                                        |
| 12  | MINOR    | Output folder suffix rule inverted; ancestor folders      | closed | L10 §5.2, §5.5, AC 17                                                                                                                             |                                                                                                                                                                        |
| 13  | MINOR    | Export writes local paths; folder import undefined        | closed | L10 §5.9 export and "Imported knowledge", AC 19, AC 20                                                                                            |                                                                                                                                                                        |
| 14  | MINOR    | Create/duplicate above defaults while locked              | closed | L10 §2 "Writes while locked", §3.2 both rows, AC 30                                                                                               |                                                                                                                                                                        |
| 15  | MINOR    | Near-duplicate update after approval decision             | closed | L11 §5.2 step 4                                                                                                                                   |                                                                                                                                                                        |
| 16  | MINOR    | L11 dangling reference; missing `kind: 'none'` transition | closed | L11 §5.7 last paragraph (clause gone), §4.2 column, AC 35                                                                                         |                                                                                                                                                                        |
| 17  | MINOR    | Script trust undefined for skill copies                   | closed | L12 §2 `scripts_trusted`, §4.2 "Copies", AC 25                                                                                                    |                                                                                                                                                                        |
| 18  | MINOR    | Trust review shows scripts only; rendered instructions    | closed | L12 §5.7, §9, AC; L10 §5.9 `ImportReview`                                                                                                         |                                                                                                                                                                        |
| 19  | MINOR    | `account_removed` rule; `addFiles` `knowledge.duplicate`  | closed | L13 §6 row, §3.2 `addFiles` (`skipped`), AC 28–29                                                                                                 |                                                                                                                                                                        |
| 20  | MINOR    | Plain-string paths outside path grants                    | closed | L13 §3.2, AC 30; L10 §3.2; L12 §3.2; L03 T21                                                                                                      |                                                                                                                                                                        |
| 21  | MINOR    | L14 §7 / §5.8 vs device frame and Drive connector         | closed | L14 §7 "Rendered content"; §5.8 parenthesis removed                                                                                               |                                                                                                                                                                        |
| 22  | MINOR    | "Directory snapshot" undefined                            | closed | L14 §5.9 "The snapshot", §5.6 external-run paragraph, AC 35                                                                                       |                                                                                                                                                                        |
| 23  | MINOR    | Reattach by `file_key` unbounded                          | closed | L14 §5.6 step 3, §5.7 "Deletes outside Koda"                                                                                                      |                                                                                                                                                                        |
| 24  | MINOR    | Former output folder cannot open; large restore           | closed | L14 §5.10 `open`/`reveal`/`restore`, §5.7, AC 31 and restore AC                                                                                   |                                                                                                                                                                        |
| 25  | MINOR    | Bridge attachments have no quota category                 | closed | L10 §5.7 `artifacts` row, AC 14                                                                                                                   |                                                                                                                                                                        |
| 26  | MINOR    | `blobs.reconcile` and visibility for other owner kinds    | closed | L14 §3.1, §5.1 (`blob-owners.ts`), AC                                                                                                             |                                                                                                                                                                        |
| 27  | MINOR    | `import.sanitize` memory note                             | closed | L10 §11; L11 §11                                                                                                                                  |                                                                                                                                                                        |
| 28  | MINOR    | Guarantees with no acceptance criterion                   | closed | L04 AC 42–43; L12 AC 22–24; L13 AC 27; L14 AC (`blob.forbidden`, `restore_conflict`); L11 §5.2 step 3a and its AC                                 |                                                                                                                                                                        |

## Not closed

### 4. One-shot role calls (MAJOR) — partly

The boundary itself is in place and consistent: L04 §5.8 "Boundary for one-shot calls" (rules
1–3), `resolveRole(role, { forModelId })` and `isReachable` in §3, `providers.setDefault`
`local-only` for `fast`/`title`, the consent sentences, L06 §5.8 and §5.10, L11 §5.7, L14 §5.4 and
L04 AC 38 all agree, and the review's four-step scenario no longer works.

What remains is one automatic path that manufactures the "explicit" consent. L04 §5.8, last
paragraph:

> "When a connection is removed, defaults that pointed to it are re-resolved by this chain and
> `provider.defaults_changed` is emitted per changed role (L25 turns it into an inbox item naming
> the old and new model)."

`ModelDefaults.fast` / `.title` are a bare `ID | null` with no "set by the user" marker, and rule 1
says "A role model the user set explicitly for `fast` or `title` is the consent for that role and
is used even when it is not reachable." So: the user sets `title` to an Anthropic model, later
removes the Anthropic connection; the chain re-resolves `title` to `chat` (an OpenAI model) and
stores it; from then on a local-Ollama agent's titles, handoff summaries (and, for `fast`, memory)
go to OpenAI under rule 1, although the user never chose OpenAI for that role. The inbox item
informs but is not a consent, and L04 §7 ("no automatic path moves a conversation … to another
provider without a consent the user set at the desktop") is contradicted for this path. AC 22
covers only `defaults.chat`.

Smallest change: in that sentence, limit the re-resolution to `chat` and `coding`, and add "a
`fast` or `title` default that pointed to the removed connection (or to a model that is disabled
or removed) becomes `null`, never another model; the role then resolves per call by 'Boundary for
one-shot calls'". Optionally extend AC 38 with that case.

### 5. Skills of an external-instruction run (MAJOR) — partly (wording of one criterion)

The rule is defined and linked everywhere the finding asked: L12 §3.3 ("the effective skills are
the agent's own skills (scope `agent`) only … `load_skill` or `read_skill_file` of a library
(built-in or global) skill fails `skill.not_available`"), L12 AC 21, L07 §5.1 ("section 8 is
limited to the agent's own skills"), L09 §5.6.1 table row and §7. The stranger scenario is closed.

One restatement names a different failure. L09 AC 77:

> "an external-instruction run lists only the agent's own skills; `read_skill_file` on a global
> skill fails as outside its roots."

against L12 §3.3 and AC 21 ("`load_skill` and `read_skill_file` on the global one fail
`skill.not_available`"). "Outside its roots" reads as the path-root guardrail error, not the skill
resolver's; a test written from L09 would assert the wrong code.

Smallest change: L09 AC 77 → "`load_skill` and `read_skill_file` on a global skill fail
`skill.not_available` (L12 §3.3)".

## Notes on closed items (no action required)

- #2: L09 §5.15 effect 5 cites "L14 §5.6 step 5" for the scan attribution; in L14 the "Taint mark"
  paragraph is attached to step 4. The rule is unambiguous; only the step number differs.
