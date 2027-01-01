# 0203. A phone stays until it is removed

## Context

A paired device ended after 30 days. The phone then stopped working away from the
computer that could renew it, which is when it is needed. People asked for a
connection that does not end, and for a choice.

## Decision

`remote.deviceLifetimeDays` is null by default: a device has no end. Settings, the
pairing dialog and the row of a device offer Never, 1, 7, 30, 90 and 365 days.

- In the contract null is "no end" (`expiresAt`, `expiresInDays`, `days`,
  `deviceLifetimeDays`). A date far away would be shown somewhere as a date.
- In the table `remote_devices` and in the code of the Core it is the last moment that
  a date can name. Each place that takes the earlier of two times, such as the lease of
  a host, a grant for a terminal and a restore, is right without knowing of it.
- A device that is paired already keeps its end. A longer access is given by the person
  and not by an update.
- The app of the phone asks the browser to keep its storage. Otherwise a browser that
  cleans up would end the connection that we say does not end.

## Consequences

- A lost phone that nobody removes keeps its access. What limits it stays as it was: a
  key that only this phone has, `read` and `chat` by default, biometrics for what it
  confirms by itself, calls that only the desktop can answer, and one press to revoke it
  on the computer.
- Who wants the old rule sets 30 days once, and it counts for every next pairing.
