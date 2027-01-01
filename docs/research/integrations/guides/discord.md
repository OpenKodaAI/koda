# Discord setup

Create a bot and enable GUILD_MESSAGES, DIRECT_MESSAGES and privileged MESSAGE_CONTENT where needed. Install using https://discord.com/oauth2/authorize?client_id={applicationId}&scope=bot&permissions=66624 for View Channel and Read Message History. Add 2048 for Send Messages and 64 for Add Reactions. Pair senders. Rotate with Reset Token.

[Vendor instructions](https://docs.discord.com/developers/quick-start/getting-started) · [Evidence and open checks](../discord.md)

Review the connection methods in order. `token` (Authorization).

## Permissions to review

- Read messages (read). `list_guilds`, `list_channels`, `read_messages`
- Send messages (write). `send_message`, `reply`, `add_reaction`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
