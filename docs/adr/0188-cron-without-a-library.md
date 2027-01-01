# 0188. Compute cron occurrences without a library

## Context

ADR 0002 chose `croner` for scheduling. L18 §5.3 needs more than the instant of
an occurrence. A daily schedule fires once in a repeated hour because the
database holds a unique row for its nominal wall time. A time inside a skipped
hour fires at the first valid instant and keeps the wall time that was written.
An hourly schedule follows elapsed time and fires in both passes of a repeated
hour. A library returns the instant only, so the nominal time would have to be
guessed back from it, and that guess is wrong on exactly these days.

## Decision

Write a five-field parser and the zone arithmetic over `Intl.DateTimeFormat` in
two pure files (`cron.ts` and `zone.ts` of `core/work/automations`). Each
occurrence is its instant and its nominal wall time. The nominal time is absent
for a schedule that covers all 24 hours. Accept numbers, `*`, lists, ranges and
steps. Refuse names, macros, a seconds field, an interval below 5 minutes and a
schedule that can never fire. This replaces point 11 of ADR 0002; the durable
queue in SQLite stays.

## Consequences

There is one dependency less. Node's own zone data is the only source, so a
zone rule changes with the Electron version. The two files carry property tests
over ten zones and a full year, which must stay when either file changes. A
zone offset is read from `Intl` at every step, so occurrences are produced
lazily and callers take only the ones they need.

## Alternatives considered

- **`croner` with a second lookup for the wall time.** The lookup repeats the
  zone arithmetic and still cannot tell a time in a gap from the one after it.
- **`Temporal`.** It has the needed types, but the Node version in use does not
  ship it.
