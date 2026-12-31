import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { triggerBrowserNotification, slugify } from '../services/utils';
import { 
  Calendar, RefreshCw, Newspaper, Brain, ShieldCheck, Box, Bookmark,
  BookmarkCheck, Plus, Database, Search, ArrowRight, Zap, Activity,
  Globe, Sparkles, Flame, Timer, Edit, Trash2, Image as ImageIcon, ThumbsUp,
  Clock, Eye, Radio
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { UniversityCategory, NewsItem } from '../types';
import { fetchLiveNews, smartSearchAndVerifyNews } from '../services/geminiService';
import { 
  getCloudNews, getLastCloudNewsError, getNewsPoolHasMore, archiveNewsItems, getGlobalSyncMetadata, 
  updateGlobalSyncMetadata, updateNewsItem, deleteNewsUpdate,
  logUserActivity, getStableNewsKey, normalizeCategory,
  getCloudNewsCount, getUserActivities, getSyncTime,
  getEffectiveDateMs, sortNewsBySyncAndDate, getNewsSortTimestamp,
  readBookmarkIds, toggleBookmarkArticle, readLikedArticleIds,
  getArticleLikesCount, toggleArticleLike, toggleNewsTickerStatus,
  getEffectiveArticleViews, incrementAndGetArticleViews
} from '../services/dbService';
import { getLocalProfile } from '../services/userService';
import { formatNewsPostTime } from '../utils/dateUtils';
import {
  NEWS_CATEGORIES,
  getNewsCategorySlug,
  isNewsArticlePubliclyVisible,
  matchesNewsCategory,
  normalizeNewsRecord,
} from '../utils/newsNormalization';
import AdUnit from './AdUnit';
import QuotaModal from './QuotaModal';
import NewsEditModal from './NewsEditModal';
import { useAdminRole } from '../contexts/AdminContext';

// ─── Constants ────────────────────────────────────────────────────────────────

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
const SIX_HOURS_MS    =  6 * 60 * 60 * 1000;
const INITIAL_VISIBLE_COUNT = 12;
const REVEAL_STEP           = 12;

// ─── Nigerian date helper (WAT = UTC+1) ───────────────────────────────────────

const getNigerianDateDisplay = () =>
  new Date().toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
    timeZone: 'Africa/Lagos',
  }).toUpperCase();

// ─── Sort / Score helpers ─────────────────────────────────────────────────────

const formatFallbackDate = (item: NewsItem): string => {
  if (!item) return "RECENT UPDATE";
  return formatNewsPostTime(item).combinedCard;
};

const getHotIndexScore = (item: NewsItem): number => {
  let score = 0;

  const highPriority = ['JAMB', 'National', 'Federal', 'Admission', 'WAEC / NECO', 'NYSC', 'Scholarships'];
  if (highPriority.includes(item.category)) score += 40;

  const hotKeywords = [
    { kw: 'cutoff',    weight: 45 }, { kw: 'cut-off',   weight: 45 },
    { kw: 'admission', weight: 35 }, { kw: 'screening',  weight: 30 },
    { kw: 'jamb',      weight: 50 }, { kw: 'asuu',       weight: 40 },
    { kw: 'strike',    weight: 35 }, { kw: 'post-utme',  weight: 45 },
    { kw: 'caps',      weight: 40 }, { kw: 'portal',     weight: 20 },
    { kw: 'release',   weight: 25 }, { kw: 'result',     weight: 35 },
    { kw: 'list',      weight: 30 }, { kw: 'urgent',     weight: 25 },
    { kw: 'breaking',  weight: 30 }, { kw: 'futa',       weight: 25 },
    { kw: 'unilag',    weight: 25 }, { kw: 'ui',         weight: 20 },
    { kw: 'abu',       weight: 20 },
  ];

  const titleLower   = item.title?.toLowerCase();
  const excerptLower = (item.excerpt || '').toLowerCase();
  hotKeywords.forEach(({ kw, weight }) => {
    if (titleLower.includes(kw))   score += weight;
    if (excerptLower.includes(kw)) score += Math.floor(weight / 2);
  });

  const diffHours = Math.max(0, (Date.now() - getSyncTime(item)) / 3_600_000);
  const recency   = Math.max(0.1, 1 / (1 + diffHours / 48));
  return score * recency;
};

// ─── Sub-components ───────────────────────────────────────────────────────────

export const UniversityAvatar: React.FC<{
  category: string;
  title?: string;
  variant?: 'full' | 'background' | 'compact';
}> = ({ category, title, variant = 'full' }) => {
  const gradient: Record<string, string> = {
    Federal:             'from-blue-900 via-indigo-950 to-slate-950 text-blue-200 border-blue-500/30',
    State:               'from-emerald-900 via-teal-950 to-slate-950 text-emerald-200 border-emerald-500/30',
    Private:             'from-purple-900 via-fuchsia-950 to-slate-950 text-purple-200 border-purple-500/30',
    JAMB:                'from-rose-900 via-red-950 to-slate-950 text-rose-200 border-rose-500/30',
    Polytechnic:         'from-amber-900 via-orange-950 to-slate-950 text-amber-200 border-amber-500/30',
    COE:                 'from-cyan-900 via-blue-950 to-slate-950 text-cyan-200 border-cyan-500/30',
    Admission:           'from-sky-900 via-blue-950 to-slate-950 text-sky-200 border-sky-500/30',
    'University Update': 'from-indigo-900 via-slate-900 to-slate-950 text-indigo-200 border-indigo-500/30',
    'WAEC / NECO':       'from-teal-900 via-cyan-950 to-slate-950 text-teal-200 border-teal-500/30',
    National:            'from-slate-900 via-gray-900 to-black text-gray-200 border-gray-700/30',
    Jobs:                'from-emerald-900 via-green-950 to-slate-950 text-emerald-200 border-emerald-500/30',
    Scholarships:        'from-amber-900 via-yellow-950 to-slate-950 text-yellow-200 border-yellow-500/30',
    NYSC:                'from-green-900 via-emerald-950 to-slate-950 text-emerald-200 border-emerald-500/30',
    Update:              'from-blue-900 via-indigo-950 to-slate-950 text-blue-200 border-blue-500/30',
  };

  const bgStyle = gradient[category || 'Update'] || gradient['Update'];

  // Background-only cover (used behind hero cards that render their own badge, headline & metadata)
  if (variant === 'background') {
    return (
      <div
        aria-hidden="true"
        className={`relative w-full h-full bg-gradient-to-br ${bgStyle} overflow-hidden select-none`}
      >
        <div className="absolute -right-8 -top-8 w-56 h-56 rounded-full bg-white/5 blur-3xl pointer-events-none" />
        <div className="absolute -right-6 -bottom-6 opacity-10 pointer-events-none transform -rotate-12">
          <Newspaper size={220} />
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-white/5 pointer-events-none" />
      </div>
    );
  }

  // Compact icon cover (used for small thumbnails and section leads beside their own headline)
  if (variant === 'compact') {
    return (
      <div
        aria-hidden="true"
        className={`relative w-full h-full bg-gradient-to-br ${bgStyle} flex flex-col items-center justify-center p-3 overflow-hidden select-none`}
      >
        <div className="absolute -right-4 -bottom-4 opacity-15 pointer-events-none transform -rotate-12">
          <Newspaper size={88} />
        </div>
        <div className="absolute inset-0 bg-gradient-to-t from-black/40 via-transparent to-white/5 pointer-events-none" />
        <div className="relative z-10 flex flex-col items-center gap-1.5 text-center">
          <Newspaper size={22} className="text-white/80 drop-shadow" />
          <span className="px-2 py-0.5 rounded-full bg-black/40 border border-white/15 text-[7px] font-black uppercase tracking-widest text-white/90 max-w-full truncate">
            {category || 'UPDATE'}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={`relative w-full h-full bg-gradient-to-br ${bgStyle} flex flex-col justify-between p-5 overflow-hidden select-none border-b border-white/10`}>
      {/* Background pattern elements */}
      <div className="absolute -right-6 -bottom-6 opacity-15 pointer-events-none transform -rotate-12">
        <Newspaper size={140} />
      </div>
      <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-white/5 pointer-events-none" />

      {/* Header icon / badge */}
      <div className="relative z-10 flex items-center justify-between">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-black/50 backdrop-blur-md border border-white/15 text-[8px] font-black uppercase tracking-widest text-white shadow-md">
          <Globe size={10} className="text-cyan-400" /> {category || 'CAMPUSAI UPDATE'}
        </div>
        <Sparkles size={14} className="text-white/40" />
      </div>

      {/* Title preview or graphic text in readable high contrast */}
      {title ? (
        <div className="relative z-10 my-auto py-1">
          <p className="text-xs md:text-sm font-black text-white leading-snug line-clamp-3 drop-shadow-md">
            {title}
          </p>
        </div>
      ) : (
        <div className="relative z-10 my-auto flex items-center justify-center">
          <Newspaper size={36} className="text-white/50" />
        </div>
      )}

      <div className="relative z-10 flex items-center gap-1 text-[7.5px] font-bold text-white/70 uppercase tracking-wider">
        <ShieldCheck size={10} className="text-emerald-400 shrink-0" /> Verified Report
      </div>
    </div>
  );
};

export const NewsCard: React.FC<{
  news: NewsItem;
  onRead: () => void;
  onDiscuss?: () => void;
  isBookmarked: boolean;
  onToggleBookmark: (id: string) => void;
  isRelevant?: boolean;
  onTagClick?: (tag: string) => void;
  isAdmin?: boolean;
  onEdit?: () => void;
  onDelete?: () => void;
}> = ({ news, onRead, onDiscuss, isBookmarked, onToggleBookmark, isRelevant, onTagClick, isAdmin, onEdit, onDelete }) => {
  const [imgError, setImgError] = useState(false);
  const [likesCount, setLikesCount] = useState<number>(() => getArticleLikesCount(news));
  const [isLiked, setIsLiked] = useState<boolean>(() => readLikedArticleIds().includes(news.id));
  const [viewsCount, setViewsCount] = useState<number>(() => getEffectiveArticleViews(news));
  const [isTicker, setIsTicker] = useState<boolean>(() => Boolean(news.isTicker));
  const [isTickerLoading, setIsTickerLoading] = useState(false);

  useEffect(() => {
    const updateLikesState = () => {
      setLikesCount(getArticleLikesCount(news));
      setIsLiked(readLikedArticleIds().includes(news.id));
    };
    const updateViewsState = () => {
      setViewsCount(getEffectiveArticleViews(news));
    };
    const updateTickerState = () => {
      setIsTicker(Boolean(news.isTicker));
    };

    updateLikesState();
    updateViewsState();
    updateTickerState();

    window.addEventListener('campusai_likes_updated', updateLikesState);
    window.addEventListener('campusai_views_updated', updateViewsState);
    window.addEventListener('campusai_news_updated', updateTickerState);
    return () => {
      window.removeEventListener('campusai_likes_updated', updateLikesState);
      window.removeEventListener('campusai_views_updated', updateViewsState);
      window.removeEventListener('campusai_news_updated', updateTickerState);
    };
  }, [news]);

  const displayImage = React.useMemo(() => {
    if (imgError) return null;
    if (news.image && typeof news.image === 'string' && news.image.trim()) return news.image.trim();
    if (news.images && Array.isArray(news.images)) {
      const valid = news.images.find(i => i && typeof i === 'string' && i.trim());
      if (valid) return valid.trim();
    }
    return null;
  }, [imgError, news.image, news.images]);

  return (
    <article className="w-full">
      <motion.div
        layout initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
        whileHover={{ backgroundColor: "rgba(15, 23, 42, 0.7)" }}
        className="flex gap-4 p-3 border-b border-gray-100 dark:border-gray-800 transition-all group"
      >
        {/* Thumbnail */}
        <div className="w-24 h-24 shrink-0 overflow-hidden rounded-lg bg-gray-100 dark:bg-gray-900 cursor-pointer" onClick={onRead}>
          {displayImage ? (
            <img 
              src={displayImage} 
              alt={news.title}
              referrerPolicy="no-referrer"
              loading="lazy"
              decoding="async"
              width={96}
              height={96}
              onError={() => setImgError(true)}
              className="w-full h-full object-cover" 
            />
          ) : (
            <UniversityAvatar category={news.category} variant="compact" />
          )}
        </div>

        {/* Content */}
        <div className="flex flex-col gap-1.5 flex-1 min-w-0 justify-between">
          <h3 className="text-sm md:text-base font-bold text-gray-900 dark:text-white leading-tight line-clamp-2 hover:text-blue-600 transition-colors">
            <a 
              href={`/news/${news.slug || slugify(news.title)}`} 
              onClick={e => { e.preventDefault(); onRead(); }}
            >
              {news.title}
            </a>
          </h3>

          {/* View Count right after the title in the space before buttons */}
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-500 dark:text-slate-400">
            <Eye size={12} className="text-cyan-500 dark:text-cyan-400 shrink-0" />
            <span>{viewsCount.toLocaleString()} {viewsCount === 1 ? 'view' : 'views'}</span>
          </div>

          <div className="flex items-center justify-between text-[10px] text-gray-500 font-bold uppercase tracking-widest gap-2 mt-auto">
            <div className="flex items-center gap-1.5 truncate" title={formatNewsPostTime(news).dateTimeStr}>
              <Clock size={10} className="shrink-0 text-blue-500/90" />
              <span className="text-gray-700 dark:text-slate-300 font-extrabold normal-case tracking-tight">{formatFallbackDate(news)}</span>
              {news.category && <span className="text-blue-600 font-black shrink-0">• {news.category}</span>}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {/* Like Button with Count */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const res = toggleArticleLike(news);
                  setIsLiked(res.isLiked);
                  setLikesCount(res.newCount);
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black tracking-tight transition-all active:scale-90 cursor-pointer ${
                  isLiked
                    ? 'bg-blue-500/15 text-blue-600 dark:text-cyan-400 border border-blue-500/30'
                    : 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-slate-300 hover:text-blue-600 hover:bg-gray-200'
                }`}
                title={isLiked ? "Unlike article" : "Like article"}
              >
                <ThumbsUp size={11} fill={isLiked ? "currentColor" : "none"} />
                <span>{likesCount}</span>
              </button>

              {/* Bookmark Button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleBookmark(news.id);
                }}
                className={`p-1 rounded-full transition-all active:scale-90 cursor-pointer ${
                  isBookmarked
                    ? 'text-amber-500 bg-amber-500/10 border border-amber-500/20'
                    : 'text-gray-400 hover:text-amber-500 hover:bg-gray-100 dark:hover:bg-gray-800'
                }`}
                title={isBookmarked ? "Remove Bookmark" : "Bookmark Article"}
              >
                {isBookmarked ? <BookmarkCheck size={13} className="text-amber-500" /> : <Bookmark size={13} />}
              </button>

              {isAdmin && (
                <div className="flex items-center gap-1 ml-1">
                  {/* Pin to Top Banner */}
                  <button 
                    onClick={async (e) => { 
                      e.stopPropagation(); 
                      const { setImportantBannerArticle } = await import('../services/dbService');
                      await setImportantBannerArticle(news.id);
                    }} 
                    className={`p-1 rounded transition-colors cursor-pointer ${
                      news.isImportant 
                        ? 'text-amber-500 bg-amber-500/20 font-bold' 
                        : 'text-gray-400 hover:text-amber-500 hover:bg-amber-50 dark:hover:bg-amber-950/20'
                    }`} 
                    title={news.isImportant ? "Featured on Top Banner (Click to unpin)" : "Pin to Top Banner"}
                  >
                    <Flame size={12} className={news.isImportant ? "fill-amber-500 text-amber-500" : ""} />
                  </button>

                  {/* Edit Article */}
                  <button 
                    onClick={(e) => { e.stopPropagation(); onEdit?.(); }} 
                    className="p-1 text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950/30 rounded transition-colors cursor-pointer" 
                    title="Edit Article"
                  >
                    <Edit size={12} />
                  </button>

                  {/* News Scrolling Ticker Button (replaces Delete Button) */}
                  <button 
                    onClick={async (e) => { 
                      e.stopPropagation(); 
                      if (isTickerLoading) return;
                      setIsTickerLoading(true);
                      const next = !isTicker;
                      setIsTicker(next);
                      news.isTicker = next;
                      try {
                        await toggleNewsTickerStatus(news.id, isTicker);
                      } finally {
                        setIsTickerLoading(false);
                      }
                    }} 
                    className={`p-1 rounded transition-all cursor-pointer ${
                      isTicker 
                        ? 'text-cyan-400 bg-cyan-500/20 font-bold ring-1 ring-cyan-500/40 shadow-sm' 
                        : 'text-gray-400 hover:text-cyan-400 hover:bg-cyan-50 dark:hover:bg-cyan-950/30'
                    }`} 
                    title={isTicker ? "Scrolling on Homepage Ticker (Click to remove)" : "Add to Homepage News Scrolling Ticker"}
                  >
                    <Radio size={12} className={isTicker ? "animate-pulse text-cyan-400" : ""} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </motion.div>
    </article>
  );
};

// ─── Bookmark helpers ─────────────────────────────────────────────────────────
// NOTE: readBookmarks is an alias for the imported readBookmarkIds so that
// the same localStorage key and format is used everywhere — no desync risk.
const readBookmarks = readBookmarkIds;

// ─── Relevant categories per role ────────────────────────────────────────────

const getRelevantCategories = (role?: string): UniversityCategory[] => {
  if (role === 'Pre-Admission')      return ['JAMB', 'Admission', 'WAEC / NECO', 'Federal', 'State', 'National', 'Scholarships'];
  if (role === 'In-Campus')          return ['Federal', 'State', 'Private', 'Polytechnic', 'COE', 'University Update', 'Scholarships', 'Jobs'];
  if (role === 'Graduate/Alumni')    return ['National', 'Private', 'Jobs', 'NYSC'];
  if (role === 'School/Institution') return ['National', 'Federal', 'State', 'University Update', 'Jobs'];
  return [];
};

// ─── Editorial Sub-components (Vanguard-style Newspaper Layout) ──────────────

const EditorialThumb: React.FC<{ news: NewsItem; className?: string; rounded?: string }> = ({
  news,
  className = 'w-24 h-20',
  rounded = 'rounded-lg',
}) => {
  const [imgErr, setImgErr] = useState(false);
  const src = useMemo(() => {
    if (imgErr) return null;
    if (news.image && typeof news.image === 'string' && news.image.trim()) return news.image.trim();
    if (Array.isArray(news.images)) {
      const valid = news.images.find(i => i && typeof i === 'string' && i.trim());
      if (valid) return valid.trim();
    }
    return null;
  }, [imgErr, news.image, news.images]);

  return (
    <div className={`${className} ${rounded} shrink-0 overflow-hidden bg-slate-900`}>
      {src ? (
        <img
          src={src}
          alt={news.title}
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={() => setImgErr(true)}
          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
        />
      ) : (
        <UniversityAvatar category={news.category} variant="compact" />
      )}
    </div>
  );
};

const EditorialLeadHeroCard: React.FC<{
  news: NewsItem;
  onRead: () => void;
  isBookmarked: boolean;
  onToggleBookmark: (id: string) => void;
  isAdmin?: boolean;
  onEdit?: () => void;
  onToggleFlag?: (news: NewsItem, flag: 'isPinned' | 'isBreaking' | 'isImportant' | 'isTicker') => void;
}> = ({ news, onRead, isBookmarked, onToggleBookmark, isAdmin, onEdit, onToggleFlag }) => {
  const [imgErr, setImgErr] = useState(false);
  const viewsCount = getEffectiveArticleViews(news);
  const src = useMemo(() => {
    if (imgErr) return null;
    if (news.image && typeof news.image === 'string' && news.image.trim()) return news.image.trim();
    if (Array.isArray(news.images)) {
      const valid = news.images.find(i => i && typeof i === 'string' && i.trim());
      if (valid) return valid.trim();
    }
    return null;
  }, [imgErr, news.image, news.images]);

  return (
    <article
      onClick={onRead}
      className="group relative w-full min-w-0 h-full min-h-[280px] sm:min-h-[340px] md:min-h-[420px] rounded-2xl overflow-hidden bg-slate-950 border border-gray-200 dark:border-slate-800 cursor-pointer flex flex-col justify-end shadow-lg"
    >
      <div className="absolute inset-0 pointer-events-none">
        {src ? (
          <img
            src={src}
            alt={news.title}
            referrerPolicy="no-referrer"
            loading="eager"
            onError={() => setImgErr(true)}
            className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-500"
          />
        ) : (
          <UniversityAvatar category={news.category} variant="background" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/55 to-black/15" />
      </div>

      <div className="relative z-10 w-full min-w-0 p-4 sm:p-5 md:p-7 space-y-2.5 sm:space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="inline-block px-2.5 py-1 bg-red-600 text-white text-[10px] font-black uppercase tracking-widest rounded">
              {news.category || 'TOP STORY'}
            </span>
            {news.isPinned && (
              <span className="inline-block px-2 py-1 bg-amber-500 text-black text-[9px] font-black uppercase tracking-wider rounded">
                Pinned Lead
              </span>
            )}
            {news.isBreaking && (
              <span className="inline-block px-2 py-1 bg-white text-red-700 text-[9px] font-black uppercase tracking-wider rounded">
                Breaking
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onToggleFlag?.(news, 'isPinned'); }}
                  className={`px-2 py-1 rounded-lg backdrop-blur-md border text-[9px] font-black uppercase cursor-pointer ${news.isPinned ? 'bg-amber-500 text-black border-amber-400' : 'bg-black/50 text-white border-white/25 hover:bg-black/80'}`}
                  title={news.isPinned ? 'Unpin Lead Story' : 'Pin as Lead Story'}
                >
                  {news.isPinned ? 'Unpin' : 'Pin Lead'}
                </button>
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onToggleFlag?.(news, 'isBreaking'); }}
                  className={`px-2 py-1 rounded-lg backdrop-blur-md border text-[9px] font-black uppercase cursor-pointer ${news.isBreaking ? 'bg-red-600 text-white border-red-400' : 'bg-black/50 text-white border-white/25 hover:bg-black/80'}`}
                  title={news.isBreaking ? 'Remove from Breaking Strip' : 'Add to Breaking Strip'}
                >
                  {news.isBreaking ? 'Breaking ✓' : '+ Breaking'}
                </button>
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); onEdit?.(); }}
                  className="p-2 rounded-lg backdrop-blur-md bg-blue-600/90 hover:bg-blue-500 text-white border border-blue-400/50 cursor-pointer"
                  title="Edit Lead Story"
                  aria-label="Edit Lead Story"
                >
                  <Edit size={13} />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={e => { e.stopPropagation(); onToggleBookmark(news.id); }}
              className={`p-2 rounded-lg backdrop-blur-md border transition-colors cursor-pointer ${isBookmarked ? 'bg-amber-500 text-white border-amber-400' : 'bg-black/40 text-white border-white/20 hover:bg-black/70'}`}
              aria-label="Bookmark article"
            >
              {isBookmarked ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}
            </button>
          </div>
        </div>

        <h3 className="text-xl sm:text-2xl md:text-3xl font-black text-white leading-tight tracking-tight group-hover:text-cyan-300 transition-colors line-clamp-3 break-words">
          {news.title}
        </h3>

        {news.excerpt && (
          <p className="text-xs md:text-sm text-slate-200 line-clamp-2 max-w-2xl leading-relaxed break-words">
            {news.excerpt}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-bold text-slate-300 pt-1">
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <Clock size={12} className="text-red-400 shrink-0" /> {formatFallbackDate(news)}
          </span>
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <Eye size={12} className="text-cyan-400 shrink-0" /> {viewsCount.toLocaleString()} views
          </span>
        </div>
      </div>
    </article>
  );
};

const EditorialCompactRow: React.FC<{
  news: NewsItem;
  onRead: () => void;
  showCategory?: boolean;
  isAdmin?: boolean;
  onEdit?: () => void;
  onToggleFlag?: (news: NewsItem, flag: 'isPinned' | 'isBreaking' | 'isImportant' | 'isTicker') => void;
}> = ({ news, onRead, showCategory = true, isAdmin, onEdit, onToggleFlag }) => (
  <article
    onClick={onRead}
    className="group flex gap-3 py-3 border-b border-gray-200/80 dark:border-slate-800/80 last:border-b-0 cursor-pointer items-start"
  >
    <EditorialThumb news={news} className="w-24 h-[72px]" rounded="rounded-md" />
    <div className="flex-1 min-w-0 space-y-1">
      {showCategory && news.category && (
        <span className="text-[9px] font-black uppercase tracking-widest text-red-600 dark:text-red-400 block">
          {news.category}
        </span>
      )}
      <h4 className="text-sm font-extrabold text-gray-900 dark:text-white leading-snug line-clamp-2 group-hover:text-red-600 dark:group-hover:text-cyan-400 transition-colors">
        {news.title}
      </h4>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-[10px] font-semibold text-gray-500 dark:text-slate-400">
          <span>{formatFallbackDate(news)}</span>
          <span>•</span>
          <span>{getEffectiveArticleViews(news).toLocaleString()} views</span>
        </div>
        {isAdmin && (
          <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => onToggleFlag?.(news, 'isPinned')}
              className={`px-1.5 py-0.5 rounded text-[8px] font-black uppercase cursor-pointer ${news.isPinned ? 'bg-amber-500 text-black' : 'bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-slate-300 hover:text-amber-500'}`}
              title={news.isPinned ? 'Unpin Lead Story' : 'Set as Lead Story'}
            >
              Lead
            </button>
            <button
              type="button"
              onClick={() => onToggleFlag?.(news, 'isBreaking')}
              className={`px-1.5 py-0.5 rounded text-[8px] font-black uppercase cursor-pointer ${news.isBreaking ? 'bg-red-600 text-white' : 'bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-slate-300 hover:text-red-500'}`}
              title={news.isBreaking ? 'Remove from Breaking' : 'Set as Breaking'}
            >
              Brk
            </button>
            <button
              type="button"
              onClick={() => onEdit?.()}
              className="p-1 text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-950/30 rounded cursor-pointer"
              title="Edit Article"
              aria-label="Edit Article"
            >
              <Edit size={11} />
            </button>
          </div>
        )}
      </div>
    </div>
  </article>
);

const EditorialSectionHeader: React.FC<{
  title: string;
  accentClass?: string;
  onViewAll?: () => void;
}> = ({ title, accentClass = 'border-red-600', onViewAll }) => (
  <div className={`flex items-center justify-between border-b-2 ${accentClass} pb-2 mb-4`}>
    <h3 className="text-sm md:text-base font-black uppercase tracking-wider text-gray-900 dark:text-white flex items-center gap-2">
      <span className="inline-block w-2 h-4 bg-red-600 rounded-[2px]" />
      {title}
    </h3>
    {onViewAll && (
      <button
        type="button"
        onClick={onViewAll}
        className="text-[10px] font-black uppercase tracking-widest text-red-600 dark:text-cyan-400 hover:underline flex items-center gap-1 cursor-pointer"
      >
        More <ArrowRight size={11} />
      </button>
    )}
  </div>
);

const VANGUARD_PRIORITY_SECTIONS: string[] = [
  'JAMB',
  'Admission',
  'Federal',
  'State',
  'WAEC / NECO',
  'Scholarships',
  'University Update',
  'Polytechnic',
  'NYSC',
  'Jobs',
  'National',
];

// ─── Main Component ───────────────────────────────────────────────────────────

interface NewsGridProps {
  user: any;
  onDiscussAi?: (news: NewsItem) => void;
  onReadArticle: (news: NewsItem) => void;
  onLoginRequest: () => void;
  initialFilter?: UniversityCategory | 'Bookmarks';
  isMiniPreview?: boolean;
}

const NewsGrid: React.FC<NewsGridProps> = ({
  user, onDiscussAi, onReadArticle, onLoginRequest,
  initialFilter = 'All', isMiniPreview = false,
}) => {
  const navigate = useNavigate();

  const [filter, setFilter] = useState<UniversityCategory | 'Bookmarks' | 'Latest' | 'Hot'>(
    isMiniPreview ? 'Latest' : initialFilter
  );
  const initialCachedNews = useMemo(() => {
    try {
      const stored = localStorage.getItem('campusai_cached_news');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed
            .map(item => normalizeNewsRecord(item))
            .filter(item => isNewsArticlePubliclyVisible(item));
        }
      }
    } catch {}
    return [] as NewsItem[];
  }, []);

  const [newsList, setNewsList]             = useState<NewsItem[]>(initialCachedNews);
  const [isLoading, setIsLoading]           = useState(false);
  const [isLocalLoading, setIsLocalLoading] = useState<boolean>(() => initialCachedNews.length === 0);
  const [archiveError, setArchiveError]     = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [isFetchingMore, setIsFetchingMore] = useState(false);
  const [bookmarks, setBookmarks]           = useState<string[]>(readBookmarks);
  const [visibleCount, setVisibleCount]     = useState(INITIAL_VISIBLE_COUNT);
  const [readCount, setReadCount] = useState(0);
  const [hasFetchedAllForSearch, setHasFetchedAllForSearch] = useState(false);

  useEffect(() => {
    if (!user?.uid) return;
    getUserActivities(user.uid, 500).then(activities => {
        setReadCount(activities.filter(a => a.type === 'news_read').length);
    });
  }, [user?.uid]);

  const { isAdmin: isUserAdmin } = useAdminRole();

  const handleReadArticle = (news: NewsItem) => {
    incrementAndGetArticleViews(news.id, news.views);
    if (user?.uid) {
        logUserActivity({
            userId: user.uid,
            type: 'news_read',
            title: news.title,
            description: `Read: ${news.title}`,
            metadata: { newsId: news.id }
        });
        setReadCount(prev => prev + 1);
    }
    onReadArticle(news);
  };

  const handleDiscussAi = (news: NewsItem) => {
    if (onDiscussAi) {
      onDiscussAi(news);
    } else {
      if (user) {
        window.dispatchEvent(new CustomEvent('campusai_open_ai', { 
          detail: `I want to discuss the news report: "${news?.title}". Let's chat about what this means for my aggregate and cutoff requirements.` 
        }));
      } else {
        onLoginRequest();
      }
    }
  };
  const [searchQuery, setSearchQuery]       = useState('');
  const searchQueryRef = useRef(searchQuery);
  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);
  const [isQuotaModalOpen, setIsQuotaModalOpen] = useState(false);
  const [usagePercent, setUsagePercent]     = useState(0);
  const [syncError, setSyncError]           = useState<string | null>(null);
  const [syncToast, setSyncToast]           = useState<string | null>(null);

  const showSyncToast = useCallback((msg: string) => {
    setSyncToast(msg);
    setTimeout(() => setSyncToast(null), 4500);
  }, []);

  // Admin Edit/Delete states
  const [editingNews, setEditingNews] = useState<NewsItem | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [lastAutoSyncTime, setLastAutoSyncTime] = useState<string>(() => {
    try {
      const lastSync = localStorage.getItem('campusai_last_auto_sync_ts');
      if (lastSync) {
        const mins = Math.round((Date.now() - parseInt(lastSync, 10)) / 60000);
        return mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`;
      }
    } catch {}
    return 'Verified Archive';
  });
  const [totalArchivedCount, setTotalArchivedCount] = useState<number>(initialCachedNews.length);
  const [categoryTotalCount, setCategoryTotalCount] = useState<number>(initialCachedNews.length);
  const [isStale, setIsStale]               = useState(false);
  const [newlySyncedIds, setNewlySyncedIds] = useState<Set<string>>(new Set());

  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default'
  );

  const [isSmartSearching, setIsSmartSearching]   = useState(false);
  const [smartSearchResult, setSmartSearchResult] = useState<{
    searched: boolean; verified: boolean; query: string; reason?: string; article?: NewsItem;
  } | null>(null);

  const newsListRef = useRef<NewsItem[]>(newsList);
  useEffect(() => { newsListRef.current = newsList; }, [newsList]);

  const autoOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (autoOpenTimerRef.current) clearTimeout(autoOpenTimerRef.current); }, []);

  // ── Load from cloud DB ──────────────────────────────────────────────────────

  const loadLocalNews = useCallback(async (categoryFilter?: string, limitOverride?: number) => {
    setArchiveError(null);
    if (newsListRef.current.length === 0) {
      setIsLocalLoading(true);
    }
    try {
      const category = categoryFilter && ['Latest', 'Hot', 'All', 'Bookmarks'].includes(categoryFilter) ? undefined : categoryFilter;
      const pageSize = limitOverride ?? (searchQueryRef.current.trim().length > 0 ? 200 : 100);
      const cloudNews = await getCloudNews(false, false, category, undefined, pageSize);
      const fetchErr = typeof getLastCloudNewsError === 'function' ? getLastCloudNewsError() : null;
      const sorted = [...(Array.isArray(cloudNews) ? cloudNews : [])].sort(sortNewsBySyncAndDate);

      setNewsList(sorted);
      setVisibleCount(INITIAL_VISIBLE_COUNT);

      if (fetchErr) {
        setArchiveError(fetchErr);
      }

      if (fetchErr && sorted.length === 0) {
        setHasMore(false);
        setCategoryTotalCount(0);
      } else {
        let overallCount = sorted.length;
        let catCount = sorted.length;
        try {
          const [allEligibleCount, activeCatCount] = await Promise.all([
            getCloudNewsCount(),
            category ? getCloudNewsCount(category) : Promise.resolve(-1),
          ]);
          if (typeof allEligibleCount === 'number' && allEligibleCount >= 0) {
            overallCount = category ? allEligibleCount : Math.max(allEligibleCount, sorted.length);
            if (category && typeof activeCatCount === 'number' && activeCatCount >= 0) {
              catCount = activeCatCount;
            } else if (!category) {
              catCount = overallCount;
            }
          }
        } catch {}

        const rawHasMore = typeof getNewsPoolHasMore === 'function' ? getNewsPoolHasMore() : false;
        const moreAvailable = rawHasMore || (sorted.length >= pageSize && catCount > sorted.length);
        setHasMore(moreAvailable);
        setTotalArchivedCount(prev => (overallCount > 0 ? overallCount : (sorted.length > 0 ? Math.max(prev, sorted.length) : 0)));
        setCategoryTotalCount(moreAvailable ? Math.max(catCount, sorted.length) : sorted.length);
      }

      setBookmarks(readBookmarks());

      const lastSync = localStorage.getItem('campusai_last_auto_sync_ts');
      if (lastSync) {
        const diff = Date.now() - parseInt(lastSync, 10);
        setIsStale(diff > TWELVE_HOURS_MS);
        const mins = Math.round(diff / 60_000);
        setLastAutoSyncTime(mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`);
      } else {
        setLastAutoSyncTime('Verified Archive');
      }

      const profile = getLocalProfile();
      if (!profile.is_premium) {
        setUsagePercent(Math.min(100, ((profile.daily_requests || 0) / 10) * 100));
      }
    } catch (e: any) {
      console.error("NewsGrid: loadLocalNews error:", e);
      if (newsListRef.current.length === 0) {
        setArchiveError(e?.message || 'Unable to load news archive from cloud.');
      }
      setHasMore(false);
    } finally {
      setIsLocalLoading(false);
    }
  }, []);

  // Trigger full cloud search pool when user enters a query
  useEffect(() => {
    if (searchQuery.trim().length > 0) {
      if (!hasFetchedAllForSearch) {
        setHasFetchedAllForSearch(true);
        loadLocalNews(filter, 200);
      }
    } else {
      if (hasFetchedAllForSearch) {
        setHasFetchedAllForSearch(false);
        loadLocalNews(filter);
      }
    }
  }, [searchQuery, hasFetchedAllForSearch, filter, loadLocalNews]);

  const fetchMoreNews = useCallback(async (categoryFilter?: string) => {
    if (!hasMore || isFetchingMore) return;
    setIsFetchingMore(true);
    try {
      const category = categoryFilter && ['Latest', 'Hot', 'All', 'Bookmarks'].includes(categoryFilter) ? undefined : categoryFilter;
      const pageSize = 100;
      const currentLoaded = newsListRef.current.length;
      const newNews = await getCloudNews(false, false, category, { __offset: currentLoaded, __loadNextBatch: true }, pageSize);
      const rawHasMore = typeof getNewsPoolHasMore === 'function' ? getNewsPoolHasMore() : false;
      const fetchErr = typeof getLastCloudNewsError === 'function' ? getLastCloudNewsError() : null;
      if (fetchErr) setArchiveError(fetchErr);

      if (!newNews || newNews.length === 0) {
        setHasMore(rawHasMore);
      } else {
        let addedCount = 0;
        setNewsList(prev => {
          const existingKeys = new Set(prev.map(n => n.id || n.slug));
          const uniqueNew = newNews.filter(n => !existingKeys.has(n.id || n.slug));
          addedCount = uniqueNew.length;
          if (uniqueNew.length === 0) {
            return prev;
          }
          return [...prev, ...uniqueNew];
        });
        const newTotalLoaded = currentLoaded + addedCount;
        setHasMore(rawHasMore || (addedCount > 0 && newNews.length >= pageSize && (categoryTotalCount === 0 || newTotalLoaded < categoryTotalCount)));
      }
    } catch (e) {
      console.error("NewsGrid: fetchMoreNews error:", e);
    } finally {
      setIsFetchingMore(false);
    }
  }, [hasMore, isFetchingMore, categoryTotalCount]);

  // ── Sync live news from AI ──────────────────────────────────────────────────
  // FIX: Replaced permanent sessionStorage lock with a concurrent-only guard
  // that is always cleared in `finally`, so subsequent syncs are never blocked.

  const handleSyncLiveNews = useCallback(async (isAuto = false) => {
    if (!user) { if (!isAuto) onLoginRequest(); return; }
    if (isLoading) return;

    // Guard against *concurrent* syncs only — cleared in finally
    if (isAuto && sessionStorage.getItem('campusai_sync_in_progress')) return;

    setIsLoading(true);
    setSyncError(null);
    sessionStorage.setItem('campusai_sync_in_progress', '1');

    try {
      const { lastSync } = await getGlobalSyncMetadata();
      // For auto syncs, skip if a global sync already happened within the last 6 hours
      if (isAuto && (Date.now() - lastSync) < SIX_HOURS_MS) {
        return;
      }

      if (isAuto) await updateGlobalSyncMetadata(Date.now());

      const timeoutMs = isAuto ? 35000 : 45000;
      const liveData = await Promise.race([
        fetchLiveNews(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Live synchronization timed out.")), timeoutMs))
      ]) as any;

      if (liveData && liveData.length > 0) {
        // Map liveData IDs to the exact docId/stableKey format used in archiveNewsItems
        const mappedLiveData = (liveData as any[]).map((item: any) => {
          const finalCategory = normalizeCategory(item.category, item.title);
          const stableKey = getStableNewsKey(item.title, finalCategory);
          const docId = stableKey.startsWith("news-") ? stableKey : `news-${stableKey}`;
          return { ...item, id: docId, category: finalCategory };
        });

        // Treat all synced articles from the active curation cycle as newly added/synced in the UI session,
        // ensuring they are prioritized and highlighted at the very top of the feed.
        const newlyAdded = mappedLiveData;

        await archiveNewsItems(liveData);
        const now = Date.now();
        localStorage.setItem('campusai_last_auto_sync_ts', now.toString());
        if (!isAuto) await updateGlobalSyncMetadata(now);

        if (newlyAdded.length > 0) {
          setNewlySyncedIds(prev => {
            const next = new Set(prev);
            newlyAdded.forEach((item: any) => next.add(item.id));
            return next;
          });
        }

        await loadLocalNews();

        if (newlyAdded.length > 0) {
          newlyAdded.slice(0, 3).forEach((article: any) => {
            triggerBrowserNotification(
              `🔔 ${article.category || 'Admissions'} Update: ${article.title}`,
              article.excerpt,
              article.slug || slugify(article.title)
            );
          });
          if (!isAuto) showSyncToast(`Intelligence Sync Complete: ${newlyAdded.length} new updates arrived and active!`);
        } else {
          if (!isAuto) showSyncToast("Intelligence Cycle Complete: Stale records refreshed. No new updates needed.");
        }
      } else {
        if (!isAuto) showSyncToast("No new intelligence found in the current cycle. Please try again later.");
        console.log("DEBUG: fetchLiveNews returned empty or null. liveData =", liveData);
      }
    } catch (e: any) {
      if (isAuto) {
        console.warn("NewsGrid: background auto-sync deferred, serving cached news archive:", e?.message || e);
      } else {
        console.warn("NewsGrid: sync warning:", e?.message || e);
        const isQuota = e?.message?.toLowerCase().match(/quota|429|limit|exhausted/) || e?.status === 'RESOURCE_EXHAUSTED';
        setSyncError(isQuota
          ? "Our AI News Sync engine is currently at maximum capacity (Google Gemini rate limit)."
          : "News synchronization took longer than expected. Displaying fully detailed offline news archives."
        );
      }
    } finally {
      setIsLoading(false);
      sessionStorage.removeItem('campusai_sync_in_progress'); // ← Always release so next sync can run
    }
  }, [user, isLoading, loadLocalNews, onLoginRequest, showSyncToast]);

  // ── Smart online fact-check search ─────────────────────────────────────────
  // FIX: Optimistic update so the article appears immediately. Then we wait
  // 1.2 s for Firestore to commit before reloading from the server, avoiding
  // the race condition where loadLocalNews ran before the write completed.

  const handleSmartSearchOnline = useCallback(async () => {
    if (!searchQuery.trim()) return;
    setIsSmartSearching(true);
    setSmartSearchResult(null);
    try {
      const result = await smartSearchAndVerifyNews(searchQuery);
      if (result.verified && result.article) {
        // Ensure isLive is set before archiving
        const article: NewsItem = { ...result.article, isLive: true };

        setNewlySyncedIds(prev => {
          const next = new Set(prev);
          next.add(article.id);
          return next;
        });

        // Optimistic update — user sees the article immediately
        setNewsList(prev => {
          const alreadyExists = prev.some(n => n.id === article.id);
          if (alreadyExists) return prev;
          return [article, ...prev];
        });
        setTotalArchivedCount(prev => prev + 1);

        // Persist to Firestore
        await archiveNewsItems([article]);

        // Brief wait for Firestore write to propagate before re-fetching
        await new Promise(resolve => setTimeout(resolve, 1200));
        await loadLocalNews();

        setSmartSearchResult({ searched: true, verified: true, query: searchQuery, article });

        triggerBrowserNotification(
          `✅ Verified Intelligence: ${article.title}`,
          article.excerpt,
          article.slug || slugify(article.title)
        );

        autoOpenTimerRef.current = setTimeout(() => onReadArticle(article), 1000);
      } else {
        setSmartSearchResult({
          searched: true, verified: false, query: searchQuery,
          reason: result.reason || "We searched official indexes but found no verified information regarding this update."
        });
      }
    } catch (e: any) {
      console.error("Smart Search error:", e);
      setSmartSearchResult({
        searched: true, verified: false, query: searchQuery,
        reason: "Search rate-limits exceeded or AI API credentials are stale. Please configure active keys in the Admin Panel."
      });
    } finally {
      setIsSmartSearching(false);
    }
  }, [searchQuery, onReadArticle, loadLocalNews]);

  // ── Notification permission ─────────────────────────────────────────────────

  const requestFeedPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      showSyncToast("System notifications are not supported in your browser/device."); 
      return;
    }
    try {
      const resp = await Notification.requestPermission();
      setNotifPermission(resp);
      if (resp === 'granted') {
        triggerBrowserNotification("🔔 Alerts Activated!", "You will now receive verified JAMB, UTME, and strike updates.");
        showSyncToast("Push notifications activated successfully!");
      } else {
        showSyncToast("Notification permission not granted. You can enable it in your browser settings.");
      }
    } catch (e) { console.error("Notification permission error:", e); }
  };

  // ── Bookmark toggle ─────────────────────────────────────────────────────────

  const toggleBookmark = useCallback((id: string) => {
    const item = newsList.find(n => n.id === id);
    if (item) {
      toggleBookmarkArticle(item);
      setBookmarks(readBookmarkIds());
    } else {
      // Fallback if item not in current list
      const current = readBookmarkIds();
      const updated = current.includes(id) ? current.filter(i => i !== id) : [...current, id];
      localStorage.setItem('campusai_bookmark_ids', JSON.stringify(updated));
      setBookmarks(updated);
      window.dispatchEvent(new Event('campusai_bookmarks_updated'));
    }
  }, [newsList]);

  const handleEditNews = (news: NewsItem) => {
    setEditingNews(news);
    setIsEditModalOpen(true);
  };

  const handleDeleteNews = async (news: NewsItem) => {
    if (!window.confirm(`Are you sure you want to delete "${news.title}"? This action cannot be undone.`)) return;
    
    try {
      await deleteNewsUpdate(news.id);
      setNewsList(prev => prev.filter(n => n.id !== news.id));
      logUserActivity({
        userId: user?.uid || '',
        type: 'profile_update',
        title: 'News Article Deleted',
        description: `Deleted article: ${news.title}`
      });
    } catch (err) {
      console.error("Failed to delete news:", err);
      showSyncToast("Failed to delete article. Please try again.");
    }
  };

  const handleSaveEditedNews = async (updates: Partial<NewsItem>) => {
    if (!editingNews) return;
    try {
      await updateNewsItem(editingNews.id, updates);
      setNewsList(prev => prev.map(n => n.id === editingNews.id ? { ...n, ...updates } : n));
      window.dispatchEvent(new Event('campusai_news_updated'));
      logUserActivity({
        userId: user?.uid || '',
        type: 'profile_update',
        title: 'News Article Updated',
        description: `Updated article: ${editingNews.title}`
      });
    } catch (err) {
      console.error("Failed to update news:", err);
      throw err;
    }
  };

  // ── Initial load + 12-hour cycle ───────────────────────────────────────────

  // Initial mount auto-sync check (runs background cycle only if user is logged in and cycle expired)
  useEffect(() => {
    if (!user) return;
    const checkCycle = () => {
      const last = parseInt(localStorage.getItem('campusai_last_auto_sync_ts') || '0', 10);
      if (Date.now() - last > TWELVE_HOURS_MS) {
        handleSyncLiveNews(true);
      }
    };

    checkCycle();
    const interval = setInterval(checkCycle, 15 * 60_000); // Check cycle every 15 minutes

    return () => clearInterval(interval);
  }, [user?.uid, handleSyncLiveNews]);

  // Fast category filter load & event listeners
  useEffect(() => {
    let ignore = false;
    
    loadLocalNews(filter).then(() => {
        if (!ignore) {
          // Success
        }
    });

    const handleBookmarksUpdate = () => {
      setBookmarks(readBookmarks());
    };
    
    const handleNewsUpdate = () => {
      // If a search is currently active, re-fetch a bounded search pool
      loadLocalNews(filter, searchQueryRef.current.trim().length > 0 ? 200 : undefined);
    };

    window.addEventListener('campusai_news_updated', handleNewsUpdate);
    window.addEventListener('campusai_bookmarks_updated', handleBookmarksUpdate);
    return () => {
      ignore = true;
      window.removeEventListener('campusai_news_updated', handleNewsUpdate);
      window.removeEventListener('campusai_bookmarks_updated', handleBookmarksUpdate);
    };
  }, [filter, loadLocalNews]);

  // ── Filtered / sorted news list ─────────────────────────────────────────────

  const filteredNews = useMemo(() => {
    if (!newsList.length) return [];

    let sortedList = [...newsList].sort((a, b) => sortNewsBySyncAndDate(a, b));

    if (filter === 'Hot') {
      return [...sortedList].sort((a, b) => getHotIndexScore(b) - getHotIndexScore(a));
    }

    let base = sortedList.filter(item => {
      const catMatch =
        filter === 'All' || filter === 'Latest' ? true :
        filter === 'Bookmarks' ? bookmarks.includes(item.id) :
        matchesNewsCategory(item.category, filter);

      const q = searchQuery.toLowerCase();
      const searchMatch =
        !searchQuery.trim() ||
        item.title?.toLowerCase().includes(q) ||
        (item.excerpt && item.excerpt.toLowerCase().includes(q)) ||
        ((item.fullContent || item.content || '').toLowerCase().includes(q)) ||
        (item.tags?.some(t => t.toLowerCase().includes(q)));

      return catMatch && searchMatch;
    });

    return base.sort((a, b) => sortNewsBySyncAndDate(a, b));
  }, [newsList, filter, bookmarks, searchQuery, user?.role]);

  // ── Admin toggle for Breaking / Lead Story / Important / Ticker ────────────
  const handleToggleEditorialFlag = useCallback(async (
    item: NewsItem,
    flag: 'isPinned' | 'isBreaking' | 'isImportant' | 'isTicker'
  ) => {
    if (!isUserAdmin) return;
    const nextVal = !Boolean((item as any)[flag]);
    setNewsList(prev => prev.map(n => (n.id === item.id ? { ...n, [flag]: nextVal } : n)));
    try {
      await updateNewsItem(item.id, { [flag]: nextVal } as Partial<NewsItem>);
      window.dispatchEvent(new Event('campusai_news_updated'));
      const label =
        flag === 'isPinned' ? (nextVal ? 'Pinned as Front Page Lead Story' : 'Unpinned from Lead Story') :
        flag === 'isBreaking' ? (nextVal ? 'Added to Breaking News Strip' : 'Removed from Breaking News Strip') :
        flag === 'isTicker' ? (nextVal ? 'Added to Top Scrolling Ticker' : 'Removed from Top Scrolling Ticker') :
        (nextVal ? 'Marked as Top Headline' : 'Removed from Top Headlines');
      showSyncToast(label);
    } catch (err) {
      console.error('Failed to update editorial flag:', err);
      setNewsList(prev => prev.map(n => (n.id === item.id ? { ...n, [flag]: !nextVal } : n)));
      showSyncToast('Could not save placement change. Please retry.');
    }
  }, [isUserAdmin, showSyncToast]);

  // ── Full news page layout state (must run before any early return) ─────────
  const isFrontPageMode =
    !isLocalLoading &&
    filter === 'All' &&
    !searchQuery.trim() &&
    filteredNews.length > 0;

  const frontPageLayout = useMemo(() => {
    if (isMiniPreview || !isFrontPageMode) return null;
    const pool = filteredNews;
    // Respect admin placement overrides first, then newest chronological story
    const lead = pool.find(n => n.isPinned) || pool.find(n => n.isImportant) || pool[0] || null;
    const topCandidates = pool.filter(n => n.id !== lead?.id);
    const prioritizedTop = [
      ...topCandidates.filter(n => n.isImportant || n.isBreaking || n.isTicker),
      ...topCandidates.filter(n => !n.isImportant && !n.isBreaking && !n.isTicker),
    ];
    const topSide = prioritizedTop.slice(0, 4);
    const breakingItems = (() => {
      const manual = pool.filter(n => n.isBreaking);
      return manual.length > 0 ? manual.slice(0, 6) : pool.slice(0, 4);
    })();
    const usedIds = new Set<string>(
      [lead, ...topSide].filter(Boolean).map(n => n!.id)
    );

    const sections: Array<{ category: string; lead: NewsItem; items: NewsItem[] }> = [];
    for (const cat of VANGUARD_PRIORITY_SECTIONS) {
      const catMatches = pool.filter(n => !usedIds.has(n.id) && matchesNewsCategory(n.category, cat));
      if (catMatches.length >= 2) {
        const secLead = catMatches[0];
        const secItems = catMatches.slice(1, 5);
        usedIds.add(secLead.id);
        secItems.forEach(i => usedIds.add(i.id));
        sections.push({ category: cat, lead: secLead, items: secItems });
        if (sections.length >= 4) break;
      }
    }

    const remaining = pool.filter(n => !usedIds.has(n.id));
    const trending = [...pool]
      .sort((a, b) => {
        const viewDiff = getEffectiveArticleViews(b) - getEffectiveArticleViews(a);
        return viewDiff !== 0 ? viewDiff : sortNewsBySyncAndDate(a, b);
      })
      .slice(0, 6);
    const latestWire = pool.slice(0, 8);

    return { lead, topSide, breakingItems, sections, remaining, trending, latestWire };
  }, [isMiniPreview, isFrontPageMode, filteredNews]);

  const sidebarTrending = useMemo(() => {
    if (isMiniPreview) return [];
    if (frontPageLayout) return frontPageLayout.trending;
    return [...filteredNews]
      .sort((a, b) => {
        const viewDiff = getEffectiveArticleViews(b) - getEffectiveArticleViews(a);
        return viewDiff !== 0 ? viewDiff : sortNewsBySyncAndDate(a, b);
      })
      .slice(0, 6);
  }, [isMiniPreview, frontPageLayout, filteredNews]);

  // ── Mini preview mode ───────────────────────────────────────────────────────

  if (isMiniPreview) {
    return (
      <section id="news" className="py-12 relative z-10 news-grid border-t border-gray-100 dark:border-gray-800/40">
        <div className="text-center space-y-4 mb-10">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-500/10 dark:bg-blue-500/5 rounded-full border border-blue-500/20 text-[9px] font-black text-blue-600 dark:text-cyan-400 uppercase tracking-widest select-none">
            <Newspaper size={11} className="animate-pulse" /> Verified Nigeria Admissions Feed
          </div>
          <h2 className="text-3xl md:text-5xl font-black text-gray-900 dark:text-white tracking-tighter leading-tight max-w-xl mx-auto">
            Latest Admissions News & <span className="text-cyan-400">Urgent Alerts</span>
          </h2>
          <p className="text-gray-500 dark:text-slate-300 font-bold text-xs max-w-md mx-auto leading-relaxed">
            Real-time verified reports on JAMB directives, post-UTME updates, tuition agreements, and institutional strikes.
          </p>
        </div>

        {isLocalLoading && filteredNews.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 md:gap-8">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="animate-pulse bg-white dark:bg-gray-900 border border-gray-150 dark:border-gray-800 rounded-[32px] p-6 h-80 flex flex-col justify-between shadow-xs">
                <div className="space-y-4">
                  <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded-full w-1/3" />
                  <div className="h-7 bg-gray-200 dark:bg-gray-800 rounded-2xl w-full" />
                  <div className="h-3 bg-gray-200 dark:bg-gray-800 rounded-full w-5/6" />
                </div>
                <div className="h-10 bg-gray-200 dark:bg-gray-800 rounded-xl w-full mt-4" />
              </div>
            ))}
          </div>
        ) : archiveError && filteredNews.length === 0 ? (
          <div className="max-w-xl mx-auto py-10 text-center space-y-4 bg-amber-500/5 border border-amber-500/20 rounded-3xl p-6">
            <p className="text-xs font-black uppercase tracking-widest text-amber-600 dark:text-amber-400">
              Unable to Load Live Updates
            </p>
            <p className="text-xs text-gray-500 dark:text-slate-300 font-semibold">{archiveError}</p>
            <button
              type="button"
              onClick={() => loadLocalNews(filter)}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest cursor-pointer"
            >
              <RefreshCw size={12} /> Retry
            </button>
          </div>
        ) : filteredNews.length === 0 ? (
          <div className="max-w-xl mx-auto py-10 text-center space-y-3 bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-800 rounded-3xl p-6">
            <p className="text-xs font-black uppercase tracking-widest text-gray-600 dark:text-slate-300">
              No Published Reports Available Yet
            </p>
            <p className="text-xs text-gray-500 dark:text-slate-400 font-medium">
              Verified admission bulletins and campus dispatches will appear here as soon as they are published.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 md:gap-8">
            {filteredNews.slice(0, 4).map((news, index) => {
              const rel = getRelevantCategories(user?.role);
              return (
                <NewsCard
                  key={`${news.id}-${index}`}
                  news={news}
                  onRead={() => onReadArticle(news)}
                  onDiscuss={() => handleDiscussAi(news)}
                  isBookmarked={bookmarks.includes(news.id)}
                  isRelevant={rel.some(cat => matchesNewsCategory(news.category, cat))}
                  onToggleBookmark={toggleBookmark}
                  isAdmin={isUserAdmin}
                  onEdit={() => handleEditNews(news)}
                  onDelete={() => handleDeleteNews(news)}
                />
              );
            })}
          </div>
        )}

        <div className="mt-12 text-center">
          <button
            type="button"
            onClick={() => { window.scrollTo(0, 0); navigate('/news'); }}
            className="inline-flex items-center gap-2.5 px-8 py-4 bg-gradient-to-r from-blue-600 to-cyan-500 hover:from-blue-500 hover:to-cyan-400 text-white rounded-[24px] font-black text-xs uppercase tracking-widest shadow-xl transition-all hover:scale-105 active:scale-95 cursor-pointer"
          >
            {totalArchivedCount > 0
              ? `Open Full News & Updates Portal (${totalArchivedCount} Reports)`
              : 'Open Full News & Updates Portal'} <ArrowRight size={14} />
          </button>
        </div>
      </section>
    );
  }

  // ── Full news page (Vanguard-style Nigerian Editorial News Portal) ─────────

  return (
    <section id="news" className="w-full max-w-full min-w-0 overflow-x-clip py-6 md:py-8 relative z-10 news-grid">
      {/* ── Newspaper Masthead ── */}
      <div className="border-b-4 border-gray-900 dark:border-white pb-5 mb-4 w-full min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-widest">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-red-600 text-white rounded">
                <span className={`w-1.5 h-1.5 rounded-full bg-white ${isLoading ? 'animate-ping' : ''}`} />
                LIVE NEWSROOM
              </span>
              <span className="text-gray-600 dark:text-slate-300 flex items-center gap-1">
                <Calendar size={11} className="text-red-600 dark:text-red-400" />
                {getNigerianDateDisplay()}
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-gray-100 dark:bg-slate-800 text-gray-800 dark:text-slate-200 rounded">
                <Box size={11} className="text-cyan-500" />
                {archiveError && totalArchivedCount === 0
                  ? 'ARCHIVE UNAVAILABLE'
                  : `${totalArchivedCount} ARCHIVED`}
              </span>
              {lastAutoSyncTime && (
                <span className="text-emerald-600 dark:text-emerald-400 hidden sm:inline">
                  • Synced {lastAutoSyncTime}
                </span>
              )}
            </div>

            <h2 className="text-3xl md:text-5xl font-black text-gray-900 dark:text-white tracking-tight leading-none">
              CampusAI <span className="text-red-600 dark:text-red-500">News</span>
            </h2>
            <p className="text-xs md:text-sm font-bold text-gray-600 dark:text-slate-300">
              Verified Nigerian Education, JAMB, Post-UTME, Admissions, Scholarships &amp; Campus Dispatches.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto min-w-0">
            <div className="relative w-full sm:flex-1 sm:min-w-0 sm:max-w-xs lg:w-72">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" size={15} />
              <input
                type="text"
                placeholder="Search headlines, schools, JAMB..."
                value={searchQuery}
                onChange={e => { setSearchQuery(e.target.value); setSmartSearchResult(null); }}
                className="w-full pl-10 pr-20 py-2.5 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-700 rounded-lg text-xs font-bold outline-none focus:border-red-600 dark:focus:border-cyan-400 transition-colors"
              />
              {searchQuery.trim() && (
                <button
                  onClick={handleSmartSearchOnline}
                  disabled={isSmartSearching}
                  className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 text-[8px] font-black text-blue-600 dark:text-cyan-400 uppercase tracking-widest hover:underline bg-white/95 dark:bg-slate-900 py-1 px-1.5 rounded border border-gray-200 dark:border-slate-700"
                  title="Launch dynamic AI Fact-check Online"
                >
                  <Sparkles size={9} className={isSmartSearching ? "animate-spin" : "animate-pulse"} />
                  {isSmartSearching ? 'Checking' : 'Fact Check'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {notifPermission !== 'granted' && (
                <button
                  onClick={requestFeedPermission}
                  className="px-3 py-2.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 rounded-lg text-[9px] font-black uppercase tracking-wider whitespace-nowrap cursor-pointer"
                >
                  Enable Alerts
                </button>
              )}
              {isUserAdmin && (
                <button
                  onClick={() => handleSyncLiveNews(false)}
                  disabled={isLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-[9px] font-black uppercase tracking-wider whitespace-nowrap cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw size={11} className={isLoading ? "animate-spin" : ""} />
                  {isLoading ? "Syncing..." : "Sync News"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Newspaper Category Navigation Strip ── */}
      <div className="relative w-full min-w-0 mb-5">
        <nav
          aria-label="News Categories"
          className="flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-gray-200 dark:border-slate-800 pb-0 pr-8"
        >
          <button
            onClick={() => setFilter('Hot' as any)}
            className={`flex items-center gap-1 px-3 py-2.5 text-[10px] font-black uppercase tracking-wider whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${filter === 'Hot' ? 'border-red-600 text-red-600 dark:text-red-400' : 'border-transparent text-gray-600 dark:text-slate-300 hover:text-red-600'}`}
          >
            <Flame size={11} /> Hot
          </button>
          <button
            onClick={() => setFilter('Latest' as any)}
            className={`flex items-center gap-1 px-3 py-2.5 text-[10px] font-black uppercase tracking-wider whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${filter === 'Latest' ? 'border-cyan-500 text-cyan-600 dark:text-cyan-400' : 'border-transparent text-gray-600 dark:text-slate-300 hover:text-cyan-500'}`}
          >
            <Timer size={11} /> Latest
          </button>
          <span className="w-px h-4 bg-gray-300 dark:bg-slate-700 mx-1 shrink-0" />
          {['All', ...NEWS_CATEGORIES, 'Bookmarks'].map(cat => {
            const isActive =
              filter === cat ||
              (filter !== 'All' && filter !== 'Bookmarks' && filter !== 'Hot' && filter !== 'Latest' && cat !== 'All' && cat !== 'Bookmarks' && matchesNewsCategory(filter, cat));
            return (
              <button
                key={cat}
                onClick={() => {
                  setFilter(cat as any);
                  if (cat === 'All' || cat === 'Bookmarks') {
                    navigate('/news');
                  } else {
                    navigate(`/news/${getNewsCategorySlug(cat)}`);
                  }
                }}
                className={`px-3 py-2.5 text-[10px] font-black uppercase tracking-wider whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer ${
                  isActive
                    ? 'border-red-600 text-red-600 dark:text-cyan-400 dark:border-cyan-400'
                    : 'border-transparent text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                {cat}
              </button>
            );
          })}
        </nav>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 top-0 bottom-[1px] w-8 bg-gradient-to-l from-white dark:from-[#020617] to-transparent"
        />
      </div>

      {/* ── Breaking News Headlines Wire ── */}
      {isFrontPageMode && frontPageLayout && frontPageLayout.breakingItems.length > 0 && (
        <div className="mb-6 w-full max-w-full min-w-0 flex items-center gap-2.5 sm:gap-3 bg-gray-100 dark:bg-slate-900/80 border border-gray-200 dark:border-slate-800 rounded-lg px-3 py-2 overflow-hidden">
          <span className="shrink-0 px-2 py-0.5 bg-red-600 text-white text-[9px] font-black uppercase tracking-widest rounded">
            Breaking
          </span>
          <div
            className={
              frontPageLayout.breakingItems.length === 1
                ? 'min-w-0 flex-1 text-xs font-bold'
                : 'min-w-0 flex-1 flex items-center gap-4 text-xs font-bold overflow-x-auto no-scrollbar whitespace-nowrap'
            }
          >
            {frontPageLayout.breakingItems.map(item => (
              <button
                key={`brk-${item.id}`}
                type="button"
                onClick={() => onReadArticle(item)}
                className={
                  frontPageLayout.breakingItems.length === 1
                    ? 'block w-full min-w-0 text-left line-clamp-2 sm:truncate text-gray-800 dark:text-slate-200 hover:text-red-600 dark:hover:text-cyan-400 transition-colors cursor-pointer'
                    : 'shrink-0 text-gray-800 dark:text-slate-200 hover:text-red-600 dark:hover:text-cyan-400 transition-colors cursor-pointer'
                }
              >
                {item.title}
              </button>
            ))}
          </div>
          {isUserAdmin && (
            <button
              type="button"
              onClick={() => handleEditNews(frontPageLayout.breakingItems[0])}
              className="shrink-0 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-cyan-300 text-[9px] font-black uppercase tracking-wider cursor-pointer"
              title="Edit Breaking News headline or toggle Breaking on any article"
            >
              Edit
            </button>
          )}
        </div>
      )}

      {/* Toast & Sync error */}
      {syncToast && (
        <div className="mb-5 p-3.5 bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 rounded-xl text-xs font-bold flex items-center justify-between">
          <span>{syncToast}</span>
          <button onClick={() => setSyncToast(null)} className="ml-3 cursor-pointer">✕</button>
        </div>
      )}

      {syncError && (
        <div className="mb-6 p-4 bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 rounded-xl text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 font-bold">
          <span>⚠️ {syncError}</span>
          {isUserAdmin && (
            <button
              onClick={() => { setSyncError(null); handleSyncLiveNews(false); }}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-[9px] font-black uppercase tracking-widest cursor-pointer"
            >
              Retry Sync
            </button>
          )}
        </div>
      )}

      {/* ── Main Content Loading Skeleton ── */}
      {isLocalLoading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 h-[380px] rounded-2xl bg-gray-200 dark:bg-slate-800 animate-pulse" />
          <div className="lg:col-span-5 space-y-4">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-20 rounded-lg bg-gray-200 dark:bg-slate-800 animate-pulse" />
            ))}
          </div>
        </div>
      ) : frontPageLayout ? (
        <div className="space-y-10 w-full min-w-0">
          {/* ── Top Stories Hero (Vanguard 2-Column Front Page) ── */}
          <div className={`grid grid-cols-1 ${frontPageLayout.topSide.length > 0 ? 'lg:grid-cols-12' : ''} gap-6 min-w-0`}>
            {frontPageLayout.lead && (
              <div className={`min-w-0 ${frontPageLayout.topSide.length > 0 ? 'lg:col-span-7' : ''}`}>
                <EditorialLeadHeroCard
                  news={frontPageLayout.lead}
                  onRead={() => onReadArticle(frontPageLayout.lead!)}
                  isBookmarked={bookmarks.includes(frontPageLayout.lead.id)}
                  onToggleBookmark={toggleBookmark}
                  isAdmin={isUserAdmin}
                  onEdit={() => handleEditNews(frontPageLayout.lead!)}
                  onToggleFlag={handleToggleEditorialFlag}
                />
              </div>
            )}
            {frontPageLayout.topSide.length > 0 && (
              <div className="min-w-0 lg:col-span-5 bg-white dark:bg-slate-900/50 border border-gray-200 dark:border-slate-800 rounded-2xl px-4 py-3 flex flex-col justify-between">
                <EditorialSectionHeader title="Top Headlines" accentClass="border-red-600" />
                <div className="divide-y divide-gray-200/80 dark:divide-slate-800/80 flex-1">
                  {frontPageLayout.topSide.map(item => (
                    <EditorialCompactRow
                      key={`top-${item.id}`}
                      news={item}
                      onRead={() => onReadArticle(item)}
                      isAdmin={isUserAdmin}
                      onEdit={() => handleEditNews(item)}
                      onToggleFlag={handleToggleEditorialFlag}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <AdUnit type="leaderboard" placement="native" />

          {/* ── Main Editorial Body (8 cols) + Sticky Right Sidebar (4 cols) ── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start min-w-0">
            <div className="min-w-0 lg:col-span-8 space-y-10">
              {/* Category Newspaper Desks */}
              {frontPageLayout.sections.map(sec => (
                <section key={`sec-${sec.category}`} aria-label={sec.category}>
                  <EditorialSectionHeader
                    title={sec.category}
                    accentClass="border-red-600"
                    onViewAll={() => {
                      setFilter(sec.category as any);
                      navigate(`/news/${getNewsCategorySlug(sec.category)}`);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                  />
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
                    <div
                      onClick={() => onReadArticle(sec.lead)}
                      className="min-w-0 md:col-span-6 group cursor-pointer space-y-2.5"
                    >
                      <EditorialThumb news={sec.lead} className="w-full h-48 md:h-56" rounded="rounded-xl" />
                      <h4 className="text-lg font-black text-gray-900 dark:text-white leading-snug group-hover:text-red-600 dark:group-hover:text-cyan-400 transition-colors">
                        {sec.lead.title}
                      </h4>
                      {sec.lead.excerpt && (
                        <p className="text-xs text-gray-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                          {sec.lead.excerpt}
                        </p>
                      )}
                      <div className="text-[10px] font-bold text-gray-500 dark:text-slate-400">
                        {formatFallbackDate(sec.lead)} • {getEffectiveArticleViews(sec.lead).toLocaleString()} views
                      </div>
                    </div>
                    <div className="min-w-0 md:col-span-6">
                      {sec.items.map(item => (
                        <EditorialCompactRow
                          key={`sec-item-${item.id}`}
                          news={item}
                          onRead={() => onReadArticle(item)}
                          showCategory={false}
                          isAdmin={isUserAdmin}
                          onEdit={() => handleEditNews(item)}
                          onToggleFlag={handleToggleEditorialFlag}
                        />
                      ))}
                    </div>
                  </div>
                </section>
              ))}

              {/* More Stories Archive Stream */}
              {frontPageLayout.remaining.length > 0 && (
                <section aria-label="More Stories">
                  <EditorialSectionHeader title="More Stories" accentClass="border-gray-900 dark:border-cyan-400" />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {frontPageLayout.remaining.slice(0, visibleCount).map((news, index) => {
                      const rel = getRelevantCategories(user?.role);
                      return (
                        <React.Fragment key={`rem-${news.id}-${index}`}>
                          <NewsCard
                            news={news}
                            onRead={() => onReadArticle(news)}
                            onDiscuss={() => handleDiscussAi(news)}
                            isBookmarked={bookmarks.includes(news.id)}
                            isRelevant={rel.some(cat => matchesNewsCategory(news.category, cat))}
                            onTagClick={tag => setSearchQuery(tag)}
                            onToggleBookmark={toggleBookmark}
                            isAdmin={isUserAdmin}
                            onEdit={() => handleEditNews(news)}
                            onDelete={() => handleDeleteNews(news)}
                          />
                          {index > 0 && index % 8 === 0 && (
                            <div className="sm:col-span-2 py-2">
                              <AdUnit type="leaderboard" placement="native" />
                            </div>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>

            {/* ── Sticky Right Sidebar (Vanguard Most Read + Wire + Ad + Tools) ── */}
            <aside className="min-w-0 lg:col-span-4 space-y-6 lg:sticky lg:top-[calc(var(--app-header-height,110px)+1rem)]">
              {sidebarTrending.length > 0 && (
                <div className="bg-white dark:bg-slate-900/60 border border-gray-200 dark:border-slate-800 rounded-2xl p-5">
                  <EditorialSectionHeader title="Most Read" accentClass="border-red-600" />
                  <ol className="divide-y divide-gray-200/80 dark:divide-slate-800/80">
                    {sidebarTrending.map((item, idx) => (
                      <li
                        key={`trend-${item.id}`}
                        onClick={() => onReadArticle(item)}
                        className="group flex items-start gap-3 py-3 cursor-pointer"
                      >
                        <span className="text-2xl font-black text-red-600/80 dark:text-red-500/80 leading-none tabular-nums w-7 shrink-0">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <div className="min-w-0 flex-1 space-y-1">
                          <span className="text-[9px] font-black uppercase tracking-widest text-blue-600 dark:text-cyan-400">
                            {item.category}
                          </span>
                          <p className="text-xs font-extrabold text-gray-900 dark:text-white leading-snug line-clamp-2 group-hover:text-red-600 dark:group-hover:text-cyan-400 transition-colors">
                            {item.title}
                          </p>
                          <p className="text-[10px] font-semibold text-gray-500 dark:text-slate-400">
                            {getEffectiveArticleViews(item).toLocaleString()} views
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              <AdUnit type="sidebar" placement="sidebar" />

              <div className="bg-slate-950 text-white border border-slate-800 rounded-2xl p-5 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-widest text-cyan-400 flex items-center gap-1.5">
                  <Zap size={13} /> Student Quick Tools
                </h4>
                <div className="grid grid-cols-1 gap-2 text-xs font-bold">
                  <button type="button" onClick={() => navigate('/calculator')} className="w-full text-left px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 flex items-center justify-between cursor-pointer">
                    <span>Aggregate Score Calculator</span> <ArrowRight size={13} className="text-cyan-400" />
                  </button>
                  <button type="button" onClick={() => navigate('/jamb-caps')} className="w-full text-left px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 flex items-center justify-between cursor-pointer">
                    <span>Live JAMB CAPS Monitor</span> <ArrowRight size={13} className="text-cyan-400" />
                  </button>
                  <button type="button" onClick={() => navigate('/universities')} className="w-full text-left px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 flex items-center justify-between cursor-pointer">
                    <span>Universities Cut-Off Directory</span> <ArrowRight size={13} className="text-cyan-400" />
                  </button>
                </div>
              </div>
            </aside>
          </div>
        </div>
      ) : filteredNews.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-8 space-y-6">
            <EditorialSectionHeader
              title={searchQuery.trim() ? `Search: "${searchQuery.trim()}"` : String(filter)}
              accentClass={filter === 'Hot' ? 'border-orange-500' : 'border-red-600'}
            />
            <AdUnit type="leaderboard" placement="native" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {filteredNews.slice(0, visibleCount).map((news, index) => {
                const rel = getRelevantCategories(user?.role);
                return (
                  <React.Fragment key={`${news.id}-${index}`}>
                    <NewsCard
                      news={news}
                      onRead={() => onReadArticle(news)}
                      onDiscuss={() => handleDiscussAi(news)}
                      isBookmarked={bookmarks.includes(news.id)}
                      isRelevant={rel.some(cat => matchesNewsCategory(news.category, cat))}
                      onTagClick={tag => setSearchQuery(tag)}
                      onToggleBookmark={toggleBookmark}
                      isAdmin={isUserAdmin}
                      onEdit={() => handleEditNews(news)}
                      onDelete={() => handleDeleteNews(news)}
                    />
                    {index > 0 && index % 8 === 0 && (
                      <div className="sm:col-span-2 py-2">
                        <AdUnit type="leaderboard" placement="native" />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          <aside className="min-w-0 lg:col-span-4 space-y-6 lg:sticky lg:top-[calc(var(--app-header-height,110px)+1rem)]">
            {sidebarTrending.length > 0 && (
              <div className="bg-white dark:bg-slate-900/60 border border-gray-200 dark:border-slate-800 rounded-2xl p-5">
                <EditorialSectionHeader title="Most Read" accentClass="border-red-600" />
                <ol className="divide-y divide-gray-200/80 dark:divide-slate-800/80">
                  {sidebarTrending.map((item, idx) => (
                    <li
                      key={`st-${item.id}`}
                      onClick={() => onReadArticle(item)}
                      className="group flex items-start gap-3 py-3 cursor-pointer"
                    >
                      <span className="text-2xl font-black text-red-600/80 leading-none tabular-nums w-7 shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-extrabold text-gray-900 dark:text-white leading-snug line-clamp-2 group-hover:text-red-600 dark:group-hover:text-cyan-400 transition-colors">
                          {item.title}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <AdUnit type="sidebar" placement="sidebar" />
          </aside>
        </div>
      ) : null}

      {/* Empty / searching states */}
      <AnimatePresence>
        {(filteredNews.length === 0 || isSmartSearching || (smartSearchResult && !smartSearchResult.verified)) && !isLoading && !isLocalLoading && (
          <motion.div initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} className="max-w-2xl mx-auto py-16 text-center space-y-8">
            {isSmartSearching ? (
              <div className="bg-cyan-500/5 border border-cyan-500/10 rounded-3xl p-8 space-y-6">
                <div className="w-16 h-16 bg-cyan-100 dark:bg-cyan-950/40 rounded-[24px] flex items-center justify-center mx-auto text-cyan-500">
                  <RefreshCw size={28} className="animate-spin text-cyan-500" style={{ animationDuration: '3s' }} />
                </div>
                <div className="space-y-2">
                  <h3 className="text-sm font-black uppercase tracking-widest text-cyan-500">Live Verification Agent Active</h3>
                  <p className="text-xs text-gray-500 dark:text-slate-300 font-bold max-w-sm mx-auto leading-relaxed">
                    Searching official portals for <span className="text-gray-900 dark:text-white">"{searchQuery}"</span>...
                  </p>
                </div>
                <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-cyan-100/50 dark:bg-cyan-950/20 rounded-full text-[8.5px] font-black uppercase tracking-widest text-cyan-600 dark:text-cyan-400 border border-cyan-100 dark:border-cyan-950">
                  <Globe size={11} className="animate-pulse" /> Scanning School Feeds
                </div>
              </div>
            ) : smartSearchResult && !smartSearchResult.verified ? (
              <div className="bg-rose-500/5 border border-rose-500/10 rounded-3xl p-8 space-y-6">
                <div className="w-16 h-16 bg-rose-100 dark:bg-rose-950/40 rounded-[24px] flex items-center justify-center mx-auto text-rose-500">
                  <ShieldCheck size={28} />
                </div>
                <div className="space-y-2">
                  <h3 className="text-sm font-black uppercase tracking-widest text-rose-500">Factcheck Report: Unverified Update</h3>
                  <p className="text-xs text-gray-600 dark:text-slate-300 font-bold max-w-lg mx-auto leading-relaxed">{smartSearchResult.reason}</p>
                </div>
                <div className="flex justify-center gap-3">
                  <button onClick={() => { setSearchQuery(''); setSmartSearchResult(null); }} className="px-5 py-3 bg-gray-900 dark:bg-white text-white dark:text-black rounded-2xl text-[9px] font-black uppercase tracking-widest hover:scale-[1.02] transition-transform active:scale-95">
                    Clear Search
                  </button>
                  <button onClick={() => setSmartSearchResult(null)} className="px-5 py-3 bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-slate-300 rounded-2xl text-[9px] font-black uppercase tracking-widest hover:bg-gray-200 transition-all">
                    Dismiss
                  </button>
                </div>
              </div>
            ) : archiveError && filteredNews.length === 0 ? (
              <div className="space-y-6 bg-amber-500/5 border border-amber-500/20 rounded-3xl p-8">
                <div className="w-16 h-16 bg-amber-500/10 rounded-[24px] flex items-center justify-center mx-auto border border-amber-500/20">
                  <Database size={28} className="text-amber-500" />
                </div>
                <div className="space-y-1.5">
                  <p className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-widest">
                    Unable to Load News Archive
                  </p>
                  <p className="text-xs text-gray-500 dark:text-slate-300 font-bold max-w-sm mx-auto leading-relaxed">
                    {archiveError}
                  </p>
                </div>
                <button
                  onClick={() => loadLocalNews(filter)}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all shadow-md active:scale-95 cursor-pointer"
                >
                  <RefreshCw size={12} /> Retry Loading Archive
                </button>
              </div>
            ) : filteredNews.length === 0 ? (
              <div className="space-y-6">
                <div className="w-20 h-20 bg-amber-500/10 dark:bg-amber-500/5 rounded-[32px] flex items-center justify-center mx-auto border border-amber-500/20">
                  <Bookmark size={32} className="text-amber-500" />
                </div>
                <div className="space-y-1.5">
                  <p className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-widest">
                    {filter === 'Bookmarks'
                      ? 'No Bookmarked Articles Yet'
                      : searchQuery.trim()
                        ? 'No Matching Articles Found'
                        : 'No Published Articles in This Feed Yet'}
                  </p>
                  <p className="text-xs text-gray-400 font-bold max-w-sm mx-auto leading-relaxed">
                    {filter === 'Bookmarks'
                      ? 'You have not saved any articles to your bookmarks. Tap the bookmark icon on any news card to save it for instant reading.'
                      : searchQuery.trim()
                        ? 'No published reports matched your search terms. Try another keyword or run an AI Factcheck.'
                        : 'No published articles match this category right now.'}
                  </p>
                </div>
                {filter === 'Bookmarks' ? (
                  <button 
                    onClick={() => setFilter('All')} 
                    className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 cursor-pointer shadow-lg shadow-blue-500/20"
                  >
                    Explore All News
                  </button>
                ) : searchQuery.trim() ? (
                  <div className="space-y-4">
                    <button onClick={handleSmartSearchOnline} className="inline-flex items-center gap-2.5 px-6 py-3.5 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-[9px] font-black uppercase tracking-widest hover:scale-[1.02] shadow-xl hover:shadow-blue-500/20 transition-all active:scale-95">
                      <Sparkles size={12} className="animate-pulse" /> Launch Real-Time AI Factcheck
                    </button>
                    <div>
                      <button onClick={() => { setSearchQuery(''); setFilter('All'); }} className="text-gray-400 hover:text-blue-600 dark:hover:text-cyan-400 font-bold text-[9px] uppercase underline tracking-widest">
                        or reset search criteria
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                    <button 
                      onClick={() => {
                        setFilter('All');
                        setSearchQuery('');
                        loadLocalNews('All');
                      }} 
                      className="inline-flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all shadow-md active:scale-95 cursor-pointer"
                    >
                      <RefreshCw size={12} /> Refresh News Archive
                    </button>
                    <button onClick={() => setFilter('All')} className="text-blue-600 dark:text-cyan-400 font-black text-[10px] uppercase underline cursor-pointer">
                      Reset Filter Radar
                    </button>
                  </div>
                )}
              </div>
            ) : null}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Surface cloud errors even when bookmarked/local articles exist */}
      {archiveError && filteredNews.length > 0 && (
        <div className="mb-4 px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200 font-semibold">
          <span>{archiveError} Showing cached/saved articles only.</span>
          <button
            type="button"
            onClick={() => loadLocalNews(filter)}
            className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-black rounded-xl text-[10px] font-black uppercase tracking-wider cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Load more */}
      {(!isLocalLoading && filteredNews.length > 0) && (() => {
        const displayTotal =
          searchQuery.trim() || filter === 'Bookmarks' || !hasMore
            ? filteredNews.length
            : Math.max(filteredNews.length, categoryTotalCount);
        return (
          <div className="mt-12 text-center pb-12 flex flex-col items-center justify-center gap-3">
            <div className="text-xs font-bold text-gray-500 dark:text-slate-300">
              Showing <span className="text-blue-600 dark:text-cyan-400 font-black">{Math.min(visibleCount, filteredNews.length)}</span> of <span className="font-black text-gray-900 dark:text-white">{displayTotal}</span> reports {totalArchivedCount > displayTotal ? `(${totalArchivedCount} total eligible in archive)` : ''}
            </div>

            {filteredNews.length > visibleCount || hasMore ? (
              <button 
                onClick={() => {
                  const nextVisible = visibleCount + REVEAL_STEP;
                  setVisibleCount(nextVisible);
                  if (nextVisible >= filteredNews.length && hasMore && !isFetchingMore) {
                    fetchMoreNews(filter);
                  }
                }} 
                disabled={isFetchingMore}
                className="inline-flex items-center gap-2 px-10 py-4 bg-gray-900 dark:bg-white text-white dark:text-gray-900 border-2 border-transparent rounded-3xl font-black text-[11px] uppercase tracking-widest hover:bg-blue-600 dark:hover:bg-cyan-400 dark:hover:text-black transition-all cursor-pointer disabled:opacity-50 shadow-xl"
              >
                {isFetchingMore ? (
                  <>
                    <RefreshCw size={16} className="animate-spin" /> Fetching More Reports...
                  </>
                ) : filteredNews.length > visibleCount ? (
                  <>
                    Reveal More Articles ({filteredNews.length - visibleCount} loaded) <Plus size={16} />
                  </>
                ) : (
                  <>
                    Load Next Page from Cloud Archive <Plus size={16} />
                  </>
                )}
              </button>
            ) : (
              <div className="text-gray-400 dark:text-gray-500 font-bold text-[10px] uppercase tracking-widest py-2">
                ✓ All {filteredNews.length} reports loaded from Archive
              </div>
            )}
          </div>
        );
      })()}

      <QuotaModal
        isOpen={isQuotaModalOpen}
        onClose={() => setIsQuotaModalOpen(false)}
        onUpgrade={() => { setIsQuotaModalOpen(false); window.dispatchEvent(new CustomEvent('campusai_open_payment')); }}
      />

      <NewsEditModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        news={editingNews}
        onSave={handleSaveEditedNews}
      />
    </section>
  );
};

export default NewsGrid;