# Gmail setup

Enable the API in Google Cloud. Configure the consent screen and test users, select scopes and create a Desktop app. In Testing, refresh can expire after seven days. Review publishing requirements before switching to In production. Revocation can affect sibling grants. For push create a Pub/Sub topic, grant gmail-api-push@system.gserviceaccount.com publish rights and add a push subscription for the reachable receiver. Otherwise poll history.

[Vendor instructions](https://developers.google.com/identity/protocols/oauth2/native-app) · [Evidence and open checks](../gmail.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read email (read). `https://www.googleapis.com/auth/gmail.readonly`
- Draft replies (write). `https://www.googleapis.com/auth/gmail.compose`
- Send email (write). `https://www.googleapis.com/auth/gmail.send`
- Label and archive messages (write). `https://www.googleapis.com/auth/gmail.modify`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
