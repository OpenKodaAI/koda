# Residual items after the round 5 closing pass

To be applied together with the fixes of adversarial review 04.

1. L08 §5.10 "Host runs", acceptance 31 and the §6 row "Desktop unreachable from a remote-Core host": reads use what the host holds or fail `host.home_unreachable`; the writes listed in L24b §5.19 return `{ status: 'deferred' }`.
2. L30 §5.13: HTML artifacts and MCP App frames render on the PWA in an opaque-origin `<iframe srcdoc>` with the frame CSP as a meta element (L24 §5.12).
3. L03: the "Allow on hosts" switch for `login` vault entries (key `computer.vault_on_host_risk`) and the Wayland portal restore token stored as a `token` record owned by `computer` must exist in L03's text (L23 §11).
4. `system.exportDiagnostics` (L01) vs `app.exportDiagnostics` (L29): one procedure. Decision: `app.exportDiagnostics`, owned by L29; L01, L26 and L30 follow.
5. Integration names: namespace is `integrations.*` for RPC procedures and error codes, `integration.*` for events (L18 §2.6). Every document follows.
6. L09 §3.4 consumes `session.message_sent`, which nobody produces: use `message.created` (L06 §3.4).
7. Stale §11 entries that are now satisfied and should be deleted: L08 items 2–3; L09 items 5, 6, 8; L06's request to L24b §5.32 and L19 §5.4; L02's entries for L10, L29 and L16; L30's entries for L26, L28, L29; L13's two L16 entries (keep only the spike); L17, L19 and L21 entries for L24b.
8. L14 §9 UI table, row "Remote client (PWA) images, attachments, downloads": replace "page artifacts show blocks, never the frame" with the `srcdoc` frame rule of L24 §5.12 / L30 §5.13, and say which files of a multi-file `page` artifact a device frame receives.
9. L26 §11: drop the item citing an "L07 §5" range (the value is L08 §5.4 `max_result_tokens`, fixed).
