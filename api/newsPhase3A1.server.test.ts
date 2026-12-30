// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { injectSEOWithStatus, clearSeoCache } from './seo.js';

vi.mock('./firebaseAdmin.js', () => ({
  initializeFirebaseAdmin: vi.fn(),
  getAdminDb: vi.fn(() => null),
  requireAdminDb: vi.fn(),
  getAdminInitStatus: vi.fn(() => ({ initialized: false })),
  isAdminUnavailableError: vi.fn(() => false),
  sendAdminUnavailable: vi.fn(),
  isInvalidIdTokenError: vi.fn(() => false),
  verifyFirebaseIdToken: vi.fn(),
  extractBearerToken: vi.fn(() => null),
  AdminTimestamp: { now: () => ({ seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 }) },
}));

import { filterPublicNewsSearchDocs } from './server.js';

const BASE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Default Title</title>
  <meta name="description" content="Default description" />
  <link rel="canonical" href="https://campusai.com.ng/" />
  <script type="application/ld+json">{"@context":"https://schema.org"}</script>
</head>
<body>
  <noscript>Enable JavaScript</noscript>
  <div id="root"><div class="preloader">Loading...</div></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>`;

function createFullScanMockAdminDb(articleMap: Record<string, any>) {
  const getDoc = async (slug: string) => {
    const found = articleMap[slug];
    return { exists: Boolean(found), id: slug, data: () => found };
  };
  return {
    collection: (name: string) => {
      if (name !== 'news') throw new Error(`Unexpected collection: ${name}`);
      return {
        doc: (slug: string) => ({ get: () => getDoc(slug) }),
        where: (_field: string, _op: string, value: string) => ({
          limit: () => ({
            get: async () => {
              const matched = Object.entries(articleMap).filter(
                ([id, item]) => id === value || item?.slug === value || item?.id === value
              );
              if (matched.length === 0) return { empty: true, docs: [] };
              const [id, data] = matched[0];
              return { empty: false, docs: [{ id, data: () => data }] };
            },
          }),
        }),
        limit: (n: number) => ({
          get: async () => {
            const entries = Object.entries(articleMap)
              .slice(0, n)
              .map(([id, data]) => ({ id, data: () => data }));
            return {
              empty: entries.length === 0,
              docs: entries,
              forEach: (cb: (d: any) => void) => entries.forEach(cb),
            };
          },
        }),
        get: async () => {
          const entries = Object.entries(articleMap)
            .map(([id, data]) => ({ id, data: () => data }));
          return {
            empty: entries.length === 0,
            docs: entries,
            forEach: (cb: (d: any) => void) => entries.forEach(cb),
          };
        },
        orderBy: (field: string) => ({
          limit: (n: number) => ({
            get: async () => {
              // Simulate Firestore orderBy exclusion of docs missing `createdAt`
              const entries = Object.entries(articleMap)
                .filter(([, data]) => data?.[field] !== undefined && data?.[field] !== null)
                .slice(0, n)
                .map(([id, data]) => ({ id, data: () => data }));
              return {
                empty: entries.length === 0,
                docs: entries,
                forEach: (cb: (d: any) => void) => entries.forEach(cb),
              };
            },
          }),
        }),
      };
    },
  };
}

describe('Phase 3A.1 Server Edge Cases: SSR Scans, Scheduled 404 Cache, & Search Sorting', () => {
  beforeEach(() => {
    clearSeoCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('/news SSR scans collection without orderBy exclusion, including missing-createdAt articles newest-first and hiding conflicts', async () => {
    const now = Date.now();
    const olderIso = new Date(now - 3 * 86400_000).toISOString();
    const newestIso = new Date(now - 30 * 60_000).toISOString();

    const adminDb = createFullScanMockAdminDb({
      'older-with-createdat': {
        id: 'older-with-createdat',
        slug: 'older-with-createdat',
        title: 'Older Article With CreatedAt',
        category: 'Admission',
        date: olderIso,
        createdAt: olderIso,
        isLive: true,
        status: 'published',
      },
      'newest-missing-createdat': {
        id: 'newest-missing-createdat',
        slug: 'newest-missing-createdat',
        title: 'Newest Live Report Missing CreatedAt',
        category: 'JAMB',
        date: newestIso,
        // Deliberately missing createdAt!
        isLive: true,
        status: 'published',
      },
      'conflicted-draft-item': {
        id: 'conflicted-draft-item',
        slug: 'conflicted-draft-item',
        title: 'Contradictory Conflicted Draft Must Be Hidden',
        category: 'JAMB',
        date: newestIso,
        createdAt: newestIso,
        isLive: true,
        status: 'draft',
      },
    });

    const result = await injectSEOWithStatus(BASE_HTML, '/news', adminDb, null);
    expect(result.statusCode).toBe(200);
    expect(result.html).toContain('Newest Live Report Missing CreatedAt');
    expect(result.html).toContain('Older Article With CreatedAt');
    expect(result.html).not.toContain('Contradictory Conflicted Draft Must Be Hidden');

    const posNewest = result.html.indexOf('Newest Live Report Missing CreatedAt');
    const posOlder = result.html.indexOf('Older Article With CreatedAt');
    expect(posNewest).toBeGreaterThan(-1);
    expect(posNewest).toBeLessThan(posOlder);
  });

  it('does NOT pin a 10-minute 404 cache across a scheduled publishAt release boundary', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-30T12:00:00.000Z').getTime();
    vi.setSystemTime(baseTime);

    const publishAtTime = new Date(baseTime + 10_000).toISOString(); // releases in 10s
    const adminDb = createFullScanMockAdminDb({
      'scheduled-boundary-article': {
        id: 'scheduled-boundary-article',
        slug: 'scheduled-boundary-article',
        title: 'Scheduled Boundary Release Notice',
        category: 'JAMB',
        excerpt: 'Goes live cleanly right at publishAt.',
        date: publishAtTime,
        publishAt: publishAtTime,
        isLive: true,
        status: 'scheduled',
      },
    });

    // Request 5 seconds before publishAt -> must return HTTP 404
    const beforeRelease = await injectSEOWithStatus(
      BASE_HTML,
      '/news/scheduled-boundary-article',
      adminDb,
      null
    );
    expect(beforeRelease.statusCode).toBe(404);
    expect(beforeRelease.html).not.toContain('Scheduled Boundary Release Notice');

    // Advance clock 15 seconds past publishAt (well within old 10-min cache TTL!)
    vi.setSystemTime(baseTime + 15_000);

    // Next request immediately sees HTTP 200 without waiting 10 minutes!
    const afterRelease = await injectSEOWithStatus(
      BASE_HTML,
      '/news/scheduled-boundary-article',
      adminDb,
      null
    );
    expect(afterRelease.statusCode).toBe(200);
    expect(afterRelease.html).toContain('Scheduled Boundary Release Notice');
  });

  it('filterPublicNewsSearchDocs includes missing-date articles with valid createdAt, sorts newest-first across mixed dates, and excludes conflicts', () => {
    const now = new Date('2026-12-30T12:00:00.000Z').getTime();
    const tNewest = new Date(now - 10 * 60_000);
    const tMiddle = new Date(now - 120 * 60_000);
    const tOldest = new Date(now - 48 * 3600_000);

    const docs = [
      {
        id: 'oldest-iso',
        data: {
          slug: 'jamb-oldest-iso',
          title: 'JAMB Oldest ISO Update',
          category: 'JAMB',
          date: tOldest.toISOString(),
          isLive: true,
        },
      },
      {
        id: 'newest-missing-date',
        data: {
          slug: 'jamb-newest-missing-date',
          title: 'JAMB Newest Update Missing Explicit Date',
          category: 'JAMB',
          // missing explicit `date` — relies on Firestore map `createdAt`
          createdAt: { seconds: Math.floor(tNewest.getTime() / 1000), nanoseconds: 0 },
          isLive: true,
          status: 'published',
        },
      },
      {
        id: 'middle-todate',
        data: {
          slug: 'jamb-middle-todate',
          title: 'JAMB Middle Update With Timestamp',
          category: 'JAMB',
          date: { toDate: () => tMiddle, toMillis: () => tMiddle.getTime() },
          isLive: true,
        },
      },
      {
        id: 'conflict-hidden',
        data: {
          slug: 'jamb-conflict-hidden',
          title: 'JAMB Conflicted Draft Record',
          category: 'JAMB',
          date: tNewest.toISOString(),
          isLive: true,
          status: 'draft',
        },
      },
    ];

    const matches = filterPublicNewsSearchDocs(docs, ['jamb'], now);
    expect(matches.map((m: any) => m.url)).toEqual([
      '/news/jamb-newest-missing-date',
      '/news/jamb-middle-todate',
      '/news/jamb-oldest-iso',
    ]);
  });
});
