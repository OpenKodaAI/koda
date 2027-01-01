# Telegram setup

Create a bot with BotFather and pair approved user IDs. Review group access before disabling privacy with /setprivacy. The bot cannot fetch history. Rotate using /revoke.

[Vendor instructions](https://core.telegram.org/bots/api) · [Evidence and open checks](../telegram.md)

Review the connection methods in order. `token` (Bot API path, excluded from logs).

## Permissions to review

- Send and receive messages (write). `send_message`, `reply`
- Join groups (write). `reply_group`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
