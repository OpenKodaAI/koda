# ADR 0008 — Parse CI triggers with YAML 1.2

Date: 2026-12-15 · Status: accepted

## Context

L28 AC 13 and L29 AC 1 require a test of the workflow's actual event filters. Comments, job names
and commands can contain the same strings. The YAML key `on` needs to stay a string.

## Decision

Add `yaml` 2 as a direct development dependency. The Node test reads the repository's CI file as
one YAML 1.2 document and validates the event map with Zod. It checks the two push branches and
unfiltered pull requests, and allows inputs on manual dispatch.

## Consequences

The test executes no workflow commands or expressions. Parsing uses the core schema, unique string
keys and no custom tag resolution. Parse errors and warnings fail the test without printing workflow
contents. Conversion disallows aliases, so adopting YAML anchors in CI will require a separate
review of that limit. The test covers trigger configuration only. The release gate still requires
actual CI results. Desktop and Core runtime dependencies are unchanged.

## Alternatives considered

- The lockfile already contains `js-yaml` via other development tools. Relying on their private
  dependencies would couple this check to their installation layout. Declaring it directly would
  also need separate TypeScript declarations for that version.
- A text search could pass when an event is commented out or belongs to a different mapping.
