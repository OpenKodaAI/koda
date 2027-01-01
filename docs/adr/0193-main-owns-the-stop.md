# 0193. Let main own the stop of computer use

## Context

The person must be able to stop an agent that moves their pointer. At that
moment the Core may be busy or blocked, the driver may be inside a native call
and no window of Koda may have the focus.

## Decision

Main owns the hotkey, the indicator and the driver process. A stop first kills
the driver. A fresh driver then releases every button and modifier. Only after
that main tells the Core, which ends the sessions and answers within a second.
Without an answer main also kills the browser processes that the Core
reported. The kill switch and a crash of the Core use the same steps.

A desktop session does not start while the hotkey is not registered. An answer
to an approval carries the time of its click, and main asks the driver whether
it made that click.

## Consequences

The stop needs no answer from the part that hangs. Input ends within 200 ms and
browsers within a second. The state of the session in the database can lag
behind what already happened, so an action without a result is recorded as
unknown and never repeated. Main keeps a list of browser processes that it did
not start.

## Alternatives considered

A cancel message to the driver waits behind the call it should cut. A stop in
the Core fails exactly when the Core is the problem. A key hook of the system
would need another permission and would see everything the person types.
