# Microsoft setup

Register a desktop application in Entra. Choose delegated permissions, mobile and desktop redirects and a public client. If tenant consent is blocked, request administrator consent through [My Apps](https://myapps.microsoft.com/). Remove the grant there when finished.

[Vendor instructions](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) · [Evidence and open checks](../microsoft.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read data (read). `Files.Read.All`, `Sites.Read.All`, `offline_access`
- Make changes (write). `Files.ReadWrite.All`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
