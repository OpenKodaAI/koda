# 0197. A phone and the Core speak through a channel of their own inside the connection

## Context

A phone reaches the desktop over a tailnet, a tunnel, the local network or a
relay (L24 §5.1). In three of the four somebody else ends the TLS connection: the
tunnel provider, the relay operator or a proxy of the user. A token in a header
would be readable there, and who can read a token can use it. The certificate
says who the server is and nothing about which Core stands behind it.

## Decision

Every connection starts with the handshake `Noise_IK_25519_ChaChaPoly_SHA256`
inside the WebSocket, and every message after it is encrypted with the keys that
come out of it. The phone learns the static key of the Core from the code on the
screen of the desktop. The Core knows the phone by its static key. There is no
token, no cookie and no password. The prologue names the origin, so a handshake
of one address does not fit another.

The first pairing also compares digits that both ends compute from the handshake.
A stranger who used a photo of the code has other digits on the screen.

The handshake is our code, in the private package `packages/noise`, over
`@noble/curves`, `@noble/ciphers` and `@noble/hashes`. The Core and the
app of the phone run the same file. The published test vectors run with every
check. WebCrypto has no ChaCha20-Poly1305, and two implementations of one
handshake would need two reviews.

## Threats

- **Whoever ends the TLS connection** sees sizes and times. They can drop a
  connection and cannot read, change, repeat or reorder a message. A message out
  of order closes the connection.
- **Whoever serves the page** can serve another page (ADR 0196). A key counts
  only at the origin where it was made for that reason (R5310).
- **A stranger** has five seconds to finish a handshake, a limit for each
  address, and never a parser of the API in front of them.

## Consequences

The cost is one exchange when a connection opens and a cipher on each message.
`docs/plan/m10-reports/measurements.md` has both. A phone that lost its key has to
pair again. An update of a noble package is a change of the encryption and needs
the vectors and a look at the difference.

## Alternatives considered

Client certificates end at the same foreign server as the TLS connection.
WebRTC has a channel of its own, but its signalling needs a server that both ends
trust, and a browser gives a page no way to keep its certificate. TLS inside the
WebSocket would bring a second TLS library into the page.
