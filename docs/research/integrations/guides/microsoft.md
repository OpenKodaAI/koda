# Microsoft setup

Register a desktop application in Entra. Choose delegated permissions, mobile and desktop redirects and a public client. If tenant consent is blocked, request administrator consent through [My Apps](https://myapps.microsoft.com/). Remove the grant there when finished.

[Vendor instructions](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) · [Evidence and open checks](../microsoft.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`.

## Your own app

The dialog has a shorter form of these steps, with the page to open and the values to copy.

1. Open Microsoft Entra, go to “App registrations” and select “New registration”. [entra.microsoft.com](https://entra.microsoft.com/)
2. For the account types, choose “Any Entra ID Tenant + Personal Microsoft accounts”.
3. For the redirect URI, choose “Public client/native” and enter this address. Microsoft refuses `127.0.0.1` in the form and ignores the port of `localhost`, so one address is enough.

   - `http://localhost/oauth/callback`

4. Register the app and copy the application (client) ID into the field below.

## Permissions to review

Koda asks for these at the sign-in, and only for the scopes that are on. The registration needs no list. Every sign-in asks for `User.Read` and `offline_access`.

- Read files (read). `Files.Read.All`
- List SharePoint sites (sites.read). `Sites.Read.All`
- Change files (write). `Files.ReadWrite.All`
- Read email (mail.read). `Mail.Read`
- Draft and file email (mail.write). `Mail.ReadWrite`
- Send email (mail.send). `Mail.ReadWrite`, `Mail.Send`
- Read calendar (calendar.read). `Calendars.Read`
- Change calendar (calendar.write). `Calendars.ReadWrite`
- Read Teams chats (teams.read). `Chat.Read`, work or school account
- Send Teams messages (teams.send). `ChatMessage.Send`, work or school account

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
