# 10 — Providers and models

Which AI providers are connected, which models are on, and which model does what.
Owner: `features/providers`.

## Page (`/providers`)

Header: title "Models". Tabs: **Providers** · **Models**.

### Providers

The list, or the detail of one provider (no two-pane split). `?provider=<id>` opens a detail, which is
how the rows in Settings lead here.

- **Connected** — a row for each: the logo in colour without a tile, the name, one status line, how
  many of its models are on, and a chevron. Status line: "Max 20x plan · connected", "API key
  sk-…9c1e", "Local · 127.0.0.1:11434", or what is wrong (danger) with its way out as the one button
  ("Update key"). A plan with known limits has a `Meter` of the one that ends first.
- **Add** — one field, "Paste a key or an address" (`QuickConnect`). Koda knows whose key it is by its
  shape and tries it at once; it asks "Whose key is it?" only when several makers use that shape. An
  address is a model server, with a key if it needs one. Under it stands what Koda found on this
  computer (the CLI of a vendor, a local server), with "Use", or "Update" for a CLI that is too old. Then come
  the logos of the providers; an Ollama that was found is not shown again there. The last line is for any
  other agent: "Add ACP agent" opens a form that explains each field and fills in the commands of known agents.
- **Detail** ("All providers" back link):
  - Header: large logo, name, status line, `⋯` (Remove for custom providers).
  - **Connection**: auth method segmented control where applicable (Subscription sign-in / API key /
    Local). "Subscription" without a login shows the row of "Use your subscription" below. API key field (masked, reveal through the native confirm, replace), optional base URL, "Test connection" → inline
    result (✓ "Connected · 182 ms" or ✗ with the error). OpenRouter error: "Invalid API key" +
    "Update key".
  - **At the same time**: how many agents work on this connection (1–16) and how many requests are open (1–32).
    Saved when the field is left; on the computer of the Core only.
  - **Usage limits** (when reported): each window as a Meter with reset time.
  - **Models**: quiet rows — `ModelIcon`, name, meta "1M context · $3 / $15", capability icons
    present on the model only (vision, tools, reasoning = lightbulb, audio, code, fast) each with a
    tooltip, and a green switch. "Refresh models".
  - Not connected: large logo, explainer, then the ways in, the plan before the key. **Use your subscription**
    has one row: the logo and the name of the vendor's program, what was found ("Installed · 2.1.358", "Signed
    in · Work", "Needs an update · 1.0.0", "Not on this computer yet") and the one button that is next
    ("Continue", "Update", "Install and sign in"). One line says what the button does. **Or use an API key** has the
    key field, "Connect" and the link to the page where a key is made. Then the models that would become
    available. A vendor with one way shows only that one, and a phone shows no program.
  - Local (Ollama): base URL, "Detected 2 models", "Pull a model" input.

### Models

First **which model does what**: one row per role (see Defaults). Then all models grouped by provider,
quiet rows as above, with search and one filter menu by provider and
capability. "All models" are the models Koda holds (`providers.models`, L04 §2.3): a provider that
was never connected has none, and the models it would bring show on its "Not connected" detail
(`providers.catalogue`); a provider in error or disconnected after a sync keeps its rows, labelled
with its status. Empty search shows the mascot empty state. Row click opens a drawer: description,
pricing, context, capabilities, "Used by" agents, "Set as default for…".

### Defaults

One row per role: **Chat**, **Coding**, **Fast tasks**, **Titles &
summaries** — icon, label with its explanation behind the mark, price, who receives the text, and a plain `ModelSelect` (models grouped by provider with
logos; each option shows model icon, name, tier, context window and price). Below: "Behaviour"
group with the fallback model (`ModelSelect` + switch) and the default reasoning effort
(`EffortSlider` with the levels of the chat model; without them the row is not there; `ultra` only with a model of Codex, with a line on its helpers).

Model selectors offer connected providers' enabled models; the current model stays visible even
when its provider is offline.

## Acceptance

- Enabling/disabling a model updates counts and status lines everywhere on the page.
- Every provider status (connected, error, not connected, local) has a designed state; status line
  and unavailable reasons are covered by `lib/status.test.ts`.
