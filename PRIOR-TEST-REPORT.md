# Independent review and test report

**Scope:** Uploaded ZIP, base commit `b06cffb27a1438b2d4420108b3ec341b72bf5469`. Read-only live Supabase schema inspection confirmed conversations.id is a global UUID PK, assistant kind is permitted, messages have a created_at field but no updated_at, and profiles/settings/notes/saved_leads/conversations have updated_at. No live data or repository changes were made.

## Executed checks
- Original `npm test`: 7/7 passed.
- Four initial cloud regression tests against original code: 3 failed (ordering, shared Assistant ID, silent conflicting update), 1 passed (message sync when title unchanged).
- Publication-age regression against original code: failed (null interpreted as Fresh).
- Final `npm test`: see TEST-RESULTS.txt for actual results. Original backend mocks retained; new tests exercise cloud implementation using an in-memory database, auth queue using a VM, and UI string rendering using a VM. These are not real Supabase or Google OAuth tests.
- JavaScript syntax: see TEST-RESULTS.txt.
- Attempted Chromium/Playwright smoke test with localhost and a fully intercepted test origin. Both navigation attempts were blocked by `net::ERR_BLOCKED_BY_ADMINISTRATOR`; no browser end-to-end pass is claimed. Optional script is included for the deployment agent to run in an allowed environment; it uses fake services.

## Deployment gate (still required)
1. Back up the existing GitHub main commit and export any device-only unsynced data. Compare current main against the base before copying; do not overwrite newer unrelated changes.
2. Run `npm test` and `node --check` on all JS files. Review the diff and deploy to preview if available. No database migration, environment variable change or key rotation required.
3. Test Google OAuth and retry, email sign-in/recovery, actual production `/api/account`, logout/relogin, note and saved-lead create/edit/delete, chat ordering, profile/settings, and Assistant history with two distinct authorized test accounts and separate browser profiles. Verify RLS isolation and actual search quota behavior.
4. Verify Gemini/TinyFish with real configured providers and a test search; verify source dates and URLs, not merely HTTP success. Provider code and billing were not altered. AI Assistant still requires an active paid plan according to existing backend; do not bypass this gate for tests.
5. If successful, push verified changes and check Vercel production commit. Roll back if login or data persistence regresses. Do not report production readiness until live testing is complete.

## Known limitations
Offline recovery is export-only; unsynced edits are not automatically replayed after reload. Server-side data isolation relies on existing RLS, not on the in-memory test. Existing historical messages with identical timestamps cannot have their original order reconstructed with certainty; ties use ID order. Messages lack database version timestamps. Live provider response quality, production environment values and live email delivery remain unverified. This is a tested maintenance candidate, not a production-ready certification.
