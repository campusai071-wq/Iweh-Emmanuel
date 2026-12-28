# CampusAI.ng Security Hardening Patch

**Source:** the uploaded `remix_-remix_-campusai.ng---2026-admission-intelligence (8).zip` archive.  
**Scope:** local source-code and rules changes only.  
**Production:** no Firebase rules, Firestore documents, Storage objects, hosting settings, or deployments were changed.

## Work completed in the local project

### 1. Firestore access control

- Kept the global default-deny rule.
- Made user profile reads owner-only and collection listing admin-only.
- Restricted ordinary profile updates to profile fields and non-privileged usage statistics.
- Removed client permission to modify premium status, Scholar Credits, referral rewards, and daily AI/chat quota counters.
- Moved referral rewards to an authenticated, idempotent server transaction.
- Made CGPA history, CBT history, predictions, admission outcomes, exam sessions, user activity, notifications, and uploaded-file metadata private to their owner/admin where applicable.
- Restricted adverts, partner approvals, platform settings, payments, subscriptions, and admin collections to server/admin control, while retaining deliberately public content reads and limited counter/intake operations.
- Denied direct client access to the ALOC question vault and historical research vault collections.

### 2. Storage access control

- Kept shared `/pdfs/` objects publicly readable but not client-writable.
- Scoped `/uploads/{uid}/...` to the authenticated owner.
- Added a 20 MB limit and allowed only PDF, PNG, JPEG, and plain-text uploads, matching the file-upload UI.
- Added owner-only deletion and a default-deny rule for other paths.

### 3. Server-authoritative quotas and referrals

- Added authenticated Firestore-transaction endpoints for AI analysis quota consumption, daily chat quota consumption, AI quota completion, and AI quota refunds.
- AI analysis quota is reserved before generation. Failed generation attempts request an idempotent refund; successful generation finalizes the reservation.
- Premium flags, Scholar Credits, daily counters, and referral rewards are read/updated through the server/Admin SDK rather than trusted browser writes.
- Changed the client quota service to call those endpoints and fail closed if the quota service is unavailable.
- Changed new profile creation to send only an explicit safe field allowlist to Firestore.

### 4. PDF proxy SSRF hardening

- Added URL validation and DNS resolution checks before outbound requests.
- Rejects private, loopback, link-local, reserved, and non-public address ranges.
- Pins the validated DNS address into the outbound HTTP(S) socket lookup to reduce DNS-rebinding risk.
- Revalidates every redirect, limits redirects to three, caps PDF bodies at 50 MB, limits confirmation HTML to 1 MB, and applies request timeouts.
- Validates the final response as a PDF before serving it.

### 5. Paid API and email abuse controls

- Tightened per-IP in-process rate limits for AI, Gemini, search, and the public PDF proxy.
- Configured Express to resolve client IP through one trusted proxy hop instead of trusting arbitrary caller-supplied forwarding headers.
- Added payload size/type limits for audio transcription, TTS, voice conversations, AI prompts, and search queries.
- Protected calculation-result email behind Firebase authentication, verified-email ownership, a three-per-hour account limit, numeric validation, and HTML escaping.

### 6. Compatibility changes

- Updated the discussion notification writer to include the authenticated sender UID required by the new notification rules.
- Preserved the current partner application flow by allowing pending, unverified applications while reserving approval and publication for admins.
- Preserved public reads for public news, study resources, approved partners, active ads, and public pricing where the app requires them.

### 7. Regression guard

Added `scripts/check-security-rules.mjs` and the `npm run security:check` command. It checks key security invariants, including default deny, no broad public writes, verified admin access, owner-scoped records, server-side quota/referral routes, and the hardened PDF fetch path.

## Validation performed

- `npm run security:check`: **passed**.
- `package.json` and `firebase.json` JSON parsing: **passed**.
- TypeScript/TSX parser checks on changed files (`api/server.ts`, `src/services/userService.ts`, its tests, `src/components/CutoffCalculator.tsx`, and `src/components/DiscussionHub.tsx`): **passed with no parse errors**.
- A TypeScript compiler pass produced no syntax diagnostics, but could not complete a meaningful type check because dependencies and Node type packages were not installed.
- Credential-pattern scan found fake key-shaped strings in an existing test fixture and the normal public Firebase web configuration API key. No service-account private key or obvious live server-side AI/payment private key was found in the uploaded archive. The Firebase web API key is public client configuration, not a service-account secret.

## Not verified / production gates

1. **The live Firebase rules were not changed.** The last live rules pasted in this conversation allowed public read/write across Firestore. The patched local rules do not protect production until they are tested and published.
2. **Firestore Rules Emulator tests were not run.** The archive has no configured Rules Emulator test harness. `npm ci` did not complete in this environment, so dependencies were unavailable. Do not treat the static invariant check as a substitute for emulator tests.
3. **The full app build, Vitest suite, and browser end-to-end suite were not run** for the same dependency-install limitation.
4. The IP-based rate limiter remains process-local. It is tighter than before, and signed-in quota decisions now use Firestore transactions, but a shared durable rate-limit service is still the right production control for all public paid-provider endpoints.
5. CBT sessions are now private to the authenticated owner, so other users cannot read them. The current client still receives the question objects in its own session; fully preventing a candidate from inspecting their own answer data would require moving answer-key grading to the server.
6. No live deployment or production database modification was performed.

## Release instruction

Do not blindly publish the rules. First run Firestore Rules Emulator tests for anonymous, guest, owner, different-user, and verified-admin access, then run the full build and regression suite. Only after those pass should the rules and server changes be deployed together. Until that happens, the production project remains in its previously confirmed live state.


## Post-audit corrections (28 December 2026)

A follow-up audit identified gaps in the first hardening pass. The review branch was updated without changing `main` or deploying anything.

- Disabled direct client creation in `global_calculations`; the calculation API writes records through the Admin SDK.
- Restricted `calculation_stats` client writes to admins; trusted server code remains responsible for counter updates.
- Removed lifetime calculation, CBT, and CGPA usage counters from the owner-editable profile update allowlist.
- Added an authenticated, transaction-based server endpoint for incrementing usage counters. The client no longer writes these counters directly to Firestore.
- Tightened prediction feedback so only the prediction owner (or an admin) can update it, with type/range checks.
- Added a strict field allowlist, required fields, status restrictions, and size/type limits for public partner applications.
- Fixed the Vitest mock initialization order in `userService.test.ts`.
- Updated the security invariant script to check that usage counters are server-managed.
- Corrected the calculation-email security test to use a signed-in test user whose email matches the request.

## Baseline-versus-patch attribution

The following comparison was made against the current `main` branch:

- **Pre-existing on main:** `calculation_stats` allowed public writes; `partners` allowed public create/update/delete; user profile updates broadly accepted owner-supplied fields. The security patch narrowed these permissions, and the follow-up corrections close the remaining identified gaps.
- **Introduced by the security patch:** the top-level prediction feedback update branch did not bind the update to the prediction owner. The follow-up rules now bind feedback to the owner and validate its values.
- **Present on the review branch only:** `global_calculations` had a public create rule. Direct client creation is now denied; the server-side calculator endpoint continues to write using Admin SDK.
- **Pre-existing dependency issue:** `package.json` on both `main` and `security-hardening-review` lists dependencies that are absent from the root dependency lists in `package-lock.json`. This mismatch is not caused by the security patch. It still needs a reproducible lockfile regeneration and clean install before release.

## Validation status after follow-up corrections

- The changed source and rules were inspected on the review branch, and the security invariants were checked against the fetched files.
- The full Vitest suite, TypeScript build, production build, and Firestore Rules Emulator tests have **not** been rerun after these follow-up commits. Do not treat the static checks as substitutes for those tests.
- No GitHub Actions workflow is configured in the repository at this time.
- The npm lockfile mismatch remains unresolved; do not run `npm ci` or deploy until it is corrected and a clean install succeeds.
- `main`, live Firebase rules/data, Cloudflare R2 production configuration, and deployments were not modified by this follow-up work.
