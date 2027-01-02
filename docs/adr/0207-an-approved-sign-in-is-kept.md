# 0207. An approved sign-in is kept, and a vendor's answer is read as vendors write it

## Context

A person connected an integration, the browser opened, they approved, and Koda ended with an error.
This happened with many vendors and for different reasons, and nobody could say which step had
failed.

The public metadata of every vendor of the catalogue that signs in with a browser was read on
2 January 2027 and given to Koda's own code
([table](../research/integrations/browser-sign-in.md)). Two things came out of it.

**Koda was stricter than the standards.** It refused a token with a `:` in it, `"Bearer "` with a
space, `null` in an optional field, a client registration that came with a secret, and any token of
three parts whose claims were not the ones that it expected. None of these checks stopped an attack
on a vendor of the catalogue, because the entry fixes the issuer, the endpoints and the server.

**Koda undid what had worked.** The grant was issued, and then Koda asked who the account is and
which tools the server has. Any failure there, such as a server that needed twenty seconds to wake
up, revoked the grant. The person had to begin again, and met the same failure.

## Decision

**What is a defence stays.** `state`, PKCE with S256, the comparison of `iss` with the issuer, the
pinned issuer and endpoints of an entry, the guard on every request, no redirects, one loopback
listener for each flow, and the custody of tokens in the vault (ADR 0054, 0061, 0062, 0103, 0131).

**What was no defence is read as vendors write it:**

- The access token of a catalogue entry is opaque. Its `iss` and `aud` are not compared with
  anything. For a server that a person added they still are, because nobody reviewed that server.
- An issuer may differ by one slash at its end. The issuer of an entry may also be one on the
  origin of the entry's own MCP server, since a region is an issuer of its own.
- An entry without an issuer knows the sign-in page alone, so `iss` is compared with its origin.
- A dynamic registration may give Koda a secret. It is a vault secret that only the token and the
  revocation endpoint of that issuer receive.
- `resource` is the name that the server gives itself, and an API outside MCP gets none.

**The grant is the end of the sign-in.** When identity or tools fail after it, the account is stored
as `error` (`unreachable`) with what is known. No agent, tool or reader gets its credential in this
state. A check completes it later and then needs the identity as a connect does. Only the vendor's
refusal of the grant, or another person on a reconnect, still erases it. A reconnect of an account
that works changes nothing when it fails.

**A network that is away decides nothing.** A refresh or a device poll that meets a timeout or a 5xx
is tried again. Only an answer about the grant ends the grant.

**A failure names its step**, with a reason from a closed list. The vendor's own text stays out of
messages, events and logs.

## Consequences

- A vendor that changes the form of its tokens does not break the sign-in.
- An account can exist before Koda knows whose it is. Its external ID is then its own ID, so two rows
  for one person are possible until the person removes one.
- A wrong audience in a token of a catalogue vendor is found by the vendor's server, with a 401, and
  not by Koda.
- The recorded metadata is a fixture. It shows a break of Koda, not a change at a vendor: the weekly
  check of L16 AC 14 is for that.
- A registration on a free port lives until its account is removed, so the vendor's list of clients
  may have more than one entry of Koda.

## Alternatives considered

- **Keep the checks and add exceptions for each vendor.** The list would always be one vendor behind.
- **Ask for the identity again within the flow until it works.** The person would watch a spinner
  for a cause that only they can remove, such as an API that is switched off in a Google project.
- **Let agents use the unchecked account.** The tools would work at once, but a reconnect could hand
  the permissions of one person's account to another person's.
