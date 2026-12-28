import { UserProfile, UserRole } from '../types';
import { db, auth } from './firebaseConfig';
import { stringify } from './utils';
import { doc, updateDoc, setDoc, collection, query, orderBy, limit, getDocs, Timestamp, getDoc, getCountFromServer, onSnapshot, where, getAggregateFromServer, sum, addDoc, deleteDoc } from "firebase/firestore";
import { handleFirestoreError, OperationType } from './firestoreUtils';
import { validateUserProfile } from '../lib/validation';
import { getAuthHeaders } from '../lib/authHeaders';

const JOURNEY_KEY = 'campusai_journey_progress';
export const DAILY_LIMIT = 1;
export const DAILY_AI_LIMIT = 1;
export const QUOTA_KEY = 'campusai_user_profile';
export const FREE_GUEST_LIMIT = 1;
export const FREE_USER_LIMIT = 1;

export interface AiAnalysisQuotaStatus {
  allowed: boolean;
  mode: 'guest' | 'admin' | 'daily_free' | 'scholar_credit' | 'exhausted';
  reason?: 'auth_required' | 'quota_exhausted' | 'service_unavailable';
  dailyUsed: number;
  dailyLimit: number;
  dailyRemaining: number;
  scholarCredits: number;
}

export const ADMIN_EMAILS = ['eiweh123@gmail.com'];

const persistLocalProfile = (profile: UserProfile): void => {
  const safeProfile = { ...profile } as UserProfile;
  if (typeof safeProfile.photoURL === 'string' && safeProfile.photoURL.startsWith('data:')) {
    delete safeProfile.photoURL;
  }
  try {
    localStorage.setItem(QUOTA_KEY, stringify(safeProfile));
  } catch {
    try {
      localStorage.removeItem('campusai_l2_cache');
      localStorage.setItem(QUOTA_KEY, stringify(safeProfile));
    } catch (error) {
      console.warn('Unable to persist local profile; continuing with cloud profile:', error);
    }
  }
};

export const isUserAdmin = (profileOrEmail?: any): boolean => {
  if (!profileOrEmail) return false;
  const email = typeof profileOrEmail === 'string' ? profileOrEmail : profileOrEmail.email;
  if (email && ADMIN_EMAILS.includes(email.toLowerCase().trim())) return true;
  return false;
};

export const isPremiumChatLimitActive = (activatedAtStr?: string): boolean => {
  if (!activatedAtStr) return false;
  try {
    const activatedAt = new Date(activatedAtStr).getTime();
    const elapsedMs = Date.now() - activatedAt;
    const twoDaysMs = 2 * 24 * 60 * 60 * 1000; // 48 hours for 2 days
    return elapsedMs < twoDaysMs;
  } catch (e) {
    return false;
  }
};

export const getChatLimits = (profile: UserProfile): { maxChats: number, remainingChats: number } => {
  if (isUserAdmin(profile)) {
    return { maxChats: 100, remainingChats: 100 };
  }

  const today = new Date().toISOString().split('T')[0];
  const dailyChatsUsed = profile.daily_chat_last_reset === today ? (profile.daily_chats || 0) : 0;
  
  const isRegistered = isRealUser(profile.uid);
  const isScholarPackActive = Boolean(
    profile.is_premium || 
    (profile.scholarCredits || 0) > 0 || 
    isPremiumChatLimitActive(profile.premium_activated_at)
  );
  
  // Base daily chat limit:
  // - Scholar Pack active: 10 daily chats (10/day for 2 days)
  // - Registered free: 5 daily chats
  // - Guest: 1 trial chat
  let maxChats = 5;
  if (isScholarPackActive) {
    maxChats = 10;
  } else if (!isRegistered) {
    maxChats = 1;
  }
  
  const remainingChats = Math.max(0, maxChats - dailyChatsUsed);
  return { maxChats, remainingChats };
};

export const checkAndIncrementChats = async (uid: string) => {
  const profile = getLocalProfile();
  const today = new Date().toISOString().split('T')[0];

  // Guest trials remain local-only. Signed-in quota decisions are atomic on the server.
  if (!isRealUser(uid)) {
    const isNewDay = profile.daily_chat_last_reset !== today;
    const dailyChats = isNewDay ? 0 : (profile.daily_chats || 0);
    const { maxChats } = getChatLimits(profile);
    if (dailyChats >= maxChats) return { allowed: false, current: dailyChats, limit: maxChats };
    const updated = { ...profile, daily_chats: dailyChats + 1, daily_chat_last_reset: today };
    persistLocalProfile(updated);
    window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
    return { allowed: true, current: updated.daily_chats, limit: maxChats };
  }

  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    return { allowed: false, current: profile.daily_chats || 0, limit: getChatLimits(profile).maxChats };
  }

  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch('/api/users/quota/consume-chat', { method: 'POST', headers, body: '{}' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success) {
      console.warn('[Chat Quota] Server rejected or could not process quota request:', payload.error || response.status);
      return { allowed: false, current: Number(payload.current) || 0, limit: Number(payload.limit) || getChatLimits(profile).maxChats };
    }
    const updated = { ...profile, uid, daily_chats: payload.current, daily_chat_last_reset: today };
    persistLocalProfile(updated);
    window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
    return { allowed: Boolean(payload.allowed), current: Number(payload.current) || 0, limit: Number(payload.limit) || 5 };
  } catch (error) {
    console.warn('[Chat Quota] Server unavailable; failing closed:', error);
    return { allowed: false, current: profile.daily_chats || 0, limit: getChatLimits(profile).maxChats };
  }
};

export const isRealUser = (userOrUid?: string | any): boolean => {
  if (!userOrUid) return false;
  const uid = typeof userOrUid === 'string' 
    ? userOrUid 
    : typeof userOrUid === 'object' && userOrUid !== null 
      ? userOrUid.uid 
      : String(userOrUid);
      
  if (!uid || typeof uid !== 'string') return false;
  return !uid.startsWith('local-') && !uid.startsWith('email-user-');
};

/**
 * ATOMIC LOCAL PROFILE RETRIEVAL
 */
export const getLocalProfile = (): UserProfile => {
  const stored = localStorage.getItem(QUOTA_KEY);
  
  if (stored) {
    try {
      const data = JSON.parse(stored) as UserProfile;
      return data;
    } catch (e) {
      localStorage.removeItem(QUOTA_KEY);
    }
  }

  const newProfile: UserProfile = {
    uid: 'local-' + Math.random().toString(36).substr(2, 9),
    displayName: 'Scholar',
    role: 'Pre-Admission',
    lifetime_calculations: 0,
    is_premium: false
  };
  persistLocalProfile(newProfile);
  return newProfile;
};

/**
 * CLOUD SYNCHRONIZATION ENGINE
 */
export const syncAndValidateProfile = async (
  uid: string, 
  firebaseUser?: any, 
  meta?: { displayName?: string; email?: string; photoURL?: string; role?: UserRole }
): Promise<UserProfile> => {
  const local = getLocalProfile();
  const isSameUser = local.uid === uid;

  if (!db || !isRealUser(uid)) return local;

  try {
    const userRef = doc(db, "users", uid);
    const snap = await getDoc(userRef).catch(e => handleFirestoreError(e, OperationType.GET, `users/${uid}`));
    const fallbackUser = firebaseUser || auth.currentUser;
    const resolvedEmail = meta?.email || fallbackUser?.email || (isSameUser ? local.email : '') || '';
    const resolvedDisplayName = meta?.displayName || fallbackUser?.displayName || (isSameUser ? local.displayName : '') || 'Scholar';
    const resolvedPhotoURL = meta?.photoURL || fallbackUser?.photoURL || (isSameUser ? local.photoURL : '') || '';
    
    if (snap && snap.exists()) {
      const cloud = snap.data();
      const baseLocal: Partial<UserProfile> = isSameUser ? local : {};
      const merged: any = { 
        ...baseLocal, 
        ...cloud,
        uid: uid,
        email: cloud.email || resolvedEmail,
        displayName: cloud.displayName && cloud.displayName !== 'Scholar' ? cloud.displayName : resolvedDisplayName,
        photoURL: cloud.photoURL || resolvedPhotoURL,
        last_active: new Date().toISOString()
      };

      if (meta?.role && !merged.role) {
        merged.role = meta.role;
      }

      // Ensure we don't wipe progress or premium state
      if (isSameUser) {
        const finalCalculations = Math.max(local.lifetime_calculations || 0, cloud.lifetime_calculations || 0);
        merged.lifetime_calculations = finalCalculations;
        merged.lifetime_cbt_tests = Math.max(local.lifetime_cbt_tests || 0, cloud.lifetime_cbt_tests || 0);
        merged.lifetime_cgpa_calculations = Math.max(local.lifetime_cgpa_calculations || 0, cloud.lifetime_cgpa_calculations || 0);
        merged.is_premium = Boolean(cloud.is_premium);
        merged.scholarCredits = typeof cloud.scholarCredits === 'number' ? cloud.scholarCredits : 0;
        merged.premium_activated_at = cloud.premium_activated_at || local.premium_activated_at;
      }

      // Check admin status and guarantee full premium entitlement
      if (isUserAdmin(merged) || isUserAdmin(resolvedEmail)) {
        merged.is_premium = true;
        merged.scholarCredits = Math.max(merged.scholarCredits || 0, 100);
        merged.role = 'Super Admin';
      } else {
        merged.is_premium = Boolean(cloud.is_premium);
        merged.scholarCredits = typeof cloud.scholarCredits === 'number' ? cloud.scholarCredits : 0;
      }

      const validation = validateUserProfile(merged);
      if (!validation.success) {
        console.error("Cloud data invalid, not syncing:", validation.error);
        return (cloud as UserProfile) || local;
      }
      const finalProfile = validation.data as UserProfile;
      persistLocalProfile(finalProfile);

      // Asynchronously record last_active and ensure missing display names are patched
      updateDoc(userRef, { 
        last_active: new Date().toISOString(),
        displayName: finalProfile.displayName,
        email: finalProfile.email || resolvedEmail
      }).catch(() => {});

      return finalProfile;
    } else {
      // Create new user record in cloud
      const baseLocal: Partial<UserProfile> = isSameUser ? local : {};
      const isAdminUser = isUserAdmin(resolvedEmail);
      const newProfile: UserProfile = {
        ...baseLocal,
        uid: uid,
        email: resolvedEmail,
        displayName: resolvedDisplayName,
        photoURL: resolvedPhotoURL,
        role: isAdminUser ? 'Super Admin' : (meta?.role || 'Pre-Admission'),
        is_premium: isAdminUser ? true : false,
        daily_requests: 0,
        scholarCredits: isAdminUser ? 100 : 0,
        meritUsageCount: 0,
        lifetime_calculations: baseLocal.lifetime_calculations || 0,
        createdAt: new Date().toISOString(),
        last_active: new Date().toISOString()
      };
      if (isAdminUser) {
        newProfile.premium_activated_at = new Date().toISOString();
      }
      // Entitlements and quota balances are server-managed. Keep the richer
      // profile in the local cache, but never seed privileged fields from a client.
      const safeCloudFields = [
        'uid', 'email', 'displayName', 'photoURL', 'role', 'createdAt', 'last_active',
        'targetCourse', 'university', 'targetUTMEScore', 'jambScore', 'utmeSubjects',
        'olevelGrades', 'journey_progress', 'academicProfile', 'admissionStatus', 'targetScore'
      ];
      const cloudProfile: Record<string, any> = Object.fromEntries(
        safeCloudFields.filter((key) => newProfile[key as keyof UserProfile] !== undefined)
          .map((key) => [key, newProfile[key as keyof UserProfile]])
      );
      await setDoc(userRef, cloudProfile).catch(e => handleFirestoreError(e, OperationType.CREATE, `users/${uid}`));
      persistLocalProfile(newProfile);

      // Invalidate total user count cache and dispatch registration event
      cachedTotalUserCount = null;
      window.dispatchEvent(new CustomEvent('campusai_user_registered', { detail: { uid, email: resolvedEmail } }));

      return newProfile;
    }
  } catch (e) {
    console.warn("Cloud sync deferred:", e);
    return local;
  }
};

export const trackReferral = async (referrerUid: string, invitedUid: string) => {
  if (!referrerUid || !invitedUid || !auth.currentUser || auth.currentUser.uid !== invitedUid) return;
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch('/api/referrals/track', {
      method: 'POST',
      headers,
      body: JSON.stringify({ referrerUid }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `Referral request failed (${response.status})`);
    }
  } catch (e) {
    console.error("Referral tracking error:", e);
  }
};

export const initializeUserProfile = async (
  user?: any, 
  role?: UserRole, 
  meta?: { displayName?: string; email?: string; photoURL?: string }
): Promise<UserProfile> => {
  if (user && isRealUser(user.uid)) {
    if (role) {
      const local = getLocalProfile();
      persistLocalProfile({ ...local, role });
    }
    return await syncAndValidateProfile(user.uid, user, { ...meta, role });
  }
  return getLocalProfile();
};

export const incrementMeritUsage = async (uid?: string) => {
  if (!uid) {
    const guestUsage = parseInt(localStorage.getItem('guest_merit_usage') || '0');
    localStorage.setItem('guest_merit_usage', (guestUsage + 1).toString());
    return;
  }

  if (!db || !isRealUser(uid)) return;

  try {
    const userRef = doc(db, "users", uid);
    const snap = await getDoc(userRef);
    const data = snap.data() || {};
    const current = data.meritUsageCount || 0;
    
    await updateDoc(userRef, {
      meritUsageCount: current + 1
    });
    
    // Dispatch update event to refresh UI
    window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: { ...data, meritUsageCount: current + 1 } }));
  } catch (e) {
    console.error("Failed to increment merit usage:", e);
  }
};

export const subscribeToUserProfile = (uid: string, callback: (profile: UserProfile) => void) => {
  if (!db || !isRealUser(uid)) return () => {};
  // Replaced redundant onSnapshot real-time listener with a one-time getDoc read to audit and eliminate excessive Firestore reads
  getDoc(doc(db, "users", uid)).then((snapshot: any) => {
    if (snapshot.exists()) {
      const cloudData = snapshot.data();
      const local = getLocalProfile();
      
      const isAdmin = isUserAdmin(cloudData?.email || local?.email);
      const merged: UserProfile = {
        ...local,
        ...cloudData,
        uid: uid,
        is_premium: isAdmin ? true : Boolean(cloudData.is_premium),
        scholarCredits: isAdmin ? 100 : (typeof cloudData.scholarCredits === 'number' ? cloudData.scholarCredits : 0),
        premium_activated_at: cloudData.premium_activated_at || local.premium_activated_at,
      };
      
      persistLocalProfile(merged);
      callback(merged);
    }
  }).catch((error) => {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
  });
  return () => {}; // No-op unsubscribe function
};

export const updateUserProfile = async (data: Partial<UserProfile>, uid?: string) => {
  const profile = getLocalProfile();
  const targetUid = uid || profile.uid;
  const updated = { ...profile, ...data, uid: targetUid };
  
  const validation = validateUserProfile(updated);
  if (!validation.success) {
      console.error("Updated profile data invalid:", validation.error);
      return profile;
  }
  
  const finalProfile = validation.data as UserProfile;
  persistLocalProfile(finalProfile);
  
  if (db && isRealUser(targetUid)) {
    try { 
      const protectedUsageFields = new Set([
        'meritUsageCount', 'lifetime_calculations', 'lifetime_cbt_tests',
        'lifetime_cgpa_calculations'
      ]);
      const normalizedData: Record<string, any> = Object.fromEntries(
        Object.entries(data).filter(([key]) => !protectedUsageFields.has(key))
      );
      if (data.role) normalizedData.role = finalProfile.role;
      if (data.displayName) normalizedData.displayName = finalProfile.displayName;
      if (data.email) normalizedData.email = finalProfile.email;
      
      await updateDoc(doc(db, "users", targetUid), normalizedData); 
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `users/${targetUid}`);
    }
  }

  window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: finalProfile }));
  window.dispatchEvent(new CustomEvent('campusai_profile_updated', { detail: finalProfile }));
  return finalProfile;
};

/**
 * Updates ONLY local client state/cache after the backend server confirms
 * a verified payment, voucher redemption, or access restoration.
 * Never writes entitlement fields directly from the browser to Firestore.
 */
export const applyVerifiedEntitlementToCache = (
  entitlement: Partial<Pick<UserProfile, 'is_premium' | 'scholarCredits' | 'premium_activated_at' | 'role'>> | null | undefined,
  uid?: string
) => {
  if (!entitlement) return null;
  const profile = getLocalProfile();
  const targetUid = uid || profile.uid;
  const updated: UserProfile = {
    ...profile,
    uid: targetUid,
    ...(entitlement.is_premium !== undefined ? { is_premium: Boolean(entitlement.is_premium) } : {}),
    ...(typeof entitlement.scholarCredits === 'number' ? { scholarCredits: entitlement.scholarCredits } : {}),
    ...(entitlement.premium_activated_at ? { premium_activated_at: entitlement.premium_activated_at } : {}),
    ...(entitlement.role ? { role: entitlement.role as UserRole } : {}),
  };

  persistLocalProfile(updated);
  window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
  window.dispatchEvent(new CustomEvent('campusai_profile_updated', { detail: updated }));
  return updated;
};

/**
 * PERSISTENT PROFILE MANAGEMENT
 */
export const saveUserProfile = async (userId: string, data: any) => {
  if (!db) return;
  try {
    await setDoc(doc(db, 'users', userId, 'profile', 'data'), data, { merge: true });
  } catch (e) {
    handleFirestoreError(e, OperationType.WRITE, `users/${userId}/profile/data`);
  }
};

export const getUserProfile = async (userId: string) => {
  if (!db) return null;
  try {
    const docRef = doc(db, 'users', userId, 'profile', 'data');
    const docSnap = await getDoc(docRef);
    return docSnap.exists() ? docSnap.data() : null;
  } catch (e) {
    handleFirestoreError(e, OperationType.GET, `users/${userId}/profile/data`);
    return null;
  }
};

export const checkAiAnalysisQuota = (
  uid?: string | null,
  overrideProfile?: Partial<UserProfile> | null
): AiAnalysisQuotaStatus => {
  const stored = getLocalProfile();
  const profile: UserProfile = {
    ...stored,
    ...(overrideProfile || {}),
    uid: uid || overrideProfile?.uid || stored.uid,
  };

  const today = new Date().toISOString().split('T')[0];
  const isNewDay = profile.daily_last_reset !== today;
  const dailyUsed = isNewDay ? 0 : Math.max(0, Number(profile.daily_requests) || 0);
  const scholarCredits = Math.max(0, Number(profile.scholarCredits) || 0);

  if (!uid || !isRealUser(uid)) {
    return {
      allowed: false,
      mode: 'guest',
      reason: 'auth_required',
      dailyUsed: 0,
      dailyLimit: DAILY_AI_LIMIT,
      dailyRemaining: 0,
      scholarCredits: 0,
    };
  }

  if (isUserAdmin(profile)) {
    return {
      allowed: true,
      mode: 'admin',
      dailyUsed: 0,
      dailyLimit: Infinity,
      dailyRemaining: Infinity,
      scholarCredits: Math.max(scholarCredits, 100),
    };
  }

  const dailyRemaining = Math.max(0, DAILY_AI_LIMIT - dailyUsed);
  if (dailyRemaining > 0) {
    return {
      allowed: true,
      mode: 'daily_free',
      dailyUsed,
      dailyLimit: DAILY_AI_LIMIT,
      dailyRemaining,
      scholarCredits,
    };
  }

  if (scholarCredits > 0) {
    return {
      allowed: true,
      mode: 'scholar_credit',
      dailyUsed,
      dailyLimit: DAILY_AI_LIMIT,
      dailyRemaining: 0,
      scholarCredits,
    };
  }

  return {
    allowed: false,
    mode: 'exhausted',
    reason: 'quota_exhausted',
    dailyUsed,
    dailyLimit: DAILY_AI_LIMIT,
    dailyRemaining: 0,
    scholarCredits: 0,
  };
};

export const consumeAiAnalysisQuota = async (
  uid: string,
  overrideProfile?: Partial<UserProfile> | null
): Promise<AiAnalysisQuotaStatus & { consumed: 'admin' | 'daily_free' | 'scholar_credit' | 'none'; reservationId?: string }> => {
  const stored = getLocalProfile();
  const profile: UserProfile = { ...stored, ...(overrideProfile || {}), uid };
  if (!uid || !isRealUser(uid) || !auth.currentUser || auth.currentUser.uid !== uid) {
    return {
      allowed: false, mode: 'guest', consumed: 'none', reason: 'auth_required',
      dailyUsed: 0, dailyLimit: DAILY_AI_LIMIT, dailyRemaining: 0, scholarCredits: 0,
    };
  }

  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch('/api/users/quota/consume-ai', { method: 'POST', headers, body: '{}' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success) {
      console.warn('[AI Quota] Server rejected or could not process quota request:', payload.error || response.status);
      return {
        allowed: false, mode: 'exhausted', consumed: 'none',
        reason: response.status === 429 ? 'quota_exhausted' : 'service_unavailable',
        dailyUsed: Number(payload.dailyUsed) || 0, dailyLimit: DAILY_AI_LIMIT,
        dailyRemaining: 0, scholarCredits: Math.max(0, Number(payload.scholarCredits) || 0),
      };
    }

    const today = new Date().toISOString().split('T')[0];
    const updated: UserProfile = {
      ...profile,
      uid,
      daily_requests: Number(payload.dailyUsed) || 0,
      daily_last_reset: today,
      scholarCredits: Math.max(0, Number(payload.scholarCredits) || 0),
      last_active: new Date().toISOString(),
      ...(payload.mode === 'admin' ? { is_premium: true, role: 'Super Admin' as UserRole } : {}),
    };
    persistLocalProfile(updated);
    window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));

    const mode = payload.mode as AiAnalysisQuotaStatus['mode'];
    return {
      allowed: Boolean(payload.allowed),
      mode,
      consumed: payload.consumed,
      reservationId: typeof payload.reservationId === 'string' ? payload.reservationId : undefined,
      dailyUsed: Number(payload.dailyUsed) || 0,
      dailyLimit: Number(payload.dailyLimit) || DAILY_AI_LIMIT,
      dailyRemaining: Number(payload.dailyRemaining) || 0,
      scholarCredits: Math.max(0, Number(payload.scholarCredits) || 0),
      ...(payload.allowed ? {} : { reason: 'quota_exhausted' as const }),
    };
  } catch (error) {
    console.error('[AI Quota] Server unavailable; failing closed:', error);
    return {
      allowed: false, mode: 'exhausted', consumed: 'none', reason: 'service_unavailable',
      dailyUsed: 0, dailyLimit: DAILY_AI_LIMIT, dailyRemaining: 0,
      scholarCredits: Math.max(0, Number(profile.scholarCredits) || 0),
    };
  }
};

export const completeAiAnalysisQuotaReservation = async (uid: string, reservationId?: string): Promise<boolean> => {
  if (!reservationId) return true;
  if (!auth.currentUser || auth.currentUser.uid !== uid) return false;
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch('/api/users/quota/complete-ai', {
      method: 'POST', headers, body: JSON.stringify({ reservationId }),
    });
    const payload = await response.json().catch(() => ({}));
    return response.ok && Boolean(payload.success && payload.completed);
  } catch (error) {
    console.warn('[AI Quota] Could not finalize reservation; quota remains consumed:', error);
    return false;
  }
};

export const refundAiAnalysisQuotaReservation = async (uid: string, reservationId?: string): Promise<boolean> => {
  if (!reservationId) return true;
  if (!auth.currentUser || auth.currentUser.uid !== uid) return false;
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
    const response = await fetch('/api/users/quota/refund-ai', {
      method: 'POST', headers, body: JSON.stringify({ reservationId }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.success || !payload.refunded) return false;
    // Refresh only the display cache; the Firestore transaction is authoritative.
    if (db) {
      const userRef = doc(db, 'users', uid);
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        const cloud = snap.data() as Partial<UserProfile>;
        const updated = { ...getLocalProfile(), ...cloud, uid } as UserProfile;
        persistLocalProfile(updated);
        window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
      }
    }
    return true;
  } catch (error) {
    console.warn('[AI Quota] Could not refund failed analysis reservation:', error);
    return false;
  }
};

type UsageCounterAction = 'basic_calculation' | 'cbt_test' | 'cgpa_calculation';

const incrementUsageCounterOnServer = async (uid: string, action: UsageCounterAction): Promise<Record<string, number> | null> => {
  if (!auth?.currentUser || auth.currentUser.uid !== uid) return null;
  const response = await fetch('/api/users/usage/increment', {
    method: 'POST',
    headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ action })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.success) {
    throw new Error(payload.error || 'Unable to update usage counter.');
  }
  return payload;
};

/**
 * Records a free / rule-based calculation attempt in analytics without consuming
 * daily AI analysis quota or Scholar Credits.
 */
export const recordBasicCalculationUsage = async (uid?: string | null): Promise<{ lifetimeCalculations: number }> => {
  if (!uid || !isRealUser(uid)) {
    try {
      const guestUsage = parseInt(localStorage.getItem('guest_merit_usage') || '0', 10) || 0;
      const next = guestUsage + 1;
      localStorage.setItem('guest_merit_usage', String(next));
      return { lifetimeCalculations: next };
    } catch {
      return { lifetimeCalculations: 1 };
    }
  }

  const profile = getLocalProfile();
  let nextCalculations = (profile.lifetime_calculations || 0) + 1;
  let nextMeritCount = (profile.meritUsageCount || 0) + 1;

  if (auth?.currentUser?.uid === uid) {
    try {
      const serverCounts = await incrementUsageCounterOnServer(uid, 'basic_calculation');
      if (serverCounts && typeof serverCounts.lifetime_calculations === 'number') {
        nextCalculations = serverCounts.lifetime_calculations;
      }
      if (serverCounts && typeof serverCounts.meritUsageCount === 'number') {
        nextMeritCount = serverCounts.meritUsageCount;
      }
    } catch (e) {
      console.warn("Failed to sync basic calculation count through the server:", e);
    }
  }

  const updated: UserProfile = {
    ...profile,
    uid,
    lifetime_calculations: nextCalculations,
    meritUsageCount: nextMeritCount,
    last_active: new Date().toISOString(),
  };
  persistLocalProfile(updated);
  window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
  return { lifetimeCalculations: nextCalculations };
};

export const checkAndIncrementCalculations = async (uid: string) => {
  await recordBasicCalculationUsage(uid);
  const quota = await consumeAiAnalysisQuota(uid);
  return {
    allowed: quota.allowed,
    current: quota.dailyUsed,
    limit: quota.dailyLimit,
  };
};

export const checkCalculationsLimit = async (uid: string): Promise<{ allowed: boolean; current: number; limit: number }> => {
  const status = checkAiAnalysisQuota(uid);
  return {
    allowed: status.allowed,
    current: status.dailyUsed,
    limit: status.dailyLimit,
  };
};

export const incrementCalculations = async (uid: string): Promise<{ current: number; limit: number }> => {
  await recordBasicCalculationUsage(uid);
  const profile = getLocalProfile();
  return {
    current: profile.lifetime_calculations || 1,
    limit: Infinity,
  };
};

export const incrementCbtUsage = async (uid: string): Promise<number> => {
  const profile = getLocalProfile();
  const nextCbt = (profile.lifetime_cbt_tests || 0) + 1;
  const updated: UserProfile = {
    ...profile,
    lifetime_cbt_tests: nextCbt
  };
  persistLocalProfile(updated);
  if (isRealUser(uid) && auth?.currentUser?.uid === uid) {
    try {
      const serverCounts = await incrementUsageCounterOnServer(uid, 'cbt_test');
      if (serverCounts && typeof serverCounts.lifetime_cbt_tests === 'number') {
        updated.lifetime_cbt_tests = serverCounts.lifetime_cbt_tests;
        persistLocalProfile(updated);
      }
    } catch (e) {
      console.warn("Failed to sync CBT usage through the server:", e);
    }
  }
  window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
  return nextCbt;
};

export const incrementCgpaUsage = async (uid: string): Promise<number> => {
  const profile = getLocalProfile();
  const nextCgpa = (profile.lifetime_cgpa_calculations || 0) + 1;
  const updated: UserProfile = {
    ...profile,
    lifetime_cgpa_calculations: nextCgpa
  };
  persistLocalProfile(updated);
  if (isRealUser(uid) && auth?.currentUser?.uid === uid) {
    try {
      const serverCounts = await incrementUsageCounterOnServer(uid, 'cgpa_calculation');
      if (serverCounts && typeof serverCounts.lifetime_cgpa_calculations === 'number') {
        updated.lifetime_cgpa_calculations = serverCounts.lifetime_cgpa_calculations;
        persistLocalProfile(updated);
      }
    } catch (e) {
      console.warn("Failed to sync CGPA usage through the server:", e);
    }
  }
  window.dispatchEvent(new CustomEvent('campusai_quota_updated', { detail: updated }));
  return nextCgpa;
};

export const fetchRecentUsers = async (): Promise<UserProfile[]> => {
  if (!db) return [];
  try {
    const snap = await getDocs(collection(db, "users"));
    const users = snap.docs.map((d: any) => ({ uid: d.id, ...d.data() }));
    
    // Sort in memory so documents missing last_active are never excluded by Firestore
    users.sort((a: any, b: any) => {
      const timeA = new Date(a.last_active || a.updated_at || a.premium_activated_at || a.createdAt || 0).getTime();
      const timeB = new Date(b.last_active || b.updated_at || b.premium_activated_at || b.createdAt || 0).getTime();
      return timeB - timeA;
    });

    // Backfill real calculation count from predictions table for accuracy (disabled to avoid quota issues)
    const enhancedUsers = users.map((u) => {
        return { ...u, lifetime_calculations: u.lifetime_calculations || u.meritUsageCount || 0 };
    });
    return enhancedUsers;
  } catch (e: any) { console.error("fetchRecentUsers error:", e); return []; }
};

let cachedTotalUserCount: number | null = 87;
let lastTotalUserCountTime = 0;
const USER_COUNT_CACHE_TTL = 60 * 1000; // 1 minute fresh cache

export const getTotalUserCount = async (forceRefresh: boolean = false): Promise<number> => {
  const now = Date.now();
  if (!forceRefresh && cachedTotalUserCount !== null && (now - lastTotalUserCountTime < USER_COUNT_CACHE_TTL)) {
    return cachedTotalUserCount;
  }

  // 1. Primary Strategy: Server-side Firestore Aggregation Query
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const res = await fetch('/api/users/count', {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const data = await res.json();
      if (typeof data.count === 'number' && data.count > 0) {
        cachedTotalUserCount = data.count;
        lastTotalUserCountTime = now;
        return data.count;
      }
    }
  } catch (apiErr: any) {
    // Silent fallback
  }

  // 2. Secondary Strategy: Client SDK Firestore Aggregation
  if (db) {
    try {
      const snap = await getCountFromServer(collection(db, "users"));
      const count = snap.data().count;
      if (typeof count === 'number' && count > 0) {
        cachedTotalUserCount = count;
        lastTotalUserCountTime = now;
        return count;
      }
    } catch (sdkErr: any) {
      // Quietly catch quota exhaustion or network error
    }
  }

  return cachedTotalUserCount || 87;
};

export const getGlobalCalculationsSum = async (): Promise<number> => {
  if (!db) return 0;
  try {
    const coll = collection(db, "users");
    const snapshot = await getAggregateFromServer(coll, {
      total: sum('lifetime_calculations')
    });
    return snapshot.data().total;
  } catch (e: any) {
    console.error("getGlobalCalculationsSum error:", e);
    return 0;
  }
};

export const saveJourneyProgress = async (uid: string, progress: number[]) => {
  localStorage.setItem(JOURNEY_KEY, stringify(progress));
  if (db && isRealUser(uid)) {
    try { await updateDoc(doc(db, "users", uid), { journey_progress: progress }); } catch (e) {}
  }
};

/**
 * USER ACTIVITIES SUBCOLLECTION (/users/{userId}/activities/{activityId})
 */
export const saveUserActivity = async (userId: string, activity: { type: string; title: string; details?: any; timestamp?: string }) => {
  const payload = {
    ...activity,
    userId,
    createdAt: activity.timestamp || new Date().toISOString()
  };

  // Local mirror
  try {
    const localKey = `campusai_activities_${userId}`;
    const existing = JSON.parse(localStorage.getItem(localKey) || '[]');
    existing.unshift(payload);
    localStorage.setItem(localKey, stringify(existing.slice(0, 50)));
  } catch (e) {}

  if (db && isRealUser(userId)) {
    try {
      await addDoc(collection(db, "users", userId, "activities"), payload);
    } catch (e) {
      console.warn("Failed to write activity subcollection:", e);
    }
  }
};

export const getUserActivities = async (userId: string, maxLimit: number = 20): Promise<any[]> => {
  if (!db || !isRealUser(userId)) {
    try {
      const localKey = `campusai_activities_${userId}`;
      return JSON.parse(localStorage.getItem(localKey) || '[]');
    } catch (e) {
      return [];
    }
  }

  try {
    const q = query(
      collection(db, "users", userId, "activities"),
      orderBy("createdAt", "desc"),
      limit(maxLimit)
    );
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.warn("Failed to load user activities from cloud:", e);
    const localKey = `campusai_activities_${userId}`;
    return JSON.parse(localStorage.getItem(localKey) || '[]');
  }
};

/**
 * USER PREDICTIONS & CALCULATIONS SUBCOLLECTION (/users/{userId}/predictions/{predictionId})
 */
export const saveUserPrediction = async (userId: string, prediction: { course: string; institution: string; score: number; aggregate: number; chance: string; details?: any }) => {
  const payload = {
    ...prediction,
    userId,
    createdAt: new Date().toISOString()
  };

  // Local storage cache
  try {
    const localKey = `campusai_user_predictions_${userId}`;
    const existing = JSON.parse(localStorage.getItem(localKey) || '[]');
    existing.unshift(payload);
    localStorage.setItem(localKey, stringify(existing.slice(0, 30)));
  } catch (e) {}

  if (db && isRealUser(userId)) {
    try {
      await addDoc(collection(db, "users", userId, "predictions"), payload);
    } catch (e) {
      console.warn("Failed to persist user prediction:", e);
    }
  }
};

export const getUserPredictions = async (userId: string, maxLimit: number = 20): Promise<any[]> => {
  if (!db || !isRealUser(userId)) {
    try {
      const localKey = `campusai_user_predictions_${userId}`;
      return JSON.parse(localStorage.getItem(localKey) || '[]');
    } catch (e) {
      return [];
    }
  }

  try {
    const q = query(
      collection(db, "users", userId, "predictions"),
      orderBy("createdAt", "desc"),
      limit(maxLimit)
    );
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    const localKey = `campusai_user_predictions_${userId}`;
    return JSON.parse(localStorage.getItem(localKey) || '[]');
  }
};

/**
 * USER BOOKMARKS SUBCOLLECTION (/users/{userId}/bookmarks/{bookmarkId})
 */
export const saveUserBookmark = async (userId: string, bookmark: { id: string; title: string; type: 'news' | 'course' | 'institution'; data?: any }) => {
  if (!userId) return;
  const docId = `${bookmark.type}_${bookmark.id}`;

  if (db && isRealUser(userId)) {
    try {
      await setDoc(doc(db, "users", userId, "bookmarks", docId), {
        ...bookmark,
        userId,
        createdAt: new Date().toISOString()
      }, { merge: true });
    } catch (e) {
      console.warn("Failed to save cloud bookmark:", e);
    }
  }
};

export const removeUserBookmark = async (userId: string, bookmarkId: string, type: 'news' | 'course' | 'institution') => {
  if (!userId) return;
  const docId = `${type}_${bookmarkId}`;

  if (db && isRealUser(userId)) {
    try {
      await deleteDoc(doc(db, "users", userId, "bookmarks", docId));
    } catch (e) {
      console.warn("Failed to delete cloud bookmark:", e);
    }
  }
};

export const syncUserBookmarks = async (userId: string, localBookmarkIds: string[]): Promise<string[]> => {
  if (!db || !isRealUser(userId)) return localBookmarkIds;

  try {
    const snap = await getDocs(collection(db, "users", userId, "bookmarks"));
    const cloudIds = snap.docs.map(d => d.data().id || d.id.replace(/^news_/, ''));
    const union = Array.from(new Set([...localBookmarkIds, ...cloudIds]));
    return union;
  } catch (e) {
    return localBookmarkIds;
  }
};

/**
 * DETERMINISTIC PROFILE COMPLETION CALCULATOR
 */
export interface ProfileCompletionResult {
  percentage: number;
  completedItems: string[];
  missingItems: string[];
}

export const calculateProfileCompletion = (profile?: UserProfile | null): ProfileCompletionResult => {
  if (!profile) {
    return {
      percentage: 0,
      completedItems: [],
      missingItems: ['Target Institution', 'Target Course', 'Target UTME Score', 'UTME Subject Combination', "O'Level Sitting Grades"]
    };
  }

  const checks: { label: string; isComplete: boolean }[] = [
    { label: 'Scholar Name', isComplete: Boolean(profile.displayName && profile.displayName !== 'Scholar' && profile.displayName.trim().length > 0) },
    { label: 'Target Institution', isComplete: Boolean((profile.university || profile.academicProfile?.targetInstitution)?.trim()) },
    { label: 'Target Course', isComplete: Boolean((profile.targetCourse || profile.academicProfile?.targetCourse)?.trim()) },
    { label: 'Target UTME Score', isComplete: Boolean(profile.targetUTMEScore || profile.academicProfile?.targetUTMEScore || profile.jambScore) },
    { label: 'UTME Subjects', isComplete: Boolean((profile.utmeSubjects?.length || profile.academicProfile?.utmeSubjects?.length || 0) >= 4) },
    { label: "O'Level Grades", isComplete: Boolean((profile.olevelGrades?.length || profile.academicProfile?.olevelGrades?.length || 0) >= 5) },
  ];

  const completed = checks.filter(c => c.isComplete).map(c => c.label);
  const missing = checks.filter(c => !c.isComplete).map(c => c.label);
  const percentage = Math.round((completed.length / checks.length) * 100);

  return {
    percentage,
    completedItems: completed,
    missingItems: missing
  };
};
