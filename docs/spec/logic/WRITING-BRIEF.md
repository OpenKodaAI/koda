# Brief for logic-spec authors

You are writing part of the logic specification of Koda. Read these first, in this order:

1. `docs/spec/logic/L00-overview.md` — vocabulary, IDs, principal, RPC shapes, error model, change
   feed, **the mandatory document template (§6)**. Follow it exactly.
2. `docs/plan/logic-phase.pt-BR.md` — the approved plan (Portuguese). §4 holds the decided content of
   your documents; §8 holds decisions taken after an adversarial review. Both are binding.
3. `docs/plan/adversarial-review-01.md` — 35 findings. Every finding that touches your documents
   must be resolved in them, concretely.
4. `docs/research/2026-12-reference-products.md` and `docs/research/2026-12-tech-stack.md` — how
   comparable products behave and which libraries/versions are current.
5. The UI your logic serves: the matching `docs/spec/NN-*.md`, the types in
   `src/renderer/src/domain/*.ts`, `src/renderer/src/services/types.ts`, and the feature's
   `store/` and `lib/` under `src/renderer/src/features/<name>/`. The UI is finished: the logic must
   feed every field those types and screens show, or the document must say the field is removed or
   hidden and why.

Rules:

- English, plain and precise, present tense. No filler, no marketing words, no "TBD", no
  "configurable" without a default and a range. Every limit is a number.
- Decide. Where the plan leaves a choice open, pick one and state the reason in one sentence.
- Tables for anything enumerable: columns, endpoints, states, transitions, limits, errors.
- State machines are full transition tables (state × event → next state, who may trigger).
- Data model: real SQLite column lists (name, type, null, default, FK, index). IDs and time follow
  L00 §4.1. Money is micro-USD integers.
- Contract: every query/command/stream with input, output, principal rule (`local-only`,
  `remote-allowed`, `remote-with-approval`) and error codes.
- Acceptance criteria are numbered and each is checkable by an automated test.
- Do not redefine what another document owns; reference it (`see L09 §5`). If you need something
  from another document or from L00, put it under "Open contract additions".
- Do not edit any file other than the documents assigned to you. Do not run installs or builds.
- Target 250–500 lines per document; longer only when tables need it.

When done, reply with: the files written, a five-line summary of the key decisions, and your
"Open contract additions" list verbatim.
