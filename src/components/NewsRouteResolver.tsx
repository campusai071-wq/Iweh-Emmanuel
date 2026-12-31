import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import NewsGrid from './NewsGrid';
import NewsDetailView from './NewsDetailView';
import SEO from './SEO';
import { NewsItem } from '../types';
import { slugify } from '../services/utils';
import { truncateCleanPlainText } from '../utils/seoSanitizer';
import { getNewsItemBySlug } from '../services/dbService';
import { isNewsArticlePubliclyVisible, matchesNewsCategory, normalizeNewsRecord, resolveNewsCategoryFromSlug } from '../utils/newsNormalization';

interface NewsRouteResolverProps {
  user: any;
  isAuthorizedAdmin: boolean;
  news: NewsItem[];
  setIsAuthModalOpen: (open: boolean) => void;
  closeArticle: () => void;
  openArticle: (article: NewsItem) => void;
}

export const NewsRouteResolver: React.FC<NewsRouteResolverProps> = ({
  user,
  isAuthorizedAdmin,
  news,
  setIsAuthModalOpen,
  closeArticle,
  openArticle
}) => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const [fetchedArticle, setFetchedArticle] = useState<NewsItem | null>(null);
  const [resolvedSlugState, setResolvedSlugState] = useState<{ slug: string; found: boolean; status: 'found' | 'not_found' | 'error' } | null>(null);

  const slugTrimmed = (slug || '').trim();
  const slugClean = slugTrimmed.toLowerCase();
  const resolvedCategory = useMemo(() => resolveNewsCategoryFromSlug(slugClean), [slugClean]);

  const directMatch = useMemo(() => {
    if (!slugTrimmed || resolvedCategory) return null;
    const match = news.find(
      (n: NewsItem) =>
        n.id === slugTrimmed ||
        n.slug === slugTrimmed ||
        (n.slug && n.slug.toLowerCase() === slugClean) ||
        n.title?.toLowerCase().split(' ').join('-') === slugClean
    );
    if (!match) return null;
    const normalized = normalizeNewsRecord(match);
    return isAuthorizedAdmin || isNewsArticlePubliclyVisible(normalized) ? normalized : null;
  }, [news, slugTrimmed, slugClean, resolvedCategory, isAuthorizedAdmin]);

  const currentNews = directMatch || (fetchedArticle && resolvedSlugState?.slug === slugTrimmed ? fetchedArticle : null);

  useEffect(() => {
    if (!slugTrimmed || resolvedCategory || directMatch) {
      setFetchedArticle(null);
      setResolvedSlugState(null);
      return;
    }

    let cancelled = false;
    setFetchedArticle(null);
    setResolvedSlugState(null);

    let lookupStatus: 'found' | 'not_found' | 'error' | null = null;
    getNewsItemBySlug(slugTrimmed, {
      includeUnpublished: Boolean(isAuthorizedAdmin),
      includeFuture: Boolean(isAuthorizedAdmin),
      onStatus: (status) => {
        lookupStatus = status;
      },
    })
      .then(art => {
        if (cancelled) return;
        const normalized = art ? normalizeNewsRecord(art) : null;
        const visibleArticle =
          normalized && (isAuthorizedAdmin || isNewsArticlePubliclyVisible(normalized))
            ? normalized
            : null;
        const finalStatus: 'found' | 'not_found' | 'error' = visibleArticle
          ? 'found'
          : lookupStatus === 'error'
            ? 'error'
            : 'not_found';
        setFetchedArticle(visibleArticle);
        setResolvedSlugState({ slug: slugTrimmed, found: Boolean(visibleArticle), status: finalStatus });
      })
      .catch(() => {
        if (cancelled) return;
        setFetchedArticle(null);
        setResolvedSlugState({ slug: slugTrimmed, found: false, status: 'error' });
      });

    return () => {
      cancelled = true;
    };
  }, [slugTrimmed, resolvedCategory, directMatch, isAuthorizedAdmin]);

  if (!slugTrimmed) {
    return (
      <div className="container mx-auto w-full max-w-full overflow-x-clip px-4 md:px-8 pt-4 sm:pt-6 md:pt-8 pb-24 min-h-screen">
        <SEO 
          title="2026/2027 JAMB & Admission News Hub | CampusAI" 
          description="Stay updated with official 2027 UTME prep alerts, Post-UTME guidelines, and university screening schedules for the 2026/2027 Nigerian academic cycle."
          canonical="/news"
        />
        <NewsGrid user={user} onReadArticle={openArticle} onLoginRequest={() => navigate('/login')} />
      </div>
    );
  }

  // Check if `:slug` is a known category (e.g. /news/jamb, /news/federal, /news/waec, /news/admission, etc.)
  if (resolvedCategory) {
    return (
      <div className="container mx-auto w-full max-w-full overflow-x-clip px-4 md:px-8 pt-4 sm:pt-6 md:pt-8 pb-24 min-h-screen">
        <SEO 
          title={`${resolvedCategory.meta.title} | CampusAI.ng`} 
          description={resolvedCategory.meta.description}
          canonical={`/news/${slugClean}`}
        />

        {/* Category Header Banner */}
        <div className="mb-8 p-6 md:p-8 rounded-[32px] bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 text-white border border-blue-500/20 shadow-xl">
          <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-cyan-400 mb-2">
            <span>News Portal</span>
            <span>•</span>
            <span>Category Hub</span>
          </div>
          <h1 className="text-2xl md:text-4xl font-black tracking-tight text-white mb-2">
            {resolvedCategory.headingName} News & Official Bulletins
          </h1>
          <p className="text-xs md:text-sm text-slate-300 font-medium max-w-2xl leading-relaxed">
            {resolvedCategory.meta.description}
          </p>
        </div>

        <NewsGrid 
          user={user} 
          onReadArticle={openArticle} 
          onLoginRequest={() => navigate('/login')} 
          initialFilter={resolvedCategory.category as any}
        />
      </div>
    );
  }

  const isResolvingArticle = !currentNews && resolvedSlugState?.slug !== slugTrimmed;
  const isConfirmedNotFound =
    !currentNews &&
    resolvedSlugState?.slug === slugTrimmed &&
    resolvedSlugState.status === 'not_found';
  const isLookupError =
    !currentNews &&
    resolvedSlugState?.slug === slugTrimmed &&
    resolvedSlugState.status === 'error';

  // Otherwise, treat `:slug` as an individual article slug (e.g., /news/unilag-post-utme-2026)
  const filteredRelated = currentNews 
    ? news
        .filter((n: NewsItem) => matchesNewsCategory(n.category, currentNews.category) && n.id !== currentNews.id && isNewsArticlePubliclyVisible(n))
        .slice(0, 3)
    : [];

  const handleSelectRelated = (article: NewsItem) => {
    const articleSlug = article.slug || slugify(article.title);
    navigate(`/news/${articleSlug}`);
    window.scrollTo(0, 0);
  };

  return (
    <div className="container mx-auto px-0 md:px-8 max-w-[100vw] overflow-x-hidden pt-4 sm:pt-6 md:pt-8 pb-20 min-h-screen">
      {currentNews && (
        <SEO 
          title={currentNews.title} 
          description={currentNews.excerpt || truncateCleanPlainText(currentNews.fullContent || (currentNews as any).content || '', 155)} 
          image={currentNews.image}
          article={true}
          canonical={`/news/${currentNews.slug || slugTrimmed}`}
        />
      )}
      {isResolvingArticle ? (
        <div className="bg-white dark:bg-gray-950 text-gray-900 dark:text-gray-100 min-h-screen w-full flex flex-col items-center justify-center space-y-4 p-6">
          <div className="w-10 h-10 rounded-full border-4 border-blue-600 border-t-transparent animate-spin" />
          <p className="text-sm font-black uppercase tracking-widest text-gray-500 dark:text-slate-300">Decrypting Intelligence...</p>
        </div>
      ) : (
        <NewsDetailView 
          key={slugTrimmed}
          news={currentNews || undefined}
          resolvedNotFound={isConfirmedNotFound}
          lookupError={isLookupError}
          user={user} 
          isAdmin={isAuthorizedAdmin}
          onClose={closeArticle} 
          onLoginRequest={() => navigate('/login')}
          relatedNews={filteredRelated} 
          onSelectRelated={handleSelectRelated} 
        />
      )}
    </div>
  );
};

export default NewsRouteResolver;
