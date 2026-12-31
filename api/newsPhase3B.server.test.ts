// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  isNewsArticlePubliclyVisible,
  hasNewsStatusConflict,
} from '../src/utils/newsNormalization.js';

const mockDbState: {
  news: Map<string, Record<string, any>>;
  auditLogs: Array<Record<string, any>>;
  idCounter: number;
} = {
  news: new Map(),
  auditLogs: [],
  idCounter: 1,
};

function makeDocRef(colName: string, id: string) {
  return {
    id,
    get: async () => {
      if (colName === 'news') {
        const data = mockDbState.news.get(id);
        return { exists: Boolean(data), id, data: () => (data ? { ...data } : undefined) };
      }
      const found = mockDbState.auditLogs.find(l => l.id === id);
      return { exists: Boolean(found), id, data: () => (found ? { ...found } : undefined) };
    },
    set: async (data: Record<string, any>, opts?: { merge?: boolean }) => {
      if (colName === 'news') {
        const prev = opts?.merge ? (mockDbState.news.get(id) || {}) : {};
        mockDbState.news.set(id, { ...prev, ...data });
      } else if (colName === 'news_audit_logs') {
        mockDbState.auditLogs.push({ ...data, id });
      }
    },
    update: async (data: Record<string, any>) => {
      if (colName === 'news') {
        const prev = mockDbState.news.get(id) || {};
        mockDbState.news.set(id, { ...prev, ...data });
      }
    },
    delete: async () => {
      if (colName === 'news') mockDbState.news.delete(id);
    },
  };
}

function makeMockAdminDb() {
  return {
    collection: (colName: string) => ({
      doc: (id?: string) => makeDocRef(colName, id || `${colName}-${mockDbState.idCounter++}`),
      where: (field: string, op: string, value: any) => ({
        limit: (n: number) => ({
          get: async () => {
            const source = colName === 'news'
              ? Array.from(mockDbState.news.entries()).map(([id, data]) => ({ id, data }))
              : mockDbState.auditLogs.map(l => ({ id: l.id, data: l }));
            const matches = source
              .filter(({ data }) => (op === '==' ? data[field] === value : false))
              .slice(0, n)
              .map(({ id, data }) => ({
                id,
                ref: makeDocRef(colName, id),
                data: () => ({ ...data }),
              }));
            return {
              empty: matches.length === 0,
              size: matches.length,
              docs: matches,
              forEach: (cb: (d: any) => void) => matches.forEach(cb),
            };
          },
        }),
      }),
      orderBy: () => ({
        limit: (n: number) => ({
          get: async () => {
            const source = colName === 'news'
              ? Array.from(mockDbState.news.entries()).map(([id, data]) => ({ id, data }))
              : [...mockDbState.auditLogs].reverse().map(l => ({ id: l.id, data: l }));
            const docs = source.slice(0, n).map(({ id, data }) => ({
              id,
              ref: makeDocRef(colName, id),
              data: () => ({ ...data }),
            }));
            return {
              empty: docs.length === 0,
              size: docs.length,
              docs,
              forEach: (cb: (d: any) => void) => docs.forEach(cb),
            };
          },
        }),
      }),
      limit: (n: number) => ({
        get: async () => {
          const source = colName === 'news'
            ? Array.from(mockDbState.news.entries()).map(([id, data]) => ({ id, data }))
            : mockDbState.auditLogs.map(l => ({ id: l.id, data: l }));
          const docs = source.slice(0, n).map(({ id, data }) => ({
            id,
            ref: makeDocRef(colName, id),
            data: () => ({ ...data }),
          }));
          return {
            empty: docs.length === 0,
            size: docs.length,
            docs,
            forEach: (cb: (d: any) => void) => docs.forEach(cb),
          };
        },
      }),
    }),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        delete: (ref: any) => ops.push(() => { mockDbState.news.delete(ref.id); }),
        commit: async () => ops.forEach(fn => fn()),
      };
    },
  };
}

vi.mock('./firebaseAdmin.js', () => ({
  initializeFirebaseAdmin: vi.fn(),
  getAdminDb: vi.fn(() => makeMockAdminDb()),
  requireAdminDb: vi.fn(() => makeMockAdminDb()),
  getAdminInitStatus: vi.fn(() => ({ initialized: true })),
  isAdminUnavailableError: vi.fn(() => false),
  sendAdminUnavailable: vi.fn(),
  isInvalidIdTokenError: vi.fn(() => false),
  verifyFirebaseIdToken: vi.fn(),
  extractBearerToken: vi.fn(() => null),
  AdminTimestamp: { now: () => ({ seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 }) },
}));

import { handleAdminNewsAction } from './server.js';

function createRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: any) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

const VERIFIED_ADMIN = {
  uid: 'admin-uid-verified',
  email: 'verified-admin@campusai.com.ng',
  role: 'Super Admin',
  isAdmin: true,
};

describe('Phase 3B Server CMS Workflow, Conflict Protection & Audit Trail', () => {
  beforeEach(() => {
    mockDbState.news.clear();
    mockDbState.auditLogs.length = 0;
    mockDbState.idCounter = 1;
  });

  it('creates a draft strictly hidden from public and ignores spoofed client admin identity', async () => {
    const req = {
      authUser: VERIFIED_ADMIN,
      body: {
        action: 'create_draft',
        news: {
          title: 'UNILAG 2026 Draft Screening Guide',
          category: 'jamb',
          excerpt: 'Draft excerpt',
          fullContent: 'Draft body text',
          approvedBy: 'spoofed-attacker@evil.com',
          lastEditedBy: 'spoofed-attacker@evil.com',
          isLive: true,
          status: 'published',
        },
      },
    };
    const res = createRes();
    await handleAdminNewsAction(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const saved = mockDbState.news.get(res.body.id)!;
    expect(saved.isLive).toBe(false);
    expect(saved.status).toBe('draft');
    expect(saved.category).toBe('JAMB');
    expect(saved.approvedBy).toBeUndefined();
    expect(saved.lastEditedBy).toBe(VERIFIED_ADMIN.email);
    expect(isNewsArticlePubliclyVisible(saved)).toBe(false);

    expect(mockDbState.auditLogs).toHaveLength(1);
    expect(mockDbState.auditLogs[0]).toMatchObject({
      articleId: res.body.id,
      action: 'create_draft',
      previousStatus: 'none',
      newStatus: 'draft',
      adminUid: VERIFIED_ADMIN.uid,
      adminEmail: VERIFIED_ADMIN.email,
    });
  });

  it('prevents duplicate slugs on draft creation / publishing', async () => {
    mockDbState.news.set('existing-1', {
      id: 'existing-1',
      slug: 'duplicate-headline-test',
      title: 'Duplicate Headline Test',
      isLive: false,
      status: 'draft',
    });
    const res = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: {
        action: 'create_draft',
        news: { title: 'Duplicate Headline Test', slug: 'duplicate-headline-test' },
      },
    }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DUPLICATE_SLUG');
  });

  it('rejects unsafe SSRF/XSS URLs on sourceUrl and image fields', async () => {
    for (const badUrl of ['javascript:alert(1)', 'http://127.0.0.1/secret', 'http://169.254.169.254/latest/meta-data']) {
      const res = createRes();
      await handleAdminNewsAction({
        authUser: VERIFIED_ADMIN,
        body: {
          action: 'create_draft',
          news: { title: 'Unsafe URL Test', sourceUrl: badUrl },
        },
      }, res);
      expect(res.statusCode).toBe(400);
    }
  });

  it('preserves status when editing both drafts and published articles', async () => {
    mockDbState.news.set('draft-1', {
      id: 'draft-1',
      slug: 'draft-one',
      title: 'Draft One',
      excerpt: 'Summary',
      fullContent: 'Body',
      category: 'JAMB',
      isLive: false,
      status: 'draft',
    });
    const draftRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: {
        action: 'update',
        id: 'draft-1',
        updates: { title: 'Draft One Edited', isLive: true, status: 'published' },
      },
    }, draftRes);
    expect(draftRes.statusCode).toBe(200);
    expect(mockDbState.news.get('draft-1')!.isLive).toBe(false);
    expect(mockDbState.news.get('draft-1')!.status).toBe('draft');
    expect(mockDbState.news.get('draft-1')!.title).toBe('Draft One Edited');

    mockDbState.news.set('pub-1', {
      id: 'pub-1',
      slug: 'pub-one',
      title: 'Published One',
      excerpt: 'Summary',
      fullContent: 'Body',
      category: 'Admission',
      isLive: true,
      status: 'published',
    });
    const pubRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: {
        action: 'update',
        id: 'pub-1',
        updates: { title: 'Published One Edited', isLive: false, status: 'draft' },
      },
    }, pubRes);
    expect(pubRes.statusCode).toBe(200);
    expect(mockDbState.news.get('pub-1')!.isLive).toBe(true);
    expect(mockDbState.news.get('pub-1')!.status).toBe('published');
  });

  it('supports draft -> pending_review -> approved/published workflow with audit trail', async () => {
    mockDbState.news.set('wf-1', {
      id: 'wf-1',
      slug: 'wf-one',
      title: 'Workflow Article',
      excerpt: 'Complete excerpt',
      fullContent: 'Complete verified content',
      category: 'JAMB',
      isLive: false,
      status: 'draft',
    });

    const revRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'submit_review', id: 'wf-1' },
    }, revRes);
    expect(revRes.statusCode).toBe(200);
    expect(mockDbState.news.get('wf-1')!.status).toBe('pending_review');
    expect(isNewsArticlePubliclyVisible(mockDbState.news.get('wf-1'))).toBe(false);

    const pubRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'approve_publish', id: 'wf-1' },
    }, pubRes);
    expect(pubRes.statusCode).toBe(200);
    const published = mockDbState.news.get('wf-1')!;
    expect(published.isLive).toBe(true);
    expect(published.status).toBe('published');
    expect(published.approvedBy).toBe(VERIFIED_ADMIN.email);
    expect(isNewsArticlePubliclyVisible(published)).toBe(true);
    expect(mockDbState.auditLogs.map(l => l.action)).toEqual(['submit_review', 'approve_publish']);
  });

  it('schedules, blocks early public access, rejects past schedule, and cancels schedule', async () => {
    mockDbState.news.set('sched-1', {
      id: 'sched-1',
      slug: 'sched-one',
      title: 'Scheduled Article',
      excerpt: 'Summary',
      fullContent: 'Body',
      category: 'Admission',
      isLive: false,
      status: 'draft',
    });

    const pastRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'schedule', id: 'sched-1', publishAt: new Date(Date.now() - 60_000).toISOString() },
    }, pastRes);
    expect(pastRes.statusCode).toBe(400);

    const futureIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const schedRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'schedule', id: 'sched-1', publishAt: futureIso },
    }, schedRes);
    expect(schedRes.statusCode).toBe(200);
    const scheduled = mockDbState.news.get('sched-1')!;
    expect(scheduled.status).toBe('scheduled');
    expect(isNewsArticlePubliclyVisible(scheduled, { now: Date.now() })).toBe(false);
    expect(isNewsArticlePubliclyVisible(scheduled, { now: Date.now() + 3 * 3600_000 })).toBe(true);

    const cancelRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'cancel_schedule', id: 'sched-1' },
    }, cancelRes);
    expect(cancelRes.statusCode).toBe(200);
    expect(mockDbState.news.get('sched-1')!.status).toBe('draft');
    expect(mockDbState.news.get('sched-1')!.isLive).toBe(false);
  });

  it('protects all 63 conflicted records (isLive: true + status: draft) and requires explicit confirmation', async () => {
    for (let i = 1; i <= 63; i++) {
      mockDbState.news.set(`conflict-${i}`, {
        id: `conflict-${i}`,
        slug: `conflict-article-${i}`,
        title: `Conflicted Record #${i}`,
        excerpt: `Excerpt #${i}`,
        fullContent: `Content #${i}`,
        category: 'JAMB',
        isLive: true,
        status: 'draft',
      });
    }

    // Attempt unconfirmed approve_publish -> must fail 409
    const blockedApprove = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'approve_publish', id: 'conflict-1' },
    }, blockedApprove);
    expect(blockedApprove.statusCode).toBe(409);
    expect(blockedApprove.body.code).toBe('CONFLICT_CONFIRMATION_REQUIRED');
    expect(hasNewsStatusConflict(mockDbState.news.get('conflict-1'))).toBe(true);

    // Attempt unconfirmed resolve_conflict publish -> must fail 409
    const blockedResolve = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'resolve_conflict', id: 'conflict-1', resolution: 'publish' },
    }, blockedResolve);
    expect(blockedResolve.statusCode).toBe(409);
    expect(mockDbState.news.get('conflict-1')!.status).toBe('draft');

    // Explicit confirmation succeeds and records admin identity + note + timestamp
    const confirmedRes = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: {
        action: 'resolve_conflict',
        id: 'conflict-1',
        resolution: 'publish',
        confirmConflictResolution: true,
        note: 'Verified against official circular',
      },
    }, confirmedRes);
    expect(confirmedRes.statusCode).toBe(200);
    const resolved = mockDbState.news.get('conflict-1')!;
    expect(resolved.status).toBe('published');
    expect(resolved.lastConflictResolution.resolvedBy).toBe(VERIFIED_ADMIN.email);
    expect(resolved.lastConflictResolution.note).toBe('Verified against official circular');

    // Remaining 62 conflicted records remain completely untouched
    const untouchedCount = Array.from(mockDbState.news.values()).filter(hasNewsStatusConflict).length;
    expect(untouchedCount).toBe(62);
  });

  it('rejects non-admin execution without verified admin identity', async () => {
    const res = createRes();
    await handleAdminNewsAction({
      authUser: { uid: 'user-1', email: 'student@example.com', isAdmin: false },
      body: { action: 'approve_publish', id: 'any' },
    }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.success).toBe(false);
  });

  it('returns bounded audit logs via get_audit_logs', async () => {
    mockDbState.auditLogs.push({
      id: 'log-1',
      articleId: 'a-1',
      articleSlug: 'a-one',
      adminUid: VERIFIED_ADMIN.uid,
      adminEmail: VERIFIED_ADMIN.email,
      action: 'archive',
      previousStatus: 'published',
      newStatus: 'archived',
      timestamp: new Date().toISOString(),
    });
    const res = createRes();
    await handleAdminNewsAction({
      authUser: VERIFIED_ADMIN,
      body: { action: 'get_audit_logs', limitCount: 10 },
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.logs).toHaveLength(1);
    expect(res.body.logs[0].adminEmail).toBe(VERIFIED_ADMIN.email);
  });
});
