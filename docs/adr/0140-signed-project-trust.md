# 0140. Bind project execution to the reviewed folder

Accepted · [L03 §5.13](../spec/logic/L03-secrets-security.md) · [L20 §4.1](../spec/logic/L20-code.md)

## Context

A folder grant covers descendants. Git configuration, hooks and workspace
scripts have a narrower approval scope. A writable project cache or a
parent folder grant cannot establish which configuration a user approved.
The account may also be locked when a project is forgotten.

## Decision

Keep the existing signed row, revision and revocation protocol. For an
explicit Code grant, encode a version tag, the project authority digest and
the bounded folder configuration digest in its covered config field. Keep
plain folder rows unchanged. Require exact path equality and a current
verified MAC before giving Code the project digest. A conventional folder
grant carries no project authority.

Run the owner callback inside the same transaction as the signed write
or revocation overlay. Recheck prior authority and the reviewed root
before signing. Revoke the exact project path. A later alias cannot direct
the operation to another folder.

## Consequences

No schema migration or second signing key is needed. Replacement of a
project grant by ordinary folder trust removes Git execution authority.
Readers must check the verified digest on each operation. Script and
network permissions remain independent. Files outside the database can
still change, so each consumer checks the inputs it is about to use.

## Alternatives considered

Using only the repository cache would allow an edited row to authorize
programs. A separate signed table would need another coordinated version,
revocation and restore path. A single irreversible hash of both inputs
would lose the ability to check the project grant synchronously without
reading the entire folder inventory on each call.
