# 0191. Run the browser of the agents behind a listener of its own

## Context

An agent opens pages that nobody checked. A page can redirect, start workers,
open sockets, use WebRTC and ask for addresses of the local network. Rules
that look at a URL before the request miss most of that, and a name can
resolve to another address between the check and the connection. The installer
should also not carry a browser that many people never use.

## Decision

Drive Chromium with `playwright-core`, pinned to the version of
`@playwright/test`. The Core downloads the browser on first use against a hash
in the build manifest, or uses an installed Chrome or Edge.

Send all traffic of one browser context to one listener of the egress proxy.
The proxy resolves the name, checks the address and connects to that same
address. Turn off QUIC, service workers and every UDP path of WebRTC. Runs that
share a profile share the listener, so a local address is open only while each
of them may reach it.

## Consequences

One rule covers documents, subresources, workers and sockets. Rebinding cannot
pass it. The proxy sees hosts and not pages, so it cannot say which run asked.
Each connection costs one more hop on the same machine. A new version of the
library also changes the browser, and its hash enters the next release.

## Alternatives considered

Filtering requests inside the page context does not see every connection.
A system firewall needs administrator rights. The full `playwright` package
adds a test runner and an installer that the Core must not call.
