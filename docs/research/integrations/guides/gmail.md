# Gmail setup

Enable the API in Google Cloud. Configure the consent screen and test users, select scopes and create a Desktop app. In Testing, refresh can expire after seven days. Review publishing requirements before switching to In production. Revocation can affect sibling grants. For push create a Pub/Sub topic, grant gmail-api-push@system.gserviceaccount.com publish rights and add a push subscription for the reachable receiver. Otherwise poll history.

[Vendor instructions](https://developers.google.com/identity/protocols/oauth2/native-app) · [Evidence and open checks](../gmail.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open Google’s setup page for personal use, signed in with the account that you want to connect. Choose or create a project. [console.cloud.google.com](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true)
2. Keep “Desktop app” as the application type, name the client “Koda” and continue.
3. Copy the client ID and the client secret into the fields below.

## Permissions to review

- Read email (read). `https://www.googleapis.com/auth/gmail.readonly`
- Draft replies (write). `https://www.googleapis.com/auth/gmail.compose`
- Send email (write). `https://www.googleapis.com/auth/gmail.send`
- Label and archive messages (write). `https://www.googleapis.com/auth/gmail.modify`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
