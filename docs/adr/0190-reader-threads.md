# 0190. Read reports on threads that stop themselves

## Context

The Core has one writer connection on its main thread. A report over a year of
usage would hold that thread, and with it every running agent, for as long as
the query takes. The storage chapter asks for reader threads. Two properties
of SQLite and Node shape them. A query runs inside native code and returns to
JavaScript only between rows or statements. `Worker.terminate()` does not
interrupt that code: in a test, a stop during an aggregate took 0.45 s, the
length of the statement.

## Decision

Keep up to two threads, each with a read-only connection. A module registers
named reads with a schema for the input. The Core sends a name and an input,
never SQL. A read runs in one transaction and answers with one message, or
with pages that the consumer asks for.

Cancel through shared memory. The thread compares its job with a number that
the Core sets, between statements and inside long scans through the SQL
function `check_read()`. A thread that does not stop within five seconds is
left to finish alone while another takes its place.

Node loads the entry of the thread without a bundler in development and in
tests. The files with reads therefore import values only from packages and
from relative paths with their extension.

## Consequences

A slow report delays only another report. The caller gets its error at the
limit even when the thread is still busy. Someone who writes a long scan must
place the check. Without it, the limit still protects the caller but costs a
thread for a while. A stream keeps its snapshot open, so an abandoned one ends
with its limit.

## Alternatives considered

A child process can be killed at any moment but costs more memory and a second
way to start processes. Splitting each report into queries of a few
milliseconds on the Core thread keeps one thread but makes every report a
scheduler. A driver with an interrupt call would need another native module.
