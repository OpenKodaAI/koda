# 0214. The Tailscale of the user

## Context

Remote access over Tailscale did not work on a Mac where Tailscale was installed and on.

- The Mac app has one program for its window and its command line. It looks at `SHLVL`, `TERM`,
  `TERM_PROGRAM` and `PS1` to choose, and `TAILSCALE_BE_CLI` decides it
  (<https://tailscale.com/docs/reference/tailscale-cli>, read on 2 January 2027). Koda started it with
  `PATH` and `LC_ALL` alone, so it was the window.
- A place that had a program and failed ended the search for a better one.
- `serve` needs HTTPS in the tailnet, which is off at first
  (<https://tailscale.com/docs/how-to/set-up-https-certificates>, read on 2 January 2027). Koda gave up,
  and every reason had the same sentence: "Tailscale is not running on this computer."
- Anything else at port 443, also an old mapping of Koda itself, ended the try.

## Decision

1. Koda still uses the program of the user and nothing of its own: no account, no key, no library of
   Tailscale. It gives the program the environment that it needs, by name.
2. Each thing that can be missing is a reason with its own sentence and next step. The switch stays on, and
   Koda looks again by itself, because the person solves it in another program.
3. Koda takes a port at which the user serves nothing. It does not share one, not even on another path: one
   address is one origin, and a page there could read the keys of the phone.
4. Koda writes down what it mapped before it maps it. Only that, or what leads to its own listener, is
   replaced or removed.
5. After a Funnel Koda does not look again by time. "Retry", a change of the network and a start try the
   address, and it opens only when Funnel is off for it.

## Considered and not built

**Without the certificates of Tailscale**: a listener at the tailnet address with the certificate of Koda,
as the local network has it. The refusal rule of L24 §5.1 allows it, because it has TLS. But a browser warns
about the certificate and gives such an address no service worker, so there is no installed app, no
notification and no biometrics. The address would also need a rule for who may bind what. HTTPS is one
press for the admin of a tailnet, and now Koda leads there. Who may not turn it on has the local network, a
tunnel or a relay.

**Sharing port 443 on a path**: the app of the phone expects to be at the root, and point 3.

## Consequences

- HTTPS puts the name of the computer into the public logs of certificates. Settings says so beside the
  button.
- An address can have a port. A phone that was paired at 443 while the user served another path there has to
  pair again, because Koda moves away from it.
- While something is missing, Koda starts a short program every five seconds for ten minutes and then once a
  minute.
- The state of a Mac, a phone and a real tailnet is on the manual checklist (M13). Nothing of it runs in CI.
