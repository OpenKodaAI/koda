# 0115. Schedule account health from persisted deadlines

## Context

L16 requires six idle hours between probes. GitLab device grants can need
rotation much sooner. Many accounts can become overdue together after sleep.

## Decision

Give the account manager one clock timer and an in-memory deadline per eligible
account. Load deadlines at startup, update individual entries after committed
account changes and recheck the selected row before starting work. Defer idle
work by at least a second between accounts, with account ID breaking ties.
A due device rotation takes priority. Use the existing credential owner,
account lifetime and identity checks. Stop dispatch while locked and resume
on unlock. Safe mode never starts the scheduler.

## Consequences

A successful call can postpone a probe without maintaining a second activity
stream. The old timer then wakes for a local read only. Unexpected probe failures
wait another idle interval. A still-due device grant retries after a minute.
A running job can delay the next one until it finishes or reaches its deadline.
Local retry delays disappear on restart.

## Alternatives considered

A repeating six-hour sweep misses short grants. Frequent polling reads every
account without evidence of a change. Independent account timers can trigger
a burst of network requests after sleep.
