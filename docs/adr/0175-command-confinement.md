# 0175. Evaluate confinement at the executor

## Context

A working native process sandbox permits a narrow class of read-only shell
commands. A CLI can also request permission for a command it will execute
itself. None of the current CLI launchers installs Koda's process sandbox
around that CLI. An active native sandbox led the Linux bridge to grant a
read-only classification for a command that would run outside it.

## Decision

Mark the CLI's own permission requests in the mediation path. Apply the
read-only exception and the sandbox exception to unattended acknowledgements
only where Koda confines the executor. Keep the target availability check,
the explicit target switch, the effective mode and the runtime's own
full-access acknowledgement independent. A Koda tool invoked over the
bridge enters its normal execution pipeline.

## Consequences

Local and external calls in the same run can have different classifications.
A later launcher that supports nesting must prove actual confinement for
the process before omitting the marker. Installed software or a successful
probe of a different executor is insufficient.

## Alternatives considered

Changing test commands would leave real approvals missing. Classifying every
tool in an external run as a CLI operation would misrepresent the bridged
tools that Koda executes. Replacing the platform probe would also change
the target's policy for native tools.
