# Microsoft setup

Register a desktop application in Entra. Choose delegated permissions, mobile and desktop redirects and a public client. If tenant consent is blocked, request administrator consent through [My Apps](https://myapps.microsoft.com/). Remove the grant there when finished.

[Vendor instructions](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) · [Evidence and open checks](../microsoft.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

## Your own app

The dialog leads through these steps and fills in the values.

1. Open Microsoft Entra, go to “App registrations” and select “New registration”. [entra.microsoft.com](https://entra.microsoft.com/)
2. For the account types, choose “Any Entra ID Tenant + Personal Microsoft accounts”.
3. For the redirect URI, choose “Public client/native” and enter this address.

   - `http://localhost:47613/oauth/callback`

4. Register the app and copy the application (client) ID into the field below.

## Permissions to review

- Read data (read). `Files.Read.All`, `Sites.Read.All`, `offline_access`
- Make changes (write). `Files.ReadWrite.All`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
