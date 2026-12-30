import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import {
  NEWS_CATEGORIES,
  NEWS_CATEGORY_META,
  isCanonicalNewsCategory,
  normalizeNewsCategory,
  getNewsCategorySlug,
  resolveNewsCategoryFromSlug,
  matchesNewsCategory,
  getNewsEditorCategories,
  normalizeNewsDate,
  normalizeNewsRecord,
} from './newsNormalization';
import { normalizeToMs, getNewsItemTimestampMs } from './dateUtils';
import type { NewsItem } from '../types';

// ─── Component test mocks (isolated from Firebase / network / ads) ───────────
const mockGetCloudNews = vi.fn();
const mockGetNewsItemBySlug = vi.fn();
const mockGetCloudNewsCount = vi.fn().mockResolvedValue(4);
const mockGetUserActivities = vi.fn().mockResolvedValue([]);
const mockLogUserActivity = vi.fn();
const mockFetchNewsComments = vi.fn().mockResolvedValue([]);
const mockIncrementViews = vi.fn().mockResolvedValue(15);

vi.mock('../services/dbService', async () => {
  const actual = await vi.importActual<typeof import('../services/dbService')>('../services/dbService');
  return {
    ...actual,
    getCloudNews: (...args: any[]) => mockGetCloudNews(...args),
    getNewsItemBySlug: (...args: any[]) => mockGetNewsItemBySlug(...args),
    getCloudNewsCount: (...args: any[]) => mockGetCloudNewsCount(...args),
    getUserActivities: (...args: any[]) => mockGetUserActivities(...args),
    logUserActivity: (...args: any[]) => mockLogUserActivity(...args),
    fetchNewsComments: (...args: any[]) => mockFetchNewsComments(...args),
    incrementAndGetArticleViews: (...args: any[]) => mockIncrementViews(...args),
    getEffectiveArticleViews: (item: any) => item?.views || 0,
    getArticleLikesCount: (item: any) => item?.likes || 0,
    readBookmarkIds: () => [],
    readLikedArticleIds: () => [],
  };
});

vi.mock('../contexts/AdminContext', () => ({
  useAdminRole: () => ({ isAdmin: true, role: 'Admin' }),
}));

vi.mock('../components/AdUnit', () => ({
  default: () => null,
}));

vi.mock('../components/ArticleImagesUploader', () => ({
  ArticleImagesUploader: () => null,
}));

vi.mock('../components/OfficialPdfDownloadCard', () => ({
  OfficialPdfDownloadCard: () => null,
}));

vi.mock('../components/QuotaModal', () => ({
  default: () => null,
}));

vi.mock('../services/geminiService', () => ({
  fetchLiveNews: vi.fn().mockResolvedValue([]),
  smartSearchAndVerifyNews: vi.fn().mockResolvedValue({ verified: false }),
  expandNewsArticle: vi.fn().mockResolvedValue(null),
}));

vi.mock('../services/userService', () => ({
  getLocalProfile: () => ({ is_premium: false, daily_requests: 0 }),
}));

// Import components after mocks are registered
import NewsGrid from '../components/NewsGrid';
import NewsDetailView from '../components/NewsDetailView';
import NewsEditModal from '../components/NewsEditModal';
import NewsRouteResolver from '../components/NewsRouteResolver';

describe('Canonical News Categories', () => {
  it('defines unique canonical categories with complete metadata', () => {
    expect(NEWS_CATEGORIES.length).toBe(13);
    expect(new Set(NEWS_CATEGORIES).size).toBe(NEWS_CATEGORIES.length);

    for (const cat of NEWS_CATEGORIES) {
      expect(isCanonicalNewsCategory(cat)).toBe(true);
      expect(NEWS_CATEGORY_META[cat]).toBeDefined();
      expect(NEWS_CATEGORY_META[cat].slug.length).toBeGreaterThan(0);
    }
  });

  it('normalizes canonical names, legacy aliases, casing, and punctuation', () => {
    const cases: Array<[string, string]> = [
      ['JAMB', 'JAMB'],
      ['jamb news', 'JAMB'],
      ['JAMB CAPS Update', 'JAMB'],
      ['UTME', 'JAMB'],
      ['WAEC', 'WAEC / NECO'],
      ['NECO', 'WAEC / NECO'],
      ['waec/neco', 'WAEC / NECO'],
      ['WAEC & NECO', 'WAEC / NECO'],
      ['WAEC-NECO', 'WAEC / NECO'],
      ['waec and neco', 'WAEC / NECO'],
      ['SSCE', 'WAEC / NECO'],
      ['GCE', 'WAEC / NECO'],
      ['Admission', 'Admission'],
      ['Admissions', 'Admission'],
      ['Post-UTME', 'Admission'],
      ['screening', 'Admission'],
      ['Merit List', 'Admission'],
      ['Scholarship', 'Scholarships'],
      ['scholarships', 'Scholarships'],
      ['Bursary', 'Scholarships'],
      ['NELFUND', 'Scholarships'],
      ['University Update', 'University Update'],
      ['Institution', 'University Update'],
      ['Campus News', 'University Update'],
      ['ASUU', 'Federal'],
      ['NUC', 'Federal'],
      ['federal university', 'Federal'],
      ['state university', 'State'],
      ['private university', 'Private'],
      ['Poly', 'Polytechnic'],
      ['College of Education', 'COE'],
      ['vacancy', 'Jobs'],
      ['nysc mobilization', 'NYSC'],
      ['National News', 'National'],
      ['  scholarships  ', 'Scholarships'],
    ];

    for (const [input, expected] of cases) {
      expect(normalizeNewsCategory(input)).toBe(expected);
    }
  });

  it('preserves unknown non-empty categories instead of silently collapsing to National', () => {
    expect(normalizeNewsCategory('Campus Sports')).toBe('Campus Sports');
    expect(normalizeNewsCategory('General')).toBe('General');
    expect(normalizeNewsCategory('Announcement')).toBe('Announcement');
    expect(normalizeNewsCategory('Campus Sports', { title: 'JAMB CAPS Update Released' })).toBe('Campus Sports');
  });

  it('infers category from title only when raw category is empty', () => {
    expect(normalizeNewsCategory('', 'UNILAG Releases 2026 Post-UTME Screening Date')).toBe('Admission');
    expect(normalizeNewsCategory(undefined, 'WAEC Announces 2026 SSCE Result Release')).toBe('WAEC / NECO');
    expect(normalizeNewsCategory('', 'JAMB Updates CAPS Transfer Guidelines')).toBe('JAMB');
    expect(normalizeNewsCategory('', 'Federal Scholarship Board Opens Applications')).toBe('Scholarships');
    expect(normalizeNewsCategory('', 'ASUU Gives Update on Federal Universities')).toBe('Federal');
    expect(normalizeNewsCategory('', 'General Education Briefing')).toBe('National');
    expect(normalizeNewsCategory('', 'JAMB CAPS Update', )).toBe('JAMB');
    expect(normalizeNewsCategory('', { title: 'JAMB CAPS Update', inferFromTitle: false })).toBe('National');
  });

  it('supports editor dropdown preservation without duplicate canonical categories', () => {
    const standard = getNewsEditorCategories();
    expect(standard).toEqual([...NEWS_CATEGORIES]);

    const withAlias = getNewsEditorCategories('WAEC');
    expect(withAlias).toEqual([...NEWS_CATEGORIES]);

    const withUnknown = getNewsEditorCategories('Campus Sports');
    expect(withUnknown).toHaveLength(NEWS_CATEGORIES.length + 1);
    expect(withUnknown[withUnknown.length - 1]).toBe('Campus Sports');
  });

  it('resolves category slugs while preserving legacy /news/waec and /news/neco routes', () => {
    const waec = resolveNewsCategoryFromSlug('waec');
    expect(waec?.category).toBe('WAEC / NECO');
    expect(waec?.headingName).toBe('WAEC');
    expect(waec?.routeSlug).toBe('waec');

    const neco = resolveNewsCategoryFromSlug('neco');
    expect(neco?.category).toBe('WAEC / NECO');
    expect(neco?.headingName).toBe('NECO');
    expect(neco?.routeSlug).toBe('neco');

    expect(resolveNewsCategoryFromSlug('jamb')?.category).toBe('JAMB');
    expect(resolveNewsCategoryFromSlug('jamb-news')?.category).toBe('JAMB');
    expect(resolveNewsCategoryFromSlug('scholarship')?.category).toBe('Scholarships');
    expect(resolveNewsCategoryFromSlug('scholarships')?.category).toBe('Scholarships');
    expect(resolveNewsCategoryFromSlug('admission')?.category).toBe('Admission');
    expect(resolveNewsCategoryFromSlug('university-update')?.category).toBe('University Update');
    expect(resolveNewsCategoryFromSlug('institution')?.category).toBe('University Update');
    expect(resolveNewsCategoryFromSlug('existing-slug-2026')).toBeNull();

    expect(getNewsCategorySlug('WAEC / NECO')).toBe('waec-neco');
    expect(getNewsCategorySlug('University Update')).toBe('university-update');
    expect(getNewsCategorySlug('JAMB')).toBe('jamb');
  });

  it('matches categories canonically across aliases', () => {
    expect(matchesNewsCategory('WAEC', 'WAEC / NECO')).toBe(true);
    expect(matchesNewsCategory('NECO', 'WAEC / NECO')).toBe(true);
    expect(matchesNewsCategory('Scholarship', 'Scholarships')).toBe(true);
    expect(matchesNewsCategory('Institution', 'University Update')).toBe(true);
    expect(matchesNewsCategory('Post-UTME', 'Admission')).toBe(true);
    expect(matchesNewsCategory('JAMB', 'Scholarships')).toBe(false);
  });
});

describe('Date Normalization', () => {
  it('parses Firestore Timestamps, serialized seconds, Date, epoch ms, numeric strings, ISO, and readable dates', () => {
    const refMs = Date.UTC(2026, 2, 17, 10, 30, 0);

    expect(normalizeNewsDate({ toMillis: () => refMs }).timestampMs).toBe(refMs);
    expect(normalizeNewsDate({ toDate: () => new Date(refMs) }).timestampMs).toBe(refMs);
    expect(normalizeNewsDate({ seconds: Math.floor(refMs / 1000), nanoseconds: 0 }).timestampMs).toBe(refMs);
    expect(normalizeNewsDate({ _seconds: Math.floor(refMs / 1000), _nanoseconds: 0 }).timestampMs).toBe(refMs);
    expect(normalizeNewsDate(new Date(refMs)).timestampMs).toBe(refMs);
    expect(normalizeNewsDate(refMs).timestampMs).toBe(refMs);
    expect(normalizeNewsDate(String(refMs)).timestampMs).toBe(refMs);
    expect(normalizeNewsDate('2026-03-17T10:30:00.000Z').timestampMs).toBe(refMs);

    const readable = normalizeNewsDate('March 17, 2026');
    expect(readable.isValid).toBe(true);
    expect(readable.displayDate).toBe('March 17, 2026');

    expect(normalizeToMs({ seconds: 1700000000 })).toBe(1700000000000);
  });

  it('rejects bracketed placeholders, insert placeholders, and invalid dates safely', () => {
    expect(normalizeNewsDate('[Insert Date]').isValid).toBe(false);
    expect(normalizeNewsDate('insert date here').isValid).toBe(false);
    expect(normalizeNewsDate('not-a-real-date').isValid).toBe(false);
    expect(normalizeNewsDate(0).isValid).toBe(false);
    expect(normalizeNewsDate(-1000).isValid).toBe(false);
    expect(normalizeNewsDate(null).isValid).toBe(false);

    const itemWithPublishDate: NewsItem = {
      id: 'pub-date-1',
      title: 'Test Publish Date',
      category: 'Admission',
      date: '[Insert Date]',
      publishDate: '2026-05-01T09:00:00.000Z',
      image: '',
      excerpt: 'Summary',
    };
    expect(getNewsItemTimestampMs(itemWithPublishDate, Date.UTC(2026, 6, 1))).toBe(
      Date.UTC(2026, 4, 1, 9, 0, 0)
    );
  });
});

describe('Article Record Normalization', () => {
  it('normalizes legacy content-only articles without overwriting ID, slug, or custom fields', () => {
    const raw = {
      id: 'legacy-1',
      slug: 'existing-slug-2026',
      title: 'UNILAG Screening Notice',
      category: 'Post-UTME',
      content: 'Complete legacy article body with full screening instructions.',
      summary: 'Short legacy summary.',
      publishDate: '2026-04-10T08:00:00.000Z',
      imageUrl: 'https://example.com/unilag.jpg',
      status: 'published',
      customMeta: { school: 'UNILAG' },
    };
    const snapshot = JSON.stringify(raw);

    const normalized = normalizeNewsRecord(raw);

    expect(normalized.id).toBe('legacy-1');
    expect(normalized.slug).toBe('existing-slug-2026');
    expect(normalized.category).toBe('Admission');
    expect(normalized.fullContent).toBe('Complete legacy article body with full screening instructions.');
    expect(normalized.excerpt).toBe('Short legacy summary.');
    expect(normalized.image).toBe('https://example.com/unilag.jpg');
    expect(normalized.images).toEqual(['https://example.com/unilag.jpg']);
    expect(normalized.isLive).toBe(true);
    expect(normalized.status).toBe('published');
    expect(normalized.dateMs).toBe(Date.UTC(2026, 3, 10, 8, 0, 0));
    expect(normalized.customMeta).toEqual({ school: 'UNILAG' });
    // Input object must remain unmutated
    expect(JSON.stringify(raw)).toBe(snapshot);
  });

  it('picks the fullest non-empty body when both fullContent and content exist, and never uses excerpt as body', () => {
    const bothPresent = normalizeNewsRecord({
      id: 'both-1',
      title: 'Both Body Fields',
      category: 'Federal',
      fullContent: 'Short stub.',
      content: 'This is the much longer and complete article content that must not be replaced by a shorter stub.',
      excerpt: 'Excerpt only.',
    });
    expect(bothPresent.fullContent).toContain('much longer and complete article content');

    const excerptOnly = normalizeNewsRecord({
      id: 'excerpt-only',
      title: 'Excerpt Only',
      category: 'National',
      summary: 'Only a summary exists here.',
    });
    expect(excerptOnly.excerpt).toBe('Only a summary exists here.');
    expect(excerptOnly.fullContent).toBe('');
  });

  it('handles missing optional fields, deduplicates images, and derives isLive from draft/pending status', () => {
    const normalized = normalizeNewsRecord({
      title: 'Draft WAEC Guide',
      category: 'waec',
      featuredImage: 'https://example.com/cover.jpg',
      images: ['https://example.com/cover.jpg', 'https://example.com/two.jpg', ''],
      status: 'draft',
    }, { fallbackId: 'doc-fallback-id', defaultIsLive: true });

    expect(normalized.id).toBe('doc-fallback-id');
    expect(normalized.category).toBe('WAEC / NECO');
    expect(normalized.isLive).toBe(false);
    expect(normalized.image).toBe('https://example.com/cover.jpg');
    expect(normalized.images).toEqual(['https://example.com/cover.jpg', 'https://example.com/two.jpg']);
  });
});

describe('News Component Integration', () => {
  const legacyArticles: NewsItem[] = [
    {
      id: 'art-waec',
      slug: 'waec-ssce-update-2026',
      title: 'WAEC Releases 2026 SSCE Timetable',
      category: 'WAEC',
      date: '',
      publishDate: '2026-04-12T09:00:00.000Z',
      image: '',
      imageUrl: 'https://example.com/waec.jpg',
      excerpt: 'Full WAEC timetable overview.',
      content: 'Complete legacy WAEC body paragraph with all dates.',
      isLive: true,
    },
    {
      id: 'art-adm',
      slug: 'existing-slug-2026',
      title: 'OAU Releases 2026 Post-UTME Form',
      category: 'Post-UTME',
      date: '2026-04-14T10:00:00.000Z',
      image: 'https://example.com/oau.jpg',
      excerpt: 'OAU screening summary.',
      content: 'Complete OAU screening instructions in legacy content field.',
      isLive: true,
    },
    {
      id: 'art-uni',
      slug: 'futa-calendar-2026',
      title: 'FUTA Senate Publishes Academic Calendar',
      category: 'Institution',
      date: '2026-04-15T11:00:00.000Z',
      image: 'https://example.com/futa.jpg',
      excerpt: 'FUTA calendar summary.',
      fullContent: 'FUTA senate calendar details.',
      isLive: true,
    },
    {
      id: 'art-sch',
      slug: 'nelfund-scholarship-2026',
      title: 'NELFUND Opens 2026 Grant Window',
      category: 'Scholarship',
      date: '2026-04-16T12:00:00.000Z',
      image: 'https://example.com/sch.jpg',
      excerpt: 'Scholarship summary.',
      fullContent: 'Scholarship full details.',
      isLive: true,
    },
  ];

  beforeEach(() => {
    localStorage.clear();
    mockGetCloudNews.mockReset();
    mockGetNewsItemBySlug.mockReset();
    mockGetCloudNews.mockResolvedValue(legacyArticles.map(a => normalizeNewsRecord(a)));
    mockGetNewsItemBySlug.mockResolvedValue(normalizeNewsRecord(legacyArticles[1]));
  });

  it('NewsGrid renders legacy articles and filters accurately across canonical categories', async () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/news']}>
          <NewsGrid
            user={null}
            onReadArticle={vi.fn()}
            onLoginRequest={vi.fn()}
          />
        </MemoryRouter>
      </HelmetProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('WAEC Releases 2026 SSCE Timetable')).toBeInTheDocument();
      expect(screen.getByText('OAU Releases 2026 Post-UTME Form')).toBeInTheDocument();
      expect(screen.getByText('FUTA Senate Publishes Academic Calendar')).toBeInTheDocument();
      expect(screen.getByText('NELFUND Opens 2026 Grant Window')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'WAEC / NECO' }));
    await waitFor(() => {
      expect(screen.getByText('WAEC Releases 2026 SSCE Timetable')).toBeInTheDocument();
      expect(screen.queryByText('OAU Releases 2026 Post-UTME Form')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Admission' }));
    await waitFor(() => {
      expect(screen.getByText('OAU Releases 2026 Post-UTME Form')).toBeInTheDocument();
      expect(screen.queryByText('WAEC Releases 2026 SSCE Timetable')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'University Update' }));
    await waitFor(() => {
      expect(screen.getByText('FUTA Senate Publishes Academic Calendar')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Scholarships' }));
    await waitFor(() => {
      expect(screen.getByText('NELFUND Opens 2026 Grant Window')).toBeInTheDocument();
    });
  });

  it('NewsDetailView renders legacy content-only article body and preserves unknown category in inline editor', async () => {
    const customCategoryArticle: NewsItem = {
      id: 'custom-1',
      slug: 'campus-sports-cup-2026',
      title: 'Inter-Faculty Cup Finals Set',
      category: 'Campus Sports',
      date: '2026-04-17T10:00:00.000Z',
      image: '',
      excerpt: 'Sports event summary.',
      content: 'Unique legacy body text for campus sports finals.',
      isLive: true,
    };

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/news/campus-sports-cup-2026']}>
          <NewsDetailView
            news={customCategoryArticle}
            user={null}
            isAdmin={true}
            onClose={vi.fn()}
            relatedNews={[]}
            onSelectRelated={vi.fn()}
            onLoginRequest={vi.fn()}
          />
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.getByText(/Unique legacy body text for campus sports finals/i)).toBeInTheDocument();

    const editBtn = screen.getByRole('button', { name: /edit manually/i });
    fireEvent.click(editBtn);

    const select = screen.getByDisplayValue('Campus Sports') as HTMLSelectElement;
    expect(select).toBeInTheDocument();
    const options = Array.from(select.options).map(o => o.value);
    expect(options).toContain('WAEC / NECO');
    expect(options).toContain('Admission');
    expect(options).toContain('University Update');
    expect(options).toContain('Campus Sports');
  });

  it('NewsEditModal populates legacy fields and preserves unknown categories', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const legacyEditItem: NewsItem = {
      id: 'legacy-edit-1',
      title: 'Legacy Edit Title',
      category: 'Special Bulletin',
      date: '2026-04-18',
      image: '',
      imageUrl: 'https://example.com/legacy-edit.jpg',
      excerpt: '',
      summary: 'Legacy summary text',
      content: 'Legacy full body content',
    };

    render(
      <NewsEditModal
        isOpen={true}
        onClose={vi.fn()}
        news={legacyEditItem}
        onSave={onSave}
      />
    );

    expect(screen.getByDisplayValue('Legacy summary text')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Legacy full body content')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Special Bulletin')).toBeInTheDocument();
  });

  it('NewsRouteResolver resolves /news/waec, /news/neco, /news/admission, and original article slugs', async () => {
    const renderRoute = (path: string) =>
      render(
        <HelmetProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route
                path="/news/:slug"
                element={
                  <NewsRouteResolver
                    user={null}
                    isAuthorizedAdmin={false}
                    news={legacyArticles}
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

    const waecView = renderRoute('/news/waec');
    expect(screen.getByRole('heading', { name: /WAEC News & Official Bulletins/i })).toBeInTheDocument();
    waecView.unmount();

    const necoView = renderRoute('/news/neco');
    expect(screen.getByRole('heading', { name: /NECO News & Official Bulletins/i })).toBeInTheDocument();
    necoView.unmount();

    const admView = renderRoute('/news/admission');
    expect(screen.getByRole('heading', { name: /Admission News & Official Bulletins/i })).toBeInTheDocument();
    admView.unmount();

    const articleView = renderRoute('/news/existing-slug-2026');
    await waitFor(() => {
      expect(screen.getByText(/Complete OAU screening instructions in legacy content field/i)).toBeInTheDocument();
    });
    articleView.unmount();
  });
});
