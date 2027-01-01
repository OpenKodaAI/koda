# 0096. Bind each dynamic tool approval to a live target

## Context

A session can retain a loaded name after a grant changes. The tool index
stores user preferences and searchable text. Its cached schema and classes
do not prove which server, account or permissions a call will use.

## Decision

Inject a synchronous source of approved definitions into the tool registry.
Join indexed names to this source in the requesting agent's context. Only
dispatch may acquire a server. Rebuild the dynamic part of the model request
each step, preserving the frozen system and turn. For a replayable call keep
the target fingerprint with the exact arguments in the step-bound replay
store. Recheck the target and policy before dispatch.

## Consequences

An unavailable source withdraws its tools even from loaded sessions. An
approval cannot transfer to a new default account, changed definition or
different configuration. A changed tool prefix can invalidate a prompt cache
entry. A lost replay binding requires a new call.

## Alternatives considered

Keeping a second executable registry creates a revocation window. Comparing
only arguments on approval allows an identical request to reach a different
account. Rebuilding the whole prompt would change unrelated instructions
during a run.
