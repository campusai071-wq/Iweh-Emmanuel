/**
 * Shared canonical category definitions and content normalization helpers for CampusAI News.
 *
 * Pure TypeScript module with zero browser-only or Firebase SDK dependencies so it can be
 * safely shared across React components, client services, Express API routes, and tests.
 *
 * IMPORTANT: Normalization is performed non-destructively on read/preparation. Existing
 * stored fields (IDs, slugs, URLs, original dates, raw content, images, engagement counters)
 * are preserved rather than deleted or rewritten.
 */

export const NEWS_CATEGORIES = [
  'JAMB',
  'Federal',
  'State',
  'Private',
  'Polytechnic',
  'COE',
  'Admission',
  'University Update',
  'WAEC / NECO',
  'Scholarships',
  'Jobs',
  'NYSC',
  'National',
] as const;

export type CanonicalNewsCategory = (typeof NEWS_CATEGORIES)[number];

export interface NewsCategoryMeta {
  name: CanonicalNewsCategory;
  slug: string;
  title: string;
  description: string;
  aliases: readonly string[];
}

export const NEWS_CATEGORY_META: Record<CanonicalNewsCategory, NewsCategoryMeta> = {
  JAMB: {
    name: 'JAMB',
    slug: 'jamb',
    title: 'JAMB Directives, CAPS Updates & UTME News (2026/2027)',
    description:
      'Official JAMB announcements, CAPS admission status updates, and UTME policy directives for Nigerian scholars.',
    aliases: ['jamb', 'jamb news', 'jamb update', 'jamb updates', 'jamb caps', 'caps', 'utme', 'jamb utme', 'jamb/utme'],
  },
  Federal: {
    name: 'Federal',
    slug: 'federal',
    title: 'Federal Universities Admission News & Post-UTME Updates',
    description:
      'Screening forms, departmental cutoff marks, and merit lists for all Federal Universities in Nigeria.',
    aliases: ['federal', 'federal university', 'federal universities', 'federal news', 'asuu', 'asuu strike', 'nuc', 'tetfund'],
  },
  State: {
    name: 'State',
    slug: 'state',
    title: 'State Universities Admission & Cutoff Updates 2026',
    description:
      'Post-UTME updates, catchment quota criteria, and screening releases for State Universities across Nigeria.',
    aliases: ['state', 'state university', 'state universities', 'state news'],
  },
  Private: {
    name: 'Private',
    slug: 'private',
    title: 'Private Universities Admission & Scholarship Notices',
    description:
      'Screening schedules, tuition guides, and admission announcements for top Private Universities in Nigeria.',
    aliases: ['private', 'private university', 'private universities', 'private news'],
  },
  Polytechnic: {
    name: 'Polytechnic',
    slug: 'polytechnic',
    title: 'Polytechnic ND/HND Admission News & ND Screening',
    description:
      'Official ND/HND Post-UTME forms, cut-off marks, and portal announcements for Nigerian Polytechnics.',
    aliases: ['polytechnic', 'polytechnics', 'poly', 'nbte', 'nd/hnd', 'hnd', 'yabatech'],
  },
  COE: {
    name: 'COE',
    slug: 'coe',
    title: 'Colleges of Education Admission News & NCE Updates',
    description:
      'NCE admission screening forms, cut-off benchmarks, and directives for Colleges of Education.',
    aliases: ['coe', 'college of education', 'colleges of education', 'nce', 'ncce'],
  },
  Admission: {
    name: 'Admission',
    slug: 'admission',
    title: 'University Admission Lists, Cut-Off Marks & Screening Updates',
    description:
      'Verified Post-UTME screening announcements, departmental cut-off marks, merit lists, and admission guidelines.',
    aliases: [
      'admission',
      'admissions',
      'admission news',
      'admission update',
      'admission updates',
      'admission list',
      'post utme',
      'post-utme',
      'postutme',
      'screening',
      'cutoff',
      'cut off',
      'cut-off',
      'merit list',
    ],
  },
  'University Update': {
    name: 'University Update',
    slug: 'university-update',
    title: 'University Updates, Academic Calendars & Institutional Bulletins',
    description:
      'Official campus announcements, senate decisions, resumption dates, accreditation news, and institutional notices.',
    aliases: [
      'university update',
      'university updates',
      'university news',
      'institution',
      'institutions',
      'institutional',
      'campus update',
      'campus updates',
      'campus news',
      'university',
    ],
  },
  'WAEC / NECO': {
    name: 'WAEC / NECO',
    slug: 'waec-neco',
    title: 'WAEC & NECO SSCE Results, Verification & Registration Updates',
    description:
      'Official WAEC and NECO SSCE release dates, result verification guides, GCE updates, and O-Level exam bulletins.',
    aliases: [
      'waec / neco',
      'waec/neco',
      'waec & neco',
      'waec and neco',
      'waec neco',
      'waec',
      'neco',
      'waec news',
      'neco news',
      'waec update',
      'neco update',
      'ssce',
      'gce',
      'nabteb',
      'o level',
      'o-level',
      'olevel',
      'wassce',
    ],
  },
  Scholarships: {
    name: 'Scholarships',
    slug: 'scholarships',
    title: 'Undergraduate Scholarships & Bursary Opportunities',
    description:
      'Verified federal, state, corporate, and international scholarship grants for Nigerian students.',
    aliases: [
      'scholarships',
      'scholarship',
      'scholarship news',
      'scholarship update',
      'scholarship updates',
      'bursary',
      'bursaries',
      'grant',
      'grants',
      'fellowship',
      'fellowships',
      'nelfund',
    ],
  },
  Jobs: {
    name: 'Jobs',
    slug: 'jobs',
    title: 'Graduate Trainee & Student Job Opportunities in Nigeria',
    description:
      'Verified graduate trainee positions, internships, and entry-level career openings across Nigeria.',
    aliases: [
      'jobs',
      'job',
      'career',
      'careers',
      'recruitment',
      'vacancy',
      'vacancies',
      'internship',
      'internships',
      'graduate trainee',
    ],
  },
  NYSC: {
    name: 'NYSC',
    slug: 'nysc',
    title: 'NYSC Call-Up & Mobilization Updates 2026',
    description:
      'Official NYSC Senate list verification, orientation camp dates, and mobilization news for graduates.',
    aliases: ['nysc', 'nysc news', 'nysc update', 'corps', 'youth service', 'mobilization'],
  },
  National: {
    name: 'National',
    slug: 'national',
    title: 'National Academic Policies & Higher Education News',
    description:
      'National higher education policies, federal education directives, and Nigeria-wide academic calendar updates.',
    aliases: ['national', 'national news', 'national update', 'education policy', 'ministry of education'],
  },
};

/**
 * Lookup table mapping normalized alias keys -> canonical News category.
 * Built once from NEWS_CATEGORY_META to prevent drift or duplicate definitions.
 */
export const NEWS_CATEGORY_ALIASES: Record<string, CanonicalNewsCategory> = (() => {
  const map: Record<string, CanonicalNewsCategory> = {};
  for (const cat of NEWS_CATEGORIES) {
    const meta = NEWS_CATEGORY_META[cat];
    map[normalizeCategoryKey(cat)] = cat;
    map[normalizeCategoryKey(meta.slug)] = cat;
    for (const alias of meta.aliases) {
      map[normalizeCategoryKey(alias)] = cat;
    }
  }
  return map;
})();

/**
 * Formats a raw category string into a comparison key by collapsing whitespace,
 * dashes, underscores, slashes, and ampersands while lowercasing.
 */
function normalizeCategoryKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s*[/&]\s*/g, ' / ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compacts punctuation even further for secondary exact alias matching
 * (e.g. "WAEC-NECO", "waec/neco", "WAEC & NECO" all match "waec neco").
 */
function normalizeCategoryCompactKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\u2013\u2014/_&-]+/g, ' ')
    .replace(/\band\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const COMPACT_CATEGORY_ALIASES: Record<string, CanonicalNewsCategory> = (() => {
  const map: Record<string, CanonicalNewsCategory> = {};
  for (const [key, canonical] of Object.entries(NEWS_CATEGORY_ALIASES)) {
    const compact = normalizeCategoryCompactKey(key);
    if (compact) map[compact] = canonical;
  }
  return map;
})();

export function isCanonicalNewsCategory(value: unknown): value is CanonicalNewsCategory {
  return typeof value === 'string' && (NEWS_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Infers a canonical category from article title keywords ONLY when no raw category was supplied.
 */
function inferCategoryFromTitle(title: string): CanonicalNewsCategory {
  const t = String(title || '').toLowerCase();
  if (!t) return 'National';

  if (/\b(jamb|caps|utme)\b/.test(t) && !/\bpost[\s-]?utme\b/.test(t)) return 'JAMB';
  if (/\b(waec|neco|ssce|gce|nabteb|wassce)\b/.test(t)) return 'WAEC / NECO';
  if (/\b(scholarship|scholarships|bursary|bursaries|nelfund)\b/.test(t)) return 'Scholarships';
  if (/\bnysc\b|\byouth service\b|\bcorps member/.test(t)) return 'NYSC';
  if (/\b(job|jobs|recruit|recruitment|vacancy|vacancies|hiring|internship)\b/.test(t)) return 'Jobs';
  if (/\b(polytechnic|yabatech|nbte|hnd)\b/.test(t)) return 'Polytechnic';
  if (/\b(college of education|coe|nce)\b/.test(t)) return 'COE';
  if (/\b(asuu|strike|nuc|federal university)\b/.test(t)) return 'Federal';
  if (/\b(post[\s-]?utme|screening|cut[\s-]?off|cutoff|admission list|merit list)\b/.test(t)) return 'Admission';
  if (/\bstate university\b/.test(t)) return 'State';
  if (/\bprivate university\b|\bcovenant university\b|\bbabcock\b/.test(t)) return 'Private';

  return 'National';
}

export interface NormalizeCategoryOptions {
  /** Optional article title used ONLY to infer a category when rawCategory is empty/missing. */
  title?: string;
  /** Whether to infer from title when rawCategory is empty/missing (default: true). */
  inferFromTitle?: boolean;
  /** Fallback category when rawCategory is empty and title yields no match (default: 'National'). */
  fallback?: string;
}

/**
 * Normalizes a raw News category string into its canonical CampusAI category.
 *
 * - Maps known canonical names, legacy aliases, casing, and harmless formatting differences.
 * - Preserves unknown non-empty categories safely instead of silently discarding them.
 * - Supports legacy `(rawCategory, title)` string second arg for seamless migration from dbService.
 */
export function normalizeNewsCategory(
  rawCategory?: unknown,
  titleOrOptions?: string | NormalizeCategoryOptions
): string {
  const opts: NormalizeCategoryOptions =
    typeof titleOrOptions === 'string'
      ? { title: titleOrOptions, inferFromTitle: true }
      : (titleOrOptions || {});

  const inferFromTitle = opts.inferFromTitle ?? true;
  const fallback = opts.fallback ?? 'National';

  const cleanedRaw = typeof rawCategory === 'string'
    ? rawCategory.trim().replace(/\s+/g, ' ')
    : '';

  if (cleanedRaw) {
    // 1. Direct normalized alias lookup
    const key = normalizeCategoryKey(cleanedRaw);
    if (NEWS_CATEGORY_ALIASES[key]) {
      return NEWS_CATEGORY_ALIASES[key];
    }

    // 2. Compact punctuation-insensitive alias lookup (e.g. "WAEC-NECO", "waec & neco")
    const compactKey = normalizeCategoryCompactKey(cleanedRaw);
    if (COMPACT_CATEGORY_ALIASES[compactKey]) {
      return COMPACT_CATEGORY_ALIASES[compactKey];
    }

    // 3. Conservative phrase matching for legacy compound labels (e.g. "JAMB CAPS Update", "Scholarship Alert")
    if (/\b(jamb|caps)\b/.test(compactKey) || (/\butme\b/.test(compactKey) && !/\bpost utme\b/.test(compactKey))) {
      return 'JAMB';
    }
    if (/\b(waec|neco|ssce|gce|nabteb|wassce)\b/.test(compactKey)) {
      return 'WAEC / NECO';
    }
    if (/\b(scholarship|scholarships|bursary|bursaries|grant|grants|fellowship|nelfund)\b/.test(compactKey)) {
      return 'Scholarships';
    }
    if (/\b(nysc|corps)\b/.test(compactKey)) {
      return 'NYSC';
    }
    if (/\b(polytechnic|polytechnics|yabatech|nbte)\b/.test(compactKey)) {
      return 'Polytechnic';
    }
    if (/\b(coe|college of education|colleges of education|ncce)\b/.test(compactKey)) {
      return 'COE';
    }
    if (/\b(job|jobs|vacancy|vacancies|recruit|recruitment|career|careers)\b/.test(compactKey)) {
      return 'Jobs';
    }
    if (/\b(asuu|nuc)\b/.test(compactKey)) {
      return 'Federal';
    }
    if (/\b(admission|admissions|post utme|screening|cut off|cutoff|merit list)\b/.test(compactKey)) {
      return 'Admission';
    }
    if (/\b(university update|university updates|campus update|campus news|university news|institution)\b/.test(compactKey)) {
      return 'University Update';
    }
    if (/\bstate\b/.test(compactKey)) {
      return 'State';
    }
    if (/\bprivate\b/.test(compactKey)) {
      return 'Private';
    }
    if (/\bfederal\b/.test(compactKey)) {
      return 'Federal';
    }

    // 4. Preserve unknown categories safely rather than discarding article metadata
    return cleanedRaw;
  }

  if (inferFromTitle && opts.title) {
    return inferCategoryFromTitle(opts.title);
  }

  return fallback;
}

/**
 * Returns the canonical URL slug for a category name (preserves existing slugs like `/news/jamb`).
 */
export function getNewsCategorySlug(category: string): string {
  const normalized = normalizeNewsCategory(category, { inferFromTitle: false, fallback: 'National' });
  if (isCanonicalNewsCategory(normalized)) {
    return NEWS_CATEGORY_META[normalized].slug;
  }
  return normalized
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Resolves a `/news/:slug` route segment to its category metadata, preserving legacy
 * routes such as `/news/waec`, `/news/neco`, `/news/jamb`, `/news/scholarship`, and
 * `/news/institution`.
 */
export function resolveNewsCategoryFromSlug(slug?: string | null): {
  category: CanonicalNewsCategory;
  meta: NewsCategoryMeta;
  routeSlug: string;
  headingName: string;
} | null {
  if (!slug || typeof slug !== 'string') return null;
  const clean = slug.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  if (!clean) return null;

  // Preserve distinct display titles on legacy /news/waec and /news/neco URLs while routing
  // filter matching to the canonical "WAEC / NECO" category.
  if (clean === 'waec') {
    const meta = NEWS_CATEGORY_META['WAEC / NECO'];
    return {
      category: 'WAEC / NECO',
      meta: {
        ...meta,
        title: 'WAEC SSCE Results, Verification & Registration Updates',
        description: 'Official WAEC SSCE release dates, result verification PIN guides, and GCE registration updates.',
      },
      routeSlug: 'waec',
      headingName: 'WAEC',
    };
  }
  if (clean === 'neco') {
    const meta = NEWS_CATEGORY_META['WAEC / NECO'];
    return {
      category: 'WAEC / NECO',
      meta: {
        ...meta,
        title: 'NECO SSCE Results & Portal Registration Updates',
        description: 'Official NECO SSCE result releases, result token guides, and national examination updates.',
      },
      routeSlug: 'neco',
      headingName: 'NECO',
    };
  }

  const key = normalizeCategoryKey(clean);
  const compact = normalizeCategoryCompactKey(clean);
  const matched = NEWS_CATEGORY_ALIASES[key] || COMPACT_CATEGORY_ALIASES[compact];
  if (!matched) return null;

  const meta = NEWS_CATEGORY_META[matched];
  return {
    category: matched,
    meta,
    routeSlug: clean,
    headingName: meta.name,
  };
}

/**
 * Checks whether an article's category matches a target filter category using canonical normalization.
 */
export function matchesNewsCategory(articleCategory: unknown, filterCategory: unknown): boolean {
  if (typeof filterCategory !== 'string' || !filterCategory.trim()) return true;
  const normFilter = normalizeNewsCategory(filterCategory, { inferFromTitle: false, fallback: '' });
  if (!normFilter) return true;
  const normArticle = normalizeNewsCategory(articleCategory, { inferFromTitle: false, fallback: '' });
  return normArticle.toLowerCase() === normFilter.toLowerCase();
}

/**
 * Returns the deduplicated canonical category list for UI filter bars and dropdowns.
 * If `currentValue` is a non-empty unknown category (legacy/custom), appends it so editors
 * do not accidentally overwrite it on save.
 */
export function getNewsEditorCategories(currentValue?: string | null): string[] {
  const list: string[] = [...NEWS_CATEGORIES];
  if (typeof currentValue === 'string' && currentValue.trim()) {
    const normalized = normalizeNewsCategory(currentValue, { inferFromTitle: false, fallback: '' });
    if (normalized && !list.some(c => c.toLowerCase() === normalized.toLowerCase())) {
      list.push(normalized);
    }
  }
  return list;
}

export interface NormalizedNewsDate {
  raw: string;
  timestampMs: number;
  isoDate: string;
  dateOnly: string;
  displayDate: string;
  isValid: boolean;
}

/**
 * Parses Firestore Timestamps, serialized `{ seconds }` / `{ _seconds }` objects,
 * `Date` objects, numeric epoch timestamps, ISO strings, and display date strings.
 * Rejects bracketed placeholders (e.g. `[Insert Date]`) and invalid values safely.
 */
export function normalizeNewsDate(val: unknown): NormalizedNewsDate {
  const empty: NormalizedNewsDate = {
    raw: '',
    timestampMs: 0,
    isoDate: '',
    dateOnly: '',
    displayDate: '',
    isValid: false,
  };

  if (val === null || val === undefined || val === '') return empty;

  let ms = 0;
  let rawStr = '';
  let wasReadableString = false;

  if (val instanceof Date) {
    ms = val.getTime();
  } else if (typeof val === 'object') {
    const obj = val as Record<string, any>;
    if (typeof obj.toMillis === 'function') {
      const res = obj.toMillis();
      ms = typeof res === 'number' ? res : 0;
    } else if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      ms = d instanceof Date ? d.getTime() : 0;
    } else if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const nanos = typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds) ? obj.nanoseconds : 0;
      ms = obj.seconds * 1000 + Math.floor(nanos / 1_000_000);
    } else if (typeof obj._seconds === 'number' && Number.isFinite(obj._seconds)) {
      const nanos = typeof obj._nanoseconds === 'number' && Number.isFinite(obj._nanoseconds) ? obj._nanoseconds : 0;
      ms = obj._seconds * 1000 + Math.floor(nanos / 1_000_000);
    } else {
      return empty;
    }
  } else if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return empty;
    // Normalize 10-digit / sub-1e12 positive epoch numbers from Unix seconds to milliseconds
    ms = val < 1e12 ? val * 1000 : val;
  } else if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed.includes('[') || trimmed.includes(']') || /\binsert\b/i.test(trimmed)) {
      return { ...empty, raw: '' };
    }
    rawStr = trimmed;
    // Handle numeric string timestamps (e.g. "1760522400000")
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      ms = trimmed.length === 10 ? num * 1000 : num;
    } else {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) {
        ms = parsed;
        // Preserve already-formatted human-readable strings (e.g. "March 17, 2026")
        if (!/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
          wasReadableString = true;
        }
      } else {
        return { ...empty, raw: trimmed };
      }
    }
  } else {
    return empty;
  }

  if (!Number.isFinite(ms) || ms <= 0) {
    return { ...empty, raw: rawStr };
  }

  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) {
    return { ...empty, raw: rawStr };
  }

  const isoDate = d.toISOString();
  const dateOnly = isoDate.slice(0, 10);
  let displayDate = rawStr;
  if (!wasReadableString) {
    try {
      displayDate = d.toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'Africa/Lagos',
      });
    } catch {
      displayDate = dateOnly;
    }
  }

  return {
    raw: rawStr || isoDate,
    timestampMs: ms,
    isoDate,
    dateOnly,
    displayDate,
    isValid: true,
  };
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed) return trimmed;
    }
  }
  return '';
}

function selectCompleteArticleBody(raw: Record<string, any>): string {
  const candidates = [raw.fullContent, raw.content, raw.body]
    .filter((v): v is string => typeof v === 'string')
    .map(v => v.trim())
    .filter(Boolean);

  if (candidates.length === 0) return '';
  if (candidates.length === 1) return candidates[0];

  // Never let a short summary accidentally overwrite a fuller body when both
  // `fullContent` and `content` (or `body`) exist on the same legacy record.
  return candidates.reduce((best, cur) => (cur.length > best.length ? cur : best), candidates[0]);
}

function deriveSlugFallback(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/--+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

export const NON_PUBLIC_NEWS_STATUSES = new Set([
  'draft',
  'pending',
  'pending_review',
  'pending-review',
  'review',
  'archived',
  'unpublished',
  'rejected',
]);

export const PUBLIC_NEWS_STATUSES = new Set([
  'published',
  'live',
  'active',
]);

function hasNonEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  return true;
}

function derivePublicationStatus(raw: Record<string, any>, defaultIsLive: boolean): {
  isLive: boolean;
  status?: string;
} {
  const rawStatus = typeof raw.status === 'string' ? raw.status.trim() : '';
  const statusLower = rawStatus.toLowerCase();

  if (typeof raw.isLive === 'boolean') {
    return rawStatus ? { isLive: raw.isLive, status: rawStatus } : { isLive: raw.isLive };
  }

  if (PUBLIC_NEWS_STATUSES.has(statusLower)) {
    return { isLive: true, status: rawStatus };
  }
  if (NON_PUBLIC_NEWS_STATUSES.has(statusLower)) {
    return { isLive: false, status: rawStatus };
  }

  return rawStatus ? { isLive: defaultIsLive, status: rawStatus } : { isLive: defaultIsLive };
}

/**
 * Detects contradictory publication metadata where `isLive === true` is paired
 * with a non-public workflow status (e.g. `draft`, `pending`, `archived`).
 */
export function hasNewsStatusConflict(item: Record<string, any> | null | undefined): boolean {
  if (!item || typeof item !== 'object') return false;
  const statusLower = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
  return item.isLive === true && NON_PUBLIC_NEWS_STATUSES.has(statusLower);
}

export interface VisibilityCheckOptions {
  /** Override current timestamp (ms) for deterministic testing. */
  now?: number;
  /** Whether to allow future-dated or scheduled articles not yet due (default: false). */
  includeFuture?: boolean;
  /** Whether to allow unpublished/draft/pending/review/archived articles (default: false). */
  includeUnpublished?: boolean;
}

/**
 * Resolves whether an article has an explicit valid non-empty date among primary or fallback fields,
 * and returns any future publication / scheduled timestamp violation.
 * Does NOT fall back to `Date.now()` when dates are missing or invalid.
 */
export function evaluateNewsPublicationTiming(
  item: Record<string, any> | null | undefined,
  now: number = Date.now()
): {
  isFutureDate: boolean;
  isScheduledPending: boolean;
  hasInvalidPublishAt: boolean;
  effectiveTimestampMs: number;
} {
  if (!item || typeof item !== 'object') {
    return {
      isFutureDate: false,
      isScheduledPending: false,
      hasInvalidPublishAt: false,
      effectiveTimestampMs: 0,
    };
  }

  const statusLower = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
  const hasPublishAt = hasNonEmptyValue(item.publishAt);
  let hasInvalidPublishAt = false;
  let isScheduledPending = false;
  let publishAtMs = 0;

  if (hasPublishAt) {
    const parsedPublishAt = normalizeNewsDate(item.publishAt);
    if (!parsedPublishAt.isValid) {
      hasInvalidPublishAt = true;
    } else {
      publishAtMs = parsedPublishAt.timestampMs;
      if (publishAtMs > now) {
        isScheduledPending = true;
      }
    }
  } else if (statusLower === 'scheduled') {
    // A "scheduled" record missing a valid publishAt must fail closed on public feeds
    hasInvalidPublishAt = true;
    isScheduledPending = true;
  }

  // Evaluate explicit publication date fields directly (never mutating historical values).
  // Check publishDate / publishedAt / date, plus publishedAtIso / dateMs when readable string lost precision.
  let isFutureDate = false;
  let explicitPubMs = 0;
  let hasAnyExplicitPubCandidate = false;
  let hasValidExplicitPubCandidate = false;

  for (const candidate of [item.publishDate, item.publishedAt, item.date]) {
    if (!hasNonEmptyValue(candidate)) continue;
    hasAnyExplicitPubCandidate = true;
    const parsed = normalizeNewsDate(candidate);
    if (parsed.isValid) {
      hasValidExplicitPubCandidate = true;
      if (explicitPubMs === 0) explicitPubMs = parsed.timestampMs;
      if (parsed.timestampMs > now) {
        isFutureDate = true;
      }
    }
  }

  // Also respect normalized ISO/epoch metadata if no explicit candidate contradicted it (or if it is strictly newer)
  if (hasNonEmptyValue(item.publishedAtIso)) {
    const parsedIso = normalizeNewsDate(item.publishedAtIso);
    if (parsedIso.isValid) {
      if (explicitPubMs === 0) explicitPubMs = parsedIso.timestampMs;
      if (!hasAnyExplicitPubCandidate && parsedIso.timestampMs > now) {
        isFutureDate = true;
      }
    }
  } else if (typeof item.dateMs === 'number' && Number.isFinite(item.dateMs) && item.dateMs > 0) {
    if (explicitPubMs === 0) explicitPubMs = item.dateMs;
    if (!hasAnyExplicitPubCandidate && item.dateMs > now) {
      isFutureDate = true;
    }
  }

  // If explicit date strings were supplied (e.g., date: "invalid") AND none of the explicit or
  // fallback timestamps (createdAt / updatedAt) yielded a valid date, reject when status isn't live.
  const fallbackMs =
    normalizeNewsDate(item.createdAt).timestampMs ||
    normalizeNewsDate(item.updatedAt).timestampMs ||
    normalizeNewsDate(item.archivedAt).timestampMs;

  if (hasAnyExplicitPubCandidate && !hasValidExplicitPubCandidate && fallbackMs === 0) {
    hasInvalidPublishAt = hasInvalidPublishAt || statusLower === 'scheduled';
  }

  const effectiveTimestampMs = publishAtMs || explicitPubMs || fallbackMs || 0;

  return {
    isFutureDate,
    isScheduledPending,
    hasInvalidPublishAt,
    effectiveTimestampMs,
  };
}

/**
 * Authoritative visibility predicate used across public feeds, article resolution,
 * SSR/SEO injection, search indexing, and XML sitemaps.
 *
 * Fail-closed rules:
 * - Rejects records missing a title or explicitly marked `isLive === false`.
 * - Rejects records in draft/pending/review/archived/unpublished/rejected states regardless of `isLive`.
 * - Requires explicit live approval (`isLive === true` or status `published`/`live`/`active`).
 * - Enforces `publishAt` (must be valid and `<= now` when present; required for `status === 'scheduled'`).
 * - Excludes future-dated articles (`date`/`publishDate`/`publishedAt > now`).
 * - Existing live articles without `publishAt` remain publicly visible.
 */
export function isNewsArticlePubliclyVisible(
  item: Record<string, any> | null | undefined,
  optionsOrNow: number | VisibilityCheckOptions = Date.now()
): boolean {
  if (!item || typeof item !== 'object') return false;

  const opts: VisibilityCheckOptions =
    typeof optionsOrNow === 'number' ? { now: optionsOrNow } : (optionsOrNow || {});
  const now = opts.now ?? Date.now();
  const includeFuture = opts.includeFuture ?? false;
  const includeUnpublished = opts.includeUnpublished ?? false;

  const title = firstNonEmptyString(item.title, item.headline);
  if (!title) return false;

  const rawStatus = typeof item.status === 'string' ? item.status.trim() : '';
  const statusLower = rawStatus.toLowerCase();

  if (!includeUnpublished) {
    if (item.isLive === false) return false;
    if (NON_PUBLIC_NEWS_STATUSES.has(statusLower)) return false;

    const isExplicitlyApproved =
      item.isLive === true || PUBLIC_NEWS_STATUSES.has(statusLower);
    if (!isExplicitlyApproved) return false;
  }

  const timing = evaluateNewsPublicationTiming(item, now);

  if (!includeFuture) {
    if (timing.hasInvalidPublishAt) return false;
    if (timing.isScheduledPending) return false;
    if (timing.isFutureDate) return false;

    // Missing or invalid explicit date when publishAt is absent and status is scheduled already
    // returned false via hasInvalidPublishAt; also guard explicit broken dates when no valid
    // fallback creation/update timestamp exists unless it is a valid legacy live record with no date field.
    const hasExplicitDateField =
      Boolean((item as any).__hasInvalidExplicitDate) ||
      hasNonEmptyValue(item.date) ||
      hasNonEmptyValue(item.publishDate) ||
      hasNonEmptyValue(item.publishedAt);
    if (hasExplicitDateField && timing.effectiveTimestampMs === 0) {
      return false;
    }
  }

  return true;
}

export interface NormalizeNewsRecordOptions {
  /** Fallback document ID when `raw.id` is absent (e.g. Firestore `docSnap.id`). */
  fallbackId?: string;
  /** Default `isLive` value when neither `isLive` nor a known `status` is present. */
  defaultIsLive?: boolean;
  /** Whether to infer category from title if `raw.category` is missing (default: true). */
  inferCategoryFromTitle?: boolean;
}

/**
 * Normalizes a raw News article record (from Firestore, proxy API, MOCK_NEWS, local cache,
 * scraper, or AI generator) into a consistent NewsItem-compatible shape without discarding
 * any original fields or mutating the input object.
 */
export function normalizeNewsRecord<T extends Record<string, any> = Record<string, any>>(
  raw: T | null | undefined,
  options: NormalizeNewsRecordOptions = {}
): T & {
  id: string;
  slug: string;
  title: string;
  category: string;
  date: string;
  author?: string;
  image: string;
  images?: string[];
  excerpt: string;
  fullContent: string;
  isLive: boolean;
  status?: string;
  sourceUrl?: string;
  tags?: string[];
  dateMs: number;
  publishedAtIso: string;
} {
  const input: Record<string, any> = raw && typeof raw === 'object' ? raw : {};
  const defaultIsLive = options.defaultIsLive ?? false;
  const inferFromTitle = options.inferCategoryFromTitle ?? true;

  const id = firstNonEmptyString(input.id, options.fallbackId, input.slug);
  const title = firstNonEmptyString(input.title, input.headline);

  // Strictly preserve existing stored slugs/URLs; only derive one when missing
  const existingSlug = firstNonEmptyString(input.slug);
  const slug = existingSlug || (title ? deriveSlugFallback(title) : id);

  // Category: canonicalize aliases and preserve unknown non-empty categories safely
  const category = normalizeNewsCategory(input.category, {
    title,
    inferFromTitle,
    fallback: 'National',
  });

  // Body: choose the most complete non-empty body across fullContent / content / body
  const fullContent = selectCompleteArticleBody(input);

  // Summary/excerpt: never overwrites fullContent
  const excerpt = firstNonEmptyString(input.excerpt, input.summary, input.description);

  // Publication date: inspect date -> publishDate -> publishedAt, then fall back cleanly
  const primaryCandidates = [input.date, input.publishDate, input.publishedAt];
  const hadExplicitPrimaryDate = primaryCandidates.some(hasNonEmptyValue);
  let parsedDate: NormalizedNewsDate = normalizeNewsDate(null);
  let rawNonEmptyDate = '';
  for (const candidate of primaryCandidates) {
    if (typeof candidate === 'string' && candidate.trim() && !rawNonEmptyDate) {
      const t = candidate.trim();
      if (!t.includes('[') && !t.includes(']')) rawNonEmptyDate = t;
    }
    const attempt = normalizeNewsDate(candidate);
    if (attempt.isValid) {
      parsedDate = attempt;
      break;
    }
  }
  if (!parsedDate.isValid) {
    for (const fallbackCandidate of [input.createdAt, input.archivedAt, input.updatedAt]) {
      const attempt = normalizeNewsDate(fallbackCandidate);
      if (attempt.isValid) {
        parsedDate = attempt;
        break;
      }
    }
  }

  // Keep valid display date; preserve raw string if present and non-bracketed when unparseable
  const date = parsedDate.isValid ? parsedDate.displayDate : rawNonEmptyDate;

  // Image resolution: check image, featuredImage, imageUrl, coverImage, images[]
  const galleryCandidates: string[] = [];
  if (Array.isArray(input.images)) {
    for (const entry of input.images) {
      if (typeof entry === 'string' && entry.trim() && !galleryCandidates.includes(entry.trim())) {
        galleryCandidates.push(entry.trim());
      }
    }
  }
  const primaryImage = firstNonEmptyString(
    input.image,
    input.featuredImage,
    input.imageUrl,
    input.coverImage,
    galleryCandidates[0]
  );
  if (primaryImage && !galleryCandidates.includes(primaryImage)) {
    galleryCandidates.unshift(primaryImage);
  }

  // Author & sourceUrl
  const author = firstNonEmptyString(input.author);
  const sourceUrl = firstNonEmptyString(input.sourceUrl);

  // Tags
  const tags = Array.isArray(input.tags)
    ? input.tags
        .filter((t): t is string => typeof t === 'string')
        .map(t => t.trim())
        .filter(Boolean)
    : undefined;

  // Publication status
  const { isLive, status } = derivePublicationStatus(input, defaultIsLive);

  const normalized: Record<string, any> = {
    ...input,
    id,
    slug,
    title,
    category,
    date,
    ...(author ? { author } : {}),
    image: primaryImage,
    ...(galleryCandidates.length > 0 ? { images: galleryCandidates } : {}),
    excerpt,
    fullContent,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(tags !== undefined ? { tags } : {}),
    isLive,
    ...(status !== undefined ? { status } : {}),
    dateMs: parsedDate.timestampMs,
    publishedAtIso: parsedDate.isoDate,
  };

  if ((hadExplicitPrimaryDate || Boolean(input.__hasInvalidExplicitDate)) && !parsedDate.isValid) {
    Object.defineProperty(normalized, '__hasInvalidExplicitDate', {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }

  return normalized as any;
}

// ─── Phase 3B: CMS Workflow Classification, Validation & Transition Guards ────

export type NewsWorkflowBucket =
  | 'draft'
  | 'pending_review'
  | 'scheduled'
  | 'published'
  | 'archived'
  | 'conflict';

export const ALLOWED_WORKFLOW_TRANSITIONS: Record<NewsWorkflowBucket, readonly NewsWorkflowBucket[]> = {
  draft: ['draft', 'pending_review', 'scheduled', 'published', 'archived'],
  pending_review: ['draft', 'pending_review', 'scheduled', 'published', 'archived'],
  scheduled: ['draft', 'scheduled', 'published', 'archived'],
  published: ['published', 'archived'],
  archived: ['draft', 'pending_review', 'archived'],
  conflict: ['draft', 'published', 'archived'],
};

/**
 * Classifies any news record into exactly one CMS workflow bucket.
 * Conflict detection runs FIRST so `isLive: true` + non-public status records
 * (such as the 63 existing conflicted records) are never misclassified as published.
 */
export function classifyNewsWorkflowBucket(
  item: Record<string, any> | null | undefined,
  now: number = Date.now()
): NewsWorkflowBucket {
  if (!item || typeof item !== 'object') return 'draft';

  if (hasNewsStatusConflict(item)) {
    return 'conflict';
  }

  const rawStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';

  if (rawStatus === 'archived') {
    return 'archived';
  }

  if (rawStatus === 'pending' || rawStatus === 'pending_review' || rawStatus === 'pending-review' || rawStatus === 'review') {
    return 'pending_review';
  }

  const timing = evaluateNewsPublicationTiming(item, now);

  if (rawStatus === 'scheduled') {
    // Scheduled articles remain in the scheduled bucket until their release time arrives
    // (or stay in scheduled if publishAt is missing/invalid so admins can fix them).
    if (timing.isScheduledPending || timing.hasInvalidPublishAt) {
      return 'scheduled';
    }
    return isNewsArticlePubliclyVisible(item, { now }) ? 'published' : 'scheduled';
  }

  if (rawStatus === 'draft' || rawStatus === 'unpublished' || rawStatus === 'rejected') {
    return 'draft';
  }

  if (timing.isScheduledPending) {
    return 'scheduled';
  }

  if (isNewsArticlePubliclyVisible(item, { now })) {
    return 'published';
  }

  if (item.isLive === false) {
    return 'draft';
  }

  return 'pending_review';
}

export function getNewsWorkflowLabel(bucket: NewsWorkflowBucket): string {
  switch (bucket) {
    case 'draft':
      return 'Draft';
    case 'pending_review':
      return 'Pending Review';
    case 'scheduled':
      return 'Scheduled';
    case 'published':
      return 'Published';
    case 'archived':
      return 'Archived';
    case 'conflict':
      return 'Conflict';
  }
}

export function computeNewsSlug(rawSlug: string | undefined | null, title: string): string {
  const base = (rawSlug && rawSlug.trim()) ? rawSlug.trim() : String(title || '').trim();
  return base
    .toLowerCase()
    .replace(/['"`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
    .slice(0, 180);
}

/**
 * Pure URL validator aligned with server-side SSRF protections.
 * Allows only safe http/https URLs without credentials or local/private IP hosts.
 */
export function isSafeCmsUrl(rawUrl: unknown, allowRelativePath: boolean = false): boolean {
  if (rawUrl === undefined || rawUrl === null) return true;
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;

  if (allowRelativePath && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return false;
  }

  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 127 || a === 10 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }

  return true;
}

export interface NewsValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateNewsArticleDraft(input: Record<string, any> | null | undefined): NewsValidationResult {
  const errors: string[] = [];
  const title = firstNonEmptyString(input?.title, input?.headline);
  if (!title) {
    errors.push('Article headline is required.');
  } else if (title.length > 500) {
    errors.push('Article headline must be 500 characters or fewer.');
  }

  const rawSlug = typeof input?.slug === 'string' ? input.slug.trim() : '';
  if (rawSlug) {
    if (!/^[a-z0-9][a-z0-9-]{0,199}$/.test(rawSlug)) {
      errors.push('Slug may only contain lowercase letters, numbers, and hyphens.');
    }
  }

  if (input?.sourceUrl && !isSafeCmsUrl(input.sourceUrl)) {
    errors.push('Source URL must be a valid public http:// or https:// URL.');
  }

  if (input?.image && typeof input.image === 'string' && !input.image.startsWith('data:image/') && !isSafeCmsUrl(input.image, true)) {
    errors.push('Featured image URL must be a valid public http:// or https:// URL.');
  }

  if (Array.isArray(input?.images)) {
    for (const img of input.images) {
      if (typeof img === 'string' && img.trim() && !img.startsWith('data:image/') && !isSafeCmsUrl(img, true)) {
        errors.push('One or more gallery image URLs are invalid or unsafe.');
        break;
      }
    }
  }

  if (typeof input?.seoTitle === 'string' && input.seoTitle.length > 160) {
    errors.push('SEO title should be 160 characters or fewer.');
  }
  if (typeof input?.seoDescription === 'string' && input.seoDescription.length > 320) {
    errors.push('SEO description should be 320 characters or fewer.');
  }

  return { valid: errors.length === 0, errors };
}

export function validateNewsArticleForPublish(input: Record<string, any> | null | undefined): NewsValidationResult {
  const base = validateNewsArticleDraft(input);
  const errors = [...base.errors];

  const excerpt = firstNonEmptyString(input?.excerpt, input?.summary, input?.description);
  if (!excerpt) {
    errors.push('Excerpt / summary is required before publishing.');
  }

  const body = selectCompleteArticleBody(input || {});
  if (!body) {
    errors.push('Full article content is required before publishing.');
  }

  const category = firstNonEmptyString(input?.category);
  if (!category) {
    errors.push('A canonical category is required before publishing.');
  }

  return { valid: errors.length === 0, errors };
}

export function validateScheduledPublishAt(
  rawPublishAt: unknown,
  now: number = Date.now()
): { valid: boolean; isoString: string; timestampMs: number; error?: string } {
  if (!hasNonEmptyValue(rawPublishAt)) {
    return { valid: false, isoString: '', timestampMs: 0, error: 'A future publication date and time is required.' };
  }
  const parsed = normalizeNewsDate(rawPublishAt);
  if (!parsed.isValid) {
    return { valid: false, isoString: '', timestampMs: 0, error: 'Scheduled publication date/time is invalid.' };
  }
  if (parsed.timestampMs <= now) {
    return { valid: false, isoString: '', timestampMs: 0, error: 'Scheduled publication date/time must be in the future.' };
  }
  return { valid: true, isoString: parsed.isoDate, timestampMs: parsed.timestampMs };
}
