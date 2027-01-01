# M9 and M10 measurements

A hosted Linux x86-64 container with four processors and 15 GB of memory took these times on 31
December 2026 at `6fb4b097`, with Node 22.24.0. Each file ran alone, twice in a row, with nothing else at work on the machine
(load of 1.6 or less in the last minute). Times are milliseconds, p95 uses the nearest rank, and two values are the two runs. The
[runner classes](../../spec/logic/L27-performance.md) for release numbers need runs of their own.

## Remote access

| Operation                                                    | Samples |       p95 | Budget | Result      |
| ------------------------------------------------------------ | ------: | --------: | -----: | ----------- |
| Handshake of a device on loopback                            |     100 | 11.3/10.7 |    300 | Met         |
| Handshake through the relay                                  |     100 | 12.8/13.1 |  1,000 | Met         |
| One read over the encrypted channel, direct                  |     200 |   3.3/3.2 |      — | Report only |
| One read through the relay                                   |     200 |   2.2/2.7 |      — | Report only |
| Share of the program's processor time for encryption, direct |     500 |  4.3/4.3% |      — | Report only |
| The same through the relay                                   |     500 |  3.3/3.4% |      — | Report only |
| L27 B20: warm phone, shell                                   |       1 |   197/203 |  1,000 | Met         |
| L27 B20: warm phone, inbox with live data                    |       1 |   492/500 |  2,000 | Met         |

The relay runs on the same machine, so its distance is missing from these numbers. The phone is Chromium with the
profile of a phone.

## Hosts

| Operation                                           | Samples |     p95 | Budget | Result      |
| --------------------------------------------------- | ------: | ------: | -----: | ----------- |
| A run of 1,817 events that comes back with the link |       1 | 720/721 |  2,000 | Met         |
| Longest stall of the Core meanwhile                 |       1 | 212/215 |      — | Report only |
| Dispatch of a run with 5 MiB of new files           |       1 | 199/199 |  3,000 | Met         |
| Longest stall of the Core meanwhile                 |       1 |   11/14 |      — | Report only |
| L27 B26: connect to OpenSSH in a container          |       — |     109 |  1,500 | Met         |
| L27 B26: an empty command                           |       — |    2.99 |    100 | Met         |
| L27 B26: a read of 1 MiB                            |       — |       9 |    300 | Met         |

The three rows of B26 come from the hosted job `ssh` at
[`8e709863`](https://github.com/ryan-mf-eloy/koda/actions/runs/52938027212). Their budgets hold on every run, because the test fails without
them. The budget of the mirror is for 1,000 events.

## Computer use

| Operation                                       | Samples |         p95 | Budget | Result      |
| ----------------------------------------------- | ------: | ----------: | -----: | ----------- |
| L27 B29: scale and encode 2560×1600, one colour |      40 |   94.7/97.0 |      — | Report only |
| L27 B29: the same, windows with text            |      40 | 267.9/281.5 |      — | Report only |
| A new connection of the browser: direct         |     200 |   0.60/0.67 |      — | Report only |
| The same through the listener of the agent      |     200 |   0.94/0.90 |      — | Report only |
| A request on an open connection: direct         |     200 |   0.22/0.21 |      — | Report only |
| The same through the listener of the agent      |     200 |   0.67/0.73 |      — | Report only |

So the listener adds about half a millisecond to a request.

Two workloads are tests and not times. The hotkey stops the input while the Core is blocked
([`computer.electron.ts`](../../../e2e/electron/computer.electron.ts)), and without a session or a host no driver, timer or listener runs.

## Not measured at this gate

- The capture of a real screen, which B29 begins with. It needs a desktop session on release hardware.
- A phone, a relay on the internet, a host behind a slow network.
- The way of a run of a host into the search index and the reports. M11 measures it with its other
  [workloads](../../spec/logic/L27-performance.md).
