# Registering Koda's app at a vendor

For whoever publishes a build of Koda or runs their own. Nothing here is needed to use Koda: without it
a person signs in through an app of their own, or with a token. With it, “Browser sign-in” opens at that
vendor at once. The rules are in
[L16 §5.3.1](../../spec/logic/L16-integrations-accounts.md) and the state of every vendor in the
[review](sign-in-review.md). The pages of the vendors were read on 2027-01-02.

## Where the ids go

| Who                      | File                                     | When it counts                               |
| ------------------------ | ---------------------------------------- | -------------------------------------------- |
| The publisher of a build | `resources/catalogue/oauth-clients.json` | in every installation of that build          |
| A person who runs Koda   | `oauth-clients.json` in the data folder  | after the next start, and it wins per vendor |

```json
{
  "version": 1,
  "clients": {
    "google": { "clientId": "<id>.apps.googleusercontent.com", "clientSecret": "<value>" },
    "dropbox": { "clientId": "<app key>" }
  }
}
```

Name only the vendors that have an app. The names are `google`, `microsoft`, `dropbox`, `zoom`, `github`,
`gitlab`, `vercel` and `pagerduty`. Any other name makes the file invalid: a build with such a file does
not start, and a file in the data folder is left aside with the log line `integrations.clients_ignored`.
The ids are public. Never put a secret of another vendor there, and never commit one.

## Redirect addresses

Koda listens on one of three ports of this computer. The path and the spelling count.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

Microsoft takes the same address with `localhost` in place of `127.0.0.1`.

## Each vendor

### Google (`google`): Gmail, Calendar, Drive and YouTube

1. Open [Google Cloud](https://console.cloud.google.com/auth/overview), create a project and enable the
   Gmail API, the Google Calendar API, the Google Drive API and the YouTube Data API v3.
2. Set up the consent screen for external users and add the scopes that the build offers:
   `gmail.readonly`, `gmail.compose`, `gmail.send`, `gmail.modify`, `calendar.readonly`,
   `calendar.events`, `drive.readonly`, `drive.file`, `youtube.readonly` and `youtube.force-ssl`, each
   with the prefix `https://www.googleapis.com/auth/`.
3. Under [Clients](https://console.cloud.google.com/auth/clients) create one of the type “Desktop app”. It
   takes no redirect address.
4. Copy the client ID and the client secret. Google asks a
   [desktop app](https://developers.google.com/identity/protocols/oauth2/native-app) for both in the token
   exchange.
5. Publish the app and ask for verification. Until then only the test users of the project can sign in.
   The restricted scopes of Gmail and of Drive need Google's security assessment too.

### Microsoft (`microsoft`): Outlook, Teams, OneDrive and SharePoint

1. In [Microsoft Entra](https://entra.microsoft.com/) open “App registrations” and create one for “Any
   Entra ID Tenant + Personal Microsoft accounts”.
2. Add the platform for mobile and desktop applications (“Public client/native”) with the redirect
   `http://localhost/oauth/callback`. Entra ignores the port of `localhost`, so one is enough.
3. Koda asks for the delegated permissions at the sign-in, so the registration needs no list of them. All
   that the build can ask for: `User.Read`, `offline_access`, `Files.Read.All`, `Files.ReadWrite.All`,
   `Sites.Read.All`, `Mail.Read`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.Read`, `Calendars.ReadWrite`,
   `Chat.Read` and `ChatMessage.Send`.
4. Copy the application (client) ID. There is no secret.
5. Verify the publisher. An administrator of a work tenant may still have to agree.

### Dropbox (`dropbox`)

1. In the [App Console](https://www.dropbox.com/developers/apps) create an app with “Scoped access” and
   “Full Dropbox”.
2. Under “Permissions” select `account_info.read`, `files.metadata.read`, `files.content.read`,
   `files.content.write` and `sharing.write`, and submit.
3. Under “Settings” add the three redirect addresses and allow public clients.
4. Copy the app key. The app secret stays with Dropbox.
5. Apply for production. An app in development has a limit of users.

Dropbox also runs an MCP server and registers only the clients that it trusts. A project can ask its
support to be added. Koda could then use that server with no app.

### Zoom (`zoom`)

1. In the [App Marketplace](https://marketplace.zoom.us/develop/create) build a “General app” that users
   manage.
2. Turn on “Use Public Client OAuth” and give the public client the redirect
   `http://127.0.0.1:47613/oauth/callback`. Zoom ignores the port.
3. Add the scopes `user:read:user`, `meeting:read:list_meetings`, `cloud_recording:read:list_user_recordings`,
   `cloud_recording:read:meeting_transcript`, `meeting:read:meeting`, `meeting:write:meeting` and
   `meeting:update:meeting`.
4. Copy the public client ID, not the normal one.
5. Send the app to Zoom's review. Until then only people of the account that made it can use it.

### GitHub (`github`)

1. Create an [OAuth app](https://github.com/settings/applications/new) in the organisation of the project.
   Koda uses no callback, and the form asks for one: the address of the project will do.
2. Select “Enable Device Flow”.
3. Copy the client ID. Koda asks for `repo`, `read:org`, `workflow` and `user:email` at the sign-in.

### GitLab (`gitlab`), for GitLab.com

1. Create an application under [Applications](https://gitlab.com/-/user_settings/applications), or in the
   group of the project, with “Confidential” off and the scopes `api` and `read_user`.
2. Koda uses no redirect, and the form asks for one: the address of the project will do.
3. Copy the application ID.

### Vercel (`vercel`) and PagerDuty (`pagerduty`)

Both take the address of a published client metadata document as the client id. Publish the document of
[L16 §5.3](../../spec/logic/L16-integrations-accounts.md) at an address that the project owns and put that
address into `clientId`. At PagerDuty an administrator of the account has to admit it. Vercel can also
review a client and give it an id.

## Vendors that no build can supply

Slack gives an app to one workspace or to its marketplace. Asana, HubSpot, PagerDuty's own apps and
Bitbucket ask for a secret that a desktop app cannot keep. There a person creates an app of their own, and
the dialog leads through it.

## After the change

Run `pnpm check`, start Koda and open the dialog of the vendor. “Browser sign-in” has to be the first
choice, without steps and without a field. Sign in with an account that is not the one that made the app,
refresh once (wait for the access token to expire) and disconnect. Record the result as
[the manual checklist](../../testing/manual-checklist.md#integration-checks-with-authorized-accounts) says.
