# 12 — Reports

What the team used and what it cost. Owner: `features/reports`.

Every number comes from the Core (L21). Money that was billed and the price of subscription work at
API rates never meet in one sum, column or sentence. An amount that is not known reads "Unknown", and
a sum that misses some prices has "≥" before it.

## Page (`/reports`)

Header: title, range segmented control (24h · 7d · 30d · 90d), filters (Agent, Model, Project;
models grouped by provider with their `ModelIcon`),
"Export" menu (CSV, PNG). Tabs: **Overview** · **Models** · **Agents** · **Sessions** · **Limits**.

### Overview

Sections on the page, without boxes: a quiet title, a detail beside it, and the drawing.

1. **Spend** — billed total (the one large number of the page), work at API prices below it, one line with the calls
   without a price, the estimated ones and the CLI turns (how each counts is behind its mark), and a list legend per provider (icon, cost, share,
   tokens), next to a **daily** stacked bar chart (300px) by provider. A control picks billed money or
   API prices when the period has both. Series colours come from
   `brandColor`, falling back to the `chartSeries` palette for monochrome brands
   (`reports/lib/provider-colors.ts`). Data: `UsagePoint.billedByProvider` and `equivalentByProvider`.
2. **Stat row**: Tokens, Requests, Cache hit rate — big tabular number, trend vs previous
   period, and a filled sparkline.
3. **Plans** — one tile for each provider with a plan, in rows that fill the width: logo, name, the plan
   with the price that the user entered or "price not set", its work at API prices and a `Meter` for the
   tightest usage window ("Unknown" when the login does not report one) (R5818). A provider that is paid
   as it is used is a line of the spend and has no tile. Data: `UsageReport.byProvider`
   (`ProviderUsageRow`).
4. **Usage over time** (main chart, 280px): opaque stacked area of input / output / cached tokens,
   with a metric toggle (Tokens · Billed · At API prices · Requests) and hover tooltip.
5. Two columns:
   - **Cost by model** — thick donut with the total in the centre + a list legend (`ModelIcon`,
     model, cost, share).
   - **Cost by agent** — horizontal bars coloured with each agent's `mascotHueColor`, with `sm`
     avatars.
6. **Activity heatmap** — weekdays × hours.
7. **Budget** — monthly limit, spent, projected (dashed marker), a Meter that turns amber when
   the projection exceeds the limit; "Set budget" opens a small dialog. Without a limit only that
   button is there. With too few days it says "Not enough data". It covers the whole workspace, also
   while a filter is on.

### Models / Agents

Table (sortable): name (+ slug or role), requests, tokens (in / out / cached), billed, at API
prices, share bar, trend. Selecting a row filters a detail chart above the table.

### Sessions

Table: title, agent, model (with its `ModelIcon`), started, duration, tokens, cost, status. Search +
status filter (also "Stopped"), 50 rows at a time with "Show more". Row click → drawer with the
tokens of each step, and the work outside the steps on its own line.

### Limits

One section per provider with usage windows (Meter + reset time + sparkline of the last 7 windows) and
an alert rule row: "Notify me at 80%". The range, the filters and the export do not apply here, so the
header has none of them. A window that nobody reports says "Usage not reported" and has
no meter.

## States

Loading: `MascotLoader` page variant ("Crunching the numbers…"), no skeleton walls. No data for range: idle mascot, "No usage in
this period". A report that takes too long shows the error with "Retry".

## Acceptance

- Changing the range re-animates the charts and numbers (tween).
- All numbers use `formatTokens` / `formatCost`; columns are tabular and right-aligned.
