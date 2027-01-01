# Telegram

2026-12-16 · M5 public documentation review · `telegram`

**Bridge.** Use a BotFather token for the [Bot API](https://core.telegram.org/bots/api) on
api.telegram.org. The request path contains the token and must stay out of logs. Probe `getMe` for
bot ID. [BotFather documents /token](https://core.telegram.org/bots/features) to replace a
compromised credential. Disconnect locally and rotate any autonomous host copies at the vendor. No
OAuth family or MCP-to-REST reuse applies.

**Events.** Long-poll `getUpdates` with a positive timeout. It is mutually exclusive with a webhook.
Advance `offset` to the highest committed `update_id` plus one. Telegram stores pending updates for
at most 24 hours. Deduplicate messages by chat and message ID, pair by sender ID and keep the L18
buffer separate from vendor retention. No webhook signature or retry schedule applies.

[Bot FAQ](https://core.telegram.org/bots/faq) describes broader visibility for administrators as
well as bots with privacy mode disabled. Ordinary group visibility is restricted. Free bulk
notifications are limited to about 30 messages/second and group messages to 20/minute.

**Attachments (L18).** The hosted [Bot API](https://core.telegram.org/bots/api#sending-files)
limits [downloads](https://core.telegram.org/bots/api#getfile) to 20 MB. Multipart
uploads allow 10 MB for photos and 50 MB for other files. M7 must test both
directions with the applicable L14 limit and avoid logging download URLs.

**Checked again, 2026-12-29.** Two pollers of one bot end each other with 409. The Bot API document
does not say so, the public server source does. A reply uses `reply_parameters`. See the [M7
check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Per-chat visibility, token status and handover between independent pollers require
an isolated bot. Never assume multiple receivers can safely advance the same offset. No account,
installation or callback was exercised. This record alone cannot pass L16 AC 14.
