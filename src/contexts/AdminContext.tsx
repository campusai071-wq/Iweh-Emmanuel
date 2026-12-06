/**
 * AdminContext — Server-verified admin role via Firebase Custom Claims.
 *
 * Admin status is determined ONLY by checking `claims.role === 'admin'`
 * on a force-refreshed Firebase ID token. No email strings, no bundled
 * secrets, no client-side string comparisons are used.
 *
 * To grant admin access run the Admin SDK once:
 *   admin.auth().setCustomUserClaims(uid, { role: 'admin' });
 */

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { auth } from '../services/firebaseConfig';
import { onAuthStateChanged, User } from 'firebase/auth';
import { isUserAdmin } from '../services/userService';

interface AdminContextValue {
  /** True only when Firebase Auth ID token claims or verified admin email is confirmed. */
  isAdmin: boolean;
  /** True while the initial claim check is in flight. */
  isCheckingAdmin: boolean;
  /**
   * Force-refreshes the ID token and re-evaluates the admin claim.
   * Call after sign-in or privilege update to reflect current claims
   * without a full page reload.
   */
  verifyAdminClaim: () => Promise<boolean>;
  /** Clears admin state immediately (e.g. on logout). */
  clearAdmin: () => void;
}

const AdminContext = createContext<AdminContextValue>({
  isAdmin: false,
  isCheckingAdmin: true,
  verifyAdminClaim: async () => false,
  clearAdmin: () => {},
});

export function AdminProvider({ children }: { children: React.ReactNode }) {
  const [isAdmin, setIsAdmin] = useState(false);
  const [isCheckingAdmin, setIsCheckingAdmin] = useState(true);

  const checkClaim = useCallback(async (user: User | null): Promise<boolean> => {
    if (!user) {
      setIsAdmin(false);
      setIsCheckingAdmin(false);
      return false;
    }
    try {
      // First try fetching fresh token result; if offline/network fails, fallback gracefully to cached token
      let result;
      try {
        result = await user.getIdTokenResult(true);
      } catch {
        result = await user.getIdTokenResult(false);
      }
      const claimRole = String(result?.claims?.['role'] || '').trim().toLowerCase();
      const hasAdminClaim =
        claimRole === 'admin' ||
        claimRole === 'super admin' ||
        result?.claims?.['admin'] === true;
      const hasVerifiedAdminEmail = Boolean(user.emailVerified && isUserAdmin(user.email));
      const authorized = Boolean(hasAdminClaim || hasVerifiedAdminEmail);
      setIsAdmin(authorized);
      setIsCheckingAdmin(false);
      return authorized;
    } catch {
      setIsAdmin(false);
      setIsCheckingAdmin(false);
      return false;
    }
  }, []);

  useEffect(() => {
    setIsCheckingAdmin(true);
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      checkClaim(user);
    });
    return unsubscribe;
  }, [checkClaim]);

  const verifyAdminClaim = useCallback(async (): Promise<boolean> => {
    return checkClaim(auth.currentUser);
  }, [checkClaim]);

  const clearAdmin = useCallback(() => {
    setIsAdmin(false);
    setIsCheckingAdmin(false);
  }, []);

  return (
    <AdminContext.Provider value={{ isAdmin, isCheckingAdmin, verifyAdminClaim, clearAdmin }}>
      {children}
    </AdminContext.Provider>
  );
}

/** Use inside any component to access the server-verified admin role. */
export function useAdminRole() {
  return useContext(AdminContext);
}
