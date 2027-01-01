# 0183. Keep callback port notices with the running login

## Context

A CLI signing in on a host can listen on several loopback ports. Its browser redirect
cannot reach the requested listener while that local port is busy. The person at the
desktop needs to know which port to free and whether a device login is supported.

## Decision

Keep one validated notice per busy port on the active login PTY. Publish a change to the
existing terminal feed and read the notices with the desktop terminal view. Show a
device login command only when explicitly listed for the runtime. Keep the command
outside terminal input and output. Retire each entry on recovery or listener loss.
The PTY lifetime bounds the entire set.

## Consequences

Existing clients can omit the optional view field. A reconnect to a live terminal reads
the current set. A stopped or restarted terminal cannot inherit the previous notices.
The feed carries the terminal identifier only. A paired device cannot read the sign-in
view. The maximum list length matches the terminal's listener limit.

## Alternatives considered

Persisting the notices could leave a stale instruction after a restart. Injecting text
into a PTY can alter the login flow. A transient toast can disappear before a person
opens the sign-in window and cannot represent the remaining blocked ports accurately.
