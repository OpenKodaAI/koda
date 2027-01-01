# Shopify setup

Confirm store ownership before using same-organization credentials. Exchange only on the validated store subdomain. Alternatively install a custom app and enter the Admin token. Collect its app secret separately for webhook signatures. Older orders need read_all_orders.

[Vendor instructions](https://shopify.dev/docs/apps/build/authentication-authorization/access-tokens/client-credentials-grant) · [Evidence and open checks](../shopify.md)

Review the connection methods in order. `client-credentials`, `token` (X-Shopify-Access-Token).

## Permissions to review

- Read products (read). `read_products`
- Update products (write). `write_products`
- Read inventory (read). `read_inventory`
- Read orders (read). `read_orders`
- Read customers (read). `read_customers`
- Update inventory (write). `write_inventory`
- Fulfil orders and issue refunds (write). `write_orders`

[manual] Confirm identity, granted permissions and actual tools on a controlled account. Check disconnect and rotation separately. No authenticated smoke is recorded here.
