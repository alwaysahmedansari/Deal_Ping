# Guarded preview release

- Shared validated Supabase public configuration; preview refuses production project/key, production refuses another project.
- Guarded Vercel build verifies wallet schema using read-only table checks and requires explicit production approval. Static build contains only public frontend files.
- Provider deadlines leave time for credit settlement; no automatic provider retries. Malformed provider responses are failures rather than successful empty searches.
- Added offline Chromium UI smoke test and new Node regression tests.
- Credit account reads lock the existing wallet row for a consistent balance/ledger view. SQL remains unexecuted pending staging.
- Checkout remains disabled.

# Dealping maintenance update
Base: uploaded GitHub archive at `b06cffb27a1438b2d4420108b3ec341b72bf5469`.

## Changed
- `browser-cloud.js`: real database timestamps in baselines; chronological message loading; stable message identities; restore recognized metadata and search context; owner-specific deterministic assistant conversation ID (reuse existing owner-visible assistant row, including the legacy ID); do not inject assistant rows into Discover UI; confirm affected rows for mutations; detect stale updates/deletes where the schema supplies `updated_at`; preserve message timestamps; ignore transient loading placeholders.
- `browser-auth.js`: serialize auth initialization using a promise queue, avoid competing initial-session paths, snapshot saves, save only changed profile/settings values, use actual database version timestamps, flush queued saves before logout, preserve legacy/unsynced local cache in a separate recovery copy instead of silently resurrecting deleted cloud data. Existing Google OAuth provider and callback retained.
- `app.js`: stable Assistant message IDs, no automatic deletion of older Assistant history, retry error handling, consistent password validation, unknown publication age never treated as fresh, Settings actions for manual sync and local recovery export. Clear-device-cache also clears recovery copies. CSS and main layout unchanged.
- `tests/`: new cloud, authentication queue, age and auth-render regression tests; optional Playwright smoke script for a machine with Chromium navigation available.
- All API handlers, server-side quota code, provider integrations, dependency configuration, Vercel configuration, and database schema are unchanged.

## Important behavior choices
Cloud is authoritative at login. Existing/unsynced device-only caches are retained locally for manual JSON export in Settings; they are not silently merged back into the cloud because doing so can recreate data another device deleted. This is a recovery export, not an automatic import tool. Device-storage quota limits may prevent making an additional copy; original cache is then kept rather than replaced. Users should export important local data before deployment. Message records have no `updated_at` field in the current live schema, so same-message concurrent edits do not have timestamp conflict detection. Concurrent first creation of the same owner's deterministic Assistant row may require reload after a conflict. No schema migration is required for this patch. No billing or plan change.

## Web intelligence / credit-wallet staging release
- Product copy and opportunity labels; on-demand scope and honest availability.
- Replaced plan/quota APIs with service-only wallet, request idempotency, debit/refund ledger, and balance/history UI.
- Added required request IDs to search and Gemini, server-derived costs and provider-failure refund/unknown-state handling.
- One-time provisional credit packs, checkout disabled, no payment provider or webhook.
- Added staging migration and SQL assertion script, API/deployment instructions and policy draft.
- Preserved previous authentication/cloud fixes and original provider model/search logic except credit checks, result cap and error settlement. No schema changes applied live.
