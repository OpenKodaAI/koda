# 0180. Bind a browser callback to one host login

## Context

A CLI can open a callback after its terminal starts and can choose a
different port for each login. A general port sample combines process
trees. A port number alone cannot identify the login, prove a loopback
bind or distinguish a new process from the previous one.

## Decision

The runtime supplies the sign-in command, checks the credential and
disclosure, and supplies a host forward operation and a terminal notice
sink. The terminal owns the lifetime. Use the same Workspace, authenticated
link and live PTY as the launch. Keep the observations out of shared port
samples. Require the Workspace to attest to the host, process root, group,
listener PID and numeric loopback address. The port must occur in that
sample's port list as well. Discard conflicting observations.

A request identifies one attempt and carries its own cancellation signal.
The host adapter must check the connection and listener again when
establishing the forward, bind exclusively to desktop loopback on the
same port, and return confirmation for that exact request. The adapter
owns the per-host limit in L24b §5.9. Cancel attempts and close handles
when ownership ends. Close a handle even if it arrives after cancellation.

## Consequences

A missed sample closes existing forwards. Fresh proof can open them
again. Losing the PTY or authenticated connection ends the entire watch.
A port conflict leaves the user in the vendor's sign-in flow. A private
notice identifies the terminal and port. The registry may supply a
device-code command for display only. A vendor process owns its login
files under [ADR 0003](0003-vendor-terms.md).

M6 tests these interfaces with controlled peers. M10 supplies the SSH
transport, including the connection and bind checks on the real host.

## Alternatives considered

A reserved port can intercept traffic before a vendor starts listening.
Parsing terminal output would trust text and miss silent listeners. Reusing
the shared monitor would expose sign-in ports to other consumers and delay
cleanup. Remapping the port would change the browser's redirect target.
