import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import fs from 'node:fs';
import path from 'node:path';

// ─── Shared mutable Firestore test store ────────────────────────────────────
interface MockDocEntry {
  id: string;
  data: Record<string, any>;
}

const mockStore: {
  newsDocs: MockDocEntry[];
  failFirestore: boolean;
  failProxy: boolean;
  lastLimitSeen: number | null;
} = {
  newsDocs: [],
  failFirestore: false,
  failProxy: false,
  lastLimitSeen: null,
};

vi.mock('axios', () => ({
  default: {
    post: vi.fn(async (url: string, body?: any) => {
      if (mockStore.failProxy) {
        throw new Error('Request failed with status code 500');
      }
      if (typeof url === 'string' && url.includes('/api/fstore-query')) {
        return {
          data: {
            success: true,
            data: mockStore.newsDocs.map(d => ({ id: d.id, ...d.data })),
          },
        };
      }
      return { data: { success: true } };
    }),
    get: vi.fn().mockRejectedValue(new Error('offline in test')),
  },
}));

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    collection: (_db: any, colName: string) => ({ __colName: colName }),
    doc: (_db: any, colName: string, id: string) => ({ __colName: colName, __id: id }),
    limit: (n: number) => ({ __type: 'limit', n }),
    where: (field: string, op: string, value: any) => ({ __type: 'where', field, op, value }),
    orderBy: (field: string, dir?: string) => ({ __type: 'orderBy', field, dir: dir || 'asc' }),
    startAfter: (val: any) => ({ __type: 'startAfter', val }),
    query: (base: any, ...constraints: any[]) => ({ base, constraints }),
    getDoc: async (docRef: any) => {
      if (mockStore.failFirestore) throw new Error('Simulated Firestore getDoc offline error');
      if (docRef?.__colName === 'news') {
        const hit = mockStore.newsDocs.find(d => d.id === docRef.__id || d.data?.slug === docRef.__id);
        return {
          exists: () => Boolean(hit),
          id: docRef.__id,
          data: () => hit?.data,
        };
      }
      return { exists: () => false, id: docRef?.__id || '', data: () => undefined };
    },
    getDocs: async (q: any) => {
      if (mockStore.failFirestore) throw new Error('Simulated Firestore getDocs offline error');
      const colName = q?.base?.__colName || q?.__colName || 'news';
      if (colName !== 'news') {
        return { empty: true, size: 0, docs: [], forEach: () => {} };
      }

      const constraints: any[] = Array.isArray(q?.constraints) ? q.constraints : [];
      const orderC = constraints.find(c => c.__type === 'orderBy');
      const whereCs = constraints.filter(c => c.__type === 'where');
      const limitC = constraints.find(c => c.__type === 'limit');
      mockStore.lastLimitSeen = limitC?.n ?? null;

      let rows = [...mockStore.newsDocs];
      for (const wc of whereCs) {
        if (wc.op === '==') {
          rows = rows.filter(r => r.data?.[wc.field] === wc.value);
        }
      }
      if (orderC) {
        rows.sort((a, b) => {
          const valA = a.data[orderC.field] || a.data.date || a.data.createdAt || 0;
          const valB = b.data[orderC.field] || b.data.date || b.data.createdAt || 0;
          const ta = typeof valA?.toMillis === 'function' ? valA.toMillis() : (valA?.seconds ? valA.seconds * 1000 : Date.parse(String(valA)) || 0);
          const tb = typeof valB?.toMillis === 'function' ? valB.toMillis() : (valB?.seconds ? valB.seconds * 1000 : Date.parse(String(valB)) || 0);
          return orderC.dir === 'desc' ? tb - ta : ta - tb;
        });
      }
      if (limitC?.n) {
        rows = rows.slice(0, limitC.n);
      }

      const docSnaps = rows.map(r => ({
        id: r.id,
        exists: () => true,
        data: () => r.data,
      }));
      return {
        empty: docSnaps.length === 0,
        size: docSnaps.length,
        docs: docSnaps,
        forEach: (cb: (d: any) => void) => docSnaps.forEach(cb),
      };
    },
  };
});

// Isolate child non-target UI components during component integration checks
vi.mock('../components/AdUnit', () => ({ default: () => null }));
vi.mock('../components/ArticleImagesUploader', () => ({ ArticleImagesUploader: () => null }));
vi.mock('../components/OfficialPdfDownloadCard', () => ({ OfficialPdfDownloadCard: () => null }));
vi.mock('../components/QuotaModal', () => ({ default: () => null }));
vi.mock('../components/InlineNewsFeedbackWidget', () => ({ default: () => null }));
vi.mock('../services/geminiService', () => ({
  fetchLiveNews: vi.fn().mockResolvedValue([]),
  smartSearchAndVerifyNews: vi.fn().mockResolvedValue({ verified: false }),
  expandNewsArticle: vi.fn().mockResolvedValue(null),
}));
vi.mock('../services/userService', () => ({
  getLocalProfile: () => ({ is_premium: false, daily_requests: 0 }),
}));
vi.mock('../contexts/AdminContext', () => ({
  useAdminRole: () => ({ isAdmin: false, role: null }),
}));

import { MOCK_NEWS } from '../constants';
import {
  hasNewsStatusConflict,
  normalizeNewsDate,
  isNewsArticlePubliclyVisible,
} from '../utils/newsNormalization';
import {
  getCloudNews,
  getCloudNewsCount,
  getNewsItemBySlug,
  clearNewsCache,
  getLastCloudNewsError,
} from './dbService';
import NewsGrid from '../components/NewsGrid';
import TopNewsCarousel from '../components/TopNewsCarousel';
import SideNewsWidget from '../components/SideNewsWidget';
import ContextualNewsRail from '../components/ContextualNewsRail';
import NewsRouteResolver from '../components/NewsRouteResolver';

describe('Phase 3A.1: Edge-Case Corrections & Legacy Content Protection', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    clearNewsCache();
    mockStore.newsDocs = [];
    mockStore.failFirestore = false;
    mockStore.failProxy = false;
    mockStore.lastLimitSeen = null;

    globalThis.fetch = vi.fn(async (input: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/fstore-query')) {
        if (mockStore.failProxy) {
          return new Response(JSON.stringify({ error: 'Proxy error' }), { status: 500 });
        }
        return new Response(
          JSON.stringify({
            success: true,
            docs: mockStore.newsDocs.map(d => ({ id: d.id, ...d.data })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as any;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
  });

  describe('1. Normalization & Conflict Detection', () => {
    it('detects contradictory isLive: true + non-public status records', () => {
      expect(hasNewsStatusConflict({ isLive: true, status: 'draft' })).toBe(true);
      expect(hasNewsStatusConflict({ isLive: true, status: 'pending' })).toBe(true);
      expect(hasNewsStatusConflict({ isLive: true, status: 'pending_review' })).toBe(true);
      expect(hasNewsStatusConflict({ isLive: true, status: 'archived' })).toBe(true);
      expect(hasNewsStatusConflict({ isLive: false, status: 'draft' })).toBe(false);
      expect(hasNewsStatusConflict({ isLive: true, status: 'published' })).toBe(false);
      expect(hasNewsStatusConflict({ isLive: true })).toBe(false);
    });

    it('rejects conflicting isLive: true + status: draft from public visibility', () => {
      const conflicted = {
        id: 'conflict-1',
        slug: 'conflict-draft-article',
        title: 'Conflicted Draft Article',
        isLive: true,
        status: 'draft',
        date: new Date(Date.now() - 3600_000).toISOString(),
      };
      expect(isNewsArticlePubliclyVisible(conflicted)).toBe(false);
    });

    it('parses numeric Unix seconds cleanly alongside epoch milliseconds in normalizeNewsDate', () => {
      const sec = 1700000000; // 2023-11-14T22:13:20.000Z
      const parsedSec = normalizeNewsDate(sec);
      expect(parsedSec.isValid).toBe(true);
      expect(parsedSec.timestampMs).toBe(sec * 1000);
      expect(parsedSec.dateOnly).toBe('2023-11-14');

      const parsedMs = normalizeNewsDate(sec * 1000);
      expect(parsedMs.isValid).toBe(true);
      expect(parsedMs.timestampMs).toBe(sec * 1000);
    });
  });

  describe('2. Archive Scale (> 1,000), Missing createdAt, Mixed Timestamps & Cache Starvation', () => {
    it('loads >1,000 eligible records without limit=30 cache starvation or missing-createdAt exclusions', async () => {
      const baseNow = Date.now() - 3600_000;
      const docs: MockDocEntry[] = [];

      // Create 1,100 eligible live records with mixed timestamp shapes:
      // - 30 records deliberately MISSING createdAt (like the 26 legacy live records)
      // - 300 records with Firestore { seconds, nanoseconds }
      // - 300 records with Timestamp-like .toDate()
      // - Remaining records with ISO string timestamps
      // Give the newest 5 records MISSING createdAt AND older 1,070 records older dates
      // Make at least 120 items belong to 'JAMB' (none in the first 30 createdAt docs if needed)
      for (let i = 0; i < 1100; i++) {
        const tsMs = baseNow - i * 60_000;
        const iso = new Date(tsMs).toISOString();
        const isMissingCreatedAt = i < 30;
        let createdAt: any = iso;
        if (isMissingCreatedAt) {
          createdAt = undefined;
        } else if (i % 3 === 0) {
          createdAt = { seconds: Math.floor(tsMs / 1000), nanoseconds: 0 };
        } else if (i % 3 === 1) {
          createdAt = { toDate: () => new Date(tsMs), toMillis: () => tsMs };
        }

        const docData: Record<string, any> = {
          slug: `eligible-news-${i}`,
          title: `Verified Campus Bulletin #${i}`,
          category: i >= 50 && i < 170 ? 'JAMB' : 'Admission',
          excerpt: `Official report #${i}`,
          fullContent: `Verified content body #${i}`,
          date: iso,
          isLive: true,
          status: 'published',
        };
        if (createdAt !== undefined) {
          docData.createdAt = createdAt;
        }
        docs.push({ id: `eligible-${i}`, data: docData });
      }

      // Add 15 drafts, 10 conflicts (isLive: true + status: 'draft'), and 5 future articles
      for (let d = 0; d < 15; d++) {
        docs.push({
          id: `draft-${d}`,
          data: {
            slug: `hidden-draft-${d}`,
            title: `Hidden Draft Report #${d}`,
            category: 'JAMB',
            date: new Date(baseNow).toISOString(),
            createdAt: new Date(baseNow).toISOString(),
            isLive: false,
            status: 'draft',
          },
        });
      }
      for (let c = 0; c < 10; c++) {
        docs.push({
          id: `conflict-${c}`,
          data: {
            slug: `conflicted-draft-${c}`,
            title: `Conflicted Draft Report #${c}`,
            category: 'JAMB',
            date: new Date(baseNow).toISOString(),
            createdAt: new Date(baseNow).toISOString(),
            isLive: true,
            status: 'draft',
          },
        });
      }
      for (let f = 0; f < 5; f++) {
        docs.push({
          id: `future-${f}`,
          data: {
            slug: `future-embargo-${f}`,
            title: `Future Embargo Report #${f}`,
            category: 'JAMB',
            date: new Date(Date.now() + 86400_000).toISOString(),
            publishAt: new Date(Date.now() + 86400_000).toISOString(),
            isLive: true,
            status: 'scheduled',
          },
        });
      }

      mockStore.newsDocs = docs;

      // Simulate App.tsx initial prefetch with limit=30 FIRST
      const appInitial = await getCloudNews(false, false, undefined, undefined, 30);
      expect(appInitial.length).toBe(30);
      // The first 30 sorted chronologically MUST include the 30 missing-createdAt articles (newest tsMs)
      expect(appInitial.some(a => a.slug === 'eligible-news-0')).toBe(true);
      expect(appInitial.some(a => a.slug === 'eligible-news-29')).toBe(true);

      // Simulate NewsGrid immediately requesting 100 items on warm cache (must NOT be starved at 30!)
      const gridFirstPage = await getCloudNews(false, false, undefined, undefined, 100);
      expect(gridFirstPage.length).toBe(100);
      expect(gridFirstPage.some(a => (a.slug || '').startsWith('hidden-draft-'))).toBe(false);
      expect(gridFirstPage.some(a => (a.slug || '').startsWith('conflicted-draft-'))).toBe(false);
      expect(gridFirstPage.some(a => (a.slug || '').startsWith('future-embargo-'))).toBe(false);

      // Verify accurate public archive counts (total & per-category, excluding drafts/conflicts/future)
      const totalCount = await getCloudNewsCount();
      expect(totalCount).toBe(1100);
      const jambCount = await getCloudNewsCount('JAMB');
      expect(jambCount).toBe(120);

      // Paginate through all 1,100 eligible articles using __offset without gaps or duplicates
      const seenSlugs = new Set<string>();
      for (let offset = 0; offset < 1100; offset += 250) {
        const page = await getCloudNews(false, false, undefined, { __offset: offset }, 250);
        for (const item of page) {
          expect(seenSlugs.has(item.slug!)).toBe(false);
          seenSlugs.add(item.slug!);
        }
      }
      expect(seenSlugs.size).toBe(1100);
    });
  });

  describe('3. Complete Removal of MOCK_NEWS Fallbacks in Public Paths', () => {
    const sampleMockSlugs = MOCK_NEWS.slice(0, 5).map(m => m.slug || m.id);
    const sampleMockTitles = MOCK_NEWS.slice(0, 5).map(m => m.title);

    it('returns empty array and sets error state when cloud & proxy fail — never falls back to MOCK_NEWS', async () => {
      mockStore.failFirestore = true;
      mockStore.failProxy = true;

      const items = await getCloudNews(false, false, undefined, undefined, 30);
      expect(items).toEqual([]);
      expect(getLastCloudNewsError()).toBeTruthy();

      const count = await getCloudNewsCount();
      expect(count).toBe(0);

      const mockBySlug = await getNewsItemBySlug(sampleMockSlugs[0] || 'mock-slug');
      expect(mockBySlug).toBeNull();
    });

    it('NewsGrid renders Retry error UI (never MOCK_NEWS and never "All 0 reports") when cloud fails', async () => {
      mockStore.failFirestore = true;
      mockStore.failProxy = true;

      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/news']}>
            <NewsGrid user={null} onReadArticle={() => {}} onLoginRequest={() => {}} />
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/Try Again/i)).toBeTruthy();
      });

      const text = document.body.textContent || '';
      expect(text).not.toContain('All 0 reports');
      for (const mockTitle of sampleMockTitles) {
        expect(text).not.toContain(mockTitle);
      }
    });

    it('NewsGrid renders clean empty state (never MOCK_NEWS) when archive has 0 public articles', async () => {
      mockStore.newsDocs = [
        {
          id: 'only-draft',
          data: {
            slug: 'only-draft-doc',
            title: 'Only Draft Doc',
            category: 'JAMB',
            isLive: true,
            status: 'draft',
            date: new Date().toISOString(),
          },
        },
      ];

      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/news']}>
            <NewsGrid user={null} onReadArticle={() => {}} onLoginRequest={() => {}} />
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/No Published Articles in This Feed Yet/i)).toBeTruthy();
      });

      const text = document.body.textContent || '';
      for (const mockTitle of sampleMockTitles) {
        expect(text).not.toContain(mockTitle);
      }
    });

    it('TopNewsCarousel, SideNewsWidget, and ContextualNewsRail render nothing (no MOCK_NEWS) when cloud is empty', async () => {
      mockStore.newsDocs = [];

      render(
        <MemoryRouter>
          <TopNewsCarousel onReadArticle={() => {}} />
          <SideNewsWidget onReadArticle={() => {}} />
          <ContextualNewsRail onReadArticle={() => {}} />
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(document.body.textContent || '').not.toContain(sampleMockTitles[0]);
      });

      const text = document.body.textContent || '';
      for (const mockTitle of sampleMockTitles) {
        expect(text).not.toContain(mockTitle);
      }
    });
  });

  describe('4. Admin Preview Integrity on Conflicted/Draft Slugs (NewsRouteResolver)', () => {
    it('blocks unauthenticated/non-admin visitors with 404 while letting authenticated admins preview with status banner', async () => {
      mockStore.newsDocs = [
        {
          id: 'conflict-admin-preview',
          data: {
            slug: 'admin-conflict-preview-slug',
            title: 'Sensitive Conflicted Draft Notice',
            category: 'Admission',
            excerpt: 'Internal verification draft.',
            fullContent: 'Confidential draft body content for admin verification only.',
            isLive: true,
            status: 'draft',
            date: new Date(Date.now() - 3600_000).toISOString(),
          },
        },
      ];

      // 1. Regular visitor sees 404 and NO confidential draft content
      const { unmount } = render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/news/admin-conflict-preview-slug']}>
            <Routes>
              <Route
                path="/news/:slug"
                element={
                  <NewsRouteResolver
                    user={null}
                    isAuthorizedAdmin={false}
                    news={[]}
                    setIsAuthModalOpen={() => {}}
                    closeArticle={() => {}}
                    openArticle={() => {}}
                  />
                }
              />
            </Routes>
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/Article Not Found/i)).toBeTruthy();
      });
      expect(document.body.textContent || '').not.toContain('Confidential draft body content');
      unmount();

      // 2. Authenticated admin sees article + explicit admin status banner
      clearNewsCache();
      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/news/admin-conflict-preview-slug']}>
            <Routes>
              <Route
                path="/news/:slug"
                element={
                  <NewsRouteResolver
                    user={{ uid: 'admin-1', email: 'admin@campusai.com.ng' }}
                    isAuthorizedAdmin={true}
                    news={[]}
                    setIsAuthModalOpen={() => {}}
                    closeArticle={() => {}}
                    openArticle={() => {}}
                  />
                }
              />
            </Routes>
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId('admin-article-status-banner')).toBeTruthy();
      });
      expect(document.body.textContent || '').toContain('Sensitive Conflicted Draft Notice');
      expect(document.body.textContent || '').toContain('Status Conflict (isLive: true, status: "draft")');
    });
  });

  describe('5. Static Sitemap Hygiene', () => {
    it('public/sitemap.xml and public/news-sitemap.xml contain zero MOCK_NEWS-only or known draft/conflicted slugs', () => {
      const sitemapXml = fs.readFileSync(path.resolve(process.cwd(), 'public/sitemap.xml'), 'utf8');
      const newsSitemapXml = fs.readFileSync(path.resolve(process.cwd(), 'public/news-sitemap.xml'), 'utf8');

      // Spot-check sample MOCK_NEWS-only IDs/slugs (including legacy mock slugs)
      expect(sitemapXml).not.toContain('/news/1</loc>');

      // Spot-check known conflicted draft slugs previously leaked in news-sitemap.xml
      const knownIneligible = [
        'ebsu-20262027-post-utme-essential-application-procedures',
        'jamb-caps-mandatory-olevel-upload-requirements-for-2026',
        'asuu-industrial-action-negotiating-the-path-to-classroom-resumption',
        'modernizing-the-curriculum-nuc-approves-13-new-degree-programmes',
      ];
      for (const badSlug of knownIneligible) {
        expect(sitemapXml).not.toContain(`/news/${badSlug}</loc>`);
        expect(newsSitemapXml).not.toContain(`/news/${badSlug}</loc>`);
      }
    });
  });
});
