# M5 OAuth and account recovery

R2170–R2173 preserve the public factories `createMcpAuthorization` from
`src/core/mcp` and `createIntegrationAccounts` from `src/core/integrations`.
The existing desktop assembly starts account health and shares the authorization
manager with dispatch. No contract or database migration is needed.

- A matching confidential form reuses the registration. A mismatch retires
  the new form and leaves the original credentials and grants intact.
- Removal denies requests immediately. A registration lease lets a late refresh
  revoke its successor before final cleanup. Replacing a grant does not trigger
  this path.
- Committed account and peer replacement completes before reindex or registration
  cleanup can report failure or cancellation.
- The account scheduler resumes overdue refreshes on unlock. The desktop test
  uses the Notion loopback authority and SDK peer, observes a new expiry at the
  five-minute boundary and browses through Knowledge after the old expiry.

On the original revision, `m5-r1-oa-red2` reached eight failing assertions
across all four findings. The replacement control passed. The initial
`m5-r1-oa-red1` included one preview fixture error, corrected before that rerun.
`m5-r1-oa-resume-red1` also reproduced the missing overdue refresh.
`m5-r1-oa-green1` exposed an in-progress short refresh that a concurrent
scheduler pass did not join. `m5-r1-oa-green2` passed the account, OAuth,
desktop authorization and Notion suites, Core type checking and scoped lint
with complexity at most 12. The final rerun `m5-r1-oa-final` passed all
139 tests in 24 files with the optional account benchmark enabled and a
maximum of eight concurrent workers. Scoped formatting checks passed.

The restart case rebuilds the account manager against the existing database
and gates it with a simulated locked vault. No live provider, production
credentials or external account were used. Full integration and cross-platform
verification remain separate gates.
