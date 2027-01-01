# 0194. Give an autonomous host a room of its own

## Context

A run on an autonomous host can stop at an approval while the computer of the
user is off. L09 lets a paired device answer it. The device is paired with the
desktop, and the desktop is the part that is missing.

## Decision

The host Core joins the relay with its own room and its own static key. Both are
made on the host and stay in its vault. A device pairs with that room by code
and digits. The desktop starts the pairing over the SSH link and approves it
there. The user turns the path on for one host, and it is off by default.

The desktop keeps the list of devices of each host and sends the whole list with
a revision that only grows. The host drops every device that is not in it. A
device has the scopes `read` and `approve`, sees only the runs of that host and
answers only what any device may answer. It may engage the kill switch and may
not release it.

## Threats

- **A stolen device.** Its key ends with the lease, at most after 30 days. The
  desktop can revoke it at once while linked. Until the next link the thief can
  answer approvals of kind `any` for runs that already exist and cannot start
  one, read a secret or change a rule.
- **A hostile relay.** It sees two rooms and their timing. It has no key of
  either end, so it can drop a connection and cannot answer (L24 §5.5).
- **A host that lies.** It already runs the work, so it can ignore an answer. A
  device of a host is unknown to the desktop's own room. The host can neither
  read there nor approve there, and the desktop recomputes who may answer.
- **A device revoked while the desktop was away.** The revocation is owed and is
  the first call of the next link. An older list has a lower revision and is
  refused, so a restored desktop cannot bring the device back.
- **A stranger who knows the room id.** The relay holds at most four unverified
  streams for five seconds each, and the host accepts only a key of its list or
  the one open pairing.

## Consequences

The relay must be started with one more `--room`. The device keeps one key for
each room, which its storage already separates. The host Core opens one outbound
connection and still no port. The same handshake, pairing machine and device
registry run on both sides, with a smaller table of procedures on the host.

## Alternatives considered

The desktop could give the host a copy of its room key. Then a host could speak
for the desktop to every device. Sending answers through a vendor's push service
would need an account of ours. Waiting for the desktop is what happens when the
switch is off.
