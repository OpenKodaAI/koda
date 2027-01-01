# Trello setup

Create a Power-Up key. Request read first, then write if needed. Choose 30days or never and paste the token into the secure form. Webhook signature verification requires your own key secret.

[Vendor instructions](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/) · [Evidence and open checks](../trello.md)

Review the connection methods in order. `authorize-token` (koda), `authorize-token` (byo).

## Permissions to review

- Read data (read). `list_boards`, `list_lists`, `list_cards`, `list_comments`, `search`
- Make changes (write). `create_card`, `move_card`, `update_card`, `comment`, `archive_card`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
