# YouTube setup

Enable the API in Google Cloud. Configure the consent screen and test users, select scopes and create a Desktop app. In Testing, refresh can expire after seven days. Review publishing requirements before switching to In production. Revocation can affect sibling grants. Use an API key only for public data. Captions require channel ownership and separate consent.

[Vendor instructions](https://developers.google.com/identity/protocols/oauth2/native-app) · [Evidence and open checks](../youtube.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`, `token` (X-Goog-Api-Key).

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open the YouTube Data API in Google Cloud, choose or create a project and select “Enable”. [console.cloud.google.com](https://console.cloud.google.com/apis/library/youtube.googleapis.com)
2. Set up the consent screen for external users and add your own address as a test user. [console.cloud.google.com](https://console.cloud.google.com/auth/overview)
3. Open “Clients”, select “Create client” and choose “Desktop app”. [console.cloud.google.com](https://console.cloud.google.com/auth/clients)
4. Copy the client ID and the client secret into the fields below.

## Permissions to review

- Read data (read). `https://www.googleapis.com/auth/youtube.readonly`
- Make changes (write). `https://www.googleapis.com/auth/youtube.force-ssl`
- Read captions of owned videos (read). `https://www.googleapis.com/auth/youtube.force-ssl`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
