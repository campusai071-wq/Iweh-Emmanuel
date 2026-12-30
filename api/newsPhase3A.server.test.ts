// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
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

import {
  filterPublicNewsSearchDocs,
  filterSitemapEligibleNewsDocs,
  buildGeneralSitemap,
  buildNewsSitemap,
} from './server.js';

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

function createMockAdminDb(articleMap: Record<string, any>) {
  const getDoc = async (slug: string) => {
    const found = articleMap[slug];
    return { exists: Boolean(found), data: () => found };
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
        orderBy: () => ({
          limit: () => ({
            get: async () => {
              const entries = Object.entries(articleMap).map(([id, data]) => ({
                id,
                data: () => data,
              }));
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

describe('Phase 3A Server Integrity: SEO SSR, 404 Status, Search & Sitemaps', () => {
  const NOW = Date.now();
  const PAST_1H = new Date(NOW - 60 * 60 * 1000).toISOString();
  const PAST_6H = new Date(NOW - 6 * 60 * 60 * 1000).toISOString();
  const PAST_10D = new Date(NOW - 10 * 24 * 60 * 60 * 1000).toISOString();
  const FUTURE_2D = new Date(NOW + 2 * 24 * 60 * 60 * 1000).toISOString();

  beforeEach(() => {
    clearSeoCache();
  });

  describe('injectSEOWithStatus: Publication visibility, genuine 404s, and category hubs', () => {
    const articles = {
      'live-unilag-update': {
        id: 'live-unilag-update',
        slug: 'live-unilag-update',
        title: 'UNILAG Releases Verified Merit List',
        category: 'Admission',
        excerpt: 'UNILAG candidates can now verify admission on CAPS.',
        fullContent: 'Official screening instructions for admitted candidates.',
        date: PAST_1H,
        isLive: true,
        status: 'published',
      },
      'unpublished-report': {
        id: 'unpublished-report',
        slug: 'unpublished-report',
        title: 'Secret Unpublished Admission Draft',
        category: 'Admission',
        excerpt: 'Not yet approved for public display.',
        fullContent: 'Internal draft body.',
        date: PAST_1H,
        isLive: false,
      },
      'pending-review-report': {
        id: 'pending-review-report',
        slug: 'pending-review-report',
        title: 'Pending Review UTME Notice',
        category: 'JAMB',
        excerpt: 'Awaiting editorial review.',
        fullContent: 'Pending editorial verification.',
        date: PAST_1H,
        isLive: true,
        status: 'pending_review',
      },
      'draft-report': {
        id: 'draft-report',
        slug: 'draft-report',
        title: 'Draft WAEC Timetable Analysis',
        category: 'WAEC / NECO',
        excerpt: 'Work in progress.',
        fullContent: 'Draft notes.',
        date: PAST_1H,
        status: 'draft',
      },
      'future-dated-report': {
        id: 'future-dated-report',
        slug: 'future-dated-report',
        title: 'Future Embargoed Post-UTME Circular',
        category: 'Admission',
        excerpt: 'Embargoed until next week.',
        fullContent: 'Future publication content.',
        date: FUTURE_2D,
        isLive: true,
        status: 'published',
      },
      'scheduled-future-report': {
        id: 'scheduled-future-report',
        slug: 'scheduled-future-report',
        title: 'Scheduled Cutoff Release Before Time',
        category: 'Federal',
        excerpt: 'Scheduled for future release.',
        fullContent: 'Scheduled future body.',
        date: PAST_6H,
        publishAt: FUTURE_2D,
        isLive: true,
        status: 'scheduled',
      },
      'scheduled-arrived-report': {
        id: 'scheduled-arrived-report',
        slug: 'scheduled-arrived-report',
        title: 'Scheduled Scholarship Window Now Live',
        category: 'Scholarships',
        excerpt: 'Scheduled window has arrived.',
        fullContent: 'Applicants may now submit documents.',
        date: PAST_6H,
        publishAt: PAST_1H,
        isLive: true,
        status: 'scheduled',
      },
      'broken-date-unpublished': {
        id: 'broken-date-unpublished',
        slug: 'broken-date-unpublished',
        title: 'Broken Date Scheduled Report',
        category: 'JAMB',
        excerpt: 'Should never leak on missing schedule.',
        fullContent: 'Missing publishAt.',
        isLive: true,
        status: 'scheduled',
      },
    };

    it('returns HTTP 200 and NewsArticle JSON-LD for a live published article', async () => {
      const adminDb = createMockAdminDb(articles);
      const res = await injectSEOWithStatus(BASE_HTML, '/news/live-unilag-update', adminDb);
      expect(res.statusCode).toBe(200);
      expect(res.isNotFound).toBe(false);
      expect(res.html).toContain('UNILAG Releases Verified Merit List');
      expect(res.html).toContain('"@type": "NewsArticle"');
      expect(res.html).not.toContain('noindex, nofollow');
    });

    it('returns HTTP 200 and NewsArticle JSON-LD for a scheduled article whose publishAt has arrived', async () => {
      const adminDb = createMockAdminDb(articles);
      const res = await injectSEOWithStatus(BASE_HTML, '/news/scheduled-arrived-report', adminDb);
      expect(res.statusCode).toBe(200);
      expect(res.isNotFound).toBe(false);
      expect(res.html).toContain('Scheduled Scholarship Window Now Live');
      expect(res.html).toContain('"@type": "NewsArticle"');
    });

    it.each([
      ['unpublished (isLive: false)', '/news/unpublished-report', 'Secret Unpublished Admission Draft'],
      ['pending review status', '/news/pending-review-report', 'Pending Review UTME Notice'],
      ['draft status', '/news/draft-report', 'Draft WAEC Timetable Analysis'],
      ['future-dated article', '/news/future-dated-report', 'Future Embargoed Post-UTME Circular'],
      ['scheduled before publishAt', '/news/scheduled-future-report', 'Scheduled Cutoff Release Before Time'],
      ['scheduled missing publishAt', '/news/broken-date-unpublished', 'Broken Date Scheduled Report'],
      ['unknown slug', '/news/completely-nonexistent-article-slug', 'completely-nonexistent-article-slug'],
      ['multi-segment unknown news path', '/news/nested/nonexistent-path', 'nested'],
    ])('returns HTTP 404 with noindex and no NewsArticle schema for %s', async (_label, path, leakText) => {
      const adminDb = createMockAdminDb(articles);
      const res = await injectSEOWithStatus(BASE_HTML, path, adminDb);
      expect(res.statusCode).toBe(404);
      expect(res.isNotFound).toBe(true);
      expect(res.html).toContain('<meta data-rh="true" name="robots" content="noindex, nofollow">');
      expect(res.html).toContain('Article Not Found | CampusAI News');
      expect(res.html).not.toContain('"@type": "NewsArticle"');
      expect(res.html).not.toContain('Official JAMB &amp; Tertiary Institutional Report');
      if (path !== '/news/completely-nonexistent-article-slug' && path !== '/news/nested/nonexistent-path') {
        expect(res.html).not.toContain(leakText);
      }
    });

    it.each([
      ['/news/jamb', 'JAMB'],
      ['/news/waec', 'WAEC'],
      ['/news/federal', 'Federal'],
      ['/news/admission', 'Admission'],
    ])('preserves canonical category route %s with HTTP 200 and CollectionPage schema', async (path, keyword) => {
      const adminDb = createMockAdminDb(articles);
      const res = await injectSEOWithStatus(BASE_HTML, path, adminDb);
      expect(res.statusCode).toBe(200);
      expect(res.isNotFound).toBe(false);
      expect(res.html).toContain('"@type": "CollectionPage"');
      expect(res.html).toContain(keyword);
      expect(res.html).not.toContain('name="robots" content="noindex, nofollow"');
    });

    it('filters /news SSR hub list to only publicly eligible articles', async () => {
      const adminDb = createMockAdminDb(articles);
      const res = await injectSEOWithStatus(BASE_HTML, '/news', adminDb);
      expect(res.statusCode).toBe(200);
      expect(res.html).toContain('UNILAG Releases Verified Merit List');
      expect(res.html).toContain('Scheduled Scholarship Window Now Live');
      expect(res.html).not.toContain('Secret Unpublished Admission Draft');
      expect(res.html).not.toContain('Pending Review UTME Notice');
      expect(res.html).not.toContain('Draft WAEC Timetable Analysis');
      expect(res.html).not.toContain('Future Embargoed Post-UTME Circular');
      expect(res.html).not.toContain('Scheduled Cutoff Release Before Time');
    });
  });

  describe('filterPublicNewsSearchDocs (/api/search visibility)', () => {
    it('returns live published and arrived scheduled items while excluding unpublished, draft, pending, and future items', () => {
      const rawDocs = [
        {
          id: 'doc-live',
          data: {
            slug: 'jamb-live-portal-2026',
            title: 'JAMB Portal Opens Live Screening Upload',
            category: 'JAMB',
            excerpt: 'Verified JAMB admission portal steps.',
            date: PAST_1H,
            isLive: true,
          },
        },
        {
          id: 'doc-scheduled-arrived',
          data: {
            slug: 'jamb-arrived-bulletin',
            title: 'JAMB Scheduled Bulletin Now Visible',
            category: 'JAMB',
            excerpt: 'Arrived bulletin details.',
            date: PAST_6H,
            publishAt: PAST_1H,
            status: 'scheduled',
            isLive: true,
          },
        },
        {
          id: 'doc-unpub',
          data: {
            slug: 'jamb-hidden-unpub',
            title: 'JAMB Hidden Unpublished Memo',
            category: 'JAMB',
            date: PAST_1H,
            isLive: false,
          },
        },
        {
          id: 'doc-pending',
          data: {
            slug: 'jamb-pending-memo',
            title: 'JAMB Pending Review Notice',
            category: 'JAMB',
            date: PAST_1H,
            isLive: true,
            status: 'pending',
          },
        },
        {
          id: 'doc-draft',
          data: {
            slug: 'jamb-draft-memo',
            title: 'JAMB Draft Release',
            category: 'JAMB',
            date: PAST_1H,
            status: 'draft',
          },
        },
        {
          id: 'doc-future',
          data: {
            slug: 'jamb-future-memo',
            title: 'JAMB Future Embargoed Cutoff',
            category: 'JAMB',
            date: FUTURE_2D,
            isLive: true,
          },
        },
        {
          id: 'doc-scheduled-future',
          data: {
            slug: 'jamb-scheduled-future-memo',
            title: 'JAMB Scheduled Next Week Notice',
            category: 'JAMB',
            date: PAST_6H,
            publishAt: FUTURE_2D,
            status: 'scheduled',
            isLive: true,
          },
        },
      ];

      const matches = filterPublicNewsSearchDocs(rawDocs, ['jamb'], NOW);
      const urls = matches.map((m: any) => m.url);

      expect(urls).toEqual([
        '/news/jamb-live-portal-2026',
        '/news/jamb-arrived-bulletin',
      ]);
    });
  });

  describe('Sitemap & Google News Sitemap visibility', () => {
    it('excludes unpublished, draft, pending, archived, future, scheduled-future, and invalid-date articles', () => {
      const rawDocs = [
        {
          id: 'live-fresh',
          data: {
            slug: 'live-fresh-article',
            title: 'Live Fresh Admission Update',
            category: 'Admission',
            date: PAST_1H,
            isLive: true,
          },
        },
        {
          id: 'scheduled-arrived',
          data: {
            slug: 'scheduled-arrived-article',
            title: 'Scheduled Arrived Scholarship Update',
            category: 'Scholarships',
            date: PAST_6H,
            publishAt: PAST_1H,
            status: 'scheduled',
            isLive: true,
          },
        },
        {
          id: 'live-older',
          data: {
            slug: 'live-older-article',
            title: 'Older Verified Senate Update',
            category: 'University Update',
            date: PAST_10D,
            isLive: true,
          },
        },
        {
          id: 'missing-date-live',
          data: {
            slug: 'invalid-date-article',
            title: 'Article With Unparseable Date',
            category: 'National',
            date: '[Insert Date]',
            isLive: true,
          },
        },
        {
          id: 'unpublished',
          data: {
            slug: 'unpublished-article',
            title: 'Unpublished Hidden Article',
            category: 'Admission',
            date: PAST_1H,
            isLive: false,
          },
        },
        {
          id: 'pending',
          data: {
            slug: 'pending-article',
            title: 'Pending Editorial Article',
            category: 'JAMB',
            date: PAST_1H,
            isLive: true,
            status: 'pending_review',
          },
        },
        {
          id: 'archived',
          data: {
            slug: 'archived-article',
            title: 'Archived Old Article',
            category: 'National',
            date: PAST_1H,
            isLive: true,
            status: 'archived',
          },
        },
        {
          id: 'future-dated',
          data: {
            slug: 'future-dated-article',
            title: 'Future Dated Article',
            category: 'Admission',
            date: FUTURE_2D,
            isLive: true,
          },
        },
        {
          id: 'scheduled-future',
          data: {
            slug: 'scheduled-future-article',
            title: 'Scheduled Future Article',
            category: 'Federal',
            date: PAST_6H,
            publishAt: FUTURE_2D,
            status: 'scheduled',
            isLive: true,
          },
        },
      ];

      const eligible = filterSitemapEligibleNewsDocs(rawDocs, NOW);
      const slugs = eligible.map((a: any) => a.slug);

      expect(slugs).toContain('live-fresh-article');
      expect(slugs).toContain('scheduled-arrived-article');
      expect(slugs).toContain('live-older-article');
      expect(slugs).not.toContain('invalid-date-article');
      expect(slugs).not.toContain('unpublished-article');
      expect(slugs).not.toContain('pending-article');
      expect(slugs).not.toContain('archived-article');
      expect(slugs).not.toContain('future-dated-article');
      expect(slugs).not.toContain('scheduled-future-article');

      const generalXml = buildGeneralSitemap(eligible, NOW);
      expect(generalXml).toContain('https://campusai.com.ng/news/live-fresh-article');
      expect(generalXml).toContain('https://campusai.com.ng/news/scheduled-arrived-article');
      expect(generalXml).toContain('https://campusai.com.ng/news/live-older-article');
      expect(generalXml).not.toContain('unpublished-article');
      expect(generalXml).not.toContain('pending-article');
      expect(generalXml).not.toContain('archived-article');
      expect(generalXml).not.toContain('future-dated-article');
      expect(generalXml).not.toContain('scheduled-future-article');
      expect(generalXml).not.toContain('invalid-date-article');

      const newsXml = buildNewsSitemap(eligible, NOW);
      expect(newsXml).toContain('https://campusai.com.ng/news/live-fresh-article');
      expect(newsXml).toContain('https://campusai.com.ng/news/scheduled-arrived-article');
      // 10-day-old article is filtered out by 48h Google News window since there are only 2 <48h... wait:
      // buildNewsSitemap falls back to slice(0, 15) when < 10 articles are within 48h, so check invalid/future exclusion strictly:
      expect(newsXml).not.toContain('unpublished-article');
      expect(newsXml).not.toContain('pending-article');
      expect(newsXml).not.toContain('archived-article');
      expect(newsXml).not.toContain('future-dated-article');
      expect(newsXml).not.toContain('scheduled-future-article');
      expect(newsXml).not.toContain('invalid-date-article');
      // Ensure even directly passing an un-dated item to buildNewsSitemap never fabricates today's date
      const injectedUndated = buildNewsSitemap([
        {
          id: 'undated-direct',
          slug: 'undated-direct-slug',
          title: 'Undated Direct Entry',
          category: 'National',
          isLive: true,
          dateInfo: { isoDate: '', dateOnly: '', timestampMs: 0, hasValidDate: false },
        },
      ], NOW);
      expect(injectedUndated).not.toContain('undated-direct-slug');
    });
  });
});
