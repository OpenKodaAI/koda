# 0178. Bound the lifetime of a CLI without a host helper

## Context

An agentless host can run a CLI even when the host has no compatible helper.
The desktop adapter can interrupt a turn while connected. A closed or silent
link leaves only the host able to enforce the deadline. Waiting 15 seconds to
start a two-second shutdown would exceed L05 AC 22 and 37.

## Decision

Give one stream to one process group. The host launcher must establish a fresh
group for the shell. Verify its leadership before starting the approved argument
vector. Run the frame reader and watchdog in that same group so a blocked write
cannot delay the deadline. The watchdog remains a member until it ends the group,
including any descendants still holding an output pipe after the CLI exits.
Finish FIFO setup before starting the watchdog. Close its copies of the descriptors
permanently so the shell cannot retain a writer to restore after a function call.
Each signal targets only that group while the sender belongs to it. Report the
group and start time for accounting. Never use a number from a frame as a target.

The desktop sends heartbeats every five seconds from channel opening. The first
heartbeat keeps its original deadline even if the identity takes time to arrive.
On the shell tier, start termination after nine missed one-second observations.
This leaves one second to observe a heartbeat, two for graceful termination and
three for scheduling within the 15-second deadline. Preserve the separate
five-second intervals for a connected adapter's interrupt and escalation.

## Consequences

A stalled link can start shutdown before the hard deadline. Closing CLI input
does not close the control channel. The shell fails closed if the launcher cannot
isolate the group. The controlled host tests use the existing process spawner.
Actual SSH launch, capability probes and reconnect accounting remain with M10.

## Alternatives considered

A one-second scheduling allowance exceeded the deadline in a blocked-pipe test.
A desktop timer cannot stop a process after link loss. A reader that owns the
only timer can block on a full pipe. Looking up descendants after the leader
exits risks acting on a reused identifier.
