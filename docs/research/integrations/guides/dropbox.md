# Dropbox setup

Register an app for selected folders, enable PKCE and request offline access. App development may limit users. Use the app secret only for BYO webhook verification.

[Vendor instructions](https://developers.dropbox.com/oauth-guide) · [Evidence and open checks](../dropbox.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read data (read). `account_info.read`, `files.metadata.read`, `files.content.read`
- Make changes (write). `files.content.write`, `sharing.write`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
