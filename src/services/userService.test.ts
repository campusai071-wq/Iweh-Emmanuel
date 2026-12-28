import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockUserDocs, mockAuth, mockUpdateDoc, mockGetDoc } = vi.hoisted(() => {
  const mockUserDocs: Record<string, Record<string, any>> = {};
  const mockAuth: { currentUser: any } = { currentUser: null };
  const mockUpdateDoc = vi.fn(async (ref: { id: string }, data: Record<string, any>) => {
    mockUserDocs[ref.id] = { ...(mockUserDocs[ref.id] || {}), ...data };
  });
  const mockGetDoc = vi.fn(async (ref: { id: string }) => ({
    exists: () => Boolean(mockUserDocs[ref.id]),
    data: () => mockUserDocs[ref.id],
  }));
  return { mockUserDocs, mockAuth, mockUpdateDoc, mockGetDoc };
});

vi.mock('./firebaseConfig', () => ({
  db: { __mockDb: true },
  auth: mockAuth,
}));

vi.mock('firebase/firestore', () => ({
  doc: (_db: any, _coll: string, id: string) => ({ id }),
  getDoc: (ref: any) => mockGetDoc(ref),
  updateDoc: (ref: any, data: any) => mockUpdateDoc(ref, data),
  setDoc: vi.fn(),
  collection: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  getDocs: vi.fn(),
  Timestamp: { now: vi.fn() },
  getCountFromServer: vi.fn(),
  onSnapshot: vi.fn(),
  where: vi.fn(),
  getAggregateFromServer: vi.fn(),
  sum: vi.fn(),
  addDoc: vi.fn(),
  deleteDoc: vi.fn(),
}));

import {
  QUOTA_KEY,
  DAILY_AI_LIMIT,
  checkAiAnalysisQuota,
  consumeAiAnalysisQuota,
  recordBasicCalculationUsage,
} from './userService';

describe('userService AI & Basic Calculation Quota Separation', () => {
  const today = new Date().toISOString().split('T')[0];

  beforeEach(() => {
    localStorage.clear();
    mockAuth.currentUser = null;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    for (const k of Object.keys(mockUserDocs)) delete mockUserDocs[k];
  });

  it('recordBasicCalculationUsage increments lifetime_calculations without touching daily_requests or scholarCredits', async () => {
    const uid = 'firebase-student-1';
    const initialProfile = {
      uid,
      email: 'student@example.com',
      displayName: 'Tunde',
      role: 'Pre-Admission',
      lifetime_calculations: 2,
      meritUsageCount: 2,
      daily_requests: 0,
      daily_last_reset: today,
      scholarCredits: 5,
      is_premium: true,
    };
    localStorage.setItem(QUOTA_KEY, JSON.stringify(initialProfile));
    mockUserDocs[uid] = { ...initialProfile };

    const res = await recordBasicCalculationUsage(uid);
    expect(res.lifetimeCalculations).toBe(3);

    const updated = JSON.parse(localStorage.getItem(QUOTA_KEY) || '{}');
    expect(updated.lifetime_calculations).toBe(3);
    expect(updated.meritUsageCount).toBe(3);
    expect(updated.daily_requests).toBe(0);
    expect(updated.scholarCredits).toBe(5);

    // No Firebase ID token is present in this test, so the client must not
    // attempt a direct Firestore counter write.
    expect(mockUpdateDoc).not.toHaveBeenCalled();
  });

  it('tracks guest basic calculation usage in guest_merit_usage without blocking', async () => {
    const res1 = await recordBasicCalculationUsage(null);
    const res2 = await recordBasicCalculationUsage('local-abc123');
    expect(res1.lifetimeCalculations).toBe(1);
    expect(res2.lifetimeCalculations).toBe(2);
  });

  it('requires authentication for AI analysis on guest profiles', () => {
    const status = checkAiAnalysisQuota('local-guest-1');
    expect(status.allowed).toBe(false);
    expect(status.mode).toBe('guest');
    expect(status.reason).toBe('auth_required');
    expect(status.dailyLimit).toBe(DAILY_AI_LIMIT);
  });

  it('uses atomic server quota results and updates only the local display cache', async () => {
    const uid = 'firebase-student-2';
    const profile = {
      uid,
      email: 'ada@example.com',
      displayName: 'Ada',
      role: 'Pre-Admission',
      lifetime_calculations: 0,
      daily_requests: 0,
      daily_last_reset: today,
      scholarCredits: 2,
      is_premium: true,
    };
    localStorage.setItem(QUOTA_KEY, JSON.stringify(profile));
    mockUserDocs[uid] = { ...profile };
    mockAuth.currentUser = { uid, getIdToken: vi.fn(async () => 'test-firebase-token') };
    const serverResponses = [
      { success: true, allowed: true, mode: 'daily_free', consumed: 'daily_free', dailyUsed: 1, dailyLimit: 1, dailyRemaining: 0, scholarCredits: 2 },
      { success: true, allowed: true, mode: 'scholar_credit', consumed: 'scholar_credit', dailyUsed: 1, dailyLimit: 1, dailyRemaining: 0, scholarCredits: 1 },
      { success: true, allowed: true, mode: 'scholar_credit', consumed: 'scholar_credit', dailyUsed: 1, dailyLimit: 1, dailyRemaining: 0, scholarCredits: 0 },
      { success: true, allowed: false, mode: 'exhausted', consumed: 'none', dailyUsed: 1, dailyLimit: 1, dailyRemaining: 0, scholarCredits: 0 },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => serverResponses.shift() })));

    const check1 = checkAiAnalysisQuota(uid);
    expect(check1.allowed).toBe(true);
    expect(check1.mode).toBe('daily_free');

    const consume1 = await consumeAiAnalysisQuota(uid);
    expect(consume1.consumed).toBe('daily_free');
    expect(consume1.dailyUsed).toBe(1);
    expect(consume1.scholarCredits).toBe(2);

    const check2 = checkAiAnalysisQuota(uid);
    expect(check2.allowed).toBe(true);
    expect(check2.mode).toBe('scholar_credit');

    const consume2 = await consumeAiAnalysisQuota(uid);
    expect(consume2.consumed).toBe('scholar_credit');
    expect(consume2.scholarCredits).toBe(1);

    const consume3 = await consumeAiAnalysisQuota(uid);
    expect(consume3.consumed).toBe('scholar_credit');
    expect(consume3.scholarCredits).toBe(0);

    const consume4 = await consumeAiAnalysisQuota(uid);
    expect(consume4.allowed).toBe(false);
    expect(consume4.consumed).toBe('none');
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(4);
    expect(mockUpdateDoc).not.toHaveBeenCalled();
  });

  it('resets daily free AI slot cleanly on a new UTC date', () => {
    const uid = 'firebase-student-3';
    const profile = {
      uid,
      email: 'kemi@example.com',
      displayName: 'Kemi',
      role: 'Pre-Admission',
      daily_requests: 1,
      daily_last_reset: '2020-01-01', // previous day
      scholarCredits: 0,
      is_premium: false,
    };
    localStorage.setItem(QUOTA_KEY, JSON.stringify(profile));

    const status = checkAiAnalysisQuota(uid);
    expect(status.allowed).toBe(true);
    expect(status.mode).toBe('daily_free');
    expect(status.dailyUsed).toBe(0);
    expect(status.dailyRemaining).toBe(1);
  });
});
