import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import type { NewsItem } from '../types';

// ─── Controlled In-Memory Firestore Store ───────────────────────────────────
const mockFirestoreNewsStore: Record<string, Record<string, any>> = {};

const mockSmartSearchAndVerifyNews = vi.fn().mockResolvedValue({
  verified: true,
  title: 'Should Never Be Fabricated',
});

const mockAxiosPost = vi.fn().mockRejectedValue(new Error('offline in test'));

vi.mock('axios', () => ({
  default: {
    post: (...args: any[]) => mockAxiosPost(...args),
    get: vi.fn().mockRejectedValue(new Error('offline in test')),
  },
}));

vi.mock('./firebaseConfig', () => ({
  db: { __mockDb: true },
  auth: { currentUser: null },
  firestoreDatabaseId: '(default)',
  hasLocalFirebase: false,
  googleProvider: {},
  storage: {},
}));

vi.mock('../lib/authHeaders', () => ({
  getAuthHeaders: vi.fn().mockResolvedValue({}),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: any, colName: string) => ({ colName })),
  doc: vi.fn((_db: any, colName: string, docId: string) => ({ colName, docId })),
  where: vi.fn((field: string, _op: string, value: any) => ({ type: 'where', field, value })),
  orderBy: vi.fn((field: string, dir?: string) => ({ type: 'orderBy', field, dir })),
  limit: vi.fn((n: number) => ({ type: 'limit', n })),
  startAfter: vi.fn((v: any) => ({ type: 'startAfter', v })),
  Timestamp: {
    now: () => ({ seconds: Math.floor(Date.now() / 1000), nanoseconds: 0, toMillis: () => Date.now() }),
  },
  getDoc: vi.fn(async (docRef: any) => {
    if (docRef?.colName !== 'news') {
      return { exists: () => false, id: docRef?.docId || '', data: () => undefined };
    }
    const found = mockFirestoreNewsStore[docRef.docId];
    return {
      exists: () => Boolean(found),
      id: docRef.docId,
      data: () => found,
    };
  }),
  query: vi.fn((colRef: any, ...constraints: any[]) => ({ colRef, constraints })),
  getDocs: vi.fn(async (qRef: any) => {
    const constraints: any[] = qRef?.constraints || [];
    const whereClauses = constraints.filter((c) => c?.type === 'where');
    const limitClause = constraints.find((c) => c?.type === 'limit');

    let entries = Object.entries(mockFirestoreNewsStore);
    for (const clause of whereClauses) {
      entries = entries.filter(([id, data]) => {
        if (clause.field === 'id') return id === clause.value || data?.id === clause.value;
        return data?.[clause.field] === clause.value;
      });
    }
    if (limitClause?.n) {
      entries = entries.slice(0, limitClause.n);
    }

    const docs = entries.map(([id, data]) => ({
      id,
      data: () => data,
    }));

    return {
      empty: docs.length === 0,
      docs,
      forEach: (cb: (d: any) => void) => docs.forEach(cb),
    };
  }),
  addDoc: vi.fn(async (_colRef: any, data: any) => {
    const id = `generated-${Object.keys(mockFirestoreNewsStore).length + 1}`;
    mockFirestoreNewsStore[id] = { ...data, id };
    return { id };
  }),
  setDoc: vi.fn(async () => undefined),
  updateDoc: vi.fn(async () => undefined),
  deleteDoc: vi.fn(async () => undefined),
  getDocFromServer: vi.fn(async () => ({ exists: () => false, data: () => undefined })),
  getCountFromServer: vi.fn(async () => ({ data: () => ({ count: Object.keys(mockFirestoreNewsStore).length }) })),
  increment: vi.fn((n: number) => n),
  onSnapshot: vi.fn(),
  writeBatch: vi.fn(),
}));

vi.mock('../contexts/AdminContext', () => ({
  useAdminRole: () => ({ isAdmin: false, role: 'User' }),
}));

vi.mock('../components/AdUnit', () => ({ default: () => null }));
vi.mock('../components/ArticleImagesUploader', () => ({ ArticleImagesUploader: () => null }));
vi.mock('../components/OfficialPdfDownloadCard', () => ({ OfficialPdfDownloadCard: () => null }));
vi.mock('../components/QuotaModal', () => ({ default: () => null }));

vi.mock('../services/geminiService', () => ({
  fetchLiveNews: vi.fn().mockResolvedValue([]),
  smartSearchAndVerifyNews: (...args: any[]) => mockSmartSearchAndVerifyNews(...args),
  expandNewsArticle: vi.fn().mockResolvedValue(null),
}));

vi.mock('../services/userService', () => ({
  getLocalProfile: () => ({ is_premium: false, daily_requests: 0 }),
  logUserActivity: vi.fn(),
}));

import {
  isNewsArticlePubliclyVisible,
  normalizeNewsRecord,
} from '../utils/newsNormalization';
import {
  clearNewsCache,
  filterAndSortNews,
  getCloudNews,
  getNewsItemBySlug,
  publishNewsUpdate,
} from './dbService';
import NewsRouteResolver from '../components/NewsRouteResolver';
import NewsDetailView from '../components/NewsDetailView';

describe('Phase 3A Client Visibility, Scheduling & 404 Integrity', () => {
  const NOW = Date.now();
  const PAST_1H = new Date(NOW - 60 * 60 * 1000).toISOString();
  const PAST_6H = new Date(NOW - 6 * 60 * 60 * 1000).toISOString();
  const FUTURE_2D = new Date(NOW + 2 * 24 * 60 * 60 * 1000).toISOString();

  function resetStore() {
    for (const key of Object.keys(mockFirestoreNewsStore)) {
      delete mockFirestoreNewsStore[key];
    }
    localStorage.clear();
    clearNewsCache();
    vi.clearAllMocks();
  }

  function seedStandardFixtures() {
    mockFirestoreNewsStore['live-unilag-2026'] = {
      id: 'live-unilag-2026',
      slug: 'live-unilag-2026',
      title: 'UNILAG Publishes Live Screening Requirements',
      category: 'Admission',
      date: PAST_1H,
      excerpt: 'Verified UNILAG screening requirements.',
      fullContent: 'All eligible candidates should upload O-Level results cleanly.',
      isLive: true,
      status: 'published',
    };
    mockFirestoreNewsStore['unpublished-hidden'] = {
      id: 'unpublished-hidden',
      slug: 'unpublished-hidden',
      title: 'Hidden Unpublished Article',
      category: 'Admission',
      date: PAST_1H,
      excerpt: 'Should never appear publicly.',
      fullContent: 'Internal unpublished content.',
      isLive: false,
    };
    mockFirestoreNewsStore['pending-article'] = {
      id: 'pending-article',
      slug: 'pending-article',
      title: 'Pending Review UTME Notice',
      category: 'JAMB',
      date: PAST_1H,
      excerpt: 'Awaiting moderation.',
      fullContent: 'Pending editorial inspection.',
      isLive: true,
      status: 'pending_review',
    };
    mockFirestoreNewsStore['draft-article'] = {
      id: 'draft-article',
      slug: 'draft-article',
      title: 'Draft WAEC Bulletin',
      category: 'WAEC / NECO',
      date: PAST_1H,
      excerpt: 'Draft only.',
      fullContent: 'Draft body text.',
      isLive: false,
      status: 'draft',
    };
    mockFirestoreNewsStore['future-dated-article'] = {
      id: 'future-dated-article',
      slug: 'future-dated-article',
      title: 'Future Embargoed Release',
      category: 'Federal',
      date: FUTURE_2D,
      excerpt: 'Future date article.',
      fullContent: 'Future body.',
      isLive: true,
      status: 'published',
    };
    mockFirestoreNewsStore['scheduled-future-article'] = {
      id: 'scheduled-future-article',
      slug: 'scheduled-future-article',
      title: 'Scheduled Future Cutoff Report',
      category: 'Admission',
      date: PAST_6H,
      publishAt: FUTURE_2D,
      excerpt: 'Scheduled before publishAt.',
      fullContent: 'Should stay hidden before publishAt.',
      isLive: true,
      status: 'scheduled',
    };
    mockFirestoreNewsStore['scheduled-arrived-article'] = {
      id: 'scheduled-arrived-article',
      slug: 'scheduled-arrived-article',
      title: 'Scheduled Arrived NELFUND Bulletin',
      category: 'Scholarships',
      date: PAST_6H,
      publishAt: PAST_1H,
      excerpt: 'Scheduled article whose publishAt has arrived.',
      fullContent: 'Disbursement portal is now live.',
      isLive: true,
      status: 'scheduled',
    };
  }

  beforeEach(() => {
    resetStore();
  });

  describe('isNewsArticlePubliclyVisible', () => {
    it('allows live published past articles and scheduled articles at or after publishAt', () => {
      expect(
        isNewsArticlePubliclyVisible({ title: 'Live Legacy', date: PAST_1H, isLive: true }, NOW)
      ).toBe(true);
      expect(
        isNewsArticlePubliclyVisible(
          { title: 'Arrived Schedule', date: PAST_6H, publishAt: PAST_1H, isLive: true, status: 'scheduled' },
          NOW
        )
      ).toBe(true);
      expect(
        isNewsArticlePubliclyVisible(
          { title: 'Exact Boundary Schedule', publishAt: NOW, isLive: true, status: 'scheduled' },
          NOW
        )
      ).toBe(true);
    });

    it('rejects unpublished, pending, draft, archived, future-dated, scheduled-future, and invalid/missing scheduled dates', () => {
      expect(isNewsArticlePubliclyVisible({ title: 'Unpub', date: PAST_1H, isLive: false }, NOW)).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'Pending', date: PAST_1H, isLive: true, status: 'pending' }, NOW)).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'Pending Review', date: PAST_1H, isLive: true, status: 'pending_review' }, NOW)).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'Draft', date: PAST_1H, isLive: true, status: 'draft' }, NOW)).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'Archived', date: PAST_1H, isLive: true, status: 'archived' }, NOW)).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'Future Date', date: FUTURE_2D, isLive: true }, NOW)).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'Future PublishDate', publishDate: FUTURE_2D, isLive: true }, NOW)).toBe(false);
      expect(
        isNewsArticlePubliclyVisible(
          { title: 'Scheduled Future', date: PAST_6H, publishAt: FUTURE_2D, isLive: true, status: 'scheduled' },
          NOW
        )
      ).toBe(false);
      expect(
        isNewsArticlePubliclyVisible(
          { title: 'Scheduled Missing PublishAt', date: PAST_6H, isLive: true, status: 'scheduled' },
          NOW
        )
      ).toBe(false);
      expect(
        isNewsArticlePubliclyVisible(
          { title: 'Invalid PublishAt', date: PAST_6H, publishAt: 'not-a-date', isLive: true },
          NOW
        )
      ).toBe(false);
      expect(
        isNewsArticlePubliclyVisible(
          normalizeNewsRecord({ title: 'Broken Placeholder Date', date: '[Insert Date]', isLive: true }),
          NOW
        )
      ).toBe(false);
      expect(isNewsArticlePubliclyVisible({ title: 'No Approval Flag', date: PAST_1H }, NOW)).toBe(false);
    });
  });

  describe('filterAndSortNews & Admin Moderation Parity', () => {
    it('excludes unpublished, draft, pending, future, and scheduled-future items on public feeds even if bookmarked', () => {
      seedStandardFixtures();
      const allNormalized = Object.values(mockFirestoreNewsStore).map((d) => normalizeNewsRecord(d as any));
      localStorage.setItem('campusai_bookmarks', JSON.stringify(['unpublished-hidden', 'pending-article', 'scheduled-future-article']));

      const publicFeed = filterAndSortNews(allNormalized, false, NOW, false);
      const ids = publicFeed.map((n) => n.id);
      expect(ids).toHaveLength(2);
      expect(ids).toEqual(expect.arrayContaining(['live-unilag-2026', 'scheduled-arrived-article']));

      // AdminPanel caller pattern: getCloudNews(true, true, ...) -> filterAndSortNews(items, true, now, true)
      const adminFeed = filterAndSortNews(allNormalized, true, NOW, true);
      const adminIds = adminFeed.map((n) => n.id);
      expect(adminIds).toContain('live-unilag-2026');
      expect(adminIds).toContain('unpublished-hidden');
      expect(adminIds).toContain('pending-article');
      expect(adminIds).toContain('draft-article');
      expect(adminIds).toContain('future-dated-article');
      expect(adminIds).toContain('scheduled-future-article');
      expect(adminIds).toContain('scheduled-arrived-article');
    });
  });

  describe('getNewsItemBySlug, getCloudNews, and Cache Isolation', () => {
    it('returns live/arrived articles, rejects unpublished/pending/draft/future/unknown slugs without fabricating', async () => {
      seedStandardFixtures();

      // Pollute stale localStorage cache intentionally to confirm Firestore rejection overrides stale cache
      localStorage.setItem(
        'campusai_cached_news',
        JSON.stringify([
          { ...mockFirestoreNewsStore['unpublished-hidden'], isLive: true },
        ])
      );

      const live = await getNewsItemBySlug('live-unilag-2026', { now: NOW });
      expect(live?.title).toBe('UNILAG Publishes Live Screening Requirements');

      const arrived = await getNewsItemBySlug('scheduled-arrived-article', { now: NOW });
      expect(arrived?.title).toBe('Scheduled Arrived NELFUND Bulletin');

      expect(await getNewsItemBySlug('unpublished-hidden', { now: NOW })).toBeNull();
      expect(await getNewsItemBySlug('pending-article', { now: NOW })).toBeNull();
      expect(await getNewsItemBySlug('draft-article', { now: NOW })).toBeNull();
      expect(await getNewsItemBySlug('future-dated-article', { now: NOW })).toBeNull();
      expect(await getNewsItemBySlug('scheduled-future-article', { now: NOW })).toBeNull();
      expect(await getNewsItemBySlug('completely-unknown-slug-xyz', { now: NOW })).toBeNull();

      // Admin preview / editing lookup still sees unpublished/scheduled records when explicitly requested
      const adminUnpub = await getNewsItemBySlug('unpublished-hidden', {
        includeUnpublished: true,
        includeFuture: true,
        now: NOW,
      });
      expect(adminUnpub?.id).toBe('unpublished-hidden');
    });

    it('getCloudNews(true, true) returns admin records without contaminating public campusai_cached_news', async () => {
      seedStandardFixtures();

      const adminResults = await getCloudNews(true, true);
      expect(adminResults.some((n) => n.id === 'pending-article')).toBe(true);
      expect(adminResults.some((n) => n.id === 'unpublished-hidden')).toBe(true);

      const cachedRaw = JSON.parse(localStorage.getItem('campusai_cached_news') || '[]');
      const cachedIds = cachedRaw.map((n: any) => n.id);
      expect(cachedIds).toContain('live-unilag-2026');
      expect(cachedIds).not.toContain('unpublished-hidden');
      expect(cachedIds).not.toContain('pending-article');
      expect(cachedIds).not.toContain('draft-article');
      expect(cachedIds).not.toContain('future-dated-article');
      expect(cachedIds).not.toContain('scheduled-future-article');
    });

    it('publishNewsUpdate respects isLive: false and omits unpublished items from campusai_cached_news', async () => {
      await publishNewsUpdate({
        title: 'Admin Pending Submission',
        slug: 'admin-pending-submission',
        category: 'Admission',
        date: PAST_1H,
        image: '',
        excerpt: 'Submitted for review',
        fullContent: 'Pending editorial body.',
        isLive: false,
        status: 'pending',
      });

      const cachedRaw = JSON.parse(localStorage.getItem('campusai_cached_news') || '[]');
      expect(cachedRaw.some((n: any) => n.slug === 'admin-pending-submission')).toBe(false);
    });
  });

  describe('NewsRouteResolver, NewsDetailView & SEO 404 Integrity', () => {
    it('resolves valid articles, resets state on navigation to unknown slug, emits noindex 404, and never fabricates on Retry Lookup', async () => {
      seedStandardFixtures();
      const liveArticle = normalizeNewsRecord(mockFirestoreNewsStore['live-unilag-2026'] as any) as NewsItem;

      const NavHarness: React.FC = () => {
        const navigate = useNavigate();
        return (
          <div>
            <button onClick={() => navigate('/news/completely-unknown-slug-xyz')}>
              Go To Unknown Slug
            </button>
            <Routes>
              <Route
                path="/news/:slug"
                element={
                  <NewsRouteResolver
                    user={null}
                    isAuthorizedAdmin={false}
                    news={[liveArticle]}
                    setIsAuthModalOpen={vi.fn()}
                    closeArticle={vi.fn()}
                    openArticle={vi.fn()}
                  />
                }
              />
            </Routes>
          </div>
        );
      };

      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/news/live-unilag-2026']}>
            <NavHarness />
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/All eligible candidates should upload O-Level results cleanly/i)).toBeInTheDocument();
      });

      // Navigate to an unknown slug — must clear previous article state and show genuine 404
      fireEvent.click(screen.getByRole('button', { name: /Go To Unknown Slug/i }));

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: /Article Not Found/i })).toBeInTheDocument();
      });

      expect(screen.queryByText(/All eligible candidates should upload O-Level results cleanly/i)).not.toBeInTheDocument();

      // Helmet should update document.head with noindex, nofollow and remove NewsArticle JSON-LD
      await waitFor(() => {
        const robotsMeta = document.head.querySelector('meta[name="robots"]');
        expect(robotsMeta?.getAttribute('content')).toBe('noindex, nofollow');
      });

      const ldJsonScripts = Array.from(document.head.querySelectorAll('script[type="application/ld+json"]'));
      expect(ldJsonScripts.some((s) => s.textContent?.includes('NewsArticle'))).toBe(false);

      // Retry Lookup must re-check Firestore only, never call AI generation/auto-publishing
      fireEvent.click(screen.getByRole('button', { name: /Retry Lookup/i }));
      await waitFor(() => {
        expect(
          screen.getByText(/This article does not exist, has not been published yet, or has been archived/i)
        ).toBeInTheDocument();
      });
      expect(mockSmartSearchAndVerifyNews).not.toHaveBeenCalled();
    });

    it('renders canonical category hubs (/news/jamb, /news/waec, /news/federal, /news/admission) without 404', async () => {
      for (const [slug, expectedHeading] of [
        ['jamb', /JAMB News & Official Bulletins/i],
        ['waec', /WAEC News & Official Bulletins/i],
        ['federal', /Federal News & Official Bulletins/i],
        ['admission', /Admission News & Official Bulletins/i],
      ] as Array<[string, RegExp]>) {
        const view = render(
          <HelmetProvider>
            <MemoryRouter initialEntries={[`/news/${slug}`]}>
              <Routes>
                <Route
                  path="/news/:slug"
                  element={
                    <NewsRouteResolver
                      user={null}
                      isAuthorizedAdmin={false}
                      news={[]}
                      setIsAuthModalOpen={vi.fn()}
                      closeArticle={vi.fn()}
                      openArticle={vi.fn()}
                    />
                  }
                />
              </Routes>
            </MemoryRouter>
          </HelmetProvider>
        );

        expect(screen.getByRole('heading', { name: expectedHeading })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: /Article Not Found/i })).not.toBeInTheDocument();
        view.unmount();
      }
    });

    it('NewsDetailView direct mount on unpublished slug as public user resolves to Article Not Found', async () => {
      seedStandardFixtures();

      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={['/news/unpublished-hidden']}>
            <Routes>
              <Route
                path="/news/:slug"
                element={
                  <NewsDetailView
                    user={null}
                    isAdmin={false}
                    onClose={vi.fn()}
                    relatedNews={[]}
                    onSelectRelated={vi.fn()}
                    onLoginRequest={vi.fn()}
                  />
                }
              />
            </Routes>
          </MemoryRouter>
        </HelmetProvider>
      );

      await waitFor(() => {
        expect(screen.getByRole('heading', { name: /Article Not Found/i })).toBeInTheDocument();
      });
    });
  });
});
