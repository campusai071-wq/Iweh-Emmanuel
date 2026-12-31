import * as path from 'path';
import {
  evaluateNewsPublicationTiming,
  isNewsArticlePubliclyVisible,
  normalizeNewsDate,
  normalizeNewsRecord,
  resolveNewsCategoryFromSlug,
} from '../src/utils/newsNormalization.js';

function formatDate(val: any): string {
  if (!val) return new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  if (typeof val === 'string') return val.trim();
  let ms = 0;
  if (typeof val.toMillis === 'function') ms = val.toMillis();
  else if (typeof val.toDate === 'function') ms = val.toDate().getTime();
  else if (typeof val === 'object') {
    if ('seconds' in val) ms = val.seconds * 1000;
    else if ('_seconds' in val) ms = val._seconds * 1000;
  } else if (typeof val === 'number') ms = val;

  if (ms > 0) {
    return new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  }
  return String(val);
}

function formatIsoDate(val: any): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (!isNaN(parsed)) return new Date(parsed).toISOString();
  }
  let ms = 0;
  if (typeof val.toMillis === 'function') ms = val.toMillis();
  else if (typeof val.toDate === 'function') ms = val.toDate().getTime();
  else if (typeof val === 'object') {
    if ('seconds' in val) ms = val.seconds * 1000;
    else if ('_seconds' in val) ms = val._seconds * 1000;
  } else if (typeof val === 'number') ms = val;

  if (ms > 0) return new Date(ms).toISOString();
  return new Date().toISOString();
}

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/g;

export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(LONE_SURROGATE_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeDecodeSlug(raw: string): string {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw).replace(CONTROL_CHAR_RE, '').replace(LONE_SURROGATE_RE, '');
  } catch {
    return String(raw).replace(CONTROL_CHAR_RE, '').replace(LONE_SURROGATE_RE, '');
  }
}

export function safeUrl(
  raw: unknown,
  opts: { allowRelative?: boolean; fallback?: string } = {}
): string {
  const allowRelative = opts.allowRelative ?? true;
  const fallback = opts.fallback ?? '';
  if (typeof raw !== 'string') return fallback;

  const trimmed = raw.trim().replace(CONTROL_CHAR_RE, '');
  if (!trimmed) return fallback;

  // Reject protocol-relative URLs (//evil.com) and backslash variants (/\evil.com, \evil.com)
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) return fallback;

  if (allowRelative) {
    if (trimmed.startsWith('#')) {
      return /^#[^\s<>"'\\]*$/.test(trimmed) ? trimmed : fallback;
    }
    if (trimmed.startsWith('/')) {
      // Permit single-slash relative paths without whitespace, angle brackets, quotes, or backslashes
      return /[\s<>"'\\]/.test(trimmed) ? fallback : trimmed;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return fallback;
    }
    if (parsed.username || parsed.password) {
      return fallback;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

export function safeJsonForScript(obj: unknown): string {
  const cleanLd = sanitizeJsonLdObject(obj);
  return JSON.stringify(cleanLd, null, 2)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function replaceSafe(source: string, pattern: RegExp | string, replacement: string): string {
  return source.replace(pattern as any, () => replacement);
}

function safeTruncateCodePoints(str: string, maxLen: number): string {
  const clean = String(str || '').replace(LONE_SURROGATE_RE, '');
  const codePoints = Array.from(clean);
  if (codePoints.length <= maxLen) return clean;
  const targetLen = Math.max(0, maxLen - 3);
  const slice = codePoints.slice(0, targetLen).join('');
  const lastSpace = slice.lastIndexOf(' ');
  const minWordBreak = Math.floor(maxLen * 0.4);
  const result = lastSpace > minWordBreak ? slice.slice(0, lastSpace) : slice;
  return result.replace(LONE_SURROGATE_RE, '').trimEnd() + '...';
}

function formatInlineFormatting(escapedText: string): string {
  // Input MUST already be HTML-escaped so raw tags cannot become executable HTML.
  // Split out code spans first so bold/italic regexes never mutate content inside <code>.
  const parts = escapedText.split(/(`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        const code = part.slice(1, -1);
        return `<code style="background-color: #f1f5f9; padding: 0.1rem 0.35rem; border-radius: 4px; font-size: 0.92em;">${code}</code>`;
      }
      return part
        .replace(/\*\*([^\n*]+?)\*\*/g, (_m, bold) => `<strong>${bold}</strong>`)
        .replace(/__([^\n_]+?)__/g, (_m, bold) => `<strong>${bold}</strong>`)
        .replace(/\*([^\n*]+?)\*/g, (_m, italic) => `<em>${italic}</em>`);
    })
    .join('');
}

function renderInlineMarkdown(rawText: string): string {
  if (!rawText) return '';
  const clean = rawText.replace(LONE_SURROGATE_RE, '');
  // Match Markdown links [label](url) (ignoring image prefix handled cleanly)
  const linkRe = /(!?)\[([^\]]+)\]\(([^)\s]+)\)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRe.exec(clean)) !== null) {
    const [full, bang, rawLabel, rawHref] = match;
    if (match.index > lastIndex) {
      result += formatInlineFormatting(escapeHtml(clean.slice(lastIndex, match.index)));
    }
    const labelHtml = formatInlineFormatting(escapeHtml(rawLabel));
    const validatedHref = safeUrl(rawHref, { allowRelative: true, fallback: '' });

    if (bang === '!') {
      // Do not emit raw untrusted inline <img> tags in SSR fallback; preserve safe alt text
      result += labelHtml;
    } else if (validatedHref) {
      const isExternal = validatedHref.startsWith('http://') || validatedHref.startsWith('https://');
      const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
      result += `<a href="${escapeHtml(validatedHref)}" style="color: #2563eb; text-decoration: underline;"${attrs}>${labelHtml}</a>`;
    } else {
      // Unsafe link scheme (e.g., javascript:, data:, vbscript:) -> inert escaped text
      result += labelHtml;
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < clean.length) {
    result += formatInlineFormatting(escapeHtml(clean.slice(lastIndex)));
  }

  return result;
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitMarkdownTableRow(trimmed);
  return cells.length >= 1 && cells.every(c => /^:?-{3,}:?$/.test(c));
}

export function renderMarkdownToHtml(markdown: string): string {
  if (!markdown) return '';

  const lines = markdown.replace(/\r\n/g, '\n').replace(LONE_SURROGATE_RE, '').split('\n');
  const htmlBlocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Headings
    const h3 = trimmed.match(/^###\s+(.+)$/);
    if (h3) {
      htmlBlocks.push(`<h3 style="font-size: 1.25rem; font-weight: 800; margin-top: 1.5rem; margin-bottom: 0.75rem; color: #0f172a;">${renderInlineMarkdown(h3[1])}</h3>`);
      i++;
      continue;
    }
    const h2 = trimmed.match(/^##\s+(.+)$/);
    if (h2) {
      htmlBlocks.push(`<h2 style="font-size: 1.5rem; font-weight: 800; margin-top: 2rem; margin-bottom: 1rem; color: #0f172a;">${renderInlineMarkdown(h2[1])}</h2>`);
      i++;
      continue;
    }
    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h1) {
      htmlBlocks.push(`<h1 style="font-size: 1.875rem; font-weight: 900; margin-top: 2rem; margin-bottom: 1rem; color: #0f172a;">${renderInlineMarkdown(h1[1])}</h1>`);
      i++;
      continue;
    }

    // Markdown pipe tables
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitMarkdownTableRow(trimmed);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        bodyRows.push(splitMarkdownTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers
        .map(h => `<th style="border: 1px solid #cbd5e1; padding: 0.6rem 0.75rem; text-align: left; background-color: #f8fafc; font-weight: 700;">${renderInlineMarkdown(h)}</th>`)
        .join('')}</tr></thead>`;
      const tbody = bodyRows.length
        ? `<tbody>${bodyRows
            .map(row => `<tr>${row
              .map(cell => `<td style="border: 1px solid #cbd5e1; padding: 0.6rem 0.75rem; text-align: left;">${renderInlineMarkdown(cell)}</td>`)
              .join('')}</tr>`)
            .join('')}</tbody>`
        : '';
      htmlBlocks.push(`<table style="width: 100%; border-collapse: collapse; margin: 1.5rem 0; font-size: 0.95rem; color: #334155;">${thead}${tbody}</table>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*]\s+/, '');
        items.push(`<li style="margin-bottom: 0.5rem; line-height: 1.6;">${renderInlineMarkdown(itemText)}</li>`);
        i++;
      }
      htmlBlocks.push(`<ul style="margin-top: 1rem; margin-bottom: 1rem; padding-left: 1.5rem; list-style-type: disc;">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push(`<li style="margin-bottom: 0.5rem; line-height: 1.6;">${renderInlineMarkdown(itemText)}</li>`);
        i++;
      }
      htmlBlocks.push(`<ol style="margin-top: 1rem; margin-bottom: 1rem; padding-left: 1.5rem; list-style-type: decimal;">${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (accumulate consecutive plain lines until blank line or block start)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrimmed = cur.trim();
      if (!curTrimmed) break;
      if (
        paraLines.length > 0 &&
        (/^#{1,3}\s+/.test(curTrimmed) ||
          /^\s*[-*]\s+/.test(cur) ||
          /^\s*\d+\.\s+/.test(cur) ||
          (curTrimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])))
      ) {
        break;
      }
      paraLines.push(renderInlineMarkdown(curTrimmed));
      i++;
    }
    htmlBlocks.push(`<p style="margin-bottom: 1.25rem; line-height: 1.8; font-size: 1.125rem; color: #334155;">${paraLines.join('<br/>')}</p>`);
  }

  return htmlBlocks.join('\n');
}

export interface SeoInjectionResult {
  html: string;
  statusCode: number;
  isNotFound: boolean;
}

// High-performance bounded SEO injection cache to prevent unbounded memory growth
const seoCache = new Map<string, { html: string; statusCode: number; isNotFound: boolean; timestamp: number; expiresAt: number }>();
const SEO_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache for live 200 responses
const SEO_NOT_FOUND_CACHE_TTL_MS = 5 * 60 * 1000; // 5-minute cache for missing 404 routes (scheduled/future items bypass cache)
export const MAX_SEO_CACHE_ENTRIES = 200;
const SEO_TIMEOUT_SENTINEL = Symbol('SEO_TIMEOUT');

export function getSeoCacheSize(): number {
  return seoCache.size;
}

function setSeoCacheEntry(key: string, entry: { html: string; statusCode: number; isNotFound: boolean; timestamp: number; expiresAt: number }) {
  if (seoCache.size >= MAX_SEO_CACHE_ENTRIES && !seoCache.has(key)) {
    const oldestKey = seoCache.keys().next().value;
    if (oldestKey !== undefined) seoCache.delete(oldestKey);
  }
  seoCache.set(key, entry);
}

export function clearSeoCache(slugOrPath?: string) {
  if (slugOrPath) {
    const raw = slugOrPath.trim();
    const clean = raw.startsWith('/') ? raw : `/news/${raw}`;
    seoCache.delete(clean);
    seoCache.delete(clean.replace(/\/+$/, ''));
    seoCache.delete('/news');
    seoCache.delete('/');
  } else {
    seoCache.clear();
  }
}

function withTimeoutOrSentinel<T>(promise: Promise<T>, timeoutMs: number): Promise<T | typeof SEO_TIMEOUT_SENTINEL> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<typeof SEO_TIMEOUT_SENTINEL>((resolve) => {
      timer = setTimeout(() => resolve(SEO_TIMEOUT_SENTINEL), timeoutMs);
    })
  ]);
}

function sanitizeWellFormedText(str: string): string {
  if (!str) return '';
  return str
    // Remove HTML tags
    .replace(/<[^>]*>/g, ' ')
    // Remove markdown links & images
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    // Remove markdown headers (#, ##, ###)
    .replace(/^#+\s+/gm, '')
    .replace(/\n#+\s+/g, ' ')
    // Remove bold, italic, strikethrough (**, *, __, _, ~~)
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    // Remove blockquotes and code blocks
    .replace(/^\s*>\s+/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    // Convert newlines, tabs, and multiple whitespace to single space
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    // Strip orphaned high and low UTF-16 surrogates
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .trim();
}

function safeTruncateUnicode(str: string, maxLen: number): string {
  const clean = sanitizeWellFormedText(str);
  if (!clean) return '';

  const codePoints = Array.from(clean);
  if (codePoints.length <= maxLen) return clean;

  const targetLen = Math.max(10, maxLen - 3);
  const slice = codePoints.slice(0, targetLen).join('').trim();

  const lastSpace = slice.lastIndexOf(' ');
  const result = (lastSpace > Math.floor(maxLen * 0.4)) ? slice.slice(0, lastSpace).trim() : slice;

  return result.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').trim() + '...';
}

function sanitizeJsonLdObject(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    return obj.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  }
  if (Array.isArray(obj)) {
    return obj.map(sanitizeJsonLdObject);
  }
  if (typeof obj === 'object') {
    const sanitized: any = {};
    for (const [key, val] of Object.entries(obj)) {
      sanitized[key] = sanitizeJsonLdObject(val);
    }
    return sanitized;
  }
  return obj;
}

function formatSeoDescription(text: string, fallbackTopic?: string): string {
  let clean = sanitizeWellFormedText(text);
  if (!clean || clean.length < 90) {
    clean = `${clean ? clean + '. ' : ''}Get verified ${fallbackTopic || 'admission'} updates, cutoff marks, screening alerts, and preparation intelligence on CampusAI Nigeria.`;
  }
  return safeTruncateUnicode(clean, 158);
}

export async function injectSEOWithStatus(
  html: string,
  reqPath: string,
  adminDb: any,
  dbInstance?: any,
  timeoutMs: number = 3500
): Promise<SeoInjectionResult> {
  const rawPath = reqPath ? reqPath.split('?')[0] : '/';
  const cleanPath = rawPath === '/' ? '' : rawPath.replace(/\/+$/, '');
  const cacheKey = cleanPath || '/';

  const nowMs = Date.now();
  const cached = seoCache.get(cacheKey);
  if (cached && nowMs < cached.expiresAt) {
    return { html: cached.html, statusCode: cached.statusCode, isNotFound: cached.isNotFound };
  }

  const state: { isDegraded: boolean; skipCache?: boolean; nextPublishAtMs?: number } = { isDegraded: false };
  const resultPromise = generateInjectedSEO(html, reqPath, adminDb, dbInstance, state)
    .catch((err) => {
      console.error("[SEO Injection Error]", err);
      state.isDegraded = true;
      return {
        html: generateFastSEOFallback(html, reqPath),
        statusCode: 200,
        isNotFound: false,
      };
    });

  // Race DB queries against timeout; NEVER cache timeout or error-degraded fallback HTML
  const result = await withTimeoutOrSentinel(resultPromise, timeoutMs);
  if (result === SEO_TIMEOUT_SENTINEL) {
    return {
      html: generateFastSEOFallback(html, reqPath),
      statusCode: 200,
      isNotFound: false,
    };
  }
  if (!state.isDegraded && !state.skipCache) {
    const cacheNow = Date.now();
    let ttl = result.isNotFound ? SEO_NOT_FOUND_CACHE_TTL_MS : SEO_CACHE_TTL_MS;
    if (result.isNotFound && state.nextPublishAtMs && state.nextPublishAtMs > cacheNow) {
      ttl = Math.min(ttl, state.nextPublishAtMs - cacheNow);
    }
    if (ttl > 0) {
      setSeoCacheEntry(cacheKey, {
        html: result.html,
        statusCode: result.statusCode,
        isNotFound: result.isNotFound,
        timestamp: cacheNow,
        expiresAt: cacheNow + ttl,
      });
    }
  }
  return result;
}

export async function injectSEO(
  html: string,
  reqPath: string,
  adminDb: any,
  dbInstance?: any,
  timeoutMs: number = 3500
): Promise<string> {
  const result = await injectSEOWithStatus(html, reqPath, adminDb, dbInstance, timeoutMs);
  return result.html;
}

function getCustomImageUrlForPath(path: string, siteDomain: string): string {
  const clean = path.replace(/\/+$/, '') || '/';
  if (clean === '/') return `${siteDomain}/assets/aistudio/20260926_064311_0000_ae959d53.png`;
  if (clean === '/calculator') return `${siteDomain}/assets/aistudio/20260926_165355_0000_6b1fccc4.png`;
  if (clean === '/login') return `${siteDomain}/assets/aistudio/20260926_170625_0000_4d51196b.png`;
  if (clean === '/news') return `${siteDomain}/assets/aistudio/Ui_20260926_172502_0000_942cd741.png`;
  if (clean === '/admission-2026-summary' || clean === '/admission-summary' || clean === '/admission-report') {
    return `${siteDomain}/assets/aistudio/Ui_20260926_172731_0000_22824e3e.png`;
  }
  if (clean === '/cutoff-calculator') return `${siteDomain}/assets/aistudio/Ui_20260926_172809_0000_bdd29de8.png`;
  if (clean === '/directory') return `${siteDomain}/assets/aistudio/Ui_20260926_172848_0000_dafc826e.png`;
  if (clean.endsWith('-aggregate-calculator')) {
    const s = clean.replace(/^\//, '').replace(/-aggregate-calculator$/, '').toLowerCase();
    if (s === 'unilag') return `${siteDomain}/assets/aistudio/Ui_20260926_170816_0000_46783bf5.png`;
    if (s === 'ui') return `${siteDomain}/assets/aistudio/Ui_20260926_170925_0000_628937b8.png`;
    if (s === 'lasu') return `${siteDomain}/assets/aistudio/Ui_20260926_171331_0000_cf11025e.png`;
    if (s === 'oau') return `${siteDomain}/assets/aistudio/Ui_20260926_171546_0000_09e29f43.png`;
    if (s === 'uniben') return `${siteDomain}/assets/aistudio/Ui_20260926_172043_0000_8d488f73.png`;
    if (s === 'futa') return `${siteDomain}/assets/aistudio/Ui_20260926_172247_0000_74ebec34.png`;
    if (s === 'funaab') return `${siteDomain}/assets/aistudio/Ui_20260926_172328_0000_856260b2.png`;
    return `${siteDomain}/assets/aistudio/20260926_165355_0000_6b1fccc4.png`;
  }
  return `${siteDomain}/assets/aistudio/20260926_064311_0000_ae959d53.png`;
}

export function generateFastSEOFallback(html: string, reqPath: string): string {
  const siteDomain = "https://campusai.com.ng";
  const rawPath = reqPath ? reqPath.split('?')[0] : '/';
  const cleanPath = rawPath === '/' ? '' : rawPath.replace(/\/+$/, '');
  const canonical = `${siteDomain}${cleanPath || '/'}`;

  let title = "2027 JAMB & 2026/2027 Aggregate Calculator | CampusAI";
  let description = "Nigeria's premier academic platform: 2027 JAMB CBT simulator, 2026/2027 university aggregate calculators, cutoff marks, syllabus explorer, and admission studio.";
  let h1Text = "2027 JAMB Prep & 2026/2027 Admission Intelligence Portal";
  let imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
  let isArticle = false;

  if (cleanPath.startsWith('/news/')) {
    const rawSlug = cleanPath.slice('/news/'.length);
    const slug = rawSlug && !rawSlug.includes('/') ? safeDecodeSlug(rawSlug).trim() : '';
    const resolvedCategory = slug ? resolveNewsCategoryFromSlug(slug) : null;

    if (resolvedCategory) {
      isArticle = false;
      title = `${resolvedCategory.meta.title} | CampusAI.ng`;
      description = formatSeoDescription(resolvedCategory.meta.description);
      h1Text = `${resolvedCategory.headingName} News & Official Bulletins`;
      imageUrl = `${siteDomain}/assets/aistudio/Ui_20260926_172502_0000_942cd741.png`;
    } else {
      isArticle = true;
      const formattedTitle = slug
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, c => c.toUpperCase())
        .replace(/\bJamb\b/g, 'JAMB')
        .replace(/\bUtme\b/g, 'UTME')
        .replace(/\bUnilag\b/g, 'UNILAG')
        .replace(/\bLasu\b/g, 'LASU')
        .replace(/\bCbt\b/g, 'CBT')
        .replace(/\bJupeb\b/g, 'JUPEB')
        .replace(/\bFuotuoke\b/g, 'FUOTUOKE')
        .replace(/\bOau\b/g, 'OAU')
        .replace(/\bUi\b/g, 'UI')
        .replace(/\bFuta\b/g, 'FUTA');

      title = `${formattedTitle} | CampusAI News`;
      description = formatSeoDescription(`Read verified updates on ${formattedTitle}. Latest JAMB cut-offs, screening alerts, and admission guidance on CampusAI Nigeria.`, formattedTitle);
      h1Text = formattedTitle;
      imageUrl = `${siteDomain}/api/article-image?slug=${encodeURIComponent(slug)}`;
    }
  } else if (cleanPath === '/calculator') {
    title = "Official 2026/2027 JAMB & University Aggregate Calculator | CampusAI";
    description = "Calculate your 2026/2027 university aggregate score automatically. Supports UNILAG, LASU, UI, OAU, UNIBEN, FUTA, and all accredited Nigerian institutions.";
    h1Text = "Official 2026/2027 JAMB & University Aggregate Calculator";
    imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
  } else if (cleanPath === '/admission-2026-summary' || cleanPath === '/admission-summary' || cleanPath === '/admission-report') {
    title = "2026/2027 Admission Cycle Review & 2027 Forecast Blueprint | CampusAI";
    description = "Investigative review of the 2026 admission exercise: 16-year age policy reversal, JAMB CAPS automation, catchment quotas, and an actionable roadmap for 2027 aspirants.";
    h1Text = "Nigeria University Admission 2026/2027 Summary & 2027 Forecast";
    imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
    isArticle = true;
  } else if (cleanPath.endsWith('-aggregate-calculator')) {
    const schoolSlug = safeDecodeSlug(cleanPath.replace(/^\//, '').replace(/-aggregate-calculator$/, '')).toUpperCase();
    title = `${schoolSlug} Aggregate Calculator 2026/2027 | CampusAI`;
    description = `Calculate your 2026/2027 ${schoolSlug} post-UTME screening aggregate score automatically using verified institutional admission weighting formulas.`;
    h1Text = `${schoolSlug} Aggregate Score Calculator 2026/2027`;
    imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
  }

  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  const safeCanonical = escapeHtml(safeUrl(canonical, { allowRelative: false, fallback: `${siteDomain}/` }));
  const safeImageUrl = escapeHtml(safeUrl(imageUrl, { allowRelative: false, fallback: `${siteDomain}/assets/aistudio/20260926_064311_0000_ae959d53.png` }));
  const safeH1 = escapeHtml(h1Text);

  // Ensure canonical tag is strictly updated regardless of existing attributes
  let output = html.replace(/<link[^>]*rel=["']?canonical["']?[^>]*\/?>/gi, '');
  output = output.replace(/<title[^>]*>.*?<\/title>/gi, '');
  output = output.replace(/<meta[^>]*name=["']description["'][^>]*\/?>/gi, '');
  output = output.replace(/<meta[^>]*property=["']og:[^"']*["'][^>]*\/?>/gi, '');
  output = output.replace(/<meta[^>]*name=["']twitter:[^"']*["'][^>]*\/?>/gi, '');

  const fallbackMeta = `
  <title data-rh="true">${safeTitle}</title>
  <meta data-rh="true" name="description" content="${safeDescription}">
  <link data-rh="true" rel="canonical" href="${safeCanonical}">
  <meta data-rh="true" property="og:type" content="${isArticle ? 'article' : 'website'}">
  <meta data-rh="true" property="og:site_name" content="CampusAI Nigeria">
  <meta data-rh="true" property="og:title" content="${safeTitle}">
  <meta data-rh="true" property="og:description" content="${safeDescription}">
  <meta data-rh="true" property="og:url" content="${safeCanonical}">
  <meta data-rh="true" property="og:image" content="${safeImageUrl}">
  <meta data-rh="true" property="og:image:secure_url" content="${safeImageUrl}">
  <meta data-rh="true" property="og:image:type" content="image/png">
  <meta data-rh="true" property="og:image:width" content="1200">
  <meta data-rh="true" property="og:image:height" content="630">
  <meta data-rh="true" name="twitter:card" content="summary_large_image">
  <meta data-rh="true" name="twitter:title" content="${safeTitle}">
  <meta data-rh="true" name="twitter:description" content="${safeDescription}">
  <meta data-rh="true" name="twitter:image" content="${safeImageUrl}">
  `;

  output = replaceSafe(output, '</head>', `${fallbackMeta}\n</head>`);

  // Inject semantic h1 and main article wrapper into root if rendering news fallback
  if (cleanPath.startsWith('/news/') && h1Text) {
    const fallbackArticleHtml = `
      <article style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, sans-serif;">
        <div style="margin-bottom: 20px;">
          <a href="${siteDomain}/news" style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.08em; color: #2563eb; text-decoration: none;">← Return to Admissions News Feed</a>
        </div>
        <h1 style="font-size: 2.25rem; font-weight: 900; color: #0f172a; margin-bottom: 16px; line-height: 1.25;">${safeH1}</h1>
        <p style="font-size: 1.125rem; color: #475569; line-height: 1.7; margin-bottom: 24px;">${safeDescription}</p>
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px; margin-bottom: 24px;">
          <p style="color: #334155; line-height: 1.7;">Official institutional update. Verified by CampusAI Nigeria Academic Intelligence Desk. Practice CBT past questions, check cut-off marks, and verify screening requirements.</p>
        </div>
        <p><a href="${siteDomain}/calculator" style="color: #2563eb; font-weight: 700; text-decoration: none;">Calculate Your 2026/2027 Aggregate Score →</a></p>
      </article>
    `;
    output = replaceSafe(output, /<div id="root">[\s\S]*<\/div>(?=\s*<script)/i, `<div id="root">\n${fallbackArticleHtml}\n</div>`);
  }

  return output;
}

async function generateInjectedSEO(
  html: string,
  reqPath: string,
  adminDb: any,
  dbInstance?: any,
  state: { isDegraded: boolean; skipCache?: boolean; nextPublishAtMs?: number } = { isDegraded: false }
): Promise<SeoInjectionResult> {
  const siteDomain = "https://campusai.com.ng";
  const rawPath = reqPath ? reqPath.split('?')[0] : '/';
  const cleanPath = rawPath === '/' ? '' : rawPath.replace(/\/+$/, '');
  const canonical = `${siteDomain}${cleanPath || '/'}`;

  let title = "2027 JAMB & 2026/2027 Aggregate Calculator | CampusAI";
  let description = "Prepare for JAMB 2027, calculate your 2026/2027 university aggregate score, check departmental cut-off marks, and verify Nigerian admission requirements.";
  let imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
  let isArticle = false;
  let articleAuthor = "Emmanuel Iweh";
  let articleSection = "JAMB News";
  let publishedTimeIso = new Date().toISOString();
  let modifiedTimeIso = new Date().toISOString();
  let jsonLd: any = null;
  let serverBodyHtml = '';
  let statusCode = 200;
  let isNotFound = false;
  let isNoIndex = false;

  if (cleanPath.startsWith('/news/')) {
    const rawRemainder = cleanPath.slice('/news/'.length);
    const hasExtraSegments = !rawRemainder || rawRemainder.includes('/');
    const slug = !hasExtraSegments ? safeDecodeSlug(rawRemainder).trim() : '';
    const resolvedCategory = slug ? resolveNewsCategoryFromSlug(slug) : null;

    if (resolvedCategory) {
      isArticle = false;
      statusCode = 200;
      isNotFound = false;
      isNoIndex = false;
      title = `${resolvedCategory.meta.title} | CampusAI.ng`;
      description = formatSeoDescription(resolvedCategory.meta.description);
      imageUrl = `${siteDomain}/assets/aistudio/Ui_20260926_172502_0000_942cd741.png`;
      jsonLd = {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "name": `${resolvedCategory.headingName} News & Official Bulletins`,
        "url": canonical,
        "description": description,
      };
      serverBodyHtml = `
        <section style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, sans-serif;">
          <div style="margin-bottom: 20px;">
            <a href="${siteDomain}/news" style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.08em; color: #2563eb; text-decoration: none;">← Return to Admissions News Feed</a>
          </div>
          <h1 style="font-size: 2.25rem; font-weight: 900; color: #0f172a; margin-bottom: 12px;">${escapeHtml(resolvedCategory.headingName)} News &amp; Official Bulletins</h1>
          <p style="font-size: 1rem; color: #475569; line-height: 1.6;">${escapeHtml(resolvedCategory.meta.description)}</p>
        </section>
      `;
    } else if (!slug || hasExtraSegments) {
      isArticle = false;
      statusCode = 404;
      isNotFound = true;
      isNoIndex = true;
    } else {
      try {
        let docData: any = null;
        const lowerSlug = slug.toLowerCase();

        if (adminDb) {
          try {
            const docRef = adminDb.collection('news').doc(slug);
            const docSnap = await docRef.get();
            if (docSnap.exists) {
              docData = { id: docSnap.id || slug, ...docSnap.data() };
            } else {
              const slugCandidates = lowerSlug !== slug ? [slug, lowerSlug] : [slug];
              for (const candidate of slugCandidates) {
                const snap = await adminDb.collection('news').where('slug', '==', candidate).limit(1).get();
                if (!snap.empty) {
                  docData = { id: snap.docs[0].id || slug, ...snap.docs[0].data() };
                  break;
                }
              }
              if (!docData) {
                const idSnap = await adminDb.collection('news').where('id', '==', slug).limit(1).get();
                if (!idSnap.empty) {
                  docData = { id: idSnap.docs[0].id || slug, ...idSnap.docs[0].data() };
                }
              }
            }
          } catch (e) {
            state.isDegraded = true;
            console.warn("[SEO] AdminDb lookup failed:", e);
          }
        }

        if (!docData && dbInstance) {
          try {
            const { doc, getDoc, collection, query, where, limit, getDocs } = await import('firebase/firestore');
            const docRef = doc(dbInstance, 'news', slug);
            const docSnap = await getDoc(docRef);
            if (docSnap.exists()) {
              docData = { id: docSnap.id || slug, ...docSnap.data() };
            } else {
              const slugCandidates = lowerSlug !== slug ? [slug, lowerSlug] : [slug];
              for (const candidate of slugCandidates) {
                const q = query(collection(dbInstance, 'news'), where('slug', '==', candidate), limit(1));
                const querySnap = await getDocs(q);
                if (!querySnap.empty) {
                  docData = { id: querySnap.docs[0].id || slug, ...querySnap.docs[0].data() };
                  break;
                }
              }
              if (!docData) {
                const qId = query(collection(dbInstance, 'news'), where('id', '==', slug), limit(1));
                const idSnap = await getDocs(qId);
                if (!idSnap.empty) {
                  docData = { id: idSnap.docs[0].id || slug, ...idSnap.docs[0].data() };
                }
              }
            }
          } catch (e) {
            state.isDegraded = true;
            console.warn("[SEO] DbInstance lookup failed:", e);
          }
        }

        // Enforce public visibility (isLive, draft/pending/archived status, future date, and scheduled publishAt)
        const now = Date.now();
        const normalizedDoc = docData
          ? normalizeNewsRecord(docData, { fallbackId: slug, defaultIsLive: true })
          : null;
        if (normalizedDoc && !isNewsArticlePubliclyVisible(normalizedDoc, { now })) {
          const timing = evaluateNewsPublicationTiming(normalizedDoc, now);
          if (timing.isScheduledPending || timing.isFutureDate) {
            // Do not cache scheduled/future-dated 404 responses so becoming due immediately resolves 200
            const publishAtParsed = normalizeNewsDate(normalizedDoc.publishAt).timestampMs;
            if (publishAtParsed > now) {
              state.nextPublishAtMs = publishAtParsed;
            }
            state.skipCache = true;
          }
          docData = null;
        }

        if (!docData && state.isDegraded) {
          // Transient DB error/degradation: serve uncached fallback instead of false 404
          return {
            html: generateFastSEOFallback(html, reqPath),
            statusCode: 200,
            isNotFound: false,
          };
        }

        if (docData && normalizedDoc) {
          isArticle = true;
          statusCode = 200;
          isNotFound = false;
          isNoIndex = false;
          const articleTitle = docData.title || normalizedDoc.title || "Admission News Update";
          const articleExcerpt = docData.excerpt || docData.description || description;
          const articleBody = docData.fullContent || docData.content || docData.body || articleExcerpt;
          articleAuthor = docData.author || "Emmanuel Iweh";
          articleSection = normalizedDoc.category || docData.category || "JAMB News";
          const effectivePubDateVal = docData.publishAt || docData.date || docData.publishDate || docData.publishedAt || docData.createdAt;
          const pubDateStr = formatDate(effectivePubDateVal);
          publishedTimeIso = formatIsoDate(effectivePubDateVal);
          modifiedTimeIso = formatIsoDate(docData.updatedAt || effectivePubDateVal);

          title = `${articleTitle} | CampusAI News`;
          description = formatSeoDescription(articleExcerpt, articleTitle);

          let version = 1;
          const dateToUse = docData.updatedAt || docData.createdAt || docData.publishAt || docData.date;
          if (dateToUse) {
            if (typeof dateToUse.toMillis === 'function') version = dateToUse.toMillis();
            else if (typeof dateToUse.toDate === 'function') version = dateToUse.toDate().getTime();
            else {
              const parsed = new Date(dateToUse).getTime();
              if (!isNaN(parsed) && parsed > 0) version = parsed;
            }
          } else {
            let hash = 0;
            const s = slug || 'default';
            for (let i = 0; i < s.length; i++) {
              hash = ((hash << 5) - hash) + s.charCodeAt(i);
              hash |= 0;
            }
            version = Math.abs(hash);
          }

          imageUrl = `${siteDomain}/api/article-image?slug=${encodeURIComponent(slug)}&v=${version}`;

          const safeArticleTitle = escapeHtml(articleTitle);
          const safeArticleSection = escapeHtml(articleSection);
          const safePubDate = escapeHtml(pubDateStr);
          const safeArticleAuthor = escapeHtml(articleAuthor);
          const safeArticleExcerpt = escapeHtml(articleExcerpt);
          const safeArticleImageUrl = escapeHtml(safeUrl(imageUrl, { allowRelative: false }));
          const safeSourceUrl = safeUrl(docData.sourceUrl, { allowRelative: false, fallback: '' });
          const safeViews = typeof docData.views === 'number' && Number.isFinite(docData.views)
            ? escapeHtml(docData.views.toLocaleString())
            : '';

          const renderedContent = renderMarkdownToHtml(String(articleBody || ''));

          jsonLd = {
            "@context": "https://schema.org",
            "@type": "NewsArticle",
            "mainEntityOfPage": {
              "@type": "WebPage",
              "@id": canonical
            },
            "headline": articleTitle,
            "description": description,
            "articleBody": articleBody,
            "image": [imageUrl],
            "datePublished": publishedTimeIso,
            "dateModified": modifiedTimeIso,
            "author": [{
              "@type": "Person",
              "name": articleAuthor,
              "url": siteDomain
            }],
            "publisher": {
              "@type": "Organization",
              "name": "CampusAI Nigeria",
              "url": siteDomain,
              "logo": {
                "@type": "ImageObject",
                "url": `${siteDomain}/favicon.ico.png`
              }
            }
          };

          serverBodyHtml = `
            <article id="server-news-article" style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, -apple-system, sans-serif; color: #0f172a; line-height: 1.6; background-color: #ffffff;">
              <div style="margin-bottom: 24px;">
                <a href="${siteDomain}/news" style="display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.1em; color: #2563eb; text-decoration: none;">
                  ← Return to Admissions News Feed
                </a>
              </div>

              <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 16px; font-size: 12px; font-weight: 700; color: #64748b;">
                <span style="background-color: #2563eb; color: #ffffff; padding: 4px 12px; border-radius: 9999px; text-transform: uppercase; font-size: 10px; letter-spacing: 0.08em; font-weight: 900;">${safeArticleSection}</span>
                <span>Published: ${safePubDate}</span>
                <span>•</span>
                <span>By <strong style="color: #0eb38c;">${safeArticleAuthor}</strong></span>
                ${safeViews ? `<span>•</span> <span>${safeViews} Reads</span>` : ''}
              </div>

              <h1 style="font-size: 2.25rem; font-weight: 900; line-height: 1.25; color: #1e293b; margin: 0 0 24px 0; letter-spacing: -0.02em;">
                ${safeArticleTitle}
              </h1>

              ${safeArticleImageUrl ? `
                <div style="margin-bottom: 32px; border-radius: 20px; overflow: hidden; max-height: 480px; box-shadow: 0 10px 25px -5px rgba(0,0,0,0.08);">
                  <img src="${safeArticleImageUrl}" alt="${safeArticleTitle}" style="width: 100%; height: auto; object-fit: cover; display: block;" />
                </div>
              ` : ''}

              ${articleExcerpt ? `
                <div style="font-size: 1.2rem; font-weight: 800; color: #1e293b; font-style: italic; border-left: 4px solid #2563eb; padding-left: 20px; margin-bottom: 32px; line-height: 1.6; background-color: #f8fafc; padding-top: 14px; padding-bottom: 14px; border-radius: 0 12px 12px 0;">
                  "${safeArticleExcerpt}"
                </div>
              ` : ''}

              <div class="article-content" style="font-size: 1.125rem; color: #334155; line-height: 1.8;">
                ${renderedContent}
              </div>

              ${safeSourceUrl ? `
                <div style="margin-top: 28px; font-size: 13px; font-weight: 600; color: #64748b;">
                  Official Source Reference: <a href="${escapeHtml(safeSourceUrl)}" target="_blank" rel="noopener noreferrer" style="color: #2563eb; text-decoration: underline;">${escapeHtml(safeSourceUrl)}</a>
                </div>
              ` : ''}

              <div style="margin-top: 48px; padding: 28px; background: linear-gradient(135deg, #eff6ff 0%, #f0fdf4 100%); border: 2px solid #bfdbfe; border-radius: 24px; text-align: center;">
                <h3 style="font-size: 1.35rem; font-weight: 900; color: #1e3a8a; margin: 0 0 8px 0; text-transform: uppercase;">Calculate Your 2026/2027 University Aggregate Score</h3>
                <p style="font-size: 0.95rem; font-weight: 600; color: #475569; margin: 0 0 20px 0; line-height: 1.5;">Check your admission chances across UNILAG, LASU, UI, OAU, FUTA, UNIBEN, and accredited Nigerian institutions with CampusAI's official formula engine.</p>
                <a href="${siteDomain}/calculator" style="display: inline-block; background-color: #2563eb; color: #ffffff; font-weight: 800; padding: 14px 28px; border-radius: 14px; text-decoration: none; font-size: 14px; text-transform: uppercase; letter-spacing: 0.05em; box-shadow: 0 4px 14px rgba(37,99,235,0.3);">
                  Calculate Aggregate Score Now →
                </a>
              </div>
            </article>
          `;
        } else {
          // Genuine 404: never invent or fabricate article content for unknown, unpublished, or scheduled slugs
          isArticle = false;
          statusCode = 404;
          isNotFound = true;
          isNoIndex = true;
        }
      } catch (err) {
        state.isDegraded = true;
        console.error("[SEO] Error fetching news item:", err);
      }
    }

    if (isNotFound) {
      isArticle = false;
      jsonLd = null;
      title = "Article Not Found | CampusAI News";
      description = "The requested CampusAI news article could not be found or is no longer publicly available. Browse verified Nigerian admission news on CampusAI.";
      imageUrl = `${siteDomain}/assets/aistudio/Ui_20260926_172502_0000_942cd741.png`;
      serverBodyHtml = `
        <section id="server-news-not-found" style="max-width: 720px; margin: 0 auto; padding: 48px 20px; font-family: 'Inter', system-ui, -apple-system, sans-serif; text-align: center; color: #0f172a;">
          <h1 style="font-size: 2rem; font-weight: 900; color: #0f172a; margin: 0 0 12px 0;">Article Not Found</h1>
          <p style="font-size: 1rem; color: #475569; line-height: 1.6; margin: 0 0 24px 0;">
            The requested news article does not exist, has not been published yet, or has been archived.
          </p>
          <a href="${siteDomain}/news" style="display: inline-block; background-color: #2563eb; color: #ffffff; font-weight: 800; padding: 12px 24px; border-radius: 12px; text-decoration: none; font-size: 14px;">
            ← Browse Verified Admissions News
          </a>
        </section>
      `;
    }
  } else if (cleanPath === '/cbt-simulator' || cleanPath === '/cbt' || cleanPath === '/study-hub' || cleanPath === '/target' || cleanPath === '/ai-coach') {
    title = "2027 JAMB CBT Exam Simulator & Study Hub | CampusAI";
    description = "Practice real JAMB CBT past questions for 2027, test time management, review AI answer explanations, and track your target admission score on CampusAI Nigeria.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("JAMB CBT Simulator")}&category=${encodeURIComponent("CBT Practice")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "JAMB CBT Exam Simulator 2027",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };
  } else if (cleanPath === '/cgpa-calculator' || cleanPath === '/cgpa') {
    title = "University & Polytechnic CGPA Calculator | CampusAI";
    description = "Multi-semester Nigerian higher education CGPA calculator. Forecast graduation class of degree, calculate semester GP, and track academic honors goals.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("CGPA Calculator")}&category=${encodeURIComponent("Academic Tools")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "CGPA Analytics Studio & GPA Planner",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };
  } else if (cleanPath === '/jamb-caps' || cleanPath === '/caps' || cleanPath === '/caps-portal') {
    title = "JAMB CAPS 2026/2027 Admission Status Tracker | CampusAI";
    description = "Check your 2026/2027 JAMB CAPS admission status, transfer approvals, O'Level upload verification, and marketplace offers across Nigerian tertiary institutions.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("JAMB CAPS Tracker")}&category=${encodeURIComponent("Admission Portal")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "JAMB CAPS 2026/2027 Admission Status Tracker",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };
  } else if (cleanPath === '/admission-checklist' || cleanPath === '/checklist') {
    title = "2026/2027 University Admission Document Checklist | CampusAI";
    description = "The complete list of required registration documents for Nigerian university clearance. Track O'Level results, birth certificates, and JAMB admission letters.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Admission Checklist")}&category=${encodeURIComponent("Admissions")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "2026/2027 Admission Document Checklist",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };
  } else if (cleanPath === '/admissions') {
    title = "2026/2027 Admissions Knowledge Base & Requirements | CampusAI";
    description = "Explore official JAMB 2026/2027 course requirements, UTME subject combinations, O'Level credits, and institution-specific special admission considerations.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Admissions Explorer")}&category=${encodeURIComponent("Course Requirements")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "2026/2027 Admissions Knowledge Base",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };
  } else if (cleanPath === '/discussions' || cleanPath === '/discussion-hub') {
    title = "Nigerian Student Admission Discussion Hub | CampusAI";
    description = "Join thousands of Nigerian candidates in our admissions forum. Discuss Post-UTME screening, share CBT strategies, and get verified school answers.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Discussion Hub")}&category=${encodeURIComponent("Community")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "name": "Nigerian Student Admission Discussions",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/universities' || cleanPath === '/directory') {
    title = "2026/2027 Institutional Gateways & Portal Directory | CampusAI";
    description = "Direct access to verified admission portals, screening dates, cutoffs, and departmental academic profiles for over 150 Nigerian higher institutions.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("University Directory")}&category=${encodeURIComponent("Portals")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "name": "Nigerian Higher Institution Directory",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/contact' || cleanPath === '/contact-us' || cleanPath === '/support') {
    title = "Contact Support & Academic Inquiries | CampusAI Nigeria";
    description = "Contact the CampusAI Nigeria academic support team. Inquire about JAMB preparation, university admissions, calculator formulas, and partnership.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Contact Support")}&category=${encodeURIComponent("Support")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "ContactPage",
      "name": "CampusAI Support & Contact",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/syllabus' || cleanPath.startsWith('/syllabus/')) {
    title = "Official 2026/2027 JAMB Syllabus & Outlines | CampusAI";
    description = "Access the complete, updated 2026/2027 JAMB syllabus for all subjects. Get detailed topics, recommended texts, and admission insights from CampusAI.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Syllabus Finder")}&category=${encodeURIComponent("CampusAI Tools")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "JAMB Syllabus Finder 2026/2027",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };
  } else if (cleanPath === '/result-slip' || cleanPath === '/result') {
    title = "JAMB Original Result Slip Printing Guide & Portal | CampusAI";
    description = "Step-by-step guidelines on how to print your original JAMB result slip from the e-Facility portal for university screening and clearance.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Result Slip Guide")}&category=${encodeURIComponent("CampusAI Tools")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "JAMB Original Result Slip Guide",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/status') {
    title = "System Status & Service Uptime Monitor | CampusAI Nigeria";
    description = "Check real-time system status and uptime for CampusAI Nigeria admission prediction engines, database sync, CBT simulator, and calculator nodes.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("System Status")}&category=${encodeURIComponent("CampusAI Platform")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "CampusAI System Status",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/dashboard') {
    title = "Student Admission Dashboard & 2027 Tracker | CampusAI";
    description = "Prepare for 2027 JAMB, monitor scores, university merit chances, and 2026 institutional benchmarks in real-time with AI insights on CampusAI.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("Student Dashboard")}&category=${encodeURIComponent("Admission Tracker")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "Student Admission Dashboard 2026/2027",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/terms' || cleanPath === '/terms-of-service') {
    title = "Terms of Service & Usage Agreement | CampusAI Nigeria";
    description = "Read CampusAI Nigeria official terms of service, platform usage rules, AI consultation guidelines, and user agreement for our academic tools and services.";
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "CampusAI Terms of Service",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/privacy' || cleanPath === '/privacy-policy' || cleanPath === '/calculator-privacy' || cleanPath === '/calculation-privacy') {
    title = "Privacy Policy & Student Data Protection | CampusAI Nigeria";
    description = "CampusAI Nigeria user data privacy policy, secure profile standards, cookie handling practices, and protection guidelines for Nigerian students.";
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "CampusAI Privacy Policy",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/cookies' || cleanPath === '/cookie-policy') {
    title = "Cookie Policy & Tracking Preferences | CampusAI Nigeria";
    description = "CampusAI Nigeria cookie policy, web analytics details, local storage usage, and privacy preference settings for academic exploration tools.";
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebPage",
      "name": "CampusAI Cookie Policy",
      "url": canonical,
      "description": description
    };
  } else if (cleanPath === '/news') {
    title = "2026/2027 JAMB & Admission News Hub | CampusAI";
    description = "Stay informed with real-time JAMB updates, university Post-UTME registration dates, cutoff marks, and admission news across Nigerian institutions.";
    imageUrl = `${siteDomain}/api/og-image?title=${encodeURIComponent("University News")}&category=${encodeURIComponent("Admission Updates")}`;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "name": "CampusAI Admissions News Feed",
      "url": canonical,
      "description": description
    };

    try {
      let newsItems: any[] = [];
      if (adminDb) {
        const newsCol = adminDb.collection('news');
        const snap = typeof newsCol.orderBy === 'function'
          ? await newsCol.orderBy('createdAt', 'desc').limit(20).get()
          : (typeof newsCol.limit === 'function' ? await newsCol.limit(20).get() : await newsCol.get());
        const now = Date.now();
        snap.forEach((doc: any) => {
          const rawData = doc.data();
          const normalized = normalizeNewsRecord({ id: doc.id, ...rawData }, { fallbackId: doc.id, defaultIsLive: true });
          if (isNewsArticlePubliclyVisible(normalized, { now })) {
            const rawTiming = evaluateNewsPublicationTiming(rawData, now);
            const sortMs =
              rawTiming.effectiveTimestampMs ||
              normalized.dateMs ||
              normalizeNewsDate(rawData?.createdAt).timestampMs ||
              0;
            newsItems.push({ ...normalized, _sortMs: sortMs });
          }
        });
        newsItems.sort((a, b) => (b._sortMs || 0) - (a._sortMs || 0));
        newsItems = newsItems.slice(0, 10);
      }
      if (newsItems.length > 0) {
        const listHtml = newsItems.map(item => {
          const itemSlug = encodeURIComponent(String(item.slug || item.id || ''));
          return `
          <div style="margin-bottom: 24px; padding: 20px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 16px;">
            <span style="font-size: 10px; font-weight: 800; text-transform: uppercase; background-color: #2563eb; color: #ffffff; padding: 3px 8px; border-radius: 9999px;">${escapeHtml(item.category || 'News')}</span>
            <h2 style="font-size: 1.25rem; font-weight: 800; margin: 12px 0 8px 0;">
              <a href="${siteDomain}/news/${itemSlug}" style="color: #0f172a; text-decoration: none;">${escapeHtml(item.title || '')}</a>
            </h2>
            <p style="font-size: 0.95rem; color: #475569; margin-bottom: 12px; line-height: 1.5;">${escapeHtml(item.excerpt || '')}</p>
            <a href="${siteDomain}/news/${itemSlug}" style="font-size: 12px; font-weight: 800; color: #2563eb; text-decoration: none;">Read Full Article →</a>
          </div>
        `;
        }).join('');

        serverBodyHtml = `
          <section style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, sans-serif;">
            <h1 style="font-size: 2rem; font-weight: 900; color: #0f172a; margin-bottom: 8px;">2026/2027 Admissions News &amp; Updates</h1>
            <p style="font-size: 1rem; color: #64748b; margin-bottom: 32px;">Verified news, cut-off marks, and Post-UTME screening updates for Nigerian Universities, Polytechnics, and Colleges.</p>
            ${listHtml}
          </section>
        `;
      }
    } catch (e) {
      state.isDegraded = true;
      console.warn("[SEO] Failed to pre-render news list:", e);
    }
  } else if (cleanPath === '/calculator') {
    title = "Official 2026/2027 JAMB & Aggregate Calculator | CampusAI";
    description = "Calculate your 2026/2027 university aggregate score automatically. Supports UNILAG, LASU, UI, OAU, UNIBEN, FUTA, and all accredited Nigerian institutions.";
    imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "JAMB & University Aggregate Calculator 2026/2027",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationalApplication",
      "operatingSystem": "All"
    };

    serverBodyHtml = `
      <section style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, sans-serif; text-align: center;">
        <h1 style="font-size: 2.25rem; font-weight: 900; color: #0f172a; margin-bottom: 12px;">2026/2027 JAMB &amp; University Aggregate Calculator</h1>
        <p style="font-size: 1.1rem; color: #475569; max-width: 600px; margin: 0 auto 32px auto; line-height: 1.6;">Calculate your admission chances for UNILAG, LASU, UI, OAU, FUTA, UNIBEN, and accredited Nigerian higher institutions instantly.</p>
        <div style="padding: 24px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 20px; text-align: left;">
          <h3 style="font-size: 1.2rem; font-weight: 800; color: #0f172a; margin-bottom: 12px;">Supported Institutional Formulas:</h3>
          <ul style="line-height: 1.8; color: #334155; font-size: 1rem; padding-left: 20px;">
            <li><strong>75:25 Point-Based Screening Formula</strong> (FUTA)</li>
            <li><strong>50:50 Composite Exam Formula</strong> (UI, UNIBEN, DELSU)</li>
            <li><strong>50:30:20 Weighted Screening Model</strong> (UNILAG, UNILORIN, FUTMinna)</li>
            <li><strong>60:40 Point Model & 10-Point Scales</strong> (LASU, FUOYE, OAU)</li>
            <li><strong>Catchment Area & Statutory ELDS Quota Assessment</strong></li>
          </ul>
        </div>
      </section>
    `;
  } else if (cleanPath === '/admission-2026-summary' || cleanPath === '/admission-summary' || cleanPath === '/admission-report') {
    title = "2026/2027 Admission Cycle Review & 2027 Forecast Blueprint | CampusAI";
    description = "Investigative review of the 2026 admission exercise: 16-year age policy reversal, JAMB CAPS automation, catchment quotas, and an actionable roadmap for 2027 aspirants.";
    imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
    isArticle = true;
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "Article",
      "headline": "Nigeria University Admission 2026/2027 Review & 2027 Forecast",
      "description": description,
      "image": [imageUrl],
      "author": {
        "@type": "Person",
        "name": "Emmanuel Iweh"
      },
      "publisher": {
        "@type": "Organization",
        "name": "CampusAI Nigeria",
        "logo": {
          "@type": "ImageObject",
          "url": `${siteDomain}/icon-192.png`
        }
      },
      "datePublished": "2026-10-17T08:00:00Z",
      "dateModified": new Date().toISOString()
    };

    serverBodyHtml = `
      <article style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, sans-serif;">
        <h1 style="font-size: 2.25rem; font-weight: 900; color: #0f172a; margin-bottom: 12px; line-height: 1.25;">Nigeria University Admission 2026/2027 Review &amp; 2027 Forecast</h1>
        <p style="font-size: 1.1rem; color: #475569; margin-bottom: 24px; line-height: 1.6;">A definitive investigative analysis of the 2026 Nigerian university admission exercise and the official roadmap for 2027 aspirants.</p>
        <div style="padding: 24px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 20px; margin-bottom: 24px;">
          <h3 style="font-size: 1.2rem; font-weight: 800; color: #0f172a; margin-bottom: 8px;">Key 2026 Admission Realities:</h3>
          <ul style="line-height: 1.8; color: #334155;">
            <li><strong>Official Admission Age Baseline:</strong> Formalized at 16 years by Education Minister Dr. Tunji Alausa (with 80% aggregate waiver for underage exceptional talents).</li>
            <li><strong>Central Admission Processing System (CAPS):</strong> 100% digital enforcement. Zero tolerance for unapproved off-portal university lists.</li>
            <li><strong>Statutory Federal Quota:</strong> 45% National Merit, 35% Catchment Area, 20% Educationally Less Developed States (ELDS).</li>
            <li><strong>Competitive Cutoff Benchmark:</strong> Medicine, Nursing, Law, and Tech cutoffs surged to record highs across first-choice federal universities.</li>
          </ul>
        </div>
        <p><a href="${siteDomain}/calculator" style="display: inline-block; background-color: #0284c7; color: #ffffff; padding: 12px 24px; border-radius: 12px; font-weight: 700; text-decoration: none;">Calculate Your 2026/2027 Aggregate Score →</a></p>
      </article>
    `;
  } else if (cleanPath.endsWith('-aggregate-calculator')) {
    const rawSchoolSlug = cleanPath.split('/').pop()?.replace("-aggregate-calculator", "") || '';
    const schoolSlug = safeDecodeSlug(rawSchoolSlug).toUpperCase();
    if (schoolSlug) {
      const safeSchoolSlug = escapeHtml(schoolSlug);
      title = `${schoolSlug} 2026/2027 Aggregate Calculator | CampusAI`;
      description = `Calculate your 2026/2027 ${schoolSlug} aggregate score and check your admission chances instantly. Use the official formula, cutoff marks, and catchment area rules for ${schoolSlug}.`;
      imageUrl = getCustomImageUrlForPath(cleanPath, siteDomain);
      jsonLd = {
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": `${schoolSlug} Aggregate Calculator 2026/2027`,
        "url": canonical,
        "description": description,
        "applicationCategory": "EducationalApplication",
        "operatingSystem": "All",
        "offers": {
          "@type": "Offer",
          "price": "0",
          "priceCurrency": "NGN"
        }
      };

      serverBodyHtml = `
        <section style="max-width: 820px; margin: 0 auto; padding: 32px 20px; font-family: 'Inter', system-ui, sans-serif; text-align: center;">
          <h1 style="font-size: 2.25rem; font-weight: 900; color: #0f172a; margin-bottom: 12px;">${safeSchoolSlug} Aggregate Calculator 2026/2027</h1>
          <p style="font-size: 1.1rem; color: #475569; max-width: 600px; margin: 0 auto 32px auto; line-height: 1.6;">Calculate your official 2026/2027 ${safeSchoolSlug} aggregate score using JAMB UTME, Post-UTME screening, and O'Level subject points.</p>
        </section>
      `;
    }
  } else {
    jsonLd = {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      "name": "CampusAI Nigeria",
      "url": canonical,
      "description": description,
      "applicationCategory": "EducationApplication",
      "operatingSystem": "All",
      "author": {
        "@type": "Person",
        "name": "Emmanuel Iweh"
      },
      "offers": {
        "@type": "Offer",
        "price": "0",
        "priceCurrency": "NGN"
      }
    };
  }

  // Formatting constraints (code-point-safe truncation before escaping so entities are never split)
  const cleanTitle = safeTruncateCodePoints(title, 70);
  const cleanDescription = safeTruncateCodePoints(description, 160);
  const safeImageUrlRaw = safeUrl(imageUrl, { allowRelative: false, fallback: `${siteDomain}/assets/aistudio/20260926_064311_0000_ae959d53.png` });
  const safeCanonicalRaw = safeUrl(canonical, { allowRelative: false, fallback: `${siteDomain}/` });

  const escTitle = escapeHtml(cleanTitle);
  const escDescription = escapeHtml(cleanDescription);
  const escAuthor = escapeHtml(articleAuthor);
  const escSection = escapeHtml(articleSection);
  const escCanonical = escapeHtml(safeCanonicalRaw);
  const escImageUrl = escapeHtml(safeImageUrlRaw);
  const escPubIso = escapeHtml(publishedTimeIso);
  const escModIso = escapeHtml(modifiedTimeIso);

  // Build complete dynamic Open Graph & Twitter meta tags block
  const imageType = (safeImageUrlRaw.endsWith('.jpg') || safeImageUrlRaw.endsWith('.jpeg'))
    ? 'image/jpeg'
    : safeImageUrlRaw.endsWith('.svg')
      ? 'image/svg+xml'
      : 'image/png';

  const metaTags = `
    <!-- Primary Page Metadata -->
    <title data-rh="true">${escTitle}</title>
    <meta data-rh="true" name="description" content="${escDescription}">
    <meta data-rh="true" name="keywords" content="JAMB 2027, JAMB 2026, aggregate calculator, cutoff marks 2026/2027, Nigerian university admission, Post-UTME updates, UNILAG, LASU, UI, OAU, FUTA, UNIBEN">
    <meta data-rh="true" name="author" content="${escAuthor}">
    <link data-rh="true" rel="canonical" href="${escCanonical}">

    <!-- Open Graph / Facebook / WhatsApp / Telegram / LinkedIn / Discord -->
    <meta data-rh="true" property="og:type" content="${isArticle ? 'article' : 'website'}">
    <meta data-rh="true" property="og:site_name" content="CampusAI Nigeria">
    <meta data-rh="true" property="og:title" content="${escTitle}">
    <meta data-rh="true" property="og:description" content="${escDescription}">
    <meta data-rh="true" property="og:image" content="${escImageUrl}">
    <meta data-rh="true" property="og:image:secure_url" content="${escImageUrl}">
    <meta data-rh="true" property="og:image:type" content="${imageType}">
    <meta data-rh="true" property="og:image:width" content="1200">
    <meta data-rh="true" property="og:image:height" content="630">
    <meta data-rh="true" property="og:image:alt" content="${escTitle}">
    <meta data-rh="true" property="og:url" content="${escCanonical}">
    <meta data-rh="true" property="og:locale" content="en_NG">
    ${isArticle ? `
    <meta data-rh="true" property="article:published_time" content="${escPubIso}">
    <meta data-rh="true" property="article:modified_time" content="${escModIso}">
    <meta data-rh="true" property="article:author" content="${escAuthor}">
    <meta data-rh="true" property="article:section" content="${escSection}">
    ` : ''}

    ${isNoIndex ? '<meta data-rh="true" name="robots" content="noindex, nofollow">' : ''}
    <!-- Twitter Card Tags -->
    <meta data-rh="true" name="twitter:card" content="summary_large_image">
    <meta data-rh="true" name="twitter:site" content="@CampusAI_NG">
    <meta data-rh="true" name="twitter:creator" content="@CampusAI_NG">
    <meta data-rh="true" name="twitter:title" content="${escTitle}">
    <meta data-rh="true" name="twitter:description" content="${escDescription}">
    <meta data-rh="true" name="twitter:image" content="${escImageUrl}">
    <meta data-rh="true" name="twitter:image:alt" content="${escTitle}">
  `;

  // Strip existing conflicting title, meta description, og:*, twitter:*, article:* and canonical tags
  html = html.replace(/<title[^>]*>.*?<\/title>/gi, '');
  html = html.replace(/<meta[^>]*name="description"[^>]*>/gi, '');
  html = html.replace(/<meta[^>]*property="og:[^"]*"[^>]*>/gi, '');
  html = html.replace(/<meta[^>]*name="twitter:[^"]*"[^>]*>/gi, '');
  html = html.replace(/<meta[^>]*property="twitter:[^"]*"[^>]*>/gi, '');
  html = html.replace(/<meta[^>]*property="article:[^"]*"[^>]*>/gi, '');
  html = html.replace(/<link[^>]*rel=["']?canonical["']?[^>]*\/?>/gi, '');
  if (isNoIndex) {
    html = html.replace(/<meta[^>]*name=["']robots["'][^>]*\/?>/gi, '');
  }

  // Inject metaTags block before </head> using callback so $, $&, $' are never interpreted
  html = replaceSafe(html, '</head>', `${metaTags}\n</head>`);

  // Inject script-safe JSON-LD, or remove any stale JSON-LD on genuine 404 responses
  if (jsonLd) {
    const jsonLdString = `<script data-rh="true" type="application/ld+json">\n${safeJsonForScript(jsonLd)}\n</script>`;
    if (html.includes('type="application/ld+json"')) {
      html = replaceSafe(html, /<script[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/i, jsonLdString);
    } else {
      html = replaceSafe(html, '</head>', `  ${jsonLdString}\n  </head>`);
    }
  } else if (isNotFound) {
    html = html.replace(/<script[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi, '');
  }

  // Inject Server Rendered Body into <noscript> for crawlers, AI bots, and non-JS clients without breaking client preloader
  if (serverBodyHtml) {
    if (html.includes('<noscript>')) {
      html = replaceSafe(html, /<noscript>[\s\S]*?<\/noscript>/i, `<noscript>\n${serverBodyHtml}\n</noscript>`);
    }
  }

  return { html, statusCode, isNotFound };
}
