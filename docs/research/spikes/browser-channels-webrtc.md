# Browser channels, proxy sign-in and WebRTC (M9)

Measured on Linux x64 on 2026-12-29 with Node 22, `playwright-core` 1.63.0 and the Chromium of the
build container, which reports 159.0.8154.112. `playwright-core` 1.63.0 pins revision 1243, for which
its own list names 153.0.8010.12, so the pinned archive itself was not measured. The proxy, the site
and the STUN address were local servers of the script. Nothing reached a public address.

## What was seen

| Question                   | Result                                                                                                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Proxy sign-in              | The first request comes without credentials. After the 407 Playwright answers with the name and password, and later requests carry them. The command line of the browser holds the address of the proxy and neither the name nor the password. |
| What passes the proxy      | Documents, subresources, `fetch` in a worker, WebSocket (`CONNECT site:80`), downloads and redirects. The site never saw `Proxy-Authorization`.                                                                                                |
| Loopback                   | With the bypass entry `<-loopback>` a picture from `localhost` and a redirect to `127.0.0.1` arrive at the proxy. A refused document fails with `ERR_HTTP_RESPONSE_CODE_FAILURE`.                                                              |
| Traffic of Chromium itself | It asks for `accounts.google.com`, `www.google.com` and `clients2.google.com`. These requests go to the proxy too, so the kill switch and the address rule hold for them.                                                                      |
| Service worker             | `serviceWorkers: 'block'` works. No registration takes place.                                                                                                                                                                                  |
| Process                    | `launchPersistentContext` starts the browser as the leader of its own process group, over a pipe. The pid is known from `SystemInfo.getProcessInfo`. After `close` the process is gone.                                                        |
| Preferences                | Chromium reads `<profile>/Default/Preferences` and keeps `webrtc.ip_handling_policy` and `webrtc.udp_port_range` after it closes.                                                                                                              |
| Window name                | `--window-name=[Koda · Ada]` sets `_NET_WM_NAME` and `WM_NAME` of the window (Xvfb, no window manager). The title of the page stays the one of the page, so a site cannot read the name.                                                       |
| Display                    | With `DISPLAY` and without `XAUTHORITY` a headed Chromium ends at once when the file is not `~/.Xauthority` (R4499). A headless one needs neither `DISPLAY` nor `WAYLAND_DISPLAY`.                                                             |
| Late error page            | After a refused document the error page arrives late and can end the next `goto`. So the engine waits for it before the next one.                                                                                                              |
| Cost                       | The import takes 275 to 354 ms and the start 208 to 456 ms, so the library is loaded at the first use.                                                                                                                                         |

## WebRTC

A page opened a peer connection with a STUN address on a local UDP socket, and another with that
socket as the candidate of its peer.

| Start                                         | Candidates | UDP packets | State of the peer |
| --------------------------------------------- | ---------- | ----------- | ----------------- |
| No switch, no preference                      | mDNS host  | 57          | not connected     |
| `--force-webrtc-ip-handling-policy` alone     | mDNS host  | 57          | not connected     |
| `--webrtc-ip-handling-policy` alone           | none       | 0           | failed            |
| Preference alone                              | none       | 0           | failed            |
| Both switches and the preference (what we do) | none       | 0           | failed            |

The older switch `--force-webrtc-ip-handling-policy` has no effect in this version. Koda keeps it for
the sake of an older Chrome or Edge, and must never rely on it. A TCP candidate goes to the proxy as
`CONNECT`, where the address rule refuses it. `--disable-quic` was set in every run, so a run
without it was not measured.

## Not verified here

These need a real machine and stay open until someone runs them there.

| What                                                                                                                                                                                                              | Machine                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Chrome and Edge honour the preference, also against a user policy that sets another value                                                                                                                         | Windows and macOS, with Chrome, Edge |
| Chrome and Edge start with `launchPersistentContext` and a pipe in the profile of Koda                                                                                                                            | Windows and macOS, with Chrome, Edge |
| The places where the installers put Chrome and Edge                                                                                                                                                               | Windows and macOS                    |
| Chrome and Edge under a policy that sets another proxy (`ProxySettings`, `ProxyMode`) do not get the proof of L23 §5.1 (R5224), so Koda closes them. Tests stand in for the policy with a second `--proxy-server` | Windows and macOS, with Chrome, Edge |
| `--window-name` in the title bar                                                                                                                                                                                  | Windows and macOS                    |
| The end of the whole process tree after a kill                                                                                                                                                                    | Windows                              |
| The real archive for macOS with its links, and that Gatekeeper lets the unpacked browser start                                                                                                                    | macOS                                |
| The sandbox of Chromium. The container runs as root, where Chromium refuses it, so tests turn it off                                                                                                              | Linux desktop, Windows, macOS        |
