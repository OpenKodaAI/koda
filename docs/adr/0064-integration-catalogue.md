# 0064. Keep integration policy in the release

## Context

The desktop and headless services need the same account choices, risk classes and
network destinations even when a vendor changes discovery metadata.

## Decision

Bundle the JSON as an import, validate with the shared contract and check exact scope
coverage, policy consistency and guide references when creating the catalogue. Return
copies, with no network or CLI requests while listing. Only an explicit method query
can ask an injected local login probe for a boolean result. The renderer and the Core
use the same pure account summary. Project registration and connector delivery are
independent of the ability to describe a method.

## Consequences

Changing permissions requires another reviewed release. A failed public check leaves
the entry listed. Unconfirmed tools and new names need review before use. MCP and
native alternatives can ship at different milestones on a single card.

## Alternatives considered

A runtime refresh would give unsigned input control of outbound destinations and
permissions. Deriving the catalogue from live tool descriptions would let vendors
choose their own permissions and would leave offline lists incomplete.
