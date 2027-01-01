# 0198. A host is reached with `ssh2`, or with the user's own `ssh`

## Context

Koda opens many short and long channels to a host, asks about an unknown key in
its own window, keeps passwords in its vault and must work on a Windows desktop.
Users also have hosts that only their own setup reaches: certificates, hardware
keys, GSSAPI, `Match` blocks.

## Decision

**The way of Koda is the library `ssh2` in version 1.17.0**, in `core/hosts/ssh`
only. Its optional native parts stay off. Version 2.0.0 was eleven days old when
the work was planned, and R4462 asks for 30. Koda decides about the key of the
host before the first request of a login, shares one connection among channels by
class, and learns the limit of a server from its first refusal.

**The second way is the program `ssh` of the user**, chosen for one host at a
time. One master process holds the connection, and each channel is a client of
it that cannot open a connection of its own. Koda gives it fixed options, so that
the setup of the user can choose the way and not what reaches the host. The key
of the host goes through `KnownHostsCommand` to the same check as before.

Everything above the connection is the same code: the drivers, durable commands,
the policy for secrets and the audit. A driver sees a `HostLink` and does not
know which of the two it is.

## Threats

- **A server that is not the host.** No request of a login leaves before the key
  was accepted, on both ways.
- **The setup of the user.** `ProxyCommand` runs only after the user confirmed its
  text. `Match exec` and `LocalCommand` run only on the second way, which says so.
- **An agent that is forwarded.** Forwarding is off, and the one call of Git that
  may need it has a connection of its own that ends with the call.

## Consequences

There are two implementations of a connection to test. The same cases run against
both, with OpenSSH in a container. The library makes a key that it cannot read
again in one case of 256, so a key is always read back before use (R5358). A host
on the second way needs OpenSSH 8.5, and a Windows desktop does not offer it,
because the client there cannot share a connection.

## Alternatives considered

Only the program of the user would mean no way at all on a Windows desktop
without shared connections, and a login for each channel. Only the library would
shut out hosts with certificates or hardware keys. A client in another language
would be one more program to build and to sign for six systems.
