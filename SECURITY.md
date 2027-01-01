# Security policy

## Report a vulnerability

Please do not open a public issue, pull request or discussion for a vulnerability.

Report it in private on GitHub:
[open a security advisory](https://github.com/OpenKodaAI/koda/security/advisories/new). Only you and
the maintainers can read it.

Include what you can of:

- what an attacker can do, and what they need first;
- the version or commit, and the operating system;
- the steps to reproduce it, or a small proof of concept;
- a fix, if you have one in mind.

Take keys, tokens and private conversations out of logs and screenshots before you send them.

Please keep the details private until a fix is available. We agree on the date of publication with you in
the advisory, and name you in it if you want.

## Supported versions

Koda has no release yet. Security fixes go to the `main` branch. The Python version of Koda that lived in
this repository before is no longer maintained and gets no fixes.

## What is in scope

Above all, anything that lets somebody:

- read a secret outside the vault, or find one in a log, an event, an error or an export;
- make an agent act past its permissions, an approval or the folders it may use, for example with a
  prompt injection;
- run code through a project, an import, an MCP server or an artifact that the user did not approve;
- leave the sandbox of the window, or send data out through rendered content;
- use the API, a paired device, the relay or a host without the right to do so;
- have an update or a package accepted that the project did not sign.

## Known limits

The [threat model](./docs/spec/logic/L03-secrets-security.md#7-security--threat-model) lists each
threat with its control and with what remains. These are known, so a report needs more than them:

- The database is not encrypted, apart from the secrets in it. Use the disk encryption of your system.
- Malware that runs as your own user can read what Koda stores.
- A command that you allow to run without the sandbox has your own permissions.

Is one of these limits worse than the document says? Then please report it.
