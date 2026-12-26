# Security Summary

**Reviewed Files**: 9
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Hardcoded Question Vault API Key | `scripts/seed_aloc_vault.mjs`, `api/server.ts` | 6, 1496 | A live ALOC API key was hardcoded directly in the seeding script and as a fallback string in the server key helper. | High | Needs Follow-Up | Replaced hardcoded values with `process.env.ALOC_API_KEY`, added fail-closed checks when unset, and updated `.env.example`. **Action needed:** Revoke/rotate the previously committed ALOC key in the provider dashboard. |
| Hardcoded Scraper API Key in Client Component | `src/components/AdminPanel.tsx`, `src/components/App.tsx` | 588 | A live Firecrawl API key (`fc-...`) was hardcoded as default React state in `AdminPanel.tsx`, and the admin panel persisted private Gemini/Firecrawl keys into public Firestore config and `localStorage`. | High | Needs Follow-Up | Removed the hardcoded default key, stopped saving/loading private AI and Firecrawl keys in Firestore/browser storage, and scrubbed legacy `localStorage` entries. **Action needed:** Revoke/rotate the previously committed Firecrawl key and set `FIRECRAWL_API_KEY` on the server only. |
| Bundled Server Gemini Keys via Vite Config | `vite.config.ts` | 13–14 | Vite's `define` configuration inlined `process.env.API_KEY` and `process.env.GEMINI_API_KEY` directly into compiled browser JavaScript bundles. | High | Fixed | Removed both server key definitions from `vite.config.ts` so server Gemini keys are never compiled into client assets. |
| Browser-Side Private AI & Search Key Paths | `src/services/geminiService.ts`, `src/services/firebaseConfig.ts`, `src/services/thirdPartyService.ts`, `api/server.ts` | 138–476, 20–40, 2 | Dynamic `import.meta.env` object reads in `firebaseConfig.ts` caused Vite to serialize all `VITE_*` environment variables (including legacy `VITE_GEMINI_*`, `VITE_FIRECRAWL_*`, and `VITE_ADMIN_TOKEN`) into the bundle, while client code attempted to read browser AI keys. | High | Needs Follow-Up | Replaced dynamic `import.meta.env` object reads with explicit static public key lookups, removed all browser-side private key reads, routed all AI calls through `/api/gemini`, and ignored `VITE_*` keys on server loaders. **Action needed:** Remove legacy `VITE_GEMINI_*`, `VITE_CHAT_GEMINI_*`, `VITE_NEWS_GEMINI_KEY`, `VITE_FIRECRAWL_API_KEY`, and `VITE_ADMIN_TOKEN` from hosting/environment secrets, rotate them, and re-add only non-`VITE_` server variables (`GEMINI_API_KEY`, `FIRECRAWL_API_KEY`, `ADMIN_TOKEN`). |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `api/server.ts`, `.env.example` | Private AI, search, Firecrawl, and ALOC credentials load exclusively from server `process.env` variables and ignore `VITE_*` browser prefixes. |
| Browser Build Isolation | `vite.config.ts`, `src/services/geminiService.ts` | Client bundles contain no Gemini, Firecrawl, or ALOC secrets and proxy AI generation requests to `/api/gemini`. |
| Admin & Payment Routes | `api/server.ts` | Admin endpoints verify Firebase ID tokens and email/admin claims via `requireAdminAuth`, and server payments/vouchers verify signatures and transactions against Firestore. |

## PoC Verification

### Unconfigured ALOC Key Fails Closed Without Hardcoded Fallback

#### Summary
| Field | Value |
|---|---|
| Issue Type | Hardcoded Third-Party API Credential |
| Impact | High |
| Affected File | `api/server.ts:1490` |
| Test Scenario | Call `getAlocApiKey()` and request `GET /api/aloc/similar/q-123` with `process.env.ALOC_API_KEY` deleted. |

#### How It Was Fixed
Removed the hardcoded `aloc_...` fallback literal from `getAlocApiKey()` so it returns an empty string when `process.env.ALOC_API_KEY` is unset, and updated ALOC upstream helpers and routes to stop before sending unauthenticated requests.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request arrives at `GET /api/aloc/similar/q-123` in `api/server.ts:2538` | Handler calls `getAlocApiKey()` |
| 2 | `getAlocApiKey()` (`api/server.ts:1490`) checks `process.env.ALOC_API_KEY` | Returns `""` instead of a hardcoded literal |
| 3 | Route checks `if (!apiKey)` (`api/server.ts:2543`) | Returns HTTP `503` without outbound call |

#### Conclusion
**Fix Verified** - Neither the server routes nor the seeding script can emit or use a hardcoded ALOC credential when `ALOC_API_KEY` is unconfigured.

### Browser Build Excludes Server Gemini & Scraper Credentials

#### Summary
| Field | Value |
|---|---|
| Issue Type | Client Bundle Secret Exposure |
| Impact | High |
| Affected File | `vite.config.ts:12`, `src/services/geminiService.ts:636`, `src/components/AdminPanel.tsx:579` |
| Test Scenario | Build the production frontend with `GEMINI_API_KEY` set in the build environment and call `runAIWithFallback()` with zero `VITE_GEMINI_*` browser env vars. |

#### How It Was Fixed
Removed `process.env.API_KEY` and `process.env.GEMINI_API_KEY` from `vite.config.ts` `define`, removed hardcoded `firecrawlKey` state and Firestore secret sync from `AdminPanel.tsx`/`App.tsx`, and simplified `geminiService.ts` so `runAIWithFallback()` executes directly via `/api/gemini`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Vite compiles client assets via `vite.config.ts:12` | Server `GEMINI_API_KEY` is not substituted into JS output |
| 2 | Client code invokes `runAIWithFallback()` (`src/services/geminiService.ts:681`) | Calls `createGeminiClient('server-proxy')` directly without reading browser env keys |
| 3 | Client posts prompt payload to `/api/gemini` (`api/server.ts:4020`) | Server attaches `process.env` AI provider keys securely |

#### Conclusion
**Fix Verified** - Client bundles no longer embed or expect private Gemini or Firecrawl keys while all AI features continue routing through `/api/gemini`.
