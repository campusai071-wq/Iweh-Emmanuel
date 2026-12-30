import React, { useEffect } from 'react';
import { Helmet } from 'react-helmet-async';
import { stringify } from '../services/utils';
import { getStoredLinkPreviews, DEFAULT_LINK_PREVIEWS } from '../services/linkPreviewService';
import { trackPageView } from '../services/analytics';
import { cleanPlainText, truncateCleanPlainText, sanitizeUnicodeForJsonLd } from '../utils/seoSanitizer';

interface SEOProps {
  title?: string;
  description?: string;
  image?: string;
  article?: boolean;
  keywords?: string;
  originalSource?: string;
  isCalculator?: boolean;
  canonical?: string;
  author?: string;
  publishedTime?: string;
  modifiedTime?: string;
  section?: string;
  noindex?: boolean;
}

const SEO: React.FC<SEOProps> = ({
  title,
  description,
  image,
  article,
  keywords,
  originalSource,
  isCalculator,
  canonical,
  author = "Emmanuel Iweh",
  publishedTime,
  modifiedTime,
  section = "JAMB News",
  noindex = false
}) => {
  const siteName = "CampusAI Nigeria";
  const defaultDescription = "Nigeria's premier 2027 JAMB prep & 2026 admission intelligence platform: CBT simulator, university aggregate calculators, cutoff marks, and school portals.";
  
  const siteDomain = "https://campusai.com.ng";
  const rawPath = typeof window !== 'undefined' ? window.location.pathname : "";
  const cleanPath = rawPath === '/' ? '' : rawPath.split('?')[0].replace(/\/+$/, "");
  
  // SEO standards: Clean markdown, ensure valid Unicode code points, 130-160 characters
  let baseDesc = cleanPlainText(description || defaultDescription);
  if (baseDesc.length < 130) {
    if (baseDesc.endsWith('.')) {
      baseDesc = `${baseDesc} Prep for 2027 CBT, calculate aggregates, and check 2026/2027 cutoffs on CampusAI.`;
    } else {
      baseDesc = `${baseDesc}. Prep for 2027 CBT, calculate aggregates, and check 2026/2027 cutoffs on CampusAI.`;
    }
  }
  const cleanDescription = truncateCleanPlainText(baseDesc, 160);

  let formattedTitle = "CampusAI.ng | 2027 JAMB Prep & 2026 Admission Intelligence";
  if (title) {
    const cleanRawTitle = cleanPlainText(title);
    if (cleanRawTitle.toLowerCase().includes('campusai')) {
      formattedTitle = cleanRawTitle;
    } else {
      formattedTitle = `${cleanRawTitle} | CampusAI`;
    }
  }

  const cleanTitle = truncateCleanPlainText(formattedTitle, 70);
  const fullUrl = canonical ? `${siteDomain}${canonical}` : `${siteDomain}${cleanPath || '/'}`;

  const newsSlug = (canonical || cleanPath).includes('/news/') ? (canonical || cleanPath).split('/news/')[1] : "";

  const customPreviews = getStoredLinkPreviews();
  const matchedStored = customPreviews[cleanPath || '/'] || customPreviews[cleanPath];
  const matchedDefault = DEFAULT_LINK_PREVIEWS.find(p => p.path === (cleanPath || '/'));
  const previewImg = matchedStored?.imageUrl || matchedDefault?.imageUrl || '';

  let ogImage = `${siteDomain}/assets/aistudio/20260926_064311_0000_ae959d53.png`;
  if (previewImg) {
    if (previewImg.startsWith('http') || previewImg.startsWith('data:')) {
      ogImage = previewImg;
    } else if (previewImg.startsWith('/')) {
      ogImage = `${siteDomain}${previewImg}`;
    }
  } else if (image && typeof image === 'string') {
    const trimmed = image.trim();
    if (trimmed.startsWith('http') || trimmed.startsWith('data:')) {
      ogImage = trimmed;
    } else if (trimmed.startsWith('/')) {
      ogImage = `${siteDomain}${trimmed}`;
    }
  } else if (newsSlug) {
    ogImage = `${siteDomain}/api/article-image?slug=${encodeURIComponent(newsSlug.split('?')[0].replace(/\/$/, ''))}`;
  } else if (article) {
    ogImage = `${siteDomain}/api/og-image?title=${encodeURIComponent(title || "CampusAI News")}&category=${encodeURIComponent(section)}`;
  }

  const safeToIso = (val?: any): string => {
    if (!val) return new Date().toISOString();
    try {
      if (val instanceof Date) {
        return isNaN(val.getTime()) ? new Date().toISOString() : val.toISOString();
      }
      if (typeof val === 'object' && val !== null) {
        if (typeof val.toDate === 'function') {
          const d = val.toDate();
          return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
        }
        if (typeof val.seconds === 'number') {
          const d = new Date(val.seconds * 1000);
          return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
        }
      }
      const d = new Date(val);
      if (!isNaN(d.getTime())) {
        return d.toISOString();
      }
    } catch (e) {}
    return new Date().toISOString();
  };

  const pubIso = safeToIso(publishedTime);
  const modIso = modifiedTime ? safeToIso(modifiedTime) : pubIso;

  const structuredData = {
    "@context": "https://schema.org",
    "@type": article ? "NewsArticle" : "WebApplication",
    "name": cleanTitle,
    "description": cleanDescription,
    "url": fullUrl,
    "applicationCategory": "EducationalApplication",
    "operatingSystem": "All",
    "publisher": {
      "@type": "Organization",
      "name": "CampusAI Nigeria",
      "url": siteDomain,
      "logo": {
        "@type": "ImageObject",
        "url": `${siteDomain}/favicon.ico.png`
      },
      "sameAs": [
        "https://twitter.com/CampusAI_NG",
        "https://facebook.com/CampusAINigeria",
        "https://linkedin.com/company/campusai-nigeria",
        "https://instagram.com/campusai.ng"
      ]
    },
    ...(article ? {
      "headline": title || cleanTitle,
      "datePublished": pubIso,
      "dateModified": modIso,
      "author": [{ "@type": "Person", "name": author }]
    } : {}),
    ...(isCalculator ? {
      "offers": {
        "@type": "Offer",
        "price": "0",
        "priceCurrency": "NGN"
      }
    } : {})
  };

  const breadcrumbData = article ? {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      {
        "@type": "ListItem",
        "position": 1,
        "name": "Home",
        "item": siteDomain
      },
      {
        "@type": "ListItem",
        "position": 2,
        "name": section || "News",
        "item": `${siteDomain}/news`
      },
      {
        "@type": "ListItem",
        "position": 3,
        "name": cleanTitle,
        "item": fullUrl
      }
    ]
  } : null;

  useEffect(() => {
    trackPageView(fullUrl, cleanTitle);
  }, [fullUrl, cleanTitle]);

  return (
    <Helmet>
      {/* Primary Meta Tags */}
      <title>{cleanTitle}</title>
      <meta name="description" content={cleanDescription} />
      <meta name="keywords" content={keywords || "JAMB 2027, JAMB 2026, aggregate calculator, cutoff marks 2026/2027, Nigerian university admission, admission chances, UNILAG, LASU, UI, OAU"} />
      <meta name="author" content={author} />
      <link rel="canonical" href={fullUrl} />

      {/* Open Graph / Facebook / WhatsApp / Telegram / LinkedIn / Discord */}
      <meta property="og:type" content={article && !noindex ? "article" : "website"} />
      <meta property="og:url" content={fullUrl} />
      <meta property="og:title" content={cleanTitle} />
      <meta property="og:description" content={cleanDescription} />
      <meta property="og:image" content={ogImage} />
      <meta property="og:image:secure_url" content={ogImage} />
      <meta property="og:image:type" content={ogImage.endsWith('.jpg') || ogImage.endsWith('.jpeg') ? "image/jpeg" : ogImage.endsWith('.svg') ? "image/svg+xml" : "image/png"} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta property="og:image:alt" content={cleanTitle} />
      <meta property="og:site_name" content={siteName} />
      <meta property="og:locale" content="en_NG" />

      {article && !noindex && <meta property="article:published_time" content={pubIso} />}
      {article && !noindex && <meta property="article:modified_time" content={modIso} />}
      {article && !noindex && <meta property="article:author" content={author} />}
      {article && !noindex && <meta property="article:section" content={section} />}

      {/* Twitter Card Tags */}
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:site" content="@CampusAI_NG" />
      <meta name="twitter:creator" content="@CampusAI_NG" />
      <meta name="twitter:url" content={fullUrl} />
      <meta name="twitter:title" content={cleanTitle} />
      <meta name="twitter:description" content={cleanDescription} />
      <meta name="twitter:image" content={ogImage} />
      <meta name="twitter:image:alt" content={cleanTitle} />

      {/* Authority Meta Tags */}
      <meta name="google-site-verification" content="n07lx2H6ou5qr0uS9BwlEYwX-27Jt2E27QYnJpD0jHQ" />
      <meta name="robots" content={noindex ? "noindex, nofollow" : "index, follow, max-image-preview:large"} />

      {/* Geotargeting */}
      <meta name="geo.region" content="NG" />
      <meta name="geo.placename" content="Nigeria" />

      {originalSource && !noindex && <link rel="original-source" href={originalSource} />}

      {/* Structured Data */}
      {!noindex && (
        <script type="application/ld+json">
          {stringify(sanitizeUnicodeForJsonLd(structuredData))}
        </script>
      )}
      {!noindex && breadcrumbData && (
        <script type="application/ld+json">
          {stringify(sanitizeUnicodeForJsonLd(breadcrumbData))}
        </script>
      )}
    </Helmet>
  );
};

export default SEO;
