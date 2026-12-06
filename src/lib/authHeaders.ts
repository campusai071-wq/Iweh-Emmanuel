import { auth } from '../services/firebaseConfig';

/**
 * Retrieves the currently signed-in Firebase user's ID token for authenticated
 * backend API requests. Returns null for unauthenticated guests.
 */
export async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  try {
    const currentUser = auth?.currentUser;
    if (!currentUser || typeof currentUser.getIdToken !== 'function') {
      return null;
    }
    const token = await currentUser.getIdToken(forceRefresh);
    return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null;
  } catch (err) {
    console.warn('[authHeaders] Failed to retrieve Firebase ID token:', err);
    return null;
  }
}

/**
 * Builds request headers carrying the caller's Firebase ID token (`Authorization: Bearer ...`)
 * when authenticated, merged cleanly with any extra caller-supplied headers.
 */
export async function getAuthHeaders(
  extra: Record<string, string> = {},
  forceRefresh = false
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  const token = await getFirebaseIdToken(forceRefresh);
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}
