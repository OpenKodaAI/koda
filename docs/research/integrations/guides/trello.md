# Trello setup

Sign in through the browser at the MCP server of Trello. It needs no app and works on every plan. An API key and a token of your own are the second way. Webhook signature verification requires your own key secret.

[Vendor instructions](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/) · [Evidence and open checks](../trello.md)

Review the connection methods in order. `oauth-mcp`, `authorize-token` (byo).

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open your Trello apps, create one, open “Trello Auth” and generate an API key. [trello.com](https://trello.com/apps/admin)
2. Copy the key into the field below. Then select “Token” next to it, allow the access and copy the token too.

## Permissions to review

- Read data (read). `list_boards`, `list_lists`, `list_cards`, `list_comments`, `search`, `trelloReadMember`, `trelloReadBoard`, `trelloReadList`, `trelloReadCard`, `trelloReadChecklist`, `trelloSearch`
- Make changes (write). `create_card`, `move_card`, `update_card`, `comment`, `archive_card`, `trelloWriteCard`, `trelloWriteChecklist`, `trelloWriteBoard`, `trelloWriteList`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
