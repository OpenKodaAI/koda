# 0025. Limit the environment inherited by dependency helpers

## Context

The Linux sandbox library can start system probes and a socket bridge without explicit
environment options. Those utilities inherit variables from the host process, even when
the process spawner that executes an agent's command uses the correct allow-list.
The desktop and headless hosts both need proxy authentication for their own requests.

## Decision

Select named environment entries before reading their values. Share the selector and
standard locale categories with the desktop supervisor. The dedicated Core host captures
its proxy settings and, in test builds, fault points and the fake provider address. It
then restricts its environment to the base and platform variables with proxy userinfo
removed, before opening any Core module. Inject faults through the same host ports used
by the other Core dependencies.

## Consequences

The parent shell, desktop main and embedded openCore callers retain their own environments.
Utilities started implicitly see only the sanitized group. Explicit role-specific settings
still belong to each direct spawn. Future host-only settings must be consumed at startup.

## Alternatives considered

Patching each library spawn would couple the guarantee to a specific release. Temporarily
swapping the environment around an asynchronous initialization would allow concurrent
processes to inherit different values. A separate worker would require an additional
protocol for helper lifetimes and shutdown.
