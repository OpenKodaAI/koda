# 0068. Check the routed account at decision time

## Context

A tool can change after discovery. An approval retry can occur after account
removal or a change in the tool definition, permission or reply eligibility.

## Decision

Resolve integration facts through the registry for the current agent and
original input. Combine current classes with any additional pipeline classes.
Use the existing ordered guardrails evaluation and require provenance from
delivery and run records for its reply exception.

## Consequences

Tool listing and dispatch both consult current policy. A stale invocation
must be denied. External reads require a fresh decision on every invocation.

## Alternatives considered

Trusting a grant cached at discovery would permit a stale approval. A second
decision engine in each connector would duplicate mode and taint rules.
