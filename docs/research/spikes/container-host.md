# Spike: a host in a container (M10, tests of hosts)

Docker 29.10 in a container that may not be privileged itself, and Docker of the hosted runner. Images `debian:11-slim` and
`alpine:3.20`. The decisions are R4469, R4470 and R4488, and [ADR 0200](../../adr/0200-hosts-in-the-tests.md).

## A server without a port

`docker exec -i <id> /usr/sbin/sshd -i` speaks SSH over its streams. A listener of the test on 127.0.0.1
gives each connection such a process. The container needs no network for that. `--network=none` keeps
only the loopback inside.

## `bwrap` inside

| Container                                                                | `bwrap --unshare-user --unshare-net`                                          |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| No options                                                               | Refused: seccomp forbids `unshare`.                                           |
| `--security-opt=seccomp=unconfined`                                      | Makes the namespaces and may not mount `/proc`: Docker masks parts of it.     |
| `seccomp=unconfined`, `apparmor=unconfined` and `systempaths=unconfined` | Works, without `--privileged`.                                                |
| The same on Ubuntu 24.04                                                 | Refused until `kernel.apparmor_restrict_unprivileged_userns=0` on the runner. |
| The same, with the profile `bwrap-userns-restrict` of Ubuntu loaded      | A second `bwrap` inside the first is refused. The profile has to be unloaded. |

A profile belongs to the machine and not to the container, so both lines about Ubuntu are steps of the
job. A computer of a user with that profile shows the same, and the probe of Koda then says what to do.

## systemd inside

`/lib/systemd/systemd` as the first process needs `--privileged`, `--cgroupns=private` and the stop signal
`SIGRTMIN+3`. Then units of a user and lingering work as on a computer, and `docker restart` is the
restart of the machine. `systemd-udevd` has to be masked, or it waits for devices. `/run` is a new empty
disk at each start, so the folder of `sshd` has to be made again.

Such a container has the rights of root on the machine. It runs only in the job `ssh`, where the machine is
thrown away afterwards, and nothing of the machine is mounted.

## Clocks

A container has the clock of its machine, and `date -s` inside would change both. The Core of a host in the
tests takes its time from a socket that only a test build has.
