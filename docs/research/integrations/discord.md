# Discord

2026-12-16 · M5 public documentation review · `discord`

**Bridge.** Install a user-owned bot. L16 uses `discord.com/api/v10` with Bot authorization. Keep
`VIEW_CHANNEL` and `READ_MESSAGE_HISTORY` separate from `SEND_MESSAGES` and `ADD_REACTIONS`. Use the
[portal’s Reset Token](https://docs.discord.com/developers/quick-start/getting-started) for
rotation. Disconnect locally and rotate any autonomous host copies at the vendor. No OAuth family or
MCP-to-REST reuse applies.

**Events.** Use [Gateway](https://docs.discord.com/developers/events/gateway) message intents for
guilds and direct messages. `MESSAGE_CONTENT` is privileged. Save `session_id`, `resume_gateway_url`
and last dispatch sequence for resume. Reconcile gaps via
[GET /channels/{channel_id}/messages](https://docs.discord.com/developers/resources/message) with
`after` set to the last message snowflake. Deduplicate per channel and message ID. Apply sender
pairing before starting a turn.

[Rate limits](https://docs.discord.com/developers/topics/rate-limits) include route buckets and a
global bot default of 50 requests/second. Honor retry delays. No webhook signature or hook quota
applies to this stream.

**Attachments (L18).** Discord documents a default
[20 MiB per upload](https://docs.discord.com/developers/reference#uploading-files)
and a [25 MiB total message request](https://docs.discord.com/developers/resources/message#create-message)
including multipart overhead. M7 must check the effective bot and guild allowance
and L14 intake limits separately.

**Checked again, 2026-12-29.** Heartbeat, resume, close codes, identify limit and intents are
recorded. Direct messages and mentions are readable without `MESSAGE_CONTENT`. See the [M7
check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Intent approval, actual guild permissions, token lifetime, replay horizon and
simultaneous session availability depend on application state. History reconciliation cannot
guarantee recovery of deleted content. No account, installation or callback was exercised. This
record alone cannot pass L16 AC 14.
