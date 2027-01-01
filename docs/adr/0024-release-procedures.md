# 0024. Build a distinct wire contract for tests

## Context

A production build discarded the scripted model while retaining its procedure names in
the router, metadata and renderer. The capability list omitted those stubs. A check of
capabilities alone could therefore pass while test RPCs were still in the bundle.

## Decision

Define the application procedures once. A test build extends that contract with the
fixture procedures. Construct the router with the matching oRPC implementer, since
transport discovery uses its hidden contract. Keep the full static inventory for typed
test clients. Resolve runtime metadata and renderer entries against the selected build.
Group test-only schemas in pure factories so the bundler can discard their initializers.

## Consequences

The production contract contains three fewer procedures than the test contract.
No application capability changes. Exercise the test router through the real transport
and compile both modes in the bundle test. A positive control checks that the same
test names and schema fields are visible when hooks are enabled.

## Alternatives considered

A runtime denial leaves a callable path. Filtering only the renderer table leaves the
Core reachable. Registering extra handlers on an application-only implementer works
in-process but fails on the wire because the transport cannot discover those handlers.
