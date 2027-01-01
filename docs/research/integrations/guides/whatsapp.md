# WhatsApp setup

Use a business system user with whatsapp_business_messaging. Collect phone number ID, token and app secret separately. Add whatsapp_business_management only for management. Verify inbound signatures and use approved templates outside the service window.

[Vendor instructions](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started) · [Evidence and open checks](../whatsapp.md)

Review the connection methods in order. `token` (Authorization).

## Permissions to review

- Read data (read). `list_conversations`, `list_templates`
- Make changes (write). `send_text`, `send_template`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
