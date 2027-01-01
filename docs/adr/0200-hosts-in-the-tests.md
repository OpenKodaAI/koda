# 0200. Four kinds of host in the tests

## Context

A host is another computer, with another system, another clock and a connection
that breaks. A test that replaces it with a fake of our own code shows only that
the fake fits. A test that needs real machines runs nowhere.

## Decision

| Kind                                      | What is real                                                               | Where it runs                 |
| ----------------------------------------- | -------------------------------------------------------------------------- | ----------------------------- |
| A server of `ssh2` inside the test        | The connection, the shell and the file system of this computer in a folder | `pnpm check`, on each system  |
| Two composed Cores in one test            | Both Cores with their databases and clocks, and the link over that server  | `pnpm check`, Linux and macOS |
| OpenSSH in a container                    | The server of Debian 11 and of Alpine, the login, systemd, the real bundle | The jobs `ssh` and `ssh-musl` |
| OpenSSH Server on the runner with Windows | The server, both shells of it, Job Objects, access lists, the real bundle  | The job `ssh-windows`         |

A fake stands for a vendor, a program of a vendor, a device or a key of the owner.
It never stands for the code that a criterion names (R4461).

The container has no network. The test carries each connection in through
`docker exec`, so nothing can call out, no port is open, and the same place can
cut, freeze or slow the connection. The image is built from a digest and a dated
snapshot of the packages. Both clocks of a pair belong to the test. The bundle of
a test build takes its time from a socket that a release build does not have, and
a check of the bundle looks for it.

## Consequences

The first two kinds find almost every defect in the order of events, in seconds.
The container and the runner find what a real server does: a shell with other
words, a limit of sessions, a process that a connection takes with it. A test for
Windows is written here and first runs there, so it has to say enough when it
fails. A Mac as a host, hardware keys and a network between two machines stay on
the [manual checklist](../testing/manual-checklist.md).

## Alternatives considered

Testcontainers brings a client of Docker and a second `ssh2`. Virtual machines
would need images of their own and a long start for each job. Mocks of the driver
would repeat what the types already say.
