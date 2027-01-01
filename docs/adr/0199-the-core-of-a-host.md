# 0199. A host runs the same Core, and the desktop stays the owner

## Context

A run on a host must go on while the laptop is closed (L24b, phase 2). It needs
the engine, the guardrails, the ledger and a database there. The desktop must
show that work as if it had been done here, and its owner must be able to stop it,
to answer it and to take it away.

## Decision

**The host runs the Core of the desktop, in the same version.** It is the same
build with the same migrations, started with `serve --socket` in a folder of its
own. What only a host has is in `core/host-side`, and what only the desktop knows
about hosts is in `core/hosts`. No module of the engine asks where it runs.

**The bundle brings everything.** It has the Core, its native modules and the
Node of the release. It is unpacked in the home folder without a service, a
package manager or root. The desktop knows the size and the SHA-256 of each bundle
from its own build, so what a server or a mirror sends is compared with the app
that the user already trusts.

**One link, over a socket that SSH forwards.** The host opens no port. Both ends
first prove that they know the key of the installation, and neither says anything
else before (L24b §5.14). The desktop calls `hostlink.*` and the host calls
`home.*`, with Zod on both ends.

**The desktop is the source of what exists and the host of what happened.** The
desktop makes the ids of what it starts, and it sends each run as a bundle with
its agent, policy and content. The host writes the log of the run, and the desktop copies it
with the same checks as an import. An answer that was lost is asked again under
the same name, and each side has a row that says what it still owes the other.

**Secrets are lent.** The keys of a run come over the link when it starts and are
only in memory. A host that runs on its own has a vault, and the user turns that
on for one host at a time.

## Threats

- **A host that lies** can spoil its own work. It names only runs that the desktop
  sent there, a page that does not fit ends the copy, and what it asks of the
  desktop is decided at the desktop as the wish of a tainted caller.
- **Another user of the host** finds a socket in a folder that only its owner may
  enter, or a port that answers with a number and nothing else.
- **Two desktops on one host** have two namespaces with two folders, two Cores and
  two versions.

## Consequences

An update of the desktop is an update of its hosts. It waits for the work there,
and the frozen calls `system.v1.*` still show and stop the runs of another
version. Every table is on both sides, empty where it has no meaning. Every
feature of a run needs a thought about a link that ends in the middle, and the
tests cut it there.

## Alternatives considered

A small agent program on the host would be a second engine to keep the same. A
container would need Docker and rights that a login over SSH does not have.
Copying the database to and fro would give two owners to one row.
