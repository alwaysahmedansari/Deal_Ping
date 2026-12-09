# Release handoff — preview first

Source base: Dealping-Web-Intelligence.zip, supplied from the previous turn. This release adds a guarded build, separate public configuration, provider deadline protection and offline browser tests. No database changes or GitHub pushes have been made. Checkout is still disabled.

## Safe to push to a preview branch, not yet to activate on production

1. Preserve the current working `main` commit. Compare the ZIP contents against the repository; do not discard unrelated changes. Push to a branch such as `credits-staging` first, without merging. The existing production deployment stays active.
2. Prepare an isolated Supabase test project or approved database branch. Branching can incur costs; the project operator must approve any cost. Use the existing original migration/schema, not production user data. Do not run the synthetic SQL test on production. Apply `supabase/migrations/20261209130000_credit_wallet.sql` in staging only.
3. Configure Vercel Preview environment variables for the isolated project: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (server only). Add authorized preview OAuth URLs and stage-only provider credentials if live provider testing is approved. Do not copy production credentials to preview. `VERCEL_ENV=preview` is provided by Vercel; if unavailable, explicitly set `DEALPING_ENV=staging` on the isolated environment. Never set this on production.
4. Run `npm test`; `find . -name '*.js' -not -path './dist/*' -print0 | xargs -0 -n1 node --check`; optional `python tests/browser-dom.py` (Playwright + Chromium). Run `supabase/tests/credit_wallet_staging.sql` in the isolated database. Additionally verify concurrent reservations with two independent database sessions and balance = ledger sum. Test two actual stage users, login/logout, search success/failure, duplicate request, AI, note sync and credit history. Record stage results.
5. The build command `npm run build` checks the wallet tables through the server credential before copying only the five frontend assets to `dist`. Preview refuses production public configuration. Production refuses a different Supabase project and requires explicit `DEALPING_RELEASE_APPROVED=credit-wallet-v1`. This flag is a deployment guard, not evidence that staging passed. Do not set it before reviewing evidence. Keep the existing production build running until a coordinated cutover.
6. Once staging succeeds, obtain operator approval, backup production, stop new/in-flight old traffic during maintenance, recheck paid subscriptions, apply the exact reviewed migration to production, configure production secret (existing secret may be retained), then enable the release approval variable for Production only and deploy the matched source. Verify login, account wallet, actual balance and debit/refund, then reopen traffic. Do not deploy while old requests are in flight. If verification fails, stop traffic and reconcile credits before rollback; do not drop wallet tables or blindly restore old quota privileges. See README for detailed rollback cautions.
7. Do not enable checkout, purchase credits or add payment credentials/webhooks until an eligible operator selects a provider that approves the actual service and completes a separate verified payment integration. Prices are provisional; do not advertise availability of payments.

## Expected evidence
- Git commit SHA and preview deployment URL; Vercel build output.
- Staging SQL assertion output plus concurrent test result, RLS/role privileges, two-user isolation.
- Actual staging OAuth and provider results, sanitized; no tokens or secrets in reports.
- Only after authorized cutover: production deployment SHA and smoke test report.

A production build guard prevents many accidental deployments, but it does not replace a tested database migration or actual Vercel deployment verification. Network restrictions prevented live staging verification here.
