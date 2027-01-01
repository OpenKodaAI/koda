# Spike: the listener of remote access (M10, package A1)

Node 22.24.0, `ws` 8.23.2 and OpenSSL 3 on Linux. Each line was seen in a run, except in the last
section. Times are from the shared build machine.

## The certificate of a local address

| Fact                                                                                                                                | What Koda does with it                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Node makes keys and signatures, but no certificates. A leaf needs about 60 lines of DER.                                            | `core/remote/der.ts` and `certificate.ts`. No library (R4464).                                           |
| `openssl verify -x509_strict -purpose sslserver -verify_hostname desk.local` accepts it as its own trust anchor. TLS 1.3 is agreed. | P-256, `ecdsa-with-SHA256`, server use only, not a CA, one DNS name, 397 days, `notBefore` one hour ago. |
| Making one takes about 6 ms.                                                                                                        | It is made when `lan` starts, never at the start of the app.                                             |
| `server.setSecureContext` changes the certificate for the next connection. Open connections stay.                                   | The renewal of L24 §4.1 is a hot swap.                                                                   |
| A TCP connection that says nothing is closed by `handshakeTimeout`, a timer of Node for each socket.                                | Koda has its own deadline from the TCP connection on, so that a slow TLS handshake counts too.           |

## What is known before the upgrade

The event `upgrade` of the HTTP server comes before `ws` sees anything: method, path, all headers and
the peer address are there, no WebSocket frame is parsed and no `101` was sent. So address, `Host`,
`Origin` and the block of a source are checked with a plain HTTP answer (`421`, `403`, `429`), and
`handleUpgrade` runs only for a request that passed. A close code such as 4401 exists only after it.

## Limits that hold before a frame is parsed

| Limit                    | How                                                                           | Seen                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Header block             | `maxHeaderSize: 8192`                                                         | `HPE_HEADER_OVERFLOW`, and the socket is closed.                                            |
| Message                  | `maxPayload: 65535`                                                           | The length in the frame header is enough: a frame that announces 2^40 bytes ends at once.   |
| Compression              | `perMessageDeflate: false`                                                    | No inflate runs for a stranger.                                                             |
| Half a header block      | Node's `headersTimeout` needs an interval of the whole server                 | Koda turns that interval off and has one deadline of 5 s for each connection, on its clock. |
| Sockets that say nothing | A pool of 64, and a new one takes the place of the oldest of the busiest peer | 1,000 of them cost about 11 KiB each with both ends in one process.                         |

`server.maxConnections` is not used: it refuses the newest connection, which may be a paired device.

## The handshake

| Work                            | Time     |
| ------------------------------- | -------- |
| Handshake, side of the Core     | 4.4 ms   |
| Handshake, both sides           | 8.8 ms   |
| First message of noise, refused | 1.6 ms   |
| Seal and open, texts of 1 MiB   | 66 MiB/s |
| Seal, text of 400 bytes         | 11 µs    |

A stranger who sends noise costs 1.6 ms of the Core for each connection. After ten in ten minutes his
address is blocked before the upgrade. Behind a tunnel without `remote.tunnelClientHeader` there is no
address to block (L24 §5.7), so there the tunnel provider has to limit him.

The same code in other engines, on the same computer while it was busy. Chromium slowed down its
processor by the factor of the last two rows, which stands for a phone of the middle and of the lower
end. It is no measurement of a phone.

| Engine                   | Handshake, side of the phone (median, p95) | Both sides | Seal and open, 400 bytes | Texts of 1 MiB |
| ------------------------ | ------------------------------------------ | ---------- | ------------------------ | -------------- |
| Node 22.24.0             | 3.5 ms, 4.2 ms                             | 6.9 ms     | 17 µs                    | 146 MiB/s      |
| Electron 45.7.0, Node    | 1.9 ms, 2.5 ms                             | 3.7 ms     | 15 µs                    | 114 MiB/s      |
| Chromium 159             | 2.1 ms, 4.8 ms                             | 4.0 ms     | 24 µs                    | 95 MiB/s       |
| Chromium, 4 times slower | 6.1 ms, 14.1 ms                            | 13.5 ms    | 42 µs                    | 25 MiB/s       |
| Chromium, 6 times slower | 10.6 ms, 19.5 ms                           | 20.9 ms    | 51 µs                    | 21 MiB/s       |

So the keys cost about one frame of the screen even there, and no other cipher is needed for speed.

## What only a real phone shows

Nothing here was run on a phone.

- How iOS Safari and Chrome on Android word the warning for a certificate that signs itself, whether
  the person can go on from it, and when it comes back.
- Whether the phone finds `<hostname>.local`. Koda announces nothing itself: the system has to answer
  for its own name, and on Linux that needs Avahi.
- Whether a guest network lets two of its members talk to each other.
- That a page on this origin gets no service worker, so no installation and no push (L24 §5.1).
