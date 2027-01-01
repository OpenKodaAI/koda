# 0196. The relay is a program of its own, and the phone's app is a build of the renderer

## Context

A phone reaches a desktop that has no public address. L24 gives it a relay that
only forwards what it cannot read, and an app that runs in the browser of the
phone. Both are new things to ship, next to a desktop app that is one package.

The relay runs on a server of a person who may not have the source of Koda. It
stands on the open internet, so it must be small, and what it runs must be what
was tested. The phone's app must show the same chats, approvals and settings as
the desktop, in the same words, and it must be served by the Core and by the
relay without either of them knowing what is in it.

## Decision

**The relay is a workspace package, `packages/relay`.** It imports nothing of
the Core. What both ends must agree on is in two small places: the frames of the
relay in the package itself, and the handshake in `packages/noise`, which has no
dependency and runs in Node and in a browser. `pnpm build:relay` makes one
JavaScript file with `ws` inside it, the app of the phone in `shell/`, the
licences and a `Dockerfile`. There is no list of dependencies that an installer
could answer with other bytes. `shell.json` has the SHA-256 of each file of the
app, and a changed file stops the start. The relay writes no file.

**The phone's app is a third target of the renderer.** `pnpm build:pwa` builds
the same `src/renderer` with `__KODA_TARGET__` set to `pwa` into `out/pwa`. The
mock Core and dev attach are not in that bundle. What only a phone has is in
`services/phone` (key, pairing, lock, push), `features/phone` (its screens) and
`service-worker.ts`. The data layer, the queries and every other screen are the
ones of the desktop. Below 700 px the window has one column and the sidebar is a
sheet over it.

**The app is static and says nothing about its server.** Every address in it is
relative, because it lives at `/` of a direct address and at `/r/<room>/` of a
relay. It takes its room and its origin from its own address. The Core and the
relay both send the files with the same headers, from a list that they read once
at the start. A Core never gives a file to a relay.

**The shell and the Core check each other before the first call.** The Core puts
its build id and its contract version into the second message of the handshake.
With another build id the app asks the waiting service worker to take over and
loads again, once for each id. With another major version it says which side
needs an update. The service worker keeps the files of its build and never an
answer of a Core.

**The key of a device stays in its place.** It is wrapped with an AES key that
the browser does not hand out, in an IndexedDB whose name has the room or the
origin. The label of the place is part of what the wrapping protects.

## Threats

- **The operator of a relay.** They serve the app, so they could serve another
  one that sends the key away. The checks above protect against a broken or a
  changed file, not against the owner of the server. L24 §7 says so to the user,
  and a direct address has no such person.
- **A script of an agent.** Pages of agents and MCP Apps render only in an opaque
  frame, and nothing of a Core is ever served as a file of the origin.
- **A stolen phone.** The key works until the desktop revokes it, or until 15
  minutes without a command where the person asked for the biometric check.
- **An address that somebody sends.** A paired phone keeps its access whatever
  code it is opened with, and a pasted code counts only at its own address.

## Consequences

A change of a screen reaches the phone with the next build, and a screen that
only works in a wide window is now a defect. The relay and the desktop are
released together, because the relay has the app in it. An older relay with a
newer Core goes on while the major version of the contract is the same.

The desktop has to pack `out/pwa` as `resources/pwa`. Without it the Core starts,
and a phone finds an empty page at a direct address.

## Alternatives considered

A native app for each phone would bring two stores and their accounts, and a
second interface to keep the same. A separate small web app would have been less
to load, and would have shown less with every release. Letting the Core send its
own app through the relay would keep both on one version, but then each Core
could put a script on the origin that holds the keys of the others. A relay that
is a mode of the Core would bring the database, the vault and the native modules
to a server that needs none of them.
