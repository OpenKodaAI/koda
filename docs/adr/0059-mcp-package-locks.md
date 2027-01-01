# 0059. Separate package review from launch

## Context

Package managers resolve ranges and can run lifecycle scripts. Resolving again
at startup could execute code the owner never reviewed.

## Decision

Resolve selectors at review using isolated installer state. Store the exact
npm lock or hashed requirements as a blob and include its digest in consent.
Check the lock before replay and compare npm integrity with registry metadata.
Launch containers by digest and pass only environment names in argv.

## Consequences

Review requires a usable toolchain and registry access. Missing installations
can be reproduced from the lock. A digest mismatch ends the attempt.

## Alternatives considered

Direct npx and uvx execution would mix resolution with use. A custom resolver
would duplicate platform-specific dependency and hash checks.
