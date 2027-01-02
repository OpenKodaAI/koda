# Dropbox setup

Register an app for selected folders, enable PKCE and request offline access. App development may limit users. Use the app secret only for BYO webhook verification.

[Vendor instructions](https://developers.dropbox.com/oauth-guide) · [Evidence and open checks](../dropbox.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open the Dropbox App Console and create an app with “Scoped access” and “Full Dropbox”. [www.dropbox.com](https://www.dropbox.com/developers/apps)
2. On the “Permissions” tab, select these and submit.

   `account_info.read files.metadata.read files.content.read files.content.write sharing.write`

3. On the “Settings” tab, add these redirect URIs and allow public clients.

   - `http://127.0.0.1:47613/oauth/callback`
   - `http://127.0.0.1:47614/oauth/callback`
   - `http://127.0.0.1:47615/oauth/callback`

4. Copy the app key into the field below.

## Permissions to review

- Read data (read). `account_info.read`, `files.metadata.read`, `files.content.read`
- Make changes (write). `files.content.write`, `sharing.write`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
