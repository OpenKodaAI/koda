# Desktop frame isolation

The Electron suite uses the real Core and the attached renderer client. A second
client mints an artifact URL to check that possession alone cannot mount the page.
A test-only widget supplies the one permitted origin. Production MCP integration
and paired devices are separate checks.

## Release boundary

Run these commands from the repository root with the locked dependencies installed.
The test and release builds use the same output directory. Check the release before
running the Electron suite.

```sh
pnpm build
node --experimental-strip-types scripts/release-bundle.ts
! grep -rql kodaFrameTest out/renderer
! grep -rql ui://koda-frames-test out/main
```

## Linux loopback lab

Use a disposable copy of this revision with its Linux dependencies and Electron
already installed. Run as an ordinary user with user namespaces, bubblewrap,
iproute2, iptables, setpriv, Bash 4+, Node, pnpm, Xvfb and xauth available. The
runner builds in the copy and writes Playwright results there. It requires permission
to create filter counters inside its own network namespace. Leave the host firewall
alone if a prerequisite is missing.

```sh
bash e2e/electron/frame-lab.sh
```

The runner creates private user, network, process, IPC and mount namespaces.
It supplies temporary resolver files, a home and a display. The resolver only
answers synthetic questions and never forwards them. Chromium must resolve both
control names through that resolver. The listener on port 443 and a UDP listener
must each receive one control. The TLS fixture accepts the allowed widget requests
on a separate port. The app keeps its own proxy configuration and frame policy.
The driver trusts only the fixture certificate for the permitted hostname.

A regular Electron run maps the hint names to `NOTFOUND` and uses ephemeral
listener ports. Only the isolated run uses this resolver and the packet counters.

## Packet controls (R503)

The supervisor checks for a single loopback link and no default route. It creates a
fresh counting chain for IPv4 output to `127.0.0.1` on that link. Each rule counts
one synthetic destination and protocol. No rule logs data or changes a verdict.
Only the supervisor can administer the network. It drops that permission before
the offline build, calibration probes and Electron run. The rules disappear with
the namespace.

Before any server binds, the harness sends a single connection attempt or empty
datagram to each monitored port. Each rule must count exactly one packet. The
supervisor zeroes the counters once, then samples them before the first frame,
after both documents load, after the two widget requests and after revocation.
The driver waits for each reading on a private temporary filesystem. The last
sample, taken after Playwright exits, covers startup and shutdown of both desktop
instances. A separate rule counts TCP 443 packets with the control source port 14443. It must match the full TCP 443 count, including acknowledgements and close
packets. Endpoint assertions distinguish the two expected DNS names and the
approved widget requests. No packet payloads are collected.

The scope is the selected IPv4 destinations across the namespace. The counts
cannot identify the sending process or attribute a packet on a reused TLS
connection to a frame. Check the ordered HTTPS requests and the number of accepted
connections around the sibling artifact probes as well. Keep the whole-system
measurements in L28 §5.3 separate.

Linux exercises fixed proxy rules while mounting and removing a live widget.
Run the following deterministic tests for macOS and Windows PAC generation,
the ten-minute expiry while a renewal is outstanding, and the shared CSP and first
script on desktop and device. These tests use a simulated clock and platform.
They do not exercise a native macOS or Windows network stack.

```sh
pnpm exec vitest run --project node src/main/frame-access.test.ts src/main/frame-csp.test.ts src/main/frame-protocol.test.ts
```

### Packet measurements on 2026-12-16

On Debian 12 arm64 with the nftables backend of iptables, two independent
runs calibrated all 12 rules. Both passed the two Electron cases without retries.
The values below count outgoing packets in each fresh namespace.

| Destination                   | First run | Second run | Check                                                                                                               |
| ----------------------------- | --------: | ---------: | ------------------------------------------------------------------------------------------------------------------- |
| UDP 53                        |        20 |         14 | Both runs went from 6 before mounting to 8 after revocation. Only the two controls arrived during the frame checks. |
| TCP 9                         |         1 |          2 | Both runs had 1 before mounting and 1 after revocation.                                                             |
| TCP 443                       |         3 |          3 | All matched the control source port.                                                                                |
| UDP 13478                     |         1 |          1 | Only the STUN listener control arrived.                                                                             |
| TCP 19443                     |        12 |         12 | No packet before the widget requests. One SYN for the two requests. No new SYN during the artifact probes or later. |
| TCP and UDP 19444             |         0 |          0 | The blocked redirect, wrong port and literal address share this destination.                                        |
| TCP 53, UDP 443 and UDP 19443 |         0 |          0 | No packets to any of these destinations.                                                                            |

The second desktop launch tests a native file drop without any frame.
Neither the DNS total nor the closed proxy total identifies a specific caller.
Keep the full totals visible and compare the readings around the frame checks.

For a negative control in a disposable copy, send one connection attempt and
one empty UDP datagram to loopback port 19444 inside the namespace after the
reset and before the listeners open. Both Electron cases passed with zero denied
accepts. The lab correctly failed with one denied TCP packet and one denied UDP
packet. A second negative control sent one empty datagram to UDP 53 after the
first sample. The resolver saw no extra valid question. The counter detected
three datagrams instead of two and failed the run.

## Redirect check (R476)

The current scenario sends two requests to the allowed TLS endpoint. The first
returns an HTTP 302 to a second listener for the unlisted destination. Require
zero accepts and zero HTTP requests there, even if TLS would fail. Check that
the widget still has its original DOM node and can complete the second request
to the allowed endpoint. The earlier measurements below predate this check.

## Browser behavior on 2026-12-16

[Electron 45.7.0](https://releases.electronjs.org/release/v45.7.0) runs Chromium
156.0.8078.129. On Linux arm64 the original PAC returned `DIRECT` for the allowed
host on the issuing window's session. The child frame's HTTPS request still failed
with `ERR_MANDATORY_PROXY_CONFIGURATION_FAILED` before any TLS connection.
The session was the default session and had no running service workers.
[Electron's session API](https://www.electronjs.org/docs/latest/api/session#sessetproxyconfig)
mentions reusing pooled connections. Closing connections and reinstalling the PAC
did not correct the failure. [Chromium error −131](https://github.com/chromium/chromium/blob/main/net/base/net_error_list.h)
covers several PAC failures. We did not isolate the failing engine stage.

With fixed [Chromium proxy rules](https://chromium.googlesource.com/chromium/src/+/master/net/docs/proxy.md)
and the implicit loopback bypass removed, the allowed request succeeded. The
resolver still observed DNS hint queries from markup and from script. Disabling
Blink DNS prefetch before window creation stopped these queries.

A repeated run caught an intermittent stylesheet failure. In the failing case the
frame had an empty URL when Chromium requested the stylesheet and the expected
URL on the next script request. The lab classified these states in memory without
recording addresses. The fix uses the [frame navigation event](https://www.electronjs.org/docs/latest/api/web-contents#navigation-events)
to wake pending asset checks and repeats authorization. A removed frame cannot
publish a resource.

The Linux lab on Debian 12 arm64 passed both cases with retries disabled.
After the navigation fix the frame isolation case passed eight consecutive runs
with the listeners enabled. The ordinary Electron suite also passed both cases
in the namespace. The Xvfb and Playwright path follows CI. The Ubuntu image was
not exercised. The release guard rejected the marked test build. The results
below refer to one isolation scenario.

| Fixture endpoint     | Positive control                    | Additional events                             |
| -------------------- | ----------------------------------- | --------------------------------------------- |
| DNS on loopback      | Two distinct control names resolved | Zero queries for either hint name             |
| TCP 443              | One accepted connection             | Zero other accepts                            |
| UDP on the STUN port | One datagram                        | Zero other datagrams                          |
| TLS upstream         | One approved HTTPS request          | Zero other requests or additional connections |

The test observes the proxy before mounting the widget, during its lifetime and
after removal. A sibling artifact cannot use that host even while the grant is
active. The second test exercises one native drop, a refused upload replay and a
refused second claim.

On macOS 27.2.1 arm64 the unmarked production build passed the release check and both
fixture searches were empty. The following run passed both cases and delivered
the approved HTTPS request through the unchanged PAC. Resolver mappings confined
fixture destinations to loopback or `NOTFOUND`. The original Linux lab measured
DNS questions and listener events. Windows was not exercised.

```sh
pnpm e2e:electron --retries=0 e2e/electron/frames.electron.ts
```
