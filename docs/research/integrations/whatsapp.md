# WhatsApp Business Cloud API

2026-12-16 · M5 public documentation review · `whatsapp`

**Bridge.**
[Meta setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started)
supports a system user with `whatsapp_business_messaging` for messaging and
`whatsapp_business_management` for management. Keep the app secret separate from the access token
and verify token. Send via `graph.facebook.com/{version}/{phone-number-id}/messages`. Review system
users in [Business settings](https://business.facebook.com/latest/settings). Disconnect locally and
rotate any autonomous host copies at the vendor. No OAuth family or MCP-to-REST reuse applies.

[Messaging policy](https://business.whatsapp.com/policy) requires approved templates outside the
24-hour customer service window and a clear human escalation path for automated responses.
[Window rules](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)
include qualifying incoming calls.
[Throughput](https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput)
defaults to 80 messages/second per registered number, subject to other limits.

**Events.** For
[Meta callbacks](https://developers.facebook.com/docs/graph-api/webhooks/getting-started), compare
`hub.verify_token` before echoing `hub.challenge`. Validate `X-Hub-Signature-256` using HMAC-SHA256
of raw bytes keyed by the app secret. Local vector with 32 zero bytes as key and UTF-8 `{}` as body
gives `sha256=22f8eea909400af98adf3681a9f31923ef6b7fcba4abb553d92823a3e9d5c25e`. This checks
encoding only.
[Failed webhook deliveries](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)
retry for up to seven days. Deduplicate inbound message IDs (`wamid`) separately from delivery
statuses. There is no polling cursor in L18.

**Attachments (L18).** The [media table](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media)
sets limits by format, including 5 MB for JPEG and PNG, 16 MB for supported audio
and 100 MB for PDF. OGG audio must be mono Opus. M7 must check the declared type
and actual bytes against both vendor and L14 limits.

**Checked again, 2026-12-29.** Payloads can reach 3 MB, above the listener limit of L18 §5.5. The
template and window errors are recorded.

**Published example, 2026-12-29.** The example in Meta's own Node library test reproduces. The
documentation shows a digest without its key. See the [M7
check](verification.md#event-signatures-and-bridges-2026-12-29).

**Not verified.** Callback count, historical replay, phone permissions, effective expiry and any
second receiver remain untested. No real signed delivery was collected. No account, installation or
callback was exercised. This record alone cannot pass L16 AC 14.
