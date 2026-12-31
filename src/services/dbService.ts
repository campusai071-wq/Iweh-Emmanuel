import { NewsItem, NewsAuditLogEntry, BillboardAd, Comment, BroadcastEmail, ChatMessage, UserActivity, UniversityCategory, SchoolUgcPost } from '../types';
import { TICKER_HEADLINES } from '../constants';
import { db, auth, firestoreDatabaseId, hasLocalFirebase } from './firebaseConfig';
export { db };
import { slugify, stringify, cleanObject, getApiUrl } from './utils';
import { collection, addDoc, getDocs, deleteDoc, doc, query, orderBy, setDoc, Timestamp, where, updateDoc, getDoc, limit, writeBatch, getDocFromServer, getCountFromServer, increment, onSnapshot, startAfter } from "firebase/firestore";
import { handleFirestoreError, OperationType } from './firestoreUtils';
import axios from 'axios';
import { getAuthHeaders } from '../lib/authHeaders';
import { submitToIndexNow } from './indexNowService';
import {
  isNewsArticlePubliclyVisible,
  matchesNewsCategory,
  normalizeNewsCategory,
  normalizeNewsDate,
  normalizeNewsRecord,
} from '../utils/newsNormalization';

const NEWS_KEY = 'campusai_published_news';

/**
 * Ticker Headlines Logic
 */
let cachedTickerHeadlines: string[] | null = null;
let lastTickerFetchTime = 0;
let pendingTickerFetch: Promise<string[]> | null = null;
const TICKER_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache

export const getTickerHeadlines = async (): Promise<string[]> => {
  if (!db) return TICKER_HEADLINES;

  const now = Date.now();
  if (cachedTickerHeadlines && (now - lastTickerFetchTime < TICKER_CACHE_TTL_MS)) {
    return cachedTickerHeadlines;
  }

  if (pendingTickerFetch) {
    return pendingTickerFetch;
  }

  pendingTickerFetch = (async () => {
    try {
      const snap = await getDoc(doc(db, "settings", "ticker"));
      const headlines = snap.exists() ? (snap.data().headlines || TICKER_HEADLINES) : TICKER_HEADLINES;
      cachedTickerHeadlines = headlines;
      lastTickerFetchTime = Date.now();
      return headlines;
    } catch (e) {
      console.warn("Could not fetch ticker headlines:", e);
      return cachedTickerHeadlines || TICKER_HEADLINES;
    } finally {
      pendingTickerFetch = null;
    }
  })();

  return pendingTickerFetch;
};

export const saveTickerHeadlines = async (headlines: string[]) => {
  if (!db) return;
  try {
    await setDoc(doc(db, "settings", "ticker"), { headlines, updatedAt: Timestamp.now() });
    cachedTickerHeadlines = headlines;
    lastTickerFetchTime = Date.now();
  } catch (e) {
    handleFirestoreError(e, OperationType.WRITE, "settings/ticker");
  }
};

// In-memory cache variables for global sync metadata to prevent redundant reads
let cachedGlobalSyncMetadata: { lastSync: number } | null = null;
let lastMetadataFetchTime = 0;
let pendingMetadataFetch: Promise<{ lastSync: number }> | null = null;
const METADATA_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes cache (was 120s)

export const getGlobalSyncMetadata = async (): Promise<{ lastSync: number }> => {
  if (!db) return { lastSync: 0 };
  
  const now = Date.now();
  if (cachedGlobalSyncMetadata && (now - lastMetadataFetchTime < METADATA_CACHE_TTL_MS)) {
    return cachedGlobalSyncMetadata;
  }

  if (pendingMetadataFetch) {
    return pendingMetadataFetch;
  }

  pendingMetadataFetch = (async () => {
    try {
      const snap = await getDoc(doc(db, "settings", "sync"));
      const data = snap.exists() ? { lastSync: snap.data().lastSync || 0 } : { lastSync: 0 };
      cachedGlobalSyncMetadata = data;
      lastMetadataFetchTime = Date.now();
      return data;
    } catch (e) {
      return cachedGlobalSyncMetadata || { lastSync: 0 };
    } finally {
      pendingMetadataFetch = null;
    }
  })();

  return pendingMetadataFetch;
};

export const updateGlobalSyncMetadata = async (lastSync: number) => {
  if (!db) return;
  try {
    await setDoc(doc(db, "settings", "sync"), { lastSync, updatedAt: Timestamp.now() }, { merge: true });
    cachedGlobalSyncMetadata = { lastSync };
    lastMetadataFetchTime = Date.now();
  } catch (e) {
    console.error("Error updating sync metadata:", e);
  }
};


/**
 * News Persistence & Archival
 */
export interface GetNewsBySlugOptions {
  includeUnpublished?: boolean;
  includeFuture?: boolean;
  now?: number;
  onStatus?: (status: 'found' | 'not_found' | 'error') => void;
}

export const getNewsItemBySlug = async (
  slug: string,
  options: GetNewsBySlugOptions = {}
): Promise<NewsItem | null> => {
  const cleanSlug = slug ? slug.split('?')[0].replace(/\/$/, '').trim() : '';
  const lowerSlug = cleanSlug.toLowerCase();
  const now = options.now ?? Date.now();
  const includeUnpublished = options.includeUnpublished ?? false;
  const includeFuture = options.includeFuture ?? false;

  if (!cleanSlug || cleanSlug.includes('/')) return null;

  const isAllowed = (item: NewsItem | null): item is NewsItem => {
    if (!item) return false;
    return isNewsArticlePubliclyVisible(item, {
      now,
      includeUnpublished,
      includeFuture,
    });
  };

  let dbCheckedSuccessfully = false;

  if (db) {
    try {
      const fetchCloud = async (): Promise<{ found: boolean; item: NewsItem | null }> => {
        const docRef = doc(db, "news", cleanSlug);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data();
          return {
            found: true,
            item: normalizeNewsRecord({
              id: docSnap.id,
              ...data,
            }, { fallbackId: docSnap.id, defaultIsLive: true }) as NewsItem,
          };
        }

        const newsRef = collection(db, "news");
        const slugCandidates = lowerSlug !== cleanSlug ? [cleanSlug, lowerSlug] : [cleanSlug];
        for (const candidate of slugCandidates) {
          const q = query(newsRef, where("slug", "==", candidate), limit(1));
          const querySnapshot = await getDocs(q);
          if (!querySnapshot.empty) {
            const docData = querySnapshot.docs[0].data();
            return {
              found: true,
              item: normalizeNewsRecord({
                id: querySnapshot.docs[0].id,
                ...docData,
              }, { fallbackId: querySnapshot.docs[0].id, defaultIsLive: true }) as NewsItem,
            };
          }
        }

        const qById = query(newsRef, where("id", "==", cleanSlug), limit(1));
        const idSnap = await getDocs(qById);
        if (!idSnap.empty) {
          const docData = idSnap.docs[0].data();
          return {
            found: true,
            item: normalizeNewsRecord({
              id: idSnap.docs[0].id,
              ...docData,
            }, { fallbackId: idSnap.docs[0].id, defaultIsLive: true }) as NewsItem,
          };
        }

        return { found: false, item: null };
      };

      const res = await Promise.race([
        fetchCloud(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000))
      ]);

      dbCheckedSuccessfully = true;
      if (res.found) {
        if (isAllowed(res.item)) {
          options.onStatus?.('found');
          return res.item;
        }
        options.onStatus?.('not_found');
        return null;
      }
    } catch (e) {
      dbCheckedSuccessfully = false;
    }
  }

  // If Firestore succeeded and found no matching document, return null (do not fabricate an article)
  if (dbCheckedSuccessfully) {
    options.onStatus?.('not_found');
    return null;
  }

  // Offline / no-db local cache fallback (strictly filtered for public visibility)
  if (typeof window !== 'undefined') {
    try {
      const localPublished = getPublishedNews();
      const pubMatch = localPublished.find((n: any) =>
        n.id === cleanSlug ||
        n.slug === cleanSlug ||
        (n.slug || slugify(n.title || ''))?.toLowerCase() === lowerSlug
      );
      if (pubMatch) {
        const normalized = normalizeNewsRecord(pubMatch, { fallbackId: cleanSlug });
        if (isAllowed(normalized)) return normalized;
      }

      const cached = localStorage.getItem('campusai_cached_news');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const match = parsed.find((n: any) =>
            n.id === cleanSlug ||
            n.slug === cleanSlug ||
            (n.slug || slugify(n.title || ''))?.toLowerCase() === lowerSlug
          );
          if (match) {
            const normalized = normalizeNewsRecord(match, { fallbackId: cleanSlug });
            if (isAllowed(normalized)) {
              options.onStatus?.('found');
              return normalized;
            }
            options.onStatus?.('not_found');
            return null;
          }
        }
      }
    } catch (e) {}
  }

  options.onStatus?.('error');
  return null;
};

/**
 * Normalise any timestamp value (Firestore Timestamp, Date, ISO string, millis number) to milliseconds.
 * Returns 0 if the value cannot be parsed — never throws.
 */
function toMs(val: any): number {
  return normalizeNewsDate(val).timestampMs;
}

// In-memory cache variables for cloud news to prevent redundant reads
let cachedRawNews: NewsItem[] | null = null;
let lastRawFetchTime = 0;
let cachedPoolLimit = 0;
let cachedPoolHasMore = true;
let lastNewsDocCursor: any = null;
let lastProxyCursor: any = null;
let orderedFetchExhausted = false;
let pendingNewsFetch: Promise<NewsItem[]> | null = null;
let pendingNewsLimit = 0;
let lastCloudFetchError: string | null = null;
const RAW_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache
const RAW_FETCH_BATCH_SIZE = 100;
const MIN_PUBLIC_INITIAL_ARTICLES = 24;
const MAX_INITIAL_CURSOR_BATCHES = 4; // Cap auto-skipping drafts/conflicts to preserve daily quota
const DEFAULT_PUBLIC_NEWS_POOL_LIMIT = 100;
const MAX_PUBLIC_NEWS_FETCH_LIMIT = 250;
const MAX_ADMIN_NEWS_FETCH_LIMIT = 500;

export const getLastCloudNewsError = (): string | null => lastCloudFetchError;
export const getNewsPoolHasMore = (): boolean => cachedPoolHasMore;

export const clearNewsCache = () => {
  cachedRawNews = null;
  lastRawFetchTime = 0;
  cachedPoolLimit = 0;
  cachedPoolHasMore = true;
  lastNewsDocCursor = null;
  lastProxyCursor = null;
  orderedFetchExhausted = false;
  pendingNewsFetch = null;
  pendingNewsLimit = 0;
  lastCloudFetchError = null;
  cachedNewsCount = null;
  lastCountFetchTime = 0;
  cachedCategoryCounts.clear();
  pendingCountFetches.clear();
};

// ─── Bookmark & Like Local Persistence Helpers ──────────────────────────────
export const BOOKMARKS_KEY = 'campusai_bookmarks';
export const BOOKMARKED_ARTICLES_KEY = 'campusai_bookmarked_articles';
export const NEWS_LIKES_KEY = 'campusai_news_likes';
export const NEWS_LIKE_COUNTS_KEY = 'campusai_news_like_counts';

export const readBookmarkIds = (): string[] => {
  if (typeof window === 'undefined') return [];
  try { return JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || '[]'); } catch { return []; }
};

export const readBookmarkedArticles = (): Record<string, NewsItem> => {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(localStorage.getItem(BOOKMARKED_ARTICLES_KEY) || '{}'); } catch { return {}; }
};

export const toggleBookmarkArticle = (item: NewsItem): boolean => {
  if (!item || !item.id) return false;
  const currentIds = readBookmarkIds();
  const currentArticles = readBookmarkedArticles();
  const isBookmarked = currentIds.includes(item.id);

  let updatedIds: string[];
  let updatedArticles = { ...currentArticles };

  if (isBookmarked) {
    updatedIds = currentIds.filter(id => id !== item.id);
    delete updatedArticles[item.id];
  } else {
    updatedIds = [item.id, ...currentIds];
    updatedArticles[item.id] = item;
  }

  try {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(updatedIds));
    localStorage.setItem(BOOKMARKED_ARTICLES_KEY, JSON.stringify(updatedArticles));
    window.dispatchEvent(new Event('campusai_bookmarks_updated'));
  } catch (e) {
    console.error("toggleBookmarkArticle error:", e);
  }

  return !isBookmarked;
};

export const readLikedArticleIds = (): string[] => {
  if (typeof window === 'undefined') return [];
  try { return JSON.parse(localStorage.getItem(NEWS_LIKES_KEY) || '[]'); } catch { return []; }
};

export const readLikeCountsMap = (): Record<string, number> => {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(localStorage.getItem(NEWS_LIKE_COUNTS_KEY) || '{}'); } catch { return {}; }
};

export const getBaseLikesCount = (item: NewsItem): number => {
  if (item && typeof item.likes === 'number' && item.likes >= 0) return item.likes;
  return 0;
};

export const getArticleLikesCount = (item: NewsItem): number => {
  if (!item || !item.id) return 0;
  const likedIds = readLikedArticleIds();
  const userHasLiked = likedIds.includes(item.id);
  const base = getBaseLikesCount(item);
  const countsMap = readLikeCountsMap();

  if (countsMap[item.id] !== undefined) {
    const cachedVal = countsMap[item.id];
    // Sanity check: If cachedVal in countsMap is a legacy seeded mock count (e.g. > 5) while base is 0 and user hasn't explicitly liked it, purge it!
    if (cachedVal > 5 && base === 0 && !userHasLiked) {
      delete countsMap[item.id];
      try { localStorage.setItem(NEWS_LIKE_COUNTS_KEY, JSON.stringify(countsMap)); } catch {}
      return 0;
    }
    return cachedVal;
  }

  return userHasLiked ? base + 1 : base;
};

export const toggleArticleLike = (item: NewsItem): { isLiked: boolean; newCount: number } => {
  if (!item || !item.id) return { isLiked: false, newCount: 0 };
  const likedIds = readLikedArticleIds();
  const countsMap = readLikeCountsMap();
  const currentlyLiked = likedIds.includes(item.id);

  const currentCount = getArticleLikesCount(item);
  const newIsLiked = !currentlyLiked;
  const newCount = newIsLiked ? currentCount + 1 : Math.max(0, currentCount - 1);

  const updatedLikedIds = newIsLiked
    ? [...likedIds, item.id]
    : likedIds.filter(id => id !== item.id);

  countsMap[item.id] = newCount;

  try {
    localStorage.setItem(NEWS_LIKES_KEY, JSON.stringify(updatedLikedIds));
    localStorage.setItem(NEWS_LIKE_COUNTS_KEY, JSON.stringify(countsMap));
    window.dispatchEvent(new Event('campusai_likes_updated'));
  } catch (e) {
    console.error("toggleArticleLike storage error:", e);
  }

  if (db) {
    try {
      const dRef = doc(db, "news", item.id);
      updateDoc(dRef, { likes: newCount }).catch(() => {});
    } catch (e) {}
  }

  return { isLiked: newIsLiked, newCount };
};

export const getNewsSortTimestamp = (item: NewsItem, now: number = Date.now()): number => {
  if (!item) return 0;

  const publishAtMs = toMs(item.publishAt);
  const exactDateMs = typeof item.dateMs === 'number' && item.dateMs > 0 ? item.dateMs : toMs(item.publishedAtIso);
  const pubCandidate = publishAtMs || exactDateMs || toMs(item.date) || toMs(item.publishDate) || toMs(item.publishedAt);
  let pubMs = pubCandidate;

  let createdMs = toMs(item.createdAt);
  let updatedMs = toMs(item.updatedAt);
  let archivedMs = toMs(item.archivedAt);

  const maxAllowed = now + 60000;
  if (pubMs > maxAllowed) pubMs = now;
  if (createdMs > maxAllowed) createdMs = now;
  if (updatedMs > maxAllowed) updatedMs = now;
  if (archivedMs > maxAllowed) archivedMs = now;

  // Article's true publication date comes first
  if (pubMs > 0) {
    return pubMs;
  }

  return createdMs || archivedMs || updatedMs || 0;
};

export const getSyncTime = (item: NewsItem, now: number = Date.now()): number => {
  return getNewsSortTimestamp(item, now);
};

export const getEffectiveDateMs = (item: NewsItem, now: number = Date.now()): number => {
  return getNewsSortTimestamp(item, now);
};

export const sortNewsBySyncAndDate = (a: NewsItem, b: NewsItem, now: number = Date.now()): number => {
  if (!a || !b) return 0;

  // 1. Live news (isLive: true) always before mock news (isLive: false/undefined)
  const aLive = !!a.isLive;
  const bLive = !!b.isLive;
  if (aLive !== bLive) return aLive ? -1 : 1;

  // 2. Primary: Effective Publication/Creation Time (newest first)
  const timeA = getNewsSortTimestamp(a, now);
  const timeB = getNewsSortTimestamp(b, now);
  if (timeB !== timeA) return timeB - timeA;

  // 3. Secondary: Use fallback timestamps (dateMs, createdAt, archivedAt, updatedAt) to break ties for same-day news
  const fallbackA = (typeof a.dateMs === 'number' && a.dateMs > 0 ? a.dateMs : 0) || toMs(a.createdAt) || toMs(a.archivedAt) || toMs(a.updatedAt) || 0;
  const fallbackB = (typeof b.dateMs === 'number' && b.dateMs > 0 ? b.dateMs : 0) || toMs(b.createdAt) || toMs(b.archivedAt) || toMs(b.updatedAt) || 0;
  if (fallbackB !== fallbackA) return fallbackB - fallbackA;

  // 4. Deterministic tie-breaker for identical timestamps (prevents pagination slice drift)
  const keyA = String(a.slug || a.id || '');
  const keyB = String(b.slug || b.id || '');
  return keyB.localeCompare(keyA);
};

export const normalizeCategory = (cat: string, title: string = ""): UniversityCategory => {
  return normalizeNewsCategory(cat, title);
};

export const getStableNewsKey = (title: string = "", category: string = ""): string => {
  const titleLower = (title || "").trim().toLowerCase();
  
  // 1. Identify Entity
  let entity = "";
  if (titleLower.includes("unilag") || titleLower.includes("university of lagos")) entity = "unilag";
  else if (titleLower.includes("uniport")) entity = "uniport";
  else if (titleLower.includes("fupre")) entity = "fupre";
  else if (titleLower.includes("yabatech") || titleLower.includes("yaba college")) entity = "yabatech";
  else if (titleLower.includes("futa")) entity = "futa";
  else if (titleLower.includes("oau") || titleLower.includes("obafemi awolowo")) entity = "oau";
  else if (titleLower.includes("uniben") || titleLower.includes("university of benin")) entity = "uniben";
  else if (titleLower.includes("abu") || titleLower.includes("ahmadu bello")) entity = "abu";
  else if (titleLower.includes("buk") || titleLower.includes("bayero")) entity = "buk";
  else if (titleLower.includes("lasu") || titleLower.includes("lagos state")) entity = "lasu";
  else if (titleLower.includes("fuoye") || titleLower.includes("oye-ekiti") || titleLower.includes("oye ekiti")) entity = "fuoye";
  else if (titleLower.includes("unizik") || titleLower.includes("nnamdi azikiwe")) entity = "unizik";
  else if (titleLower.includes("funaab")) entity = "funaab";
  else if (titleLower.includes("delsu")) entity = "delsu";
  else if (titleLower.includes("eksu")) entity = "eksu";
  else if (titleLower.includes("kwasu")) entity = "kwasu";
  else if (titleLower.includes("mapoly")) entity = "mapoly";
  else if (titleLower.includes("auchi")) entity = "auchi";
  else if (titleLower.includes("unilorin") || titleLower.includes("ilorin")) entity = "unilorin";
  else if (titleLower.includes("unn") || titleLower.includes("university of nigeria")) entity = "unn";
  else if (titleLower.includes("uniuyo") || titleLower.includes("university of uyo")) entity = "uniuyo";
  else if (titleLower.includes("unical") || titleLower.includes("university of calabar")) entity = "unical";
  else if (titleLower.includes("uniabuja") || titleLower.includes("university of abuja")) entity = "uniabuja";
  else if (titleLower.includes("lautech")) entity = "lautech";
  else if (titleLower.includes("futo")) entity = "futo";
  else if (titleLower.includes("jamb") || titleLower.includes("caps")) entity = "jamb";
  else if (titleLower.includes("asuu") || titleLower.includes("strike") || titleLower.includes("strikes")) entity = "asuu";
  else if (titleLower.includes("nysc")) entity = "nysc";
  else if (titleLower.includes("nelfund") || titleLower.includes("student loan")) entity = "nelfund";
  else if (titleLower.includes("nuc")) entity = "nuc";
  else if (titleLower.includes("waec") || titleLower.includes("neco") || titleLower.includes("nabteb")) entity = "waec";
  else if (titleLower.includes("ui") || titleLower.includes("university of ibadan")) entity = "ui";

  // 2. Identify Topic
  let topic = "";
  if (titleLower.includes("post-utme") || titleLower.includes("postutme") || titleLower.includes("screening") || titleLower.includes("register") || titleLower.includes("registration")) {
    topic = "post-utme";
  } else if (titleLower.includes("admission list") || titleLower.includes("admission offer") || titleLower.includes("shortlist") || titleLower.includes("merit list")) {
    topic = "admission-list";
  } else if (titleLower.includes("cutoff") || titleLower.includes("cut-off") || titleLower.includes("cut off") || titleLower.includes("threshold")) {
    topic = "cutoff-marks";
  } else if (titleLower.includes("strike") || titleLower.includes("industrial action") || titleLower.includes("asuu")) {
    topic = "strike";
  } else if (titleLower.includes("scholarship") || titleLower.includes("bursary") || titleLower.includes("grant")) {
    topic = "scholarship";
  } else if (titleLower.includes("job") || titleLower.includes("recruit") || titleLower.includes("vacancy") || titleLower.includes("hiring")) {
    topic = "jobs";
  } else if (titleLower.includes("senate list") || titleLower.includes("mobilize") || titleLower.includes("mobilization") || titleLower.includes("orientation camp")) {
    topic = "nysc";
  } else if (titleLower.includes("result") || titleLower.includes("results") || titleLower.includes("score") || titleLower.includes("scores")) {
    topic = "exam-results";
  }

  if (entity && topic) {
    const titleSlug = slugify(title);
    // Keep entity-topic prefix for organization, but append title slug for 100% uniqueness per article
    return `${entity}-${topic}-${titleSlug}`;
  }
  
  return slugify(title);
};

const sliceCloudNewsResults = (
  processed: NewsItem[],
  category?: any,
  lastCreatedAt?: any,
  limitOverride?: number,
  now: number = Date.now()
): NewsItem[] => {
  let effectiveCategory = category;
  let effectiveCursor = lastCreatedAt;

  if (category && typeof category === 'object' && !Array.isArray(category) && lastCreatedAt === undefined) {
    effectiveCategory = undefined;
    effectiveCursor = category;
  }

  const categoryFiltered = (typeof effectiveCategory === 'string' && effectiveCategory.trim())
    ? processed.filter(n => matchesNewsCategory(n.category, effectiveCategory))
    : processed;

  let startIndex = 0;
  if (effectiveCursor !== undefined && effectiveCursor !== null) {
    if (typeof effectiveCursor === 'object' && typeof effectiveCursor.__offset === 'number') {
      startIndex = Math.max(0, effectiveCursor.__offset);
    } else if (typeof effectiveCursor === 'string' && effectiveCursor.trim()) {
      const idx = categoryFiltered.findIndex(n => n.id === effectiveCursor || n.slug === effectiveCursor);
      if (idx >= 0) startIndex = idx + 1;
    } else {
      const cursorMs = toMs(effectiveCursor);
      if (cursorMs > 0) {
        const idx = categoryFiltered.findIndex(n => {
          const nTime = toMs(n.createdAt) || getNewsSortTimestamp(n, now);
          return nTime > 0 && nTime < cursorMs;
        });
        startIndex = idx >= 0 ? idx : categoryFiltered.length;
      }
    }
  }

  if (typeof limitOverride === 'number' && limitOverride > 0) {
    return categoryFiltered.slice(startIndex, startIndex + limitOverride);
  }
  return startIndex > 0 ? categoryFiltered.slice(startIndex) : categoryFiltered;
};

const stripOversizedCacheImages = (item: NewsItem): NewsItem => {
  const isDataUri = (val: unknown) => typeof val === 'string' && val.startsWith('data:');
  const cleanImage = isDataUri(item.image) ? '' : item.image;
  const cleanImages = Array.isArray(item.images)
    ? item.images.filter((img): img is string => typeof img === 'string' && !isDataUri(img))
    : item.images;
  return {
    ...item,
    image: cleanImage,
    ...(Array.isArray(cleanImages) ? { images: cleanImages.slice(0, 1) } : {}),
  };
};

const mergeWithLocalAndBookmarks = (cloudNews: NewsItem[]): NewsItem[] => {
  const localPublished = getPublishedNews();
  const bookmarkedArticles = Object.values(readBookmarkedArticles()).map(item => normalizeNewsRecord(item));
  const filteredCloudNews = cloudNews.filter((c: any) =>
    !localPublished.some((l: any) =>
      l.id === c.id ||
      (l.slug && c.slug && c.slug.toLowerCase() === l.slug.toLowerCase()) ||
      (l.title && c.title && l.title.trim().toLowerCase() === c.title.trim().toLowerCase())
    )
  );
  return [...localPublished, ...bookmarkedArticles, ...filteredCloudNews];
};

const persistPublicNewsCache = (mergedNews: NewsItem[], now: number) => {
  try {
    const publicCache = filterAndSortNews(mergedNews, {
      includeFuture: false,
      includeUnpublished: false,
      includeJunk: false,
      now,
    })
      .slice(0, 30)
      .map(stripOversizedCacheImages);
    localStorage.setItem('campusai_cached_news', JSON.stringify(publicCache));
  } catch {}
};

const mergeRawPoolDocs = (existing: NewsItem[], incoming: NewsItem[]): NewsItem[] => {
  const byId = new Map<string, NewsItem>();
  for (const item of existing) {
    if (item && item.id) byId.set(item.id, item);
  }
  for (const item of incoming) {
    if (item && item.id) byId.set(item.id, item);
  }
  return Array.from(byId.values());
};

const extractCursorValue = (docData: any): any => {
  if (!docData || typeof docData !== 'object') return null;
  return docData.createdAt ?? null;
};

export const getCloudNews = async (includeFuture: boolean = false, includeJunk: boolean = false, category?: string, lastCreatedAt?: any, limitOverride?: number): Promise<NewsItem[]> => {
  const now = Date.now();
  const isAdminFetch = Boolean(includeFuture && includeJunk);
  const maxAllowedLimit = isAdminFetch ? MAX_ADMIN_NEWS_FETCH_LIMIT : MAX_PUBLIC_NEWS_FETCH_LIMIT;

  let offsetHint = 0;
  let forceNextBatch = false;
  if (lastCreatedAt && typeof lastCreatedAt === 'object') {
    if (typeof lastCreatedAt.__offset === 'number') {
      offsetHint = Math.max(0, lastCreatedAt.__offset);
    }
    if (lastCreatedAt.__loadNextBatch === true) {
      forceNextBatch = true;
    }
  } else if (category && typeof category === 'object' && !Array.isArray(category)) {
    if (typeof (category as any).__offset === 'number') {
      offsetHint = Math.max(0, (category as any).__offset);
    }
    if ((category as any).__loadNextBatch === true) {
      forceNextBatch = true;
    }
  }

  const requestedWindow = (typeof limitOverride === 'number' && limitOverride > 0)
    ? offsetHint + limitOverride
    : DEFAULT_PUBLIC_NEWS_POOL_LIMIT;
  const targetFetchLimit = Math.min(
    Math.max(DEFAULT_PUBLIC_NEWS_POOL_LIMIT, requestedWindow),
    maxAllowedLimit
  );

  const isCacheValid = cachedRawNews !== null && (now - lastRawFetchTime < RAW_CACHE_TTL_MS);
  const cacheCoversRequest = !forceNextBatch && isCacheValid && (!cachedPoolHasMore || cachedPoolLimit >= targetFetchLimit);

  // Serve directly from cached pool without re-fetching
  if (cachedRawNews !== null && cacheCoversRequest) {
    const processed = filterAndSortNews(cachedRawNews, includeFuture, now, includeJunk);
    return sliceCloudNewsResults(processed, category, lastCreatedAt, limitOverride, now);
  }

  const fetchNextFirestoreBatch = async (
    batchLimit: number
  ): Promise<{ ok: boolean; docs: NewsItem[]; rawCount: number; hasMore: boolean }> => {
    // 1. Direct client-side Firestore cursor fetch
    if (db) {
      try {
        const newsRef = collection(db, "news");
        let q: any;
        if (!orderedFetchExhausted) {
          q = lastNewsDocCursor
            ? query(newsRef, orderBy("createdAt", "desc"), startAfter(lastNewsDocCursor), limit(batchLimit))
            : query(newsRef, orderBy("createdAt", "desc"), limit(batchLimit));
        } else {
          // Fallback bounded scan for legacy docs missing createdAt (no orderBy exclusion)
          q = lastNewsDocCursor
            ? query(newsRef, startAfter(lastNewsDocCursor), limit(batchLimit))
            : query(newsRef, limit(batchLimit));
        }

        const querySnapshot = await Promise.race([
          getDocs(q),
          new Promise((_, reject) => setTimeout(() => reject(new Error("Firestore client fetch timeout")), 6000))
        ]) as any;

        const batchDocs: NewsItem[] = [];
        const docList = Array.isArray(querySnapshot?.docs) ? querySnapshot.docs : [];
        if (docList.length > 0) {
          docList.forEach((docSnap: any) => {
            const data = docSnap.data();
            batchDocs.push(normalizeNewsRecord({
              id: docSnap.id,
              ...data,
            }, { fallbackId: docSnap.id, defaultIsLive: true }));
          });
          lastNewsDocCursor = docList[docList.length - 1];
          lastProxyCursor = extractCursorValue(docList[docList.length - 1]?.data?.());
        } else if (typeof querySnapshot?.forEach === 'function') {
          querySnapshot.forEach((docSnap: any) => {
            const data = docSnap.data();
            batchDocs.push(normalizeNewsRecord({
              id: docSnap.id,
              ...data,
            }, { fallbackId: docSnap.id, defaultIsLive: true }));
          });
        }

        if (batchDocs.length < batchLimit) {
          if (!orderedFetchExhausted) {
            // Ordered createdAt docs exhausted — switch cursor for optional legacy fallback
            orderedFetchExhausted = true;
            lastNewsDocCursor = null;
          }
          return { ok: true, docs: batchDocs, rawCount: batchDocs.length, hasMore: false };
        }
        return { ok: true, docs: batchDocs, rawCount: batchDocs.length, hasMore: true };
      } catch (e: any) {
        console.debug?.("[Cloud News] Direct cursor fetch note, trying fallback:", e?.message || e);
      }
    }

    // 2. Bounded proxy fallback if direct db failed or is unavailable
    const proxyLimit = Math.min(batchLimit, 100);
    const apiUrl = getApiUrl('/api/fstore-query');
    try {
      const res = await axios.post(apiUrl, {
        collectionName: 'news',
        orderByField: 'createdAt',
        orderDirection: 'desc',
        limitCount: proxyLimit,
        ...(!isAdminFetch && !lastProxyCursor ? { publicFeed: true } : {}),
        ...(lastProxyCursor ? { startAfterValue: lastProxyCursor } : {}),
      }, { timeout: 10000 });

      if (res.data?.success && Array.isArray(res.data?.data)) {
        const batchDocs = res.data.data.map((item: any) =>
          normalizeNewsRecord(item, { fallbackId: item?.id, defaultIsLive: true })
        );
        if (batchDocs.length > 0) {
          lastProxyCursor = extractCursorValue(res.data.data[res.data.data.length - 1]);
        }
        return {
          ok: true,
          docs: batchDocs,
          rawCount: batchDocs.length,
          hasMore: typeof res.data.hasMore === 'boolean' ? res.data.hasMore : batchDocs.length >= proxyLimit,
        };
      }
    } catch (e: any) {
      console.debug?.("[Cloud News] Proxy fetch note:", e?.message || e);
    }

    return { ok: false, docs: [], rawCount: 0, hasMore: cachedPoolHasMore };
  };

  // Deduplicate concurrent fetches so parallel widgets & StrictMode share 1 Firestore sequence
  const fetchPool = async (fetchLimit: number, appendNextBatch: boolean): Promise<NewsItem[]> => {
    const fetchStart = Date.now();
    const isFreshStart = !appendNextBatch || !isCacheValid || cachedRawNews === null;

    if (isFreshStart) {
      lastNewsDocCursor = null;
      lastProxyCursor = null;
      orderedFetchExhausted = false;
    }

    let workingCloudPool: NewsItem[] = isFreshStart ? [] : [...(cachedRawNews || [])];
    let anySuccess = false;
    let hasMore = true;

    const batchSize = isAdminFetch ? Math.min(fetchLimit, MAX_ADMIN_NEWS_FETCH_LIMIT) : RAW_FETCH_BATCH_SIZE;
    const maxBatches = appendNextBatch ? 1 : (isAdminFetch ? 1 : MAX_INITIAL_CURSOR_BATCHES);
    const desiredVisibleMin = isAdminFetch ? 1 : MIN_PUBLIC_INITIAL_ARTICLES;

    for (let i = 0; i < maxBatches; i++) {
      const batch = await fetchNextFirestoreBatch(batchSize);
      if (!batch.ok) {
        if (i === 0 && workingCloudPool.length === 0) {
          break;
        }
        hasMore = cachedPoolHasMore;
        break;
      }

      anySuccess = true;
      workingCloudPool = mergeRawPoolDocs(workingCloudPool, batch.docs);
      hasMore = batch.hasMore;

      // Stop as soon as we have enough publicly visible articles to fill the grid
      const visibleNow = filterAndSortNews(mergeWithLocalAndBookmarks(workingCloudPool), includeFuture, Date.now(), includeJunk);
      if (visibleNow.length >= desiredVisibleMin) {
        break;
      }

      // If ordered createdAt results came back completely empty on batch 1, try one
      // unordered bounded fetch to cover legacy docs missing createdAt.
      if (!hasMore && orderedFetchExhausted && !isAdminFetch && db && i < maxBatches - 1 && visibleNow.length < desiredVisibleMin) {
        try {
          const fallbackSnap = await Promise.race([
            getDocs(query(collection(db, "news"), limit(batchSize))),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Firestore fallback fetch timeout")), 6000))
          ]) as any;
          const fbDocs: NewsItem[] = [];
          fallbackSnap.forEach((docSnap: any) => {
            const data = docSnap.data();
            fbDocs.push(normalizeNewsRecord({
              id: docSnap.id,
              ...data,
            }, { fallbackId: docSnap.id, defaultIsLive: true }));
          });
          workingCloudPool = mergeRawPoolDocs(workingCloudPool, fbDocs);
          hasMore = fbDocs.length >= batchSize;
        } catch (fbErr) {
          console.debug?.("[Cloud News] Legacy unordered fallback note:", fbErr);
        }
        break;
      }

      if (!hasMore) break;
    }

    if (anySuccess) {
      const mergedNews = mergeWithLocalAndBookmarks(workingCloudPool);
      cachedRawNews = mergedNews;
      lastRawFetchTime = fetchStart;
      cachedPoolLimit = Math.max(isFreshStart ? 0 : cachedPoolLimit, workingCloudPool.length);
      cachedPoolHasMore = hasMore;
      lastCloudFetchError = null;
      persistPublicNewsCache(mergedNews, fetchStart);
      return mergedNews;
    }

    // Cloud and proxy both failed: never substitute MOCK_NEWS
    lastCloudFetchError = 'Unable to load news archive from cloud. Please check your connection or retry.';
    if (cachedRawNews !== null) {
      return cachedRawNews;
    }
    return mergeWithLocalAndBookmarks([]);
  };

  let mergedNews: NewsItem[];
  if (!forceNextBatch && pendingNewsFetch && pendingNewsLimit >= targetFetchLimit) {
    mergedNews = await pendingNewsFetch;
  } else {
    const activePromise = fetchPool(targetFetchLimit, forceNextBatch).finally(() => {
      if (pendingNewsFetch === activePromise) {
        pendingNewsFetch = null;
        pendingNewsLimit = 0;
      }
    });
    pendingNewsFetch = activePromise;
    pendingNewsLimit = targetFetchLimit;
    mergedNews = await activePromise;
  }

  const processed = filterAndSortNews(mergedNews, includeFuture, Date.now(), includeJunk);
  return sliceCloudNewsResults(processed, category, lastCreatedAt, limitOverride, Date.now());
};

let cachedNewsCount: number | null = null;
let lastCountFetchTime = 0;
const cachedCategoryCounts = new Map<string, { count: number; fetchedAt: number }>();
const pendingCountFetches = new Map<string, Promise<number>>();
const COUNT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes cache

export const getCloudNewsCount = async (category?: string): Promise<number> => {
  const now = Date.now();
  const normalizedCategory =
    category && !['All', 'Latest', 'Hot', 'Bookmarks'].includes(category) ? category : undefined;
  const cacheKey = normalizedCategory || '__all__';

  if (!normalizedCategory && cachedNewsCount !== null && (now - lastCountFetchTime < COUNT_CACHE_TTL_MS)) {
    return cachedNewsCount;
  }
  if (normalizedCategory) {
    const cachedCat = cachedCategoryCounts.get(normalizedCategory);
    if (cachedCat && (now - cachedCat.fetchedAt < COUNT_CACHE_TTL_MS)) {
      return cachedCat.count;
    }
  }

  // If the full archive fits inside our fresh in-memory cache, count locally (0 reads)
  if (cachedRawNews !== null && !cachedPoolHasMore && (now - lastRawFetchTime < RAW_CACHE_TTL_MS)) {
    const eligible = filterAndSortNews(cachedRawNews, {
      includeFuture: false,
      includeUnpublished: false,
      includeJunk: false,
      now,
    });
    const count = normalizedCategory
      ? eligible.filter(n => matchesNewsCategory(n.category, normalizedCategory)).length
      : eligible.length;
    if (!normalizedCategory) {
      cachedNewsCount = count;
      lastCountFetchTime = now;
    } else {
      cachedCategoryCounts.set(normalizedCategory, { count, fetchedAt: now });
    }
    return count;
  }

  const inFlight = pendingCountFetches.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const countPromise = (async (): Promise<number> => {
    // Prefer Firestore aggregation getCountFromServer() (~1 read per 1,000 index entries instead of full scan)
    if (db) {
      try {
        const newsRef = collection(db, "news");
        const countQuery = normalizedCategory
          ? query(newsRef, where("category", "==", normalizedCategory))
          : newsRef;
        const snapshot = await getCountFromServer(countQuery);
        const count = snapshot.data().count;
        if (typeof count === 'number' && count >= 0) {
          if (!normalizedCategory) {
            cachedNewsCount = count;
            lastCountFetchTime = Date.now();
          } else {
            cachedCategoryCounts.set(normalizedCategory, { count, fetchedAt: Date.now() });
          }
          return count;
        }
      } catch (e) {
        console.debug?.("[Cloud News] getCountFromServer note:", e);
      }
    }

    // Fallback to server count proxy (never trigger a full 5,000-doc scan)
    if (!normalizedCategory) {
      try {
        const res = await axios.post(getApiUrl('/api/fstore-count'), {
          collectionName: 'news',
        }, { timeout: 5000 });
        const count = Number(res.data?.count);
        if (res.data?.success && Number.isFinite(count) && count >= 0) {
          cachedNewsCount = count;
          lastCountFetchTime = Date.now();
          return count;
        }
      } catch {}
    }

    // Final fallback: count whatever is already in cache/local without fetching 5,000 docs
    const pool = cachedRawNews || mergeWithLocalAndBookmarks([]);
    const eligible = filterAndSortNews(pool, {
      includeFuture: false,
      includeUnpublished: false,
      includeJunk: false,
      now: Date.now(),
    });
    return normalizedCategory
      ? eligible.filter(n => matchesNewsCategory(n.category, normalizedCategory)).length
      : eligible.length;
  })().finally(() => {
    pendingCountFetches.delete(cacheKey);
  });

  pendingCountFetches.set(cacheKey, countPromise);
  return countPromise;
};

export interface FilterAndSortNewsOptions {
  includeFuture?: boolean;
  includeUnpublished?: boolean;
  includeJunk?: boolean;
  now?: number;
}

export const filterAndSortNews = (
  items: NewsItem[],
  includeFutureOrOptions: boolean | FilterAndSortNewsOptions = false,
  nowArg: number = Date.now(),
  includeJunkArg: boolean = false
): NewsItem[] => {
  const opts: FilterAndSortNewsOptions =
    typeof includeFutureOrOptions === 'object' && includeFutureOrOptions !== null
      ? includeFutureOrOptions
      : {
          includeFuture: Boolean(includeFutureOrOptions),
          includeJunk: includeJunkArg,
          includeUnpublished: Boolean(includeFutureOrOptions) && includeJunkArg,
          now: nowArg,
        };

  const includeFuture = opts.includeFuture ?? false;
  const includeJunk = opts.includeJunk ?? false;
  const includeUnpublished = opts.includeUnpublished ?? (includeFuture && includeJunk);
  const now = opts.now ?? nowArg ?? Date.now();
  let bookmarkedIds: string[] = readBookmarkIds();

  const sorted = items
    .filter(item => {
      if (!item || !item.id || !item.title) {
        return false;
      }

      // Public visibility and future-publication checks apply before bookmark/junk exemptions
      if (!includeUnpublished || !includeFuture) {
        if (!isNewsArticlePubliclyVisible(item, { now, includeFuture, includeUnpublished })) {
          return false;
        }
      }

      // If user has explicitly bookmarked an eligible item, let it bypass junk filtering
      if (bookmarkedIds.includes(item.id)) {
        return true;
      }

      // Admin/moderation workflows requesting raw records bypass junk filtering
      if (includeJunk) {
        return true;
      }

      // Junk filtering
      const titleLower = (item.title || "").toLowerCase();
      const excerptLower = (item.excerpt || "").toLowerCase();
      const contentLower = (item.fullContent || item.content || "").toLowerCase();

      if (titleLower.includes("raw data") || titleLower.includes("curation failed") || titleLower.includes("dictionary.com") || titleLower.includes("definition & meaning")) {
        return false;
      }
      if (excerptLower.includes("curation failed") || contentLower.includes("curation failed")) {
        return false;
      }

      return true;
    })
    .sort((a, b) => sortNewsBySyncAndDate(a, b, now));

  // Deduplicate by ID, slug, and exact normalized title to prevent identical duplicates without dropping user articles
  const seenIds = new Set<string>();
  const seenTitles = new Set<string>();
  const seenSlugs = new Set<string>();
  const deduplicated: NewsItem[] = [];

  for (const item of sorted) {
    if (!item) continue;
    const normTitle = (item.title || "").trim().toLowerCase().replace(/\s+/g, ' ');
    const slug = item.slug ? item.slug.trim().toLowerCase() : '';
    
    // Check if we already have this exact ID, exact slug, or identical title
    if (seenIds.has(item.id) || (slug && seenSlugs.has(slug)) || (normTitle && seenTitles.has(normTitle))) {
      continue;
    }
    
    seenIds.add(item.id);
    if (normTitle) seenTitles.add(normTitle);
    if (slug) seenSlugs.add(slug);
    deduplicated.push(item);
  }

  return deduplicated;
};

export const archiveNewsItems = async (items: NewsItem[], defaultLiveStatus: boolean = false) => {
  if (!db) {
    console.error("archiveNewsItems: db is not initialized.");
    return;
  }
  if (!items || items.length === 0) return;

  const validItems = items.filter(item => {
    if (!item || !item.title) return false;
    const titleLower = (item.title || "").toLowerCase();
    const excerptLower = (item.excerpt || "").toLowerCase();
    const contentLower = (item.fullContent || item.content || "").toLowerCase();

    if (titleLower.includes("raw data") || titleLower.includes("curation failed") || titleLower.includes("dictionary.com")) {
      return false;
    }
    if (excerptLower.includes("curation failed") || contentLower.includes("curation failed")) {
      return false;
    }
    if (titleLower.includes("definition & meaning") || titleLower.includes("dictionary.com")) {
      return false;
    }
    return true;
  });

  if (validItems.length === 0) {
    console.log("archiveNewsItems: No valid news items after junk filtering.");
    return;
  }

  console.log(`archiveNewsItems: Processing ${validItems.length} valid items for archival...`);
  try {
    const todayStr = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" });

    const refsAndData = validItems.map((item, index) => {
      const finalCategory = normalizeCategory(item.category, item.title);
      const stableKey = getStableNewsKey(item.title, finalCategory);
      const docId = stableKey.startsWith("news-") ? stableKey : `news-${stableKey}`;
      const ref = doc(collection(db, "news"), docId);
      return { item, ref, docId, finalCategory, index };
    });

    const existingSnaps = await Promise.all(
      refsAndData.map(({ ref }) => getDoc(ref))
    );

    const batch = writeBatch(db);

    refsAndData.forEach(({ item, ref, docId, finalCategory, index }, i) => {
      const slug = item.slug || slugify(item.title);

      let finalDate = item.date ? item.date.trim() : "";
      if (!finalDate || finalDate.includes("[") || finalDate.includes("]") || finalDate.includes("Insert") || toMs(finalDate) === 0) {
        finalDate = todayStr;
      }

      const nowMs = Date.now() - (index * 1000);
      const nowTimestamp = Timestamp.fromMillis(nowMs);

      const articleDateMs = toMs(finalDate) || nowMs;
      const articleTimestamp = Timestamp.fromMillis(articleDateMs);

      const existingSnap = existingSnaps[i];
      let preservedCreatedAt = existingSnap.exists()
        ? (existingSnap.data()?.createdAt || nowTimestamp)
        : nowTimestamp;

      if (preservedCreatedAt && toMs(preservedCreatedAt) > Date.now() + 60000) {
        preservedCreatedAt = nowTimestamp;
      }

      // If item already exists, respect its isLive status unless it's new.
      // If it's new and from sync, default to false.
      const preservedLiveStatus = existingSnap.exists()
        ? (existingSnap.data()?.isLive ?? defaultLiveStatus)
        : defaultLiveStatus;

      batch.set(ref, {
        ...item,
        id: docId,
        date: finalDate,
        category: finalCategory,
        slug,
        isLive: preservedLiveStatus,
        archivedAt: nowTimestamp,
        createdAt: preservedCreatedAt,
        updatedAt: Timestamp.now()
      });
    });

    await batch.commit();
    console.log(`archiveNewsItems: Batch commit successful for ${validItems.length} items.`);
    clearNewsCache();

    // Trigger server-side IndexNow instant indexing for newly archived articles
    try {
      const urlsToPing = validItems.map(item => `/news/${item.slug || slugify(item.title)}`);
      submitToIndexNow(urlsToPing).catch(err => console.warn('[IndexNow] Background ping notice:', err));
    } catch {}
  } catch (e) {
    console.error("News Archival Error (detailed):", e);
    throw e;
  }
};

export const getPublishedNews = (): NewsItem[] => {
  try {
    const stored = typeof window !== 'undefined' ? localStorage.getItem(NEWS_KEY) : null;
    const parsed = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.map(item => normalizeNewsRecord(item)) : [];
  } catch (e) {
    return [];
  }
};

export const publishNewsUpdate = async (news: Omit<NewsItem, 'id'>) => {
  const normalizedCategory = normalizeNewsCategory(news.category, news.title);
  const slug = news.slug || slugify(news.title);
  const todayStr = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" });
  const parsedIncomingDate = normalizeNewsDate(news.date ?? news.publishDate ?? news.publishedAt);
  const finalDate = parsedIncomingDate.isValid ? parsedIncomingDate.displayDate : todayStr;
  const preparedNews = { ...news, category: normalizedCategory };

  let publishedId: string | null = null;

  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'publish',
      news: preparedNews
    }, { headers });
    if (response.data && response.data.success) {
      publishedId = response.data.id;
    }
  } catch (err) {
    console.warn("publishNewsUpdate: Backend admin API call failed, falling back to direct client write:", err);
  }

  const resolvedIsLive = typeof news.isLive === 'boolean' ? news.isLive : true;

  if (!publishedId && db) {
    try {
      const docRef = await addDoc(collection(db, "news"), {
        ...preparedNews,
        views: 0,
        date: finalDate,
        slug,
        isLive: resolvedIsLive,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now()
      });
      publishedId = docRef.id;
    } catch (e) {
      console.warn("publishNewsUpdate direct addDoc failed:", e);
    }
  }

  if (!publishedId) {
    publishedId = Date.now().toString();
  }

  const publishedItem: NewsItem = normalizeNewsRecord({
    ...preparedNews,
    id: publishedId,
    date: finalDate,
    slug,
    isLive: resolvedIsLive,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }, { fallbackId: publishedId, defaultIsLive: true });

  try {
    const current = getPublishedNews();
    const updated = [publishedItem, ...current.filter(n => n.id !== publishedId && n.slug !== slug)];
    localStorage.setItem(NEWS_KEY, stringify(updated));
    const publicCache = updated.filter(item => isNewsArticlePubliclyVisible(item)).slice(0, 30);
    localStorage.setItem('campusai_cached_news', stringify(publicCache));
  } catch (e) {}

  clearNewsCache();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('campusai_news_updated'));
    setTimeout(() => {
      window.dispatchEvent(new Event('campusai_news_updated'));
    }, 400);
  }

  // Trigger server-side IndexNow instant indexing for published article
  try {
    submitToIndexNow([`/news/${slug}`]).catch(err => console.warn('[IndexNow] Publish ping notice:', err));
  } catch {}

  return publishedId;
};

export const deleteNewsUpdate = async (id: string) => {
  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'delete',
      id
    }, { headers });
    if (response.data && response.data.success) {
      clearNewsCache();
      const current = getPublishedNews();
      localStorage.setItem(NEWS_KEY, stringify(current.filter(n => n.id !== id)));
      return;
    }
  } catch (err) {
    console.warn("deleteNewsUpdate: Backend admin API call failed, falling back to direct client delete:", err);
  }

  if (db) {
    await deleteDoc(doc(db, "news", id));
    clearNewsCache();
  }
  const current = getPublishedNews();
  localStorage.setItem(NEWS_KEY, stringify(current.filter(n => n.id !== id)));
};

export const purgeAllNews = async () => {
  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'purge'
    }, { headers });
    if (response.data && response.data.success) {
      clearNewsCache();
      localStorage.removeItem(NEWS_KEY);
      return;
    }
  } catch (err) {
    console.warn("purgeAllNews: Backend admin API call failed, falling back to direct client purge:", err);
  }

  if (db) {
    const newsRef = collection(db, "news");
    const snap = await getDocs(query(newsRef, limit(1000)));
    const batch = writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    clearNewsCache();
  }
  localStorage.removeItem(NEWS_KEY);
};

export const updateNewsItem = async (id: string, updates: Partial<NewsItem>) => {
  const normalizedUpdates: Partial<NewsItem> = updates.category !== undefined
    ? {
        ...updates,
        category: normalizeNewsCategory(updates.category, { title: updates.title, inferFromTitle: false }) as UniversityCategory,
      }
    : updates;

  const syncLocal = () => {
    clearNewsCache();

    // Update localStorage published news
    const current = getPublishedNews();
    if (current && current.length > 0) {
      const updated = current.map(n => (n.id === id || n.slug === id) ? { ...n, ...normalizedUpdates } : n);
      localStorage.setItem(NEWS_KEY, stringify(updated));
    }
  };

  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'update',
      id,
      updates: normalizedUpdates
    }, { headers });
    if (response.data && response.data.success) {
      syncLocal();
      return;
    }
  } catch (err) {
    console.warn("updateNewsItem: Backend admin API call failed, falling back to direct client update:", err);
  }

  if (!db) {
    syncLocal();
    return;
  }

  try {
    const newsRef = doc(db, "news", id);
    await setDoc(newsRef, { ...normalizedUpdates, updatedAt: Timestamp.now() }, { merge: true });
    syncLocal();
  } catch (e) {
    console.warn(`Direct update failed for ID ${id}, trying slug-based update...`, e);
    try {
      const newsCollectionRef = collection(db, "news");
      const q = query(newsCollectionRef, where("slug", "==", id), limit(1));
      const querySnapshot = await getDocs(q);
      if (!querySnapshot.empty) {
        await setDoc(querySnapshot.docs[0].ref, { ...normalizedUpdates, updatedAt: Timestamp.now() }, { merge: true });
        syncLocal();
      } else {
        syncLocal();
      }
    } catch (slugErr) {
      console.error("Error updating news item:", slugErr);
      syncLocal();
    }
  }
};

export const setImportantBannerArticle = async (targetId: string, currentNewsList: NewsItem[] = []): Promise<boolean> => {
  try {
    const list = currentNewsList.length > 0 ? currentNewsList : getPublishedNews();
    for (const item of list) {
      const isTarget = (item.id === targetId || item.slug === targetId);
      if (Boolean(item.isImportant) !== isTarget) {
        await updateNewsItem(item.id, { isImportant: isTarget });
      }
    }
    window.dispatchEvent(new Event('campusai_news_updated'));
    return true;
  } catch (err) {
    console.error("setImportantBannerArticle error:", err);
    return false;
  }
};

export const toggleNewsTickerStatus = async (newsId: string, currentTickerStatus?: boolean): Promise<boolean> => {
  try {
    let newStatus: boolean;
    if (typeof currentTickerStatus === 'boolean') {
      newStatus = !currentTickerStatus;
    } else {
      const list = getPublishedNews();
      const current = list.find(n => n.id === newsId || n.slug === newsId);
      newStatus = !(current && current.isTicker);
    }
    await updateNewsItem(newsId, { isTicker: newStatus });
    window.dispatchEvent(new Event('campusai_news_updated'));
    return newStatus;
  } catch (err) {
    console.error("toggleNewsTickerStatus error:", err);
    return false;
  }
};

// ─── Phase 3B: Authenticated Server-Side CMS Workflow Helpers (fail closed) ──

const extractApiError = (err: any, fallback: string): string => {
  return err?.response?.data?.error || err?.message || fallback;
};

/**
 * Creates a new article strictly as a draft (`isLive: false, status: 'draft'`).
 * Goes through `/api/admin/news/action` so server enforces admin auth, validation, and audit logging.
 */
export const createNewsDraft = async (
  news: Partial<NewsItem>,
  note?: string
): Promise<{ id: string; slug: string; article: NewsItem }> => {
  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'create_draft',
      news,
      note,
    }, { headers });
    if (!response.data?.success) {
      throw new Error(response.data?.error || 'Failed to save draft.');
    }
    clearNewsCache();
    return {
      id: response.data.id,
      slug: response.data.slug,
      article: normalizeNewsRecord(response.data.article, { fallbackId: response.data.id }),
    };
  } catch (err: any) {
    throw new Error(extractApiError(err, 'Failed to save draft article.'));
  }
};

/**
 * Saves content edits to an existing article without changing its publication status
 * (`isLive`, `status`, and `publishAt` are intentionally stripped before sending).
 */
export const saveNewsEdits = async (
  id: string,
  updates: Partial<NewsItem>,
  note?: string
): Promise<{ id: string; slug: string; article?: NewsItem }> => {
  const safeUpdates: Record<string, any> = { ...updates };
  delete safeUpdates.isLive;
  delete safeUpdates.status;
  delete safeUpdates.publishAt;
  delete safeUpdates.scheduledAt;
  delete safeUpdates.approvedBy;
  delete safeUpdates.approvedAt;
  delete safeUpdates.archivedBy;
  delete safeUpdates.lastEditedBy;
  delete safeUpdates.lastConflictResolution;

  if (safeUpdates.category !== undefined) {
    safeUpdates.category = normalizeNewsCategory(safeUpdates.category, {
      title: safeUpdates.title,
      inferFromTitle: false,
    });
  }

  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'update',
      id,
      updates: safeUpdates,
      note,
    }, { headers });
    if (!response.data?.success) {
      throw new Error(response.data?.error || 'Failed to save article edits.');
    }
    clearNewsCache();
    return {
      id: response.data.id || id,
      slug: response.data.slug || safeUpdates.slug || id,
      article: response.data.article
        ? normalizeNewsRecord(response.data.article, { fallbackId: response.data.id || id })
        : undefined,
    };
  } catch (err: any) {
    throw new Error(extractApiError(err, 'Failed to save article edits.'));
  }
};

export interface NewsWorkflowTransitionParams {
  action: 'submit_review' | 'approve_publish' | 'schedule' | 'reschedule' | 'cancel_schedule' | 'archive' | 'resolve_conflict';
  id: string;
  publishAt?: string;
  resolution?: 'publish' | 'draft' | 'archive';
  confirmConflictResolution?: boolean;
  note?: string;
}

/**
 * Executes an explicit, audited CMS workflow transition on the server.
 * Fails closed on authorization, validation, or unconfirmed conflict resolution errors.
 */
export const transitionNewsWorkflow = async (
  params: NewsWorkflowTransitionParams
): Promise<any> => {
  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), params, { headers });
    if (!response.data?.success) {
      throw new Error(response.data?.error || 'Workflow action failed.');
    }
    clearNewsCache();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('campusai_news_updated'));
      window.dispatchEvent(new Event('campusai_news_sync'));
    }
    return response.data;
  } catch (err: any) {
    const enriched: any = new Error(extractApiError(err, 'Workflow action failed.'));
    enriched.code = err?.response?.data?.code;
    enriched.status = err?.response?.status;
    throw enriched;
  }
};

/**
 * Fetches immutable administrative CMS audit log entries (admin-only, bounded read).
 */
export const fetchNewsAuditLogs = async (
  articleId?: string,
  limitCount: number = 50
): Promise<NewsAuditLogEntry[]> => {
  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'get_audit_logs',
      ...(articleId ? { articleId } : {}),
      limitCount,
    }, { headers });
    if (!response.data?.success) {
      throw new Error(response.data?.error || 'Failed to load audit logs.');
    }
    return Array.isArray(response.data.logs) ? response.data.logs : [];
  } catch (err: any) {
    throw new Error(extractApiError(err, 'Failed to load audit logs.'));
  }
};

export const updateNewsArticleContent = async (id: string, fullContent: string) => {
  const syncLocal = () => {
    clearNewsCache();
    const current = getPublishedNews();
    if (current && current.length > 0) {
      const updated = current.map(n => (n.id === id || n.slug === id) ? { ...n, fullContent } : n);
      localStorage.setItem(NEWS_KEY, stringify(updated));
    }
  };

  try {
    const headers = await getAuthHeaders();
    const response = await axios.post(getApiUrl('/api/admin/news/action'), {
      action: 'update',
      id,
      updates: { fullContent }
    }, { headers });
    if (response.data && response.data.success) {
      syncLocal();
      return;
    }
  } catch (err) {
    console.warn("updateNewsArticleContent: Backend admin API call failed, falling back to direct client update:", err);
  }

  if (!db) {
    syncLocal();
    return;
  }

  try {
    const newsRef = doc(db, "news", id);
    await setDoc(newsRef, { fullContent, updatedAt: Timestamp.now() }, { merge: true });
    syncLocal();
  } catch (e: any) {
    console.warn(`Direct update failed for ID ${id}, trying slug-based update...`, e);
    
    try {
      // Try to find the document by slug if ID update failed
      const newsRef = collection(db, "news");
      const q = query(newsRef, where("slug", "==", id), limit(1));
      const querySnapshot = await getDocs(q);
      
      if (!querySnapshot.empty) {
        const docRef = querySnapshot.docs[0].ref;
        await setDoc(docRef, { fullContent, updatedAt: Timestamp.now() }, { merge: true });
        syncLocal();
        console.log(`Slug-based update successful for slug: ${id}`);
        return;
      }
    } catch (slugError) {
      console.error("Error during slug-based update:", slugError);
    }
    
    console.error("Error updating article content:", e);
    throw e;
  }
};

export const enhanceNewsArticleContent = async (id: string): Promise<string> => {
  const headers = await getAuthHeaders();
  const response = await axios.post(getApiUrl('/api/admin/news/action'), {
    action: 'enhance',
    id
  }, { headers });
  if (response.data && response.data.success) {
    clearNewsCache();
    return response.data.fullContent;
  }
  throw new Error(response.data?.error || "Failed to enhance article");
};

/**
 * Global Forum / Comments Logic
 */
export const fetchNewsComments = async (newsId: string): Promise<Comment[]> => {
  if (!db) return [];
  try {
    const q = query(collection(db, "comments"), where("newsId", "==", newsId));
    const snapshot = await getDocs(q);
    const comments: Comment[] = [];
    snapshot.forEach((docSnap: any) => {
      comments.push({ id: docSnap.id, ...docSnap.data() });
    });
    return comments.sort((a, b) => {
      const timeA = a.createdAt?.seconds || 0;
      const timeB = b.createdAt?.seconds || 0;
      return timeB - timeA;
    });
  } catch (e) {
    console.error("Comment Sync Error:", e);
    return [];
  }
};

export const postNewsComment = async (comment: Omit<Comment, 'id' | 'createdAt'>): Promise<Comment | null> => {
  if (!db) return null;
  try {
    const commentData = { ...comment, createdAt: Timestamp.now() };
    const docRef = await addDoc(collection(db, "comments"), commentData);
    return { id: docRef.id, ...commentData };
  } catch (e) {
    console.error("Comment Post Error:", e);
    return null;
  }
};

export const deleteNewsComment = async (commentId: string): Promise<boolean> => {
  if (!db) return false;
  try {
    await deleteDoc(doc(db, "comments", commentId));
    return true;
  } catch (e) {
    console.error("Comment Deletion Error:", e);
    return false;
  }
};

/**
 * Subscriber Sync
 */
export const subscribeEmail = async (email: string) => {
  if (!db) return true;
  try {
    await setDoc(doc(db, "subscribers", email.replace(/\./g, '_')), {
      email,
      subscribedAt: Timestamp.now()
    });
    return true;
  } catch (e) { return false; }
};

export const getSubscribers = async () => {
  if (!db) return [];
  try {
    const snapshot = await getDocs(collection(db, "subscribers"));
    const subs: any[] = [];
    snapshot.forEach((docSnap: any) => subs.push({ id: docSnap.id, ...docSnap.data() }));
    return subs;
  } catch (e) { return []; }
};

/**
 * Knowledge Fragments (for AI "Learning")
 */
export const saveKnowledgeFragment = async (key: string, value: string) => {
  if (!db) return;
  try {
    await setDoc(doc(collection(db, "knowledge_fragments"), key), {
      key,
      value,
      learnedAt: Timestamp.now()
    });
  } catch (e) {
    handleFirestoreError(e, OperationType.WRITE, "knowledge_fragments/" + key);
  }
};

let cachedKnowledgeFragments: any[] | null = null;
let lastKnowledgeFetchTime = 0;
const KNOWLEDGE_CACHE_TTL_MS = 3 * 60 * 1000;

export const getAllKnowledgeFragments = async () => {
  if (cachedKnowledgeFragments && Date.now() - lastKnowledgeFetchTime < KNOWLEDGE_CACHE_TTL_MS) {
    return cachedKnowledgeFragments;
  }
  if (!db) return cachedKnowledgeFragments || [];
  try {
    const snapshot = await getDocs(collection(db, "knowledge_fragments"));
    cachedKnowledgeFragments = snapshot.docs.map(d => d.data());
    lastKnowledgeFetchTime = Date.now();
    return cachedKnowledgeFragments;
  } catch (e) {
    console.error("Error fetching knowledge fragments:", e);
    return cachedKnowledgeFragments || [];
  }
};

/**
 * Institutional Data Cache
 */
export const getGlobalScoringSystem = async (slug: string) => {
  if (!db) return null;
  const snap = await getDoc(doc(db, "institutional_logic", slug));
  return snap.exists() ? snap.data() : null;
};

export const saveGlobalScoringSystem = async (slug: string, data: any) => {
  if (!db) return;
  await setDoc(doc(db, "institutional_logic", slug), data);
};

export const saveHistoricalCutoff = async (slug: string, data: any) => {
  if (!db) return;
  try {
    await setDoc(doc(db, "historical_cutoffs", slug), data);
  } catch (err) {
    console.error("Error saving historical cutoff:", err);
  }
};

/**
 * Purges stale entries from the 'historical_cutoffs' localStorage
 * if they are older than 30 days, keeping cache size optimized for mobile users.
 */
export const purgeStaleHistoricalCutoffsLocalCache = () => {
  try {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const keysToRemove: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('campusai_formula_')) {
        try {
          const item = localStorage.getItem(key);
          if (item) {
            const parsed = JSON.parse(item);
            let itemTimeMs = 0;
            if (parsed.updatedAt?.seconds) {
              itemTimeMs = parsed.updatedAt.seconds * 1000;
            } else if (parsed.timestamp) {
              itemTimeMs = parsed.timestamp;
            }

            // Remove if older than 30 days or missing timestamp
            if (!itemTimeMs || (now - itemTimeMs > THIRTY_DAYS_MS)) {
              keysToRemove.push(key);
            }
          }
        } catch (e) {
          console.warn(`Error parsing local cache item ${key}:`, e);
          keysToRemove.push(key);
        }
      }
    }

    keysToRemove.forEach(key => localStorage.removeItem(key));
    if (keysToRemove.length > 0) {
      console.log(`Purged ${keysToRemove.length} stale historical cutoffs from local storage.`);
    }
  } catch (error) {
    console.error("Error purging stale local cache:", error);
  }
};

// Run purge occasionally on load
if (typeof window !== 'undefined') {
  setTimeout(purgeStaleHistoricalCutoffsLocalCache, 5000);
}

/**
 * Global Configuration Persistence
 */
let cachedGlobalConfig: any = null;
let lastConfigFetchTime = 0;
const CONFIG_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes TTL

export const getGlobalConfig = async (): Promise<any> => {
  const now = Date.now();
  if (cachedGlobalConfig && (now - lastConfigFetchTime < CONFIG_CACHE_TTL_MS)) {
    return cachedGlobalConfig;
  }
  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, "settings", "global"));
    const data = snap.exists() ? snap.data() : null;
    if (data) {
      cachedGlobalConfig = data;
      lastConfigFetchTime = now;
    }
    return data;
  } catch (e) {
    console.warn("Global config fetch failed (possibly offline/warmup):", e);
    return null;
  }
};

export const saveGlobalConfig = async (config: any) => {
  cachedGlobalConfig = { ...(cachedGlobalConfig || {}), ...config };
  lastConfigFetchTime = Date.now();
  if (!db) return;
  try {
    await setDoc(doc(db, "settings", "global"), {
      ...config,
      updatedAt: Timestamp.now()
    }, { merge: true });
  } catch (e) {
    handleFirestoreError(e, OperationType.WRITE, "settings/global");
  }
};

/**
 * ASUU Strike Status Logic
 */
export const getASUUStatusFromDB = async (): Promise<{ isActive: boolean, status: string, summary: string, lastUpdated: string } | null> => {
  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, "settings", "asuu"));
    if (snap.exists()) {
      const data = snap.data();
      return {
        isActive: data.isActive,
        status: data.status,
        summary: data.summary,
        lastUpdated: data.updatedAt?.toDate().toLocaleDateString() || new Date().toLocaleDateString()
      };
    }
    return null;
  } catch (e) {
    return null;
  }
};

export const saveASUUStatusToDB = async (data: { isActive: boolean, status: string, summary: string }) => {
  if (!db) return;
  await setDoc(doc(db, "settings", "asuu"), {
    ...data,
    updatedAt: Timestamp.now()
  });
};

/**
 * Premium Subscriptions
 */
export const savePremiumSubscription = async (data: { email: string; paymentTimestamp: any; tx_ref: string }) => {
  if (!db) return;
  try {
    await addDoc(collection(db, "premium_subscriptions"), {
      ...data,
      createdAt: Timestamp.now()
    });
  } catch (e) {
    console.error("Error saving subscription:", e);
    throw e;
  }
};

/**
 * User Activity Logging
 */
export const logUserActivity = async (activity: Omit<UserActivity, 'id' | 'timestamp'>) => {
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem('campusai_local_activities');
      const localList = stored ? JSON.parse(stored) : [];
      const localActivity = {
        id: 'local_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
        ...activity,
        timestamp: new Date().toISOString()
      };
      localList.unshift(localActivity);
      localStorage.setItem('campusai_local_activities', JSON.stringify(localList.slice(0, 30)));
    } catch (err) {
      console.error("Local activity logging error:", err);
    }
  }

  if (!db || !activity.userId) {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('campusai_activity_logged'));
    }
    return;
  }

  try {
    const activityData = { ...activity, timestamp: Timestamp.now() };
    await addDoc(collection(db, "user_activities"), cleanObject(activityData));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('campusai_activity_logged'));
    }
  } catch (e) {
    console.error("Error logging activity:", e);
  }
};

export const getUserActivities = async (userId: string | null, max: number = 20): Promise<UserActivity[]> => {
  if (!userId) {
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('campusai_local_activities');
        const localList = stored ? JSON.parse(stored) : [];
        return localList.slice(0, max);
      } catch (err) { return []; }
    }
    return [];
  }

  if (!db) {
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('campusai_local_activities');
        const localList = stored ? JSON.parse(stored) : [];
        return localList.filter((x: any) => x.userId === userId).slice(0, max);
      } catch (err) {}
    }
    return [];
  }

  try {
    let snap;
    try {
      const q = query(collection(db, "user_activities"), where("userId", "==", userId), orderBy("timestamp", "desc"), limit(max));
      snap = await getDocs(q);
    } catch {
      const q = query(collection(db, "user_activities"), where("userId", "==", userId), limit(max));
      snap = await getDocs(q);
    }
    const activities = snap.docs.map(docSnap => {
      const data = docSnap.data();
      return { id: docSnap.id, ...data, timestamp: data.timestamp };
    }) as UserActivity[];

    return activities
      .sort((a, b) => {
        const timeA = toMs(a.timestamp);
        const timeB = toMs(b.timestamp);
        return timeB - timeA;
      })
      .slice(0, max);
  } catch (e) {
    console.error("Error fetching activities:", e);
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('campusai_local_activities');
        const localList = stored ? JSON.parse(stored) : [];
        return localList.filter((x: any) => x.userId === userId).slice(0, max);
      } catch (err) {}
    }
    return [];
  }
};

export const getAllUserActivities = async (limitCount: number = 300): Promise<UserActivity[]> => {
  if (!db) {
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('campusai_local_activities');
        const localList = stored ? JSON.parse(stored) : [];
        return localList.slice(0, limitCount);
      } catch (err) { return []; }
    }
    return [];
  }
  try {
    let snap;
    try {
      snap = await getDocs(query(collection(db, "user_activities"), orderBy("timestamp", "desc"), limit(limitCount)));
    } catch {
      snap = await getDocs(query(collection(db, "user_activities"), limit(limitCount)));
    }
    const activities = snap.docs.map(docSnap => ({
      id: docSnap.id,
      ...docSnap.data(),
      timestamp: docSnap.data().timestamp
    })) as UserActivity[];

    return activities.sort((a, b) => {
      const timeA = toMs(a.timestamp);
      const timeB = toMs(b.timestamp);
      return timeB - timeA;
    }).slice(0, limitCount);
  } catch (e) {
    console.error("Error fetching all activities:", e);
    return [];
  }
};

export interface AdminNotification {
  id?: string;
  type: string;
  title: string;
  message: string;
  timestamp: string;
  sourceUrl?: string;
  newsId?: string;
}

export const getAdminNotifications = async (): Promise<AdminNotification[]> => {
  if (!db) return [];
  try {
    const q = query(collection(db, "admin_notifications"), orderBy("timestamp", "desc"), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as AdminNotification));
  } catch (e) {
    console.error("Error fetching admin notifications:", e);
    return [];
  }
};

let cachedTrafficStats: { pageViews: number; uniqueVisitors: number; totalCalculations: number } | null = null;
let lastTrafficStatsFetchTime = 0;
const TRAFFIC_STATS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes cache

export const getTrafficStats = async (): Promise<{ pageViews: number; uniqueVisitors: number; totalCalculations: number }> => {
  const now = Date.now();
  if (cachedTrafficStats && (now - lastTrafficStatsFetchTime < TRAFFIC_STATS_CACHE_TTL_MS)) {
    return cachedTrafficStats;
  }

  // 1. Primary Strategy: Server API with memory cache to save Firestore reads/quota
  try {
    const res = await fetch('/api/stats/platform-real-metrics');
    if (res.ok) {
      const data = await res.json();
      if (data.success) {
        const stats = {
          pageViews: Math.max(0, Number(data.pageViews) || 0),
          uniqueVisitors: Math.max(0, Number(data.uniqueVisitors) || 0),
          totalCalculations: Math.max(0, Number(data.totalCalculations) || 0),
        };
        cachedTrafficStats = stats;
        lastTrafficStatsFetchTime = now;
        return stats;
      }
    }
  } catch (e) {}

  return cachedTrafficStats || { pageViews: 0, uniqueVisitors: 0, totalCalculations: 0 };
};

export const incrementGlobalCalculationCount = async () => {
  try {
    await fetch(getApiUrl('/api/stats/track'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'calculation' })
    });
    if (cachedTrafficStats) {
      cachedTrafficStats.totalCalculations++;
    }
  } catch (e: any) {
    if (!e?.message?.includes('offline')) {
      console.error("Error incrementing global calculation count:", e);
    }
  }
};

export const incrementTrafficStats = async (isNewVisitor: boolean) => {
  try {
    await fetch(getApiUrl('/api/stats/track'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'page_view', isNewVisitor: Boolean(isNewVisitor) })
    });
    if (cachedTrafficStats) {
      cachedTrafficStats.pageViews++;
      if (isNewVisitor) cachedTrafficStats.uniqueVisitors++;
    }
  } catch (e: any) {
    if (e?.message?.includes('offline')) {
      console.warn("Traffic stats: client is offline, skipping update.");
    } else {
      console.error("Error updating traffic stats:", e);
    }
  }
};

export const resetTrafficStats = async () => {
  if (!db) return;
  try {
    const docRef = doc(db, "site_analytics", "traffic");
    await setDoc(docRef, { pageViews: 0, uniqueVisitors: 0, totalCalculations: 0, lastUpdated: Timestamp.now() });
    cachedTrafficStats = { pageViews: 0, uniqueVisitors: 0, totalCalculations: 0 };
    lastTrafficStatsFetchTime = Date.now();
  } catch (e) {
    console.error("Error resetting traffic stats:", e);
  }
};

export const purgeUserActivities = async () => {
  if (!db) {
    if (typeof window !== 'undefined') localStorage.removeItem('campusai_local_activities');
    return;
  }
  try {
    const q = query(collection(db, "user_activities"), limit(500));
    const snap = await getDocs(q);
    const batch = writeBatch(db);
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  } catch (e) {
    console.error("Error purging activities:", e);
  }
};

/**
 * Cached University Course Offerings & Cutoffs
 */
export const getCachedUniversityCourses = async (institution: string): Promise<string[] | null> => {
  if (!db) return null;
  try {
    const key = slugify(institution);
    const snap = await getDoc(doc(db, "cached_university_courses", key));
    if (snap.exists()) {
      const d = snap.data();
      if (Array.isArray(d.courses) && d.courses.length > 0) return d.courses;
    }
    return null;
  } catch (e) {
    console.warn("Error reading cached courses:", e);
    return null;
  }
};

export const saveCachedUniversityCourses = async (institution: string, courses: string[]) => {
  if (!db || !courses || courses.length === 0) return;
  try {
    const key = slugify(institution);
    await setDoc(doc(db, "cached_university_courses", key), {
      institution,
      courses,
      updatedAt: Timestamp.now()
    });
  } catch (e) {
    console.error("Error writing cached courses:", e);
  }
};

// Session-based memory & sessionStorage cache for static data like cutoff marks and admission formulas to reduce daily Firestore reads
const staticDataSessionCache = new Map<string, { data: any; expiry: number }>();
const SESSION_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour session cache

const getCachedStaticData = (key: string): any | null => {
  const cached = staticDataSessionCache.get(key);
  if (cached && cached.expiry > Date.now()) {
    return cached.data;
  }
  try {
    const sessionVal = sessionStorage.getItem(`campusai_static_${key}`);
    if (sessionVal) {
      const parsed = JSON.parse(sessionVal);
      if (parsed.expiry > Date.now()) {
        staticDataSessionCache.set(key, parsed);
        return parsed.data;
      }
    }
  } catch (e) {}
  return null;
};

const setCachedStaticData = (key: string, data: any) => {
  const expiry = Date.now() + SESSION_CACHE_TTL_MS;
  staticDataSessionCache.set(key, { data, expiry });
  try {
    sessionStorage.setItem(`campusai_static_${key}`, JSON.stringify({ data, expiry }));
  } catch (e) {}
};

export const getCachedCourseCutoffInfo = async (institution: string, course: string): Promise<any | null> => {
  const key = slugify(`${institution}_${course}`);
  const cached = getCachedStaticData(`cutoff_${key}`);
  if (cached) return cached;

  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, "cached_course_cutoff_info", key));
    if (snap.exists()) {
      const d = snap.data();
      const resData = d.data || d;
      setCachedStaticData(`cutoff_${key}`, resData);
      return resData;
    }
    return null;
  } catch (e) {
    console.warn("Error reading cached cutoff info from DB:", e);
    return null;
  }
};

export const saveCachedCourseCutoffInfo = async (institution: string, course: string, data: any) => {
  if (!data) return;
  const key = slugify(`${institution}_${course}`);
  if (!db) return;
  try {
    await setDoc(doc(db, "cached_course_cutoff_info", key), {
      institution,
      course,
      data,
      updatedAt: Timestamp.now()
    });
  } catch (e) {
    console.error("Error writing cached cutoff info:", e);
  }
};

/**
 * ─── Cutoff Overrides & Curation ───────────────────────────────────────────────
 */
export interface CutoffOverride {
  institution: string;
  course: string;
  departmentalCutoff: string;
  institutionalCutoff?: string;
  explanation?: string;
  updatedAt?: any;
}

export const getCutoffOverride = async (institution: string, course: string): Promise<CutoffOverride | null> => {
  if (!db) return null;
  try {
    const key = slugify(`${institution}_${course}`);
    const snap = await getDoc(doc(db, "cutoff_overrides", key));
    if (snap.exists()) return snap.data() as CutoffOverride;
    return null;
  } catch (e) {
    console.warn("Error reading cutoff override:", e);
    return null;
  }
};

export const saveCutoffOverride = async (
  institution: string,
  course: string,
  departmentalCutoff: string,
  institutionalCutoff?: string,
  explanation?: string
) => {
  if (!db) return;
  try {
    const key = slugify(`${institution}_${course}`);
    await setDoc(doc(db, "cutoff_overrides", key), {
      institution,
      course,
      departmentalCutoff,
      institutionalCutoff: institutionalCutoff || "",
      explanation: explanation || "",
      updatedAt: Timestamp.now()
    }, { merge: true });
  } catch (e) {
    console.error("Error saving cutoff override:", e);
  }
};

export const deleteCutoffOverride = async (institution: string, course: string) => {
  if (!db) return;
  try {
    const key = slugify(`${institution}_${course}`);
    await deleteDoc(doc(db, "cutoff_overrides", key));
  } catch (e) {
    console.error("Error deleting cutoff override:", e);
  }
};

export const getAllCutoffOverrides = async (): Promise<CutoffOverride[]> => {
  if (!db) return [];
  try {
    const snap = await getDocs(collection(db, "cutoff_overrides"));
    const overrides: CutoffOverride[] = [];
    snap.forEach((docSnap: any) => overrides.push(docSnap.data() as CutoffOverride));
    return overrides;
  } catch (e) {
    console.error("Error fetching all cutoff overrides:", e);
    return [];
  }
};

export const getPostUtmeReleasesFull = async (): Promise<{ releases: any[]; updatedAt: any } | null> => {
  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, "settings", "post_utme_releases"));
    if (snap.exists()) {
      const data = snap.data();
      return {
        releases: data.releases || [],
        updatedAt: data.updatedAt || null
      };
    }
    return null;
  } catch (e) {
    console.warn("Error fetching full Post-UTME releases:", e);
    return null;
  }
};

let cachedPostUtmeReleases: any[] | null = null;
let lastPostUtmeFetchTime = 0;
const POSTUTME_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes TTL

export const getPostUtmeReleases = async (): Promise<any[] | null> => {
  const now = Date.now();
  if (cachedPostUtmeReleases && (now - lastPostUtmeFetchTime < POSTUTME_CACHE_TTL_MS)) {
    return cachedPostUtmeReleases;
  }
  if (!db) return null;
  try {
    const snap = await getDoc(doc(db, "settings", "post_utme_releases"));
    const data = snap.exists() ? snap.data().releases : null;
    if (data) {
      cachedPostUtmeReleases = data;
      lastPostUtmeFetchTime = now;
    }
    return data;
  } catch (e) {
    console.warn("Error fetching Post-UTME releases:", e);
    return null;
  }
};

export const savePostUtmeReleases = async (releases: any[]) => {
  if (!db) return;
  try {
    console.log(`[DB Service] Saving ${releases.length} Post-UTME releases to cloud...`);
    await setDoc(doc(db, "settings", "post_utme_releases"), cleanObject({ 
      releases, 
      updatedAt: Timestamp.now() 
    }), { merge: true });
    console.log(`[DB Service] Post-UTME releases saved successfully.`);
  } catch (e) {
    console.error("Error saving Post-UTME releases:", e);
  }
};

export interface CalculationAttemptDoc {
  id?: string;
  uniName: string;
  courseName: string;
  jambScore: string;
  postUtmeScore: string;
  stateOfOrigin: string;
  aggregateScore: number;
  isAR: boolean;
  isPostUtmePending: boolean;
  timestamp: number;
  aiResult?: any;
}

// Save a new calculation attempt for a logged-in user
export const saveCalculationAttempt = async (userId: string, attempt: CalculationAttemptDoc) => {
  const ref = collection(db, 'users', userId, 'calculationAttempts');
  await addDoc(ref, {
    ...attempt,
    createdAt: Timestamp.now(),
  });
};

// Globally save a calculation record via server-authoritative endpoint (works for guest & authenticated)
export const saveGlobalCalculationRecord = async (attempt: CalculationAttemptDoc, _userId?: string) => {
  try {
    const headers = auth.currentUser
      ? await getAuthHeaders({ 'Content-Type': 'application/json' })
      : { 'Content-Type': 'application/json' };
    await fetch(getApiUrl('/api/calculations/global'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        university: attempt.uniName,
        course: attempt.courseName,
        aggregateScore: attempt.aggregateScore,
        jambScore: attempt.jambScore,
        postUtmeScore: attempt.postUtmeScore,
        stateOfOrigin: attempt.stateOfOrigin,
        verdict: attempt.aiResult?.verdict || '',
        timestamp: attempt.timestamp,
      })
    });
  } catch (err) {
    console.error('Failed to log global calculation record:', err);
  }
};

// Fetch the last N calculation attempts for a logged-in user
export const getCalculationAttempts = async (userId: string, max = 5): Promise<CalculationAttemptDoc[]> => {
  const ref = collection(db, 'users', userId, 'calculationAttempts');
  const q = query(ref, orderBy('createdAt', 'desc'), limit(max));
  const snap = await getDocs(q);
  return snap.docs.map(d => d.data() as CalculationAttemptDoc);
};

/**
 * Testimonials & Feedback
 */
export const getTestimonials = async (onlyFeatured = false): Promise<any[]> => {
  if (!db) return [];
  try {
    const coll = collection(db, "testimonials");
    let q = query(coll, orderBy("createdAt", "desc"));
    if (onlyFeatured) {
      q = query(coll, where("isFeatured", "==", true), orderBy("createdAt", "desc"));
    }
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    console.error("Error fetching testimonials:", e);
    return [];
  }
};

export const addTestimonial = async (data: any) => {
  if (!db) return;
  await addDoc(collection(db, "testimonials"), {
    ...data,
    createdAt: Timestamp.now(),
    isFeatured: data.isFeatured || false
  });
};

export const deleteTestimonial = async (id: string) => {
  if (!db) return;
  await deleteDoc(doc(db, "testimonials", id));
};

export const submitFeedback = async (data: { type: string; subject?: string; content: string; userId?: string; email?: string }) => {
  if (!db) return;
  await addDoc(collection(db, "feedback"), {
    ...data,
    status: 'pending',
    createdAt: Timestamp.now()
  });
};

export const getFeedbackList = async (): Promise<any[]> => {
  if (!db) return [];
  try {
    const q = query(collection(db, "feedback"), orderBy("createdAt", "desc"), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    return [];
  }
};

/**
 * School Student UGC (User-Generated Content) helpers
 */
export const getSchoolUgc = async (schoolSlug: string): Promise<SchoolUgcPost[]> => {
  if (!db) return [];
  try {
    const q = query(
      collection(db, "school_ugc"),
      where("schoolSlug", "==", schoolSlug.toLowerCase())
    );
    const snap = await getDocs(q);
    const posts = snap.docs.map(d => ({ id: d.id, ...d.data() } as SchoolUgcPost));
    posts.sort((a, b) => {
      const getMs = (val: any) => {
        if (!val) return 0;
        if (typeof val.toMillis === 'function') return val.toMillis();
        if (val.seconds) return val.seconds * 1000;
        if (val.toDate && typeof val.toDate === 'function') return val.toDate().getTime();
        return new Date(val).getTime();
      };
      return getMs(b.createdAt) - getMs(a.createdAt);
    });
    return posts;
  } catch (e) {
    console.error(`getSchoolUgc error for ${schoolSlug}:`, e);
    return [];
  }
};

export const addSchoolUgc = async (
  schoolSlug: string,
  userId: string,
  userName: string,
  photoURL: string,
  content: string,
  category: 'tip' | 'question' | 'review' | 'experience',
  rating?: number
): Promise<string | null> => {
  if (!db) return null;
  const path = "school_ugc";
  try {
    const payload = {
      schoolSlug: schoolSlug.toLowerCase(),
      userId,
      userName,
      photoURL: photoURL || "",
      content,
      category,
      rating: rating || 5,
      likes: 0,
      likedBy: [],
      createdAt: Timestamp.now()
    };
    const ref = await addDoc(collection(db, path), payload);
    return ref.id;
  } catch (e) {
    handleFirestoreError(e, OperationType.WRITE, path);
    return null;
  }
};

export const likeSchoolUgc = async (ugcId: string, userId: string): Promise<void> => {
  if (!db) return;
  const path = `school_ugc/${ugcId}`;
  try {
    const dRef = doc(db, "school_ugc", ugcId);
    const dSnap = await getDoc(dRef);
    if (!dSnap.exists()) return;
    const data = dSnap.data();
    const likedByList = data.likedBy || [];
    let updatedLikedBy = [...likedByList];
    let newLikes = data.likes || 0;

    if (likedByList.includes(userId)) {
      updatedLikedBy = updatedLikedBy.filter(id => id !== userId);
      newLikes = Math.max(0, newLikes - 1);
    } else {
      updatedLikedBy.push(userId);
      newLikes += 1;
    }

    await updateDoc(dRef, {
      likedBy: updatedLikedBy,
      likes: newLikes
    });
  } catch (e) {
    handleFirestoreError(e, OperationType.WRITE, path);
  }
};

// ── Article Views Tracker ─────────────────────────────────────────────────────
const getDeterministicBaselineViews = (newsId: string): number => {
  return 1;
};

export const incrementAndGetArticleViews = async (newsId: string, initialViews?: number): Promise<number> => {
  if (!newsId) return 1;
  
  const localKey = `campusai_article_views_${newsId}`;
  let localViews = 0;
  try {
    const stored = typeof window !== 'undefined' ? localStorage.getItem(localKey) : null;
    if (stored) {
      localViews = parseInt(stored, 10) || 0;
    }
  } catch (e) {}

  localViews += 1;
  try {
    localStorage.setItem(localKey, localViews.toString());
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('campusai_views_updated'));
    }
  } catch (e) {}

  const baseViews = (typeof initialViews === 'number' && initialViews > 0) ? initialViews : 0;

  if (db) {
    const ref = doc(db, "article_views", newsId);
    try {
      await setDoc(ref, { views: increment(1), lastViewed: Timestamp.now() }, { merge: true });
      const snap = await getDoc(ref);
      if (snap.exists() && typeof snap.data().views === 'number') {
        return baseViews + snap.data().views;
      }
    } catch (e) {
      console.warn("Failed to update article views in Firestore:", e);
    }
  }

  return Math.max(1, baseViews + localViews);
};

export const getArticleViews = async (newsId: string, initialViews?: number): Promise<number> => {
  if (!newsId) return 1;
  const localKey = `campusai_article_views_${newsId}`;
  let localViews = 0;
  try {
    const stored = typeof window !== 'undefined' ? localStorage.getItem(localKey) : null;
    if (stored) localViews = parseInt(stored, 10) || 0;
  } catch (e) {}

  const baseViews = (typeof initialViews === 'number' && initialViews > 0) ? initialViews : 0;

  if (db) {
    try {
      const snap = await getDoc(doc(db, "article_views", newsId));
      if (snap.exists() && typeof snap.data().views === 'number') {
        return baseViews + snap.data().views;
      }
    } catch (e) {}
  }

  return Math.max(1, baseViews + localViews);
};

export const getEffectiveArticleViews = (item: NewsItem | null | undefined): number => {
  if (!item) return 0;
  let localViews = 0;
  try {
    if (typeof window !== 'undefined') {
      const storedId = item.id ? localStorage.getItem(`campusai_article_views_${item.id}`) : null;
      const storedSlug = item.slug ? localStorage.getItem(`campusai_article_views_${item.slug}`) : null;
      if (storedId) localViews = Math.max(localViews, parseInt(storedId, 10) || 0);
      if (storedSlug) localViews = Math.max(localViews, parseInt(storedSlug, 10) || 0);
    }
  } catch (e) {}

  if (typeof item.views === 'number' && item.views >= 0) {
    return Math.max(localViews, item.views);
  }

  return localViews;
};

export const incrementAndGetArticleShares = async (newsId: string, initialShares?: number): Promise<number> => {
  if (!newsId) return 0;
  const localKey = `campusai_article_shares_${newsId}`;
  let localShares = 0;
  try {
    const stored = typeof window !== 'undefined' ? localStorage.getItem(localKey) : null;
    if (stored) localShares = parseInt(stored, 10) || 0;
  } catch (e) {}

  localShares += 1;
  try {
    localStorage.setItem(localKey, localShares.toString());
  } catch (e) {}

  const baseShares = (typeof initialShares === 'number' && initialShares > 0) ? initialShares : 0;

  if (db) {
    const ref = doc(db, "article_shares", newsId);
    try {
      await setDoc(ref, { shares: increment(1), lastShared: Timestamp.now() }, { merge: true });
      const snap = await getDoc(ref);
      if (snap.exists() && typeof snap.data().shares === 'number') {
        return baseShares + snap.data().shares;
      }
    } catch (e) {}
  }

  return Math.max(0, baseShares + localShares);
};

// ─── Prediction & Accuracy Tracking Engine ────────────────────────────────────

export interface GlobalPredictionRecord {
  id?: string;
  predictionId: string;
  userId: string;
  userEmail?: string;
  userName?: string;
  isGuest?: boolean;
  university: string;
  course: string;
  aggregateScore: number;
  jambScore: number;
  postUtmeScore: number;
  usesPostUtme?: boolean;
  postUtmeNotUsed?: boolean;
  verdict: string;
  confidence: string;
  predictedProbability: number;
  departmentalCutoff: string;
  institutionalCutoff?: string;
  stateOfOrigin?: string;
  isELDSState?: boolean;
  isCatchmentState?: boolean;
  cutoffType?: string;
  cutoffIsOfficial?: boolean;
  cutoffSource?: string;
  cutoffYear?: number | string;
  cutoffQuotaUsed?: string;
  scoreDiff?: number;
  predictionDate: string;
  detailedStrategy?: string;
  formulaExplanation?: string;
  subjects?: Array<{ name: string; grade: string }>;
  olevelsString?: string;
  createdAt?: any;
  helpful?: boolean;
  helpfulRating?: number;
  actualOutcome?: 'admitted' | 'not_admitted' | 'changed_course' | 'still_waiting';
  actualUni?: string;
  actualCourse?: string;
  admissionType?: 'merit' | 'catchment' | 'elds' | 'transfer' | 'other';
  outcomeNote?: string;
  outcomeSubmittedAt?: any;
}

export const savePredictionRecord = async (prediction: GlobalPredictionRecord) => {
  if (!db) return null;
  try {
    const docRef = doc(db, "predictions", prediction.predictionId);
    const cleaned = cleanObject({
      ...prediction,
      isGuest: prediction.isGuest !== undefined ? prediction.isGuest : (!prediction.userId || prediction.userId === 'guest' || !prediction.userEmail),
      createdAt: prediction.createdAt || Timestamp.now()
    });
    await setDoc(docRef, cleaned, { merge: true });
    return prediction.predictionId;
  } catch (e) {
    console.error("Error saving global prediction record:", e);
    return null;
  }
};

export const updatePredictionHelpfulness = async (predictionId: string, helpful: boolean) => {
  if (!db || !predictionId) return;
  try {
    const docRef = doc(db, "predictions", predictionId);
    await updateDoc(docRef, cleanObject({
      helpful,
      helpfulRating: helpful ? 5 : 1,
      updatedAt: Timestamp.now()
    }));
  } catch (e) {
    console.error("Error updating prediction helpfulness:", e);
  }
};

export const submitAdmissionOutcome = async (
  predictionId: string,
  userId: string,
  outcomeData: {
    actualOutcome: 'admitted' | 'not_admitted' | 'changed_course' | 'still_waiting';
    actualUni?: string;
    actualCourse?: string;
    admissionType?: 'merit' | 'catchment' | 'elds' | 'transfer' | 'other';
    outcomeNote?: string;
  }
) => {
  if (!db) return;
  try {
    const outcomeId = `outcome_${predictionId || Date.now()}`;
    const payload = cleanObject({
      outcomeId,
      predictionId,
      userId,
      ...outcomeData,
      submittedAt: Timestamp.now()
    });
    await setDoc(doc(db, "admission_outcomes", outcomeId), payload, { merge: true });

    if (predictionId) {
      await setDoc(doc(db, "predictions", predictionId), cleanObject({
        actualOutcome: outcomeData.actualOutcome,
        actualUni: outcomeData.actualUni || '',
        actualCourse: outcomeData.actualCourse || '',
        admissionType: outcomeData.admissionType || 'merit',
        outcomeNote: outcomeData.outcomeNote || '',
        outcomeSubmittedAt: Timestamp.now()
      }), { merge: true });
    }
  } catch (e) {
    console.error("Error submitting admission outcome:", e);
  }
};

/**
 * Fetch all platform calculations from predictions and user_activities,
 * accurately identifying guest vs registered user audits.
 */
export const getAllCalculations = async (
  limitCount: number = 300,
  options?: { userId?: string; isAdmin?: boolean }
): Promise<GlobalPredictionRecord[]> => {
  if (!db) return [];
  const currentUid = auth.currentUser?.uid || '';
  const callerIsAdmin = Boolean(options?.isAdmin || (auth.currentUser?.email && auth.currentUser.email.toLowerCase() === 'eiweh123@gmail.com'));
  const targetUid = options?.userId || currentUid;
  if (!callerIsAdmin && !targetUid) return [];

  const recordsMap = new Map<string, GlobalPredictionRecord>();

  // 1. Fetch from "predictions" collection (scoped by userId for non-admin callers)
  try {
    let predictionsSnap;
    const basePredQuery = callerIsAdmin
      ? collection(db, "predictions")
      : query(collection(db, "predictions"), where("userId", "==", targetUid));
    try {
      predictionsSnap = await getDocs(query(basePredQuery, orderBy("createdAt", "desc"), limit(limitCount)));
    } catch {
      predictionsSnap = await getDocs(query(basePredQuery, limit(limitCount)));
    }

    predictionsSnap.docs.forEach(docSnap => {
      const data = docSnap.data();
      const predId = data.predictionId || docSnap.id;
      const isGuest = data.isGuest !== undefined 
        ? Boolean(data.isGuest) 
        : (!data.userId || data.userId === 'guest' || !data.userEmail);

      recordsMap.set(predId, ({
        id: docSnap.id,
        ...data,
        isGuest,
        createdAt: data.createdAt || data.timestamp
      } as unknown) as GlobalPredictionRecord);
    });
  } catch (err) {
    console.warn("Notice: Fetching 'predictions' in getAllCalculations encountered error:", err);
  }

  // 2. Supplementary fetch from "user_activities" collection (scoped by userId for non-admin callers)
  try {
    let activitiesSnap;
    const baseActQuery = callerIsAdmin
      ? collection(db, "user_activities")
      : query(collection(db, "user_activities"), where("userId", "==", targetUid));
    try {
      activitiesSnap = await getDocs(query(baseActQuery, orderBy("timestamp", "desc"), limit(limitCount)));
    } catch {
      activitiesSnap = await getDocs(query(baseActQuery, limit(limitCount)));
    }

    activitiesSnap.docs.forEach(docSnap => {
      const data = docSnap.data();
      const desc = data.description || '';
      const isCalcActivity = data.type === 'calculation' || desc.includes('Calculated aggregate') || data.metadata?.university;

      if (isCalcActivity) {
        const actId = data.metadata?.predictionId || `act_${docSnap.id}`;
        if (!recordsMap.has(actId)) {
          let university = data.metadata?.university || '';
          let course = data.metadata?.course || '';

          if (!university && desc.includes(' at ')) {
            const parts = desc.split(' at ');
            university = parts[1]?.trim() || '';
          }
          if (!course && desc.includes('Calculated aggregate for ')) {
            const parts = desc.replace('Calculated aggregate for ', '').split(' at ');
            course = parts[0]?.trim() || '';
          }

          const aggregateScore = Number(data.metadata?.aggregateScore || 0);
          const isGuest = !data.userId || data.userId === 'guest' || !data.userEmail || data.metadata?.isGuest;

          recordsMap.set(actId, ({
            id: docSnap.id,
            predictionId: actId,
            userId: data.userId || 'guest',
            userEmail: data.userEmail || '',
            userName: data.userName || (isGuest ? 'Guest Scholar' : 'Registered Scholar'),
            isGuest: Boolean(isGuest),
            university: university || 'Nigerian Higher Institution',
            course: course || 'General Admission Program',
            aggregateScore,
            jambScore: Number(data.metadata?.jambScore || 0),
            postUtmeScore: Number(data.metadata?.postUtmeScore || 0),
            verdict: data.metadata?.verdict || (aggregateScore >= 60 ? 'Competitive' : 'Borderline'),
            confidence: 'Medium',
            predictedProbability: aggregateScore >= 70 ? 88 : aggregateScore >= 55 ? 65 : 40,
            departmentalCutoff: data.metadata?.cutoff || '',
            stateOfOrigin: data.metadata?.stateOfOrigin || '',
            formulaExplanation: data.metadata?.formula || '',
            subjects: data.metadata?.subjects || [],
            predictionDate: data.timestamp?.toDate ? data.timestamp.toDate().toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
            createdAt: data.timestamp || Timestamp.now()
          } as unknown) as GlobalPredictionRecord);
        }
      }
    });
  } catch (err) {
    console.warn("Notice: Fetching 'user_activities' in getAllCalculations encountered error:", err);
  }

  // Sort descending by timestamp / createdAt
  const sorted = Array.from(recordsMap.values()).sort((a, b) => {
    const tA = toMs(a.createdAt || a.predictionDate);
    const tB = toMs(b.createdAt || b.predictionDate);
    return tB - tA;
  });

  return sorted.slice(0, limitCount);
};

let cachedAccuracyStats: any = null;
let lastAccuracyStatsFetchTime = 0;
const ACCURACY_STATS_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes cache

export const getPredictionAccuracyStats = async () => {
  if (!db) return null;
  const callerIsAdmin = Boolean(auth.currentUser?.email && auth.currentUser.email.toLowerCase() === 'eiweh123@gmail.com');
  const callerUid = auth.currentUser?.uid || '';
  if (!callerIsAdmin && !callerUid) return null;

  const now = Date.now();
  if (cachedAccuracyStats && (now - lastAccuracyStatsFetchTime < ACCURACY_STATS_CACHE_TTL_MS)) {
    return cachedAccuracyStats;
  }

  try {
    const predictions: GlobalPredictionRecord[] = [];
    const seenPredictionIds = new Set<string>();

    // 1. Safe bounded fetch from "predictions" collection (capped at 100 docs)
    try {
      const basePredQuery = callerIsAdmin
        ? collection(db, "predictions")
        : query(collection(db, "predictions"), where("userId", "==", callerUid));
      let predictionsSnap;
      try {
        predictionsSnap = await getDocs(query(basePredQuery, orderBy("createdAt", "desc"), limit(100)));
      } catch (err) {
        predictionsSnap = await getDocs(query(basePredQuery, limit(100)));
      }
      
      predictionsSnap.docs.forEach(docSnap => {
        const data = docSnap.data();
        const predId = data.predictionId || docSnap.id;
        seenPredictionIds.add(predId);
        predictions.push({
          id: docSnap.id,
          ...data
        } as GlobalPredictionRecord);
      });
    } catch (e) {
      console.warn("Notice: Fetching 'predictions' collection encountered non-fatal error:", e);
    }

    // 2. Supplementary bounded fetch from "user_activities" collection (capped at 100 docs)
    try {
      const baseActQuery = callerIsAdmin
        ? collection(db, "user_activities")
        : query(collection(db, "user_activities"), where("userId", "==", callerUid));
      const activitiesSnap = await getDocs(query(baseActQuery, limit(100)));
      activitiesSnap.docs.forEach(docSnap => {
        const data = docSnap.data();
        const desc = data.description || '';
        const isCalcActivity = data.type === 'calculation' || desc.includes('Calculated aggregate') || data.metadata?.university;
        
        if (isCalcActivity) {
          const actId = data.metadata?.predictionId || `act_${docSnap.id}`;
          if (!seenPredictionIds.has(actId)) {
            seenPredictionIds.add(actId);
            let university = data.metadata?.university || '';
            let course = data.metadata?.course || '';
            
            if (!university && desc.includes(' at ')) {
              const parts = desc.split(' at ');
              university = parts[1]?.trim() || '';
            }
            if (!course && desc.includes('Calculated aggregate for ')) {
              const parts = desc.replace('Calculated aggregate for ', '').split(' at ');
              course = parts[0]?.trim() || '';
            }

            const aggregateScore = Number(data.metadata?.aggregateScore || 0);
            const jambScore = Number(data.metadata?.jambScore || 0);
            const postUtmeScore = Number(data.metadata?.postUtmeScore || 0);

            predictions.push({
              id: docSnap.id,
              predictionId: actId,
              userId: data.userId || 'guest',
              userEmail: data.userEmail || '',
              university: university || 'Nigerian Higher Institution',
              course: course || 'General Admission Program',
              aggregateScore,
              jambScore,
              postUtmeScore,
              verdict: data.metadata?.verdict || (aggregateScore >= 60 ? 'Competitive' : 'Borderline'),
              confidence: 'High',
              predictedProbability: aggregateScore >= 70 ? 88 : aggregateScore >= 55 ? 65 : 40,
              departmentalCutoff: data.metadata?.cutoff || '',
              stateOfOrigin: data.metadata?.stateOfOrigin || '',
              isELDSState: false,
              isCatchmentState: false,
              predictionDate: data.timestamp?.toDate ? data.timestamp.toDate().toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
              createdAt: data.timestamp || Timestamp.now()
            });
          }
        }
      });
    } catch (e) {
      console.warn("Notice: Fetching 'user_activities' collection encountered non-fatal error:", e);
    }

    // 3. Check "admission_outcomes" collection (capped at 100 docs)
    try {
      const baseOutcomeQuery = callerIsAdmin
        ? collection(db, "admission_outcomes")
        : query(collection(db, "admission_outcomes"), where("userId", "==", callerUid));
      const outcomesSnap = await getDocs(query(baseOutcomeQuery, limit(100)));
      const outcomesMap = new Map<string, any>();
      outcomesSnap.docs.forEach(docSnap => {
        const d = docSnap.data();
        if (d.predictionId) outcomesMap.set(d.predictionId, d);
      });

      if (outcomesMap.size > 0) {
        predictions.forEach(p => {
          if (p.predictionId && outcomesMap.has(p.predictionId)) {
            const outcome = outcomesMap.get(p.predictionId);
            p.actualOutcome = outcome.actualOutcome;
            p.actualUni = outcome.actualUni;
            p.actualCourse = outcome.actualCourse;
            p.admissionType = outcome.admissionType;
          }
        });
      }
    } catch (e) {
      console.warn("Notice: Fetching 'admission_outcomes' collection encountered non-fatal error:", e);
    }

    // 4. Single-document traffic stats lookup for total calculations (0 extra collection scans)
    let trafficTotalCalculations = 0;
    try {
      const stats = await getTrafficStats();
      trafficTotalCalculations = stats.totalCalculations;
    } catch (e) {
      console.warn("Notice: Fetching traffic stats encountered non-fatal error:", e);
    }

    const totalPredictions = Math.max(predictions.length, trafficTotalCalculations);
    const confirmedOutcomes = predictions.filter(p => p.actualOutcome && p.actualOutcome !== 'still_waiting');
    
    let correctCount = 0;
    const byUni: Record<string, { total: number; correct: number; predictions: number }> = {};
    const byCourse: Record<string, { total: number; correct: number; predictions: number }> = {};
    const confidenceMatrix: Record<string, { total: number; correct: number }> = {
      'High': { total: 0, correct: 0 },
      'Medium': { total: 0, correct: 0 },
      'Low': { total: 0, correct: 0 }
    };

    let helpfulCount = 0;
    let feedbackTotal = 0;

    // Check feedback bounded to 50 docs
    try {
      const feedbackSnap = await getDocs(query(collection(db, "feedback"), limit(50)));
      feedbackSnap.docs.forEach(docSnap => {
        const d = docSnap.data();
        if (typeof d.helpful === 'boolean') {
          feedbackTotal++;
          if (d.helpful) helpfulCount++;
        }
      });
    } catch (e) {}

    predictions.forEach(p => {
      if (typeof p.helpful === 'boolean') {
        feedbackTotal++;
        if (p.helpful) helpfulCount++;
      }

      const uni = p.university || 'Higher Institution';
      if (!byUni[uni]) byUni[uni] = { total: 0, correct: 0, predictions: 0 };
      byUni[uni].predictions++;

      const course = p.course || 'Academic Program';
      if (!byCourse[course]) byCourse[course] = { total: 0, correct: 0, predictions: 0 };
      byCourse[course].predictions++;

      if (p.actualOutcome && p.actualOutcome !== 'still_waiting') {
        const isAdmitted = p.actualOutcome === 'admitted';
        const predictedHighProb = (p.predictedProbability || 0) >= 50;
        const isMatch = (isAdmitted && predictedHighProb) || (!isAdmitted && !predictedHighProb);

        if (isMatch) correctCount++;

        byUni[uni].total++;
        if (isMatch) byUni[uni].correct++;

        byCourse[course].total++;
        if (isMatch) byCourse[course].correct++;

        const conf = p.confidence || 'Medium';
        if (!confidenceMatrix[conf]) confidenceMatrix[conf] = { total: 0, correct: 0 };
        confidenceMatrix[conf].total++;
        if (isMatch) confidenceMatrix[conf].correct++;
      }
    });

    const verdictDistribution = {
      high: 0,
      borderline: 0,
      low: 0,
      disqualified: 0
    };

    predictions.forEach(p => {
      const v = (p.verdict || '').toLowerCase();
      const prob = typeof p.predictedProbability === 'number' ? p.predictedProbability : 50;
      const isDisqualified = prob === 0 && v.includes('disqualif');

      if (isDisqualified) {
        verdictDistribution.disqualified++;
      } else if (
        prob >= 65 ||
        v.includes('admit') || 
        v.includes('high') || 
        v.includes('safe') || 
        v.includes('strong') || 
        v.includes('excellent')
      ) {
        verdictDistribution.high++;
      } else if (
        prob >= 40 ||
        v.includes('border') || 
        v.includes('compet') || 
        v.includes('medium') || 
        v.includes('moderate') || 
        v.includes('fair')
      ) {
        verdictDistribution.borderline++;
      } else {
        verdictDistribution.low++;
      }
    });

    const overallAccuracy = confirmedOutcomes.length > 0 
      ? Math.round((correctCount / confirmedOutcomes.length) * 100) 
      : 0;

    const helpfulnessRate = feedbackTotal > 0 
      ? Math.round((helpfulCount / feedbackTotal) * 100) 
      : 0;

    // Sort predictions by timestamp or createdAt
    predictions.sort((a, b) => {
      const timeA = a.createdAt?.seconds ? a.createdAt.seconds * 1000 : new Date(a.predictionDate || 0).getTime();
      const timeB = b.createdAt?.seconds ? b.createdAt.seconds * 1000 : new Date(b.predictionDate || 0).getTime();
      return timeB - timeA;
    });

    const result = {
      totalPredictions,
      confirmedCount: confirmedOutcomes.length,
      overallAccuracy,
      helpfulnessRate,
      feedbackTotal,
      verdictDistribution,
      byUni,
      byCourse,
      confidenceMatrix,
      recentPredictions: predictions.slice(0, 50)
    };

    cachedAccuracyStats = result;
    lastAccuracyStatsFetchTime = Date.now();

    return result;
  } catch (e) {
    console.error("Error fetching prediction accuracy stats:", e);
    return null;
  }
};

/**
 * ------------------------------------------------------------------
 * POST-UTME SCREENING TRACKER SERVICE
 * ------------------------------------------------------------------
 */
export interface PostUtmeTrackerItem {
  id?: string;
  institution: string;
  institutionSlug?: string;
  formStatus: 'ongoing' | 'upcoming' | 'closed';
  cutOffMark?: number | string;
  fee?: string;
  screeningDate?: string;
  deadline?: string;
  portalUrl?: string;
  instructions?: string;
  lastUpdated?: string;
}

export const getPostUtmeTrackers = async (): Promise<PostUtmeTrackerItem[]> => {
  if (!db) return [];
  try {
    const snap = await getDocs(query(collection(db, "post_utme_trackers"), limit(100)));
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as PostUtmeTrackerItem));
  } catch (e) {
    console.warn("getPostUtmeTrackers failed:", e);
    return [];
  }
};

export const savePostUtmeTracker = async (tracker: PostUtmeTrackerItem): Promise<boolean> => {
  if (!db) return false;
  try {
    const docId = tracker.id || (tracker.institutionSlug || slugify(tracker.institution));
    await setDoc(doc(db, "post_utme_trackers", docId), {
      ...tracker,
      lastUpdated: new Date().toISOString()
    }, { merge: true });
    return true;
  } catch (e) {
    console.error("savePostUtmeTracker failed:", e);
    return false;
  }
};

/**
 * ------------------------------------------------------------------
 * SYLLABUS EXPLORER SERVICE
 * ------------------------------------------------------------------
 */
export interface SyllabusTopicItem {
  id?: string;
  subject: string;
  topic: string;
  objectives?: string[];
  keyConcepts?: string[];
  referenceTexts?: string[];
  examType?: 'UTME' | 'WAEC' | 'NECO' | 'POST-UTME';
  frequencyScore?: number;
}

export const getSyllabusTopics = async (subject: string): Promise<SyllabusTopicItem[]> => {
  if (!db) return [];
  try {
    const q = query(
      collection(db, "syllabus_topics"),
      where("subject", "==", subject),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as SyllabusTopicItem));
  } catch (e) {
    console.warn("getSyllabusTopics failed:", e);
    return [];
  }
};

/**
 * ------------------------------------------------------------------
 * COMMUNITY DISCUSSIONS SERVICE
 * ------------------------------------------------------------------
 */
export interface DiscussionThread {
  id?: string;
  title: string;
  content: string;
  category: string;
  userId: string;
  userName: string;
  userAvatar?: string;
  school?: string;
  likes?: number;
  likedBy?: string[];
  replyCount?: number;
  createdAt?: string;
  lastActivityAt?: string;
}

export const getDiscussions = async (category?: string, maxLimit: number = 30): Promise<DiscussionThread[]> => {
  if (!db) return [];
  try {
    const coll = collection(db, "discussions");
    const q = category && category !== 'All'
      ? query(coll, where("category", "==", category), orderBy("createdAt", "desc"), limit(maxLimit))
      : query(coll, orderBy("createdAt", "desc"), limit(maxLimit));
    const snap = await getDocs(q);
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as DiscussionThread));
  } catch (e) {
    console.warn("getDiscussions failed:", e);
    return [];
  }
};

export const createDiscussion = async (thread: Omit<DiscussionThread, 'id' | 'createdAt' | 'likes' | 'replyCount'>): Promise<string | null> => {
  if (!db) return null;
  try {
    const docRef = await addDoc(collection(db, "discussions"), {
      ...thread,
      likes: 0,
      likedBy: [],
      replyCount: 0,
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString()
    });
    return docRef.id;
  } catch (e) {
    console.error("createDiscussion failed:", e);
    return null;
  }
};



export interface UserCGPA {
  semesters: any[];
  scale: 4 | 5;
  updatedAt: any;
}

export interface CbtHistoryRecord {
  id: string;
  userId: string;
  userEmail?: string;
  userName?: string;
  examType: string;
  testMode?: string;
  score: number;
  totalRawScore: number;
  totalQuestions: number;
  percentage: number;
  selectedSubjects?: string[];
  subjectBreakdown?: { subjectKey: string; subjectLabel: string; score: number; total: number }[];
  topicPerformance?: any[];
  timeElapsedSeconds?: number;
  createdAt: string;
  formattedDate?: string;
}

export interface CgpaHistoryRecord {
  id: string;
  userId: string;
  userEmail?: string;
  userName?: string;
  institution?: string;
  course?: string;
  cgpa: number;
  scale: 4 | 5;
  honoursTitle?: string;
  semestersCount: number;
  totalCourses: number;
  totalUnits: number;
  createdAt: string;
  formattedDate?: string;
}

export const saveGlobalCgpaRecord = async (data: Omit<CgpaHistoryRecord, 'id' | 'createdAt' | 'formattedDate'>) => {
  const now = new Date();
  const recordId = `cgpa_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const payload: CgpaHistoryRecord = {
    id: recordId,
    ...data,
    createdAt: now.toISOString(),
    formattedDate: now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  };

  // Local mirror
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem('campusai_cgpa_history_all');
      const list = stored ? JSON.parse(stored) : [];
      list.unshift(payload);
      localStorage.setItem('campusai_cgpa_history_all', JSON.stringify(list.slice(0, 100)));
    } catch {}
  }

  // Firestore global history
  if (db) {
    try {
      await setDoc(doc(db, 'cgpa_history', recordId), {
        ...payload,
        timestamp: Timestamp.now()
      });
    } catch (err) {
      console.warn('Failed to save to cgpa_history collection:', err);
    }
  }

  // Also log to user activities
  await logUserActivity({
    userId: data.userId || 'guest-cgpa',
    type: 'cgpa_calculation',
    title: 'CGPA Calculation & Academic Audit',
    description: `Calculated CGPA: ${data.cgpa} (${data.honoursTitle || 'Honours'}) on Scale ${data.scale}.0 by ${data.userName || data.userEmail || 'Scholar'} (${data.userEmail || 'No email'}) • ${data.institution || 'University'} (${data.totalCourses || 0} Courses, ${data.totalUnits || 0} Units)`,
    metadata: {
      tool: 'cgpa',
      cgpa: data.cgpa,
      scale: data.scale,
      honoursTitle: data.honoursTitle,
      semestersCount: data.semestersCount,
      totalCourses: data.totalCourses,
      totalUnits: data.totalUnits,
      institution: data.institution,
      course: data.course,
      userEmail: data.userEmail,
      userName: data.userName
    }
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('campusai_activity_logged', { detail: { tool: 'cgpa', data: payload } }));
  }

  return payload;
};

export const saveGlobalCbtRecord = async (data: Omit<CbtHistoryRecord, 'id' | 'createdAt' | 'formattedDate'> & { id?: string; createdAt?: string; formattedDate?: string }) => {
  const now = new Date();
  const recordId = data.id || `cbt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const payload: CbtHistoryRecord = {
    ...data,
    id: recordId,
    createdAt: data.createdAt || now.toISOString(),
    formattedDate: data.formattedDate || now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  };

  // Local mirror
  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem('cbt_history_list');
      const list = stored ? JSON.parse(stored) : [];
      if (!list.some((r: any) => r.id === recordId)) {
        list.unshift(payload);
        localStorage.setItem('cbt_history_list', JSON.stringify(list.slice(0, 100)));
      }
      const cached = localStorage.getItem('campusai_cbt_history_cache');
      const cacheList = cached ? JSON.parse(cached) : [];
      if (!cacheList.some((r: any) => r.id === recordId)) {
        cacheList.unshift(payload);
        localStorage.setItem('campusai_cbt_history_cache', JSON.stringify(cacheList.slice(0, 50)));
      }
    } catch (e) {
      console.warn('Failed to mirror CBT attempt locally', e);
    }
  }

  // Firestore global history
  if (db) {
    try {
      await setDoc(doc(db, 'cbt_history', recordId), {
        ...payload,
        timestamp: Timestamp.now()
      });
    } catch (err) {
      console.warn('Failed to save to cbt_history collection:', err);
    }
  }

  // Also log to user activities
  await logUserActivity({
    userId: data.userId || 'guest-cbt',
    type: 'cbt_attempt',
    title: `CBT Simulator: ${data.examType?.toUpperCase() || 'Exam'}`,
    description: `Completed ${data.examType?.toUpperCase() || 'CBT'} (${data.testMode || 'Real Exam'}) by ${data.userName || data.userEmail || 'Scholar'} (${data.userEmail || 'Guest'}): Score ${data.totalRawScore ?? data.score ?? 0}/${data.totalQuestions || 0} (${data.percentage || 0}%) • Time: ${Math.floor((data.timeElapsedSeconds || 0) / 60)}m ${((data.timeElapsedSeconds || 0) % 60)}s`,
    metadata: {
      tool: 'cbt',
      examType: data.examType,
      testMode: data.testMode,
      score: data.totalRawScore ?? data.score ?? 0,
      totalQuestions: data.totalQuestions,
      percentage: data.percentage,
      timeElapsedSeconds: data.timeElapsedSeconds,
      selectedSubjects: data.selectedSubjects,
      subjectBreakdown: data.subjectBreakdown,
      userEmail: data.userEmail,
      userName: data.userName
    }
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('campusai_activity_logged', { detail: { tool: 'cbt', data: payload } }));
    window.dispatchEvent(new CustomEvent('campusai_cbt_logged', { detail: payload }));
  }

  return payload;
};

export const getAllCbtAttempts = async (limitCount: number = 300): Promise<CbtHistoryRecord[]> => {
  if (!db) {
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('cbt_history_list');
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    }
    return [];
  }
  const callerIsAdmin = Boolean(auth.currentUser?.email && auth.currentUser.email.toLowerCase() === 'eiweh123@gmail.com');
  const callerUid = auth.currentUser?.uid || '';
  if (!callerIsAdmin && !callerUid) return [];
  try {
    const baseQuery = callerIsAdmin
      ? collection(db, "cbt_history")
      : query(collection(db, "cbt_history"), where("userId", "==", callerUid));
    let snap;
    try {
      snap = await getDocs(query(baseQuery, orderBy("createdAt", "desc"), limit(limitCount)));
    } catch {
      snap = await getDocs(query(baseQuery, limit(limitCount)));
    }
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })) as CbtHistoryRecord[];
    return list.sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime();
      const timeB = new Date(b.createdAt || 0).getTime();
      return timeB - timeA;
    });
  } catch (err) {
    console.warn("Error fetching cbt_history:", err);
    return [];
  }
};

export const getAllCgpaRecords = async (limitCount: number = 300): Promise<CgpaHistoryRecord[]> => {
  if (!db) {
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('campusai_cgpa_history_all');
        return stored ? JSON.parse(stored) : [];
      } catch {
        return [];
      }
    }
    return [];
  }
  const callerIsAdmin = Boolean(auth.currentUser?.email && auth.currentUser.email.toLowerCase() === 'eiweh123@gmail.com');
  const callerUid = auth.currentUser?.uid || '';
  if (!callerIsAdmin && !callerUid) return [];
  try {
    const baseQuery = callerIsAdmin
      ? collection(db, "cgpa_history")
      : query(collection(db, "cgpa_history"), where("userId", "==", callerUid));
    let snap;
    try {
      snap = await getDocs(query(baseQuery, orderBy("createdAt", "desc"), limit(limitCount)));
    } catch {
      snap = await getDocs(query(baseQuery, limit(limitCount)));
    }
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() })) as CgpaHistoryRecord[];
    return list.sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime();
      const timeB = new Date(b.createdAt || 0).getTime();
      return timeB - timeA;
    });
  } catch (err) {
    console.warn("Error fetching cgpa_history:", err);
    return [];
  }
};

export const saveUserCGPA = async (userId: string, semesters: any[], scale: 4 | 5) => {
  if (!db) return false;
  try {
    const docRef = doc(db, 'users', userId, 'userData', 'cgpa');
    await setDoc(docRef, {
      semesters,
      scale,
      updatedAt: Timestamp.now()
    }, { merge: true });
    return true;
  } catch (err) {
    console.error('Failed to save user CGPA:', err);
    return false;
  }
};

export const getUserCGPA = async (userId: string): Promise<UserCGPA | null> => {
  if (!db) return null;
  try {
    const docRef = doc(db, 'users', userId, 'userData', 'cgpa');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      return docSnap.data() as UserCGPA;
    }
    return null;
  } catch (err) {
    console.error('Failed to get user CGPA:', err);
    return null;
  }
};

export const generateArticleCoverGraphics = async (
  title: string,
  category: string = 'Admission News',
  excerpt: string = '',
  date: string = ''
): Promise<string> => {
  if (typeof document === 'undefined') {
    const encodedTitle = encodeURIComponent(title.slice(0, 80));
    return `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="%230f172a"/><text x="60" y="200" fill="%2338bdf8" font-size="28" font-family="sans-serif" font-weight="bold">${category}</text><text x="60" y="300" fill="%23ffffff" font-size="44" font-family="sans-serif" font-weight="bold">${encodedTitle}</text></svg>`;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const encodedTitle = encodeURIComponent(title.slice(0, 80));
    return `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="%230f172a"/><text x="60" y="200" fill="%2338bdf8" font-size="28" font-family="sans-serif" font-weight="bold">${category}</text><text x="60" y="300" fill="%23ffffff" font-size="44" font-family="sans-serif" font-weight="bold">${encodedTitle}</text></svg>`;
  }

  // Draw modern dark gradient background
  const grad = ctx.createLinearGradient(0, 0, 1200, 630);
  grad.addColorStop(0, '#0a0f1d');
  grad.addColorStop(0.5, '#0f172a');
  grad.addColorStop(1, '#020617');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1200, 630);

  // Decorative ambient glow
  const glow = ctx.createRadialGradient(1000, 150, 50, 1000, 150, 500);
  glow.addColorStop(0, 'rgba(6, 182, 212, 0.25)');
  glow.addColorStop(1, 'rgba(6, 182, 212, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 1200, 630);

  const glow2 = ctx.createRadialGradient(200, 500, 50, 200, 500, 450);
  glow2.addColorStop(0, 'rgba(16, 185, 129, 0.2)');
  glow2.addColorStop(1, 'rgba(16, 185, 129, 0)');
  ctx.fillStyle = glow2;
  ctx.fillRect(0, 0, 1200, 630);

  // Border outline
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 20, 1160, 590);

  // Brand header
  ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText('CAMPUSAI.NG', 70, 90);

  // Category pill
  ctx.fillStyle = 'rgba(6, 182, 212, 0.2)';
  const catWidth = ctx.measureText(category.toUpperCase()).width + 36;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(70, 130, catWidth, 38, 19);
  } else {
    ctx.rect(70, 130, catWidth, 38);
  }
  ctx.fill();
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.4)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#22d3ee';
  ctx.fillText(category.toUpperCase(), 88, 154);

  // Title wrapping
  ctx.font = 'bold 46px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#ffffff';
  const words = title.split(' ');
  let line = '';
  let y = 240;
  const maxWidth = 1060;
  const lineHeight = 60;
  let linesDrawn = 0;

  for (let i = 0; i < words.length; i++) {
    const testLine = line + words[i] + ' ';
    const metrics = ctx.measureText(testLine);
    if (metrics.width > maxWidth && i > 0) {
      ctx.fillText(line, 70, y);
      line = words[i] + ' ';
      y += lineHeight;
      linesDrawn++;
      if (linesDrawn >= 3) {
        line = line + '...';
        break;
      }
    } else {
      line = testLine;
    }
  }
  ctx.fillText(line, 70, y);

  // Excerpt if room
  if (excerpt && linesDrawn < 3) {
    ctx.font = '500 22px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = '#94a3b8';
    const cleanExcerpt = excerpt.slice(0, 130) + (excerpt.length > 130 ? '...' : '');
    ctx.fillText(cleanExcerpt, 70, y + 60);
  }

  // Footer date & watermark
  ctx.font = '600 18px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = '#64748b';
  const displayDate = date || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  ctx.fillText(`Official Higher Education Bulletin • ${displayDate}`, 70, 560);

  return canvas.toDataURL('image/jpeg', 0.92);
};
