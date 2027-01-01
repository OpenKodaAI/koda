# 10 — Providers and models

Which AI providers are connected, which models are on, and which model does what.
Owner: `features/providers`.

## Page (`/providers`)

Header: title "Models", "Add provider". Tabs: **Providers** · **Models** · **Defaults**. Same visual
language as the integrations catalog: logos without tiles, quiet rows, one action per row.

### Providers

The list, or the detail of one provider (no two-pane split). `?provider=<id>` opens a detail, which is
how the logos in Settings lead here.

- **Connected** — the rows below. **Defaults** — four tiles, one per kind of work, with its model;
  each opens the Defaults tab. **Available** — logo, name and "Connect", in up to three columns
  (R5816).

- **Row** (no card borders): the provider logo in colour, without a tile, name, one
  status line and exactly one action.
  - Status line: "Max 20x · 12 models on", "API key · 8 models on", "Local · localhost:11434",
    "Invalid API key" (danger). A plan with known limits has a `Meter` of the one that ends first.
  - Action: "Connect" when not connected, "Fix" on error, otherwise a chevron that opens the detail.
- **Detail** ("All providers" back link):
  - Header: large logo, name, status line, `⋯` (Remove for custom providers).
  - **Connection**: auth method segmented control where applicable (Subscription sign-in / API key /
    Local; "Subscription" and "Switch account" read "Coming soon" until CLI runtimes land, L04 §9
    item 5). API key field (masked, reveal through the native confirm, replace), optional base URL, "Test connection" → inline
    result (✓ "Connected · 182 ms" or ✗ with the error). OpenRouter error: "Invalid API key" +
    "Update key".
  - **At the same time**: how many agents work on this connection (1–16) and how many requests are open (1–32).
    Saved when the field is left; on the computer of the Core only.
  - **Usage limits** (when reported): each window as a Meter with reset time.
  - **Models**: quiet rows — `ModelIcon`, name, meta "1M context · $3 / $15", capability icons
    present on the model only (vision, tools, reasoning = lightbulb, audio, code, fast) each with a
    tooltip, and a green switch. "Refresh models".
  - Not connected (Google): large logo, explainer, key field, "Connect", list of the models that
    would become available.
  - Local (Ollama): base URL, "Detected 2 models", "Pull a model" input.

### Models

All models grouped by provider, quiet rows as above, with search and filters by provider and
capability. "All models" are the models Koda holds (`providers.models`, L04 §2.3): a provider that
was never connected has none, and the models it would bring show on its "Not connected" detail
(`providers.catalogue`); a provider in error or disconnected after a sync keeps its rows, labelled
with its status. Empty search shows the mascot empty state. Row click opens a drawer: description,
pricing, context, capabilities, "Used by" agents, "Set as default for…".

### Defaults

Settings-group card with one row per role: **Chat**, **Coding**, **Fast tasks**, **Titles &
summaries** — icon, label with its explanation behind the mark, price, who receives the text, and a `ModelSelect` (models grouped by provider with
logos; each option shows model icon, name, tier, context window and price). Below: "Behaviour"
group with the fallback model (`ModelSelect` + switch) and the default reasoning effort
(`EffortSlider` with the levels of the chat model; without them the row is not there).

Model selectors offer connected providers' enabled models; the current model stays visible even
when its provider is offline.

## Add provider dialog

Grid of providers (logo + name; already added ones say "Added"), including "OpenAI-compatible
endpoint" and "Local (Ollama / LM Studio)" → form (name, base URL, key) → test → done.

## Acceptance

- Enabling/disabling a model updates counts and status lines everywhere on the page.
- Every provider status (connected, error, not connected, local) has a designed state; status line
  and unavailable reasons are covered by `lib/status.test.ts`.
