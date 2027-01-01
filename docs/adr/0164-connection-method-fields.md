# 0164. Share connection field metadata

## Context

Native methods can share a name and differ in required fields. The mock listed its own
methods and could request an extra credential on a public OAuth flow or omit a required
field. The divergence also hid the account's regional choices.

## Decision

Validate the bundled catalogue with Zod while building the demo and the test configuration.
Project the public method fields, site choices and registration state into the mock.
The desktop and PWA receive an empty list. Keep the pure field descriptions
next to the catalogue schema and use them on both sides. Core alone authorizes a
method, performs discovery and handles credentials. Mock account flows simulate the
same public choices and binding failures in memory.

## Consequences

Catalogue changes reach both transports. The mock imports public configuration and
must keep the fixture-only transport outside the packaged desktop application.
Contract tests compare the observable fields and region failures on both transports.

## Alternatives considered

Maintaining a second input table makes drift likely. Importing the Core catalogue
service into the renderer would cross the process boundary. Importing the schema into the
renderer would bundle Zod and the full catalogue with the demo.
