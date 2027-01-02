# 0218. Sign-in that a person can finish

## Context

The connect dialog listed every method of an entry, also the ones that could not work. For eight
entries the first line was a disabled choice that “needs an app registration”, and the
chosen one below it warned that it “has not been verified”. Koda has no registered app at any vendor,
so the browser never opened there, and the dialog did not say what to do about it. Three more
vendors run a server that takes a client without registration, and Koda did not use it.

An app can only be registered by somebody with an account at the vendor, who accepts its terms.
An id that Koda invents fails at the vendor, and the person sees only the vendor's error.

## Decision

1. The browser is first wherever the vendor takes it. The review of 2 January 2027
   (`docs/research/integrations/sign-in-review.md`) says what each vendor takes. Trello uses its
   official MCP server, Hugging Face its OAuth server, Intercom its European server.
2. The dialog offers only what works (L16 §5.1, R5820). When nothing does, one sentence names what is
   missing.
3. Where a vendor wants an app, the dialog leads to one with the steps of L16 §5.1.1, and the redirects
   and scopes are those that the sign-in will send. The steps end in the browser.
4. Whoever builds or runs Koda can supply the ids of registered apps in a file. The bundled file has
   none.
5. “Not verified” is a fact for the maintainers. A person reads it after an attempt failed, with a
   link to report it. An entry that failed the verification still warns before the attempt.
6. A vendor that refuses `127.0.0.1` in a redirect gets `localhost`. The listener stays on 127.0.0.1.

## Consequences

Sixteen entries open the browser with nothing to prepare, and thirteen more after an app was made
once or supplied. The steps name buttons of other companies, so they go stale when a console changes:
the weekly check sees the metadata, not the consoles. They are data and two language files, so a fix
needs no code.

The order of the methods of Hugging Face, PagerDuty and Intercom changed, and an account stores the
position of its method. A migration moves those accounts. An account of Trello with a key keeps its
position.

A supplied Google app brings the value that Google calls a client secret. It is readable in the build,
as in every desktop app that signs in at Google, and PKCE protects the sign-in. Koda still keeps it in
the vault and sends it only to Google.

Slack cannot turn PKCE off again once an app has it. The manifest of Koda turns it on, because the
alternative is a secret that the person copies.

## Alternatives considered

- **Ids of other open source clients.** They belong to others, and the consent page would name them.
- **A relay of the project that holds the secrets.** Koda has no service, and a sign-in would depend on
  one.
- **Keep the disabled choices and explain them.** A person reads the first line as the way to go.
- **Ids in environment variables.** An app that starts from the dock has none, and a file can be
  checked as a whole.
- **Move Dropbox and Figma to their remote servers.** Both register only the clients that they chose.
