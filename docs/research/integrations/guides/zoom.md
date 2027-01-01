# Zoom setup

Register a general app with PKCE or choose a Server-to-Server app and enter account ID, client ID and secret. Verify the signed-in user with the `user:read:user` profile permission. Server-to-Server apps require the account user list permission for the initial check. Limit meeting and recording access to required reads. Use a separate webhook verification secret.

[Vendor instructions](https://developers.zoom.us/docs/integrations/oauth/) · [Evidence and open checks](../zoom.md)

Review the connection methods in order. `oauth-pkce`, `byo-oauth`, `client-credentials`.

Register the supported loopback callbacks exactly. Confirm vendor support before entering credentials.

- `http://127.0.0.1:47613/oauth/callback`
- `http://127.0.0.1:47614/oauth/callback`
- `http://127.0.0.1:47615/oauth/callback`

## Permissions to review

- Read data (read). `meeting:read:list_meetings`, `cloud_recording:read:list_user_recordings`
- Read meeting details (meeting_details). `meeting:read:meeting`
- Read meeting transcripts (transcripts). `cloud_recording:read:meeting_transcript`
- Make changes (write). `meeting:write:meeting`, `meeting:update:meeting`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
