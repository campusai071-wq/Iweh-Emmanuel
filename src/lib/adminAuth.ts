// src/lib/adminAuth.ts
//
// ⚠️ SECURITY NOTICE: Shared static admin tokens must NEVER be bundled in client code.
// Admin API authentication uses verified Firebase Auth ID tokens sent via
// `getAuthHeaders()` (`src/lib/authHeaders.ts`) and checked server-side with
// Firebase Admin SDK (`verifyFirebaseIdToken`).
export const ADMIN_TOKEN = '';
