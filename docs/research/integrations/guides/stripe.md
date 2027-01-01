# Stripe setup

Use OAuth or a minimal agent key. Review ordinary restricted keys before 2027-01-11. Enable Events read separately for polling and restrict coupon writes.

[Vendor instructions](https://docs.stripe.com/mcp) · [Evidence and open checks](../stripe.md)

Review the connection methods in order. `oauth-mcp`, `token` (Authorization).

## Permissions to review

- Read billing data (read). `list_customers`, `list_invoices`, `list_prices`, `list_coupons`
- Create promo codes (write). `create_coupon`, `expire_coupon`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
