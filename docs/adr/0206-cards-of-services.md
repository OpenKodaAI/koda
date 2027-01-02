# 0206. Cards of services

## Context

When an agent read mail, a calendar or an issue, the chat showed a grey row with the name of a tool,
and the agent told the rest in its own words. The person could not see the thing itself, open it, or
do the next small step, such as answering or closing, without asking the agent for it.

`render_block` already lets an agent draw cards. It was not used for this, because the agent decides
what stands on such a card: a model that has read a hostile mail could draw a mail that nobody sent.
MCP Apps show the interface of a vendor, and only a few vendors have one.

Options:

1. **Ask the model for a card** with `render_block` after each read. It costs tokens, takes time, is
   forgotten, and can say something else than the service did.
2. **One component for each tool of each vendor** in the renderer. Forty services with some hundred
   tools, and the answers of most of them are not documented.
3. **The Core makes a card from the answer**, with a table that says for each tool where the facts
   are, and the renderer has one component for each kind of thing: a message, an event, a file, an
   issue, a payment.

## Decision

Option 3. A finished call of an integration becomes a `service` block (L08 §9.4). The tables are data
in `core/integrations/cards/services`: a new service is an entry there and no new component.

**The card says what the service said.** It is made from the result of the call before the model sees
it. What the service left out is absent, never guessed.

**The person acts with the same connection.** `integrations.act` (L16 §5.14) runs a tool of the
integration on an item of a stored card. The click is the permission, so there is no approval, and
the access of the agent does not limit the person. The permissions of the integration do. The client
names a button, not a tool and its arguments: a compromised window could press what is on the card,
and could not compose a call.

**Pictures of the service load by themselves.** A card of videos without their pictures is a list. The
Core loads them from hosts that Koda's own table gives to the service (L03 §5.10). Every other host
stays behind a click.

**Further words go to the agent.** What a card cannot do in one call, such as moving a meeting, is a
suggestion that the UI writes into the message box. The person reads it and sends it.

## Consequences

- Messages are larger: up to 20 items, with texts of at most 4,000 characters. A history that is
  copied keeps the cards without their actions.
- A vendor that renames a field loses that fact on the card until the table follows. Nothing else
  breaks, because the answer for the model does not depend on the card.
- The tables of MCP servers whose answers are not documented were written from their documentation
  and the common names of fields. They are checked against real accounts in
  `docs/testing/manual-checklist.md`.
- Native connectors pass on more of what the vendor sends (subjects, senders, times, pictures), so
  their answers cost the model some more tokens.
