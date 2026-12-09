# Dealping — Web Intelligence / Credits staging release

**Ready for controlled preview push; not yet approved for production deployment.** See `RELEASE-CHECKLIST.md` for the guarded build and staged release process. This package is based on the independently corrected Dealping-Updated.zip, not on the older main archive. It changes the account/API contract and requires a database migration. Checkout is deliberately disabled. No real payment, recurring billing, verified payment webhook, or provider integration is supplied. No production changes were made.

## Local checks
Node.js 20+; run `npm test`. Syntax: `find . -name '*.js' -print0 | xargs -0 -n1 node --check`. The optional `python tests/browser-dom.py` runs the actual UI in offline Chromium using fake auth/database. The network-navigation smoke test `python tests/browser-smoke.py` remains optional and could not run in this environment. The SQL assertions in `supabase/tests/credit_wallet_staging.sql` require an isolated staging database with the original schema and the new migration. Never run the synthetic-user script on production.

## Proposed economics, not final prices
- Remaining legacy free search allowance becomes credits, capped at 15. New users receive 15 once. No reset every month.
- On-demand opportunity search costs 1 credit (up to five results). Each newly requested results page costs one. Existing-result filters and template drafts are free.
- Standard AI request costs 1, detailed analysis (pro model) costs 5. Both paid from the same server wallet, including free opening credits. Deep Search is not implemented or advertised for sale.
- Proposed packs: 50/$5, 150/$12, 500/$35, 1000/$60 USD; indicative only pending measurement of provider costs and final business approval. No purchase possible.
- Successful empty searches consume a credit because a provider processed the request. Confirmed failures are refunded before returning the failure response where possible. A timeout or interrupted transaction may be pending review. No automatic re-charge or automatic retry for an ambiguous request.

## Deployment order (agent: deployment only)
1. Preserve the working branch and take a database backup. Compare the current repository against this source ZIP, retaining unrelated newer changes. Do not overwrite a more recent fix blindly.
2. Copy to a staging branch and configure an isolated Supabase staging project with the prior schema. Set staging-only `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SECRET_KEY` in Preview. `/api/config` serves only validated public configuration; preview refuses production public values. Production requires the designated project and an explicit approval flag. See RELEASE-CHECKLIST.md.
3. Apply `supabase/migrations/20261209130000_credit_wallet.sql` in staging after the original migration. This is a transactional schema addition with a cutover step revoking the old quota reservation RPC. The migration aborts if an active or scheduled paid subscription is detected; resolve such accounts explicitly before proceeding. Do not remove this guard.
4. Run SQL staging assertions, concurrent reservation tests (two sessions hitting the same wallet), automated tests, and mobile browser OAuth, wallet, cross-device and provider success/failure checks. Confirm ledger balance = sum of deltas, owner separation, no public RPC access, and no double refund/debit.
5. Review actual Gemini/TinyFish per-request costs, and privacy/terms with the operator. Do not enable real payment until the selected payment provider explicitly supports the actual service, its operator meets eligibility requirements, and verified webhook/idempotent fulfillment and refund/reconciliation flows have been implemented and tested. No checkout endpoint is present here.
6. **Only after staging passes**, coordinate an approved maintenance window. Stop old traffic/in-flight requests before migration; confirm no paid/scheduled subscriptions and backup. Apply migration and deploy matched source together. Old search endpoint stops working when the legacy reservation RPC is revoked. New account loading fails closed until migration exists. Verify production sign-in and wallet before reopening traffic. Do not run the migration and deploy as unrelated actions.
7. For rollback, stop traffic and preserve new credit tables/ledger. Do not simply drop them or restore old quotas: reconcile credits and legacy quota with the operator before restoring the old app and RPC grant. Old subscription and usage tables have not been deleted. Keep checkout disabled.

## API contract
- `GET /api/account` authenticated: `{remaining,leadLimit,costs,packs,checkoutEnabled:false,currency:'USD',history}`. Returns last 20 ledger entries. Creates a wallet on first access.
- `POST /api/leads` authenticated: existing search parameters plus required UUID `requestId`. Server prices the operation, limits results, reserves credit before provider calls, settles on success and returns `{leads,meta,remaining}`.
- `POST /api/gemini` authenticated: existing prompt/attachments/history plus required UUID `requestId` and modelTier `flash` or `pro`. Server derives cost, not client. Returns `{text,remaining}` after settlement.
- Insufficient credits 429; duplicate request or changed payload with same ID 409; unknown settlement 503/pending_review. Client should not automatically retry a charged request with a new ID. A deliberately new request requires a new ID.
- `credit_account`, `credit_reserve`, `credit_settle` are service-role RPCs, not browser APIs. Wallet row lock serializes reservation/settlement. Unique request and ledger constraints protect retries; pending reservations after process termination require reconciliation. Ledger is append-only for application role. No webhook or payment-grant API.

## Pending request reconciliation
Authorized operator only: inspect reserved rows and provider/server logs, determine outcome, then call `credit_settle` with verified user and request IDs. Never settle based on untrusted browser claims. A real purchase integration must introduce a distinct verified payment event/transaction ledger with global payment-event deduplication, server-side pack pricing, signature and amount/currency verification, disputes/refunds, and reconciliation. Not implemented in this release.
