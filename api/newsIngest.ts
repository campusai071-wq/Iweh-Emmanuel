import crypto from "crypto";
import { normalizeNewsCategory } from "../src/utils/newsNormalization.js";

export function slugifyHeadline(input: string): string {
  return String(input || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 96);
}

export interface NewsIngestFeed {
  id: string;
  name: string;
  url: string;
  defaultCategory: string;
  type?: "rss" | "jamb_html";
}

export interface ParsedRssItem {
  title: string;
  link: string;
  description: string;
  pubDate: string | null;
  sourceName: string;
}

export const DEFAULT_EDUCATION_FEEDS: NewsIngestFeed[] = [
  {
    id: "jamb_direct",
    name: "JAMB Official Portal",
    url: "https://www.jamb.gov.ng/News",
    defaultCategory: "JAMB",
    type: "jamb_html",
  },
  {
    id: "jamb_official",
    name: "JAMB & UTME Updates",
    url: "https://news.google.com/rss/search?q=site:jamb.gov.ng+OR+%22JAMB%22+admission+2026+OR+2027&hl=en-NG&gl=NG&ceid=NG:en",
    defaultCategory: "JAMB",
  },
  {
    id: "nuc_official",
    name: "NUC & University Policy",
    url: "https://news.google.com/rss/search?q=site:nuc.edu.ng+OR+%22NUC%22+university+Nigeria+2026+OR+2027&hl=en-NG&gl=NG&ceid=NG:en",
    defaultCategory: "Federal",
  },
  {
    id: "post_utme",
    name: "Post-UTME & Admission Lists",
    url: "https://news.google.com/rss/search?q=%22Post-UTME%22+OR+%22admission+list%22+Nigeria+university&hl=en-NG&gl=NG&ceid=NG:en",
    defaultCategory: "Admission",
  },
  {
    id: "waec_neco_nysc",
    name: "WAEC, NECO & NYSC",
    url: "https://news.google.com/rss/search?q=%22WAEC%22+OR+%22NECO%22+OR+%22NYSC%22+Nigeria+2026+OR+2027&hl=en-NG&gl=NG&ceid=NG:en",
    defaultCategory: "WAEC / NECO",
  },
];

const MAX_FEED_RESPONSE_BYTES = 1024 * 1024; // 1 MB cap
const INGEST_COOLDOWN_MS = 2 * 60 * 1000; // 2 minutes
let lastIngestRunAt = 0;

function decodeXmlEntities(input: string): string {
  const decodeOnce = (str: string) =>
    str
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
      .replace(/&rsquo;|&lsquo;/gi, "'")
      .replace(/&rdquo;|&ldquo;/gi, '"')
      .replace(/&mdash;/gi, "—")
      .replace(/&ndash;/gi, "–")
      .replace(/&hellip;/gi, "...")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, (_, dec) => {
        const code = Number(dec);
        return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : "";
      });
  // Decode twice to handle double-escaped entities like &amp;nbsp;
  return decodeOnce(decodeOnce(String(input || "")));
}

function stripHtmlTags(input: string): string {
  return decodeXmlEntities(
    String(input || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanRssHeadline(rawTitle: string, sourceName: string): string {
  let title = stripHtmlTags(rawTitle);
  if (sourceName) {
    const escaped = sourceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    title = title.replace(new RegExp(`\\s*(?:[-–—|]\\s*)?${escaped}\\s*$`, "i"), "").trim();
  }
  return title.slice(0, 220);
}

function extractTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1]).trim() : "";
}

export function parseRssItems(xml: string, feedName: string): ParsedRssItem[] {
  const items: ParsedRssItem[] = [];
  if (!xml || typeof xml !== "string") return items;

  const itemBlocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const block of itemBlocks) {
    const rawTitle = extractTag(block, "title");
    const link = extractTag(block, "link");
    const rawDesc = extractTag(block, "description");
    const pubDate = extractTag(block, "pubDate") || null;
    const rawSource = extractTag(block, "source");

    const sourceName = stripHtmlTags(rawSource || feedName).slice(0, 120) || feedName;
    const title = cleanRssHeadline(rawTitle, sourceName);
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;

    // Clean Google News description (often repeats "Headline  Publisher")
    let description = stripHtmlTags(rawDesc);
    if (sourceName) {
      const escaped = sourceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      description = description.replace(new RegExp(`\\s*${escaped}\\s*$`, "i"), "").trim();
    }
    if (description.toLowerCase() === title.toLowerCase()) {
      description = "";
    }
    description = description.slice(0, 600);

    items.push({
      title,
      link: link.trim(),
      description,
      pubDate,
      sourceName,
    });
  }
  return items;
}

export function parseJambNewsHtml(
  html: string,
  baseUrl = "https://www.jamb.gov.ng"
): ParsedRssItem[] {
  const items: ParsedRssItem[] = [];
  if (!html || typeof html !== "string") return items;

  const seenLinks = new Set<string>();
  const cardBlocks = html.split(/<div[^>]*class="[^"]*\bcard\b[^"]*"[^>]*>/i).slice(1);

  for (const block of cardBlocks) {
    const linkMatch = block.match(
      /<h[1-6][^>]*class="[^"]*card-title[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]*NewsDetail\?id=\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/i
    );
    if (!linkMatch) continue;

    let absUrl = "";
    try {
      const parsed = new URL(decodeXmlEntities(linkMatch[1]).trim(), baseUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      absUrl = parsed.toString();
    } catch {
      continue;
    }

    if (seenLinks.has(absUrl)) continue;
    const title = stripHtmlTags(linkMatch[2]).slice(0, 220);
    if (!title) continue;

    const dateMatch = block.match(/bi-calendar3[^>]*><\/i>\s*([^<]+)/i);
    const pubDate = dateMatch ? stripHtmlTags(dateMatch[1]) || null : null;

    const descMatch = block.match(/<p[^>]*class="[^"]*card-text[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    const description = descMatch ? stripHtmlTags(descMatch[1]).slice(0, 1200) : "";

    seenLinks.add(absUrl);
    items.push({
      title,
      link: absUrl,
      description,
      pubDate,
      sourceName: "JAMB Official",
    });
  }
  return items;
}

export function makeIngestDocId(sourceUrl: string): string {
  const normalized = String(sourceUrl || "").trim().toLowerCase().replace(/#.*$/, "");
  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
  return `ingest-${hash}`;
}

export function constantTimeTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractBearerOrHeaderSecret(req: any, headerName: string): string {
  const directHeader = req?.headers?.[headerName.toLowerCase()];
  if (typeof directHeader === "string" && directHeader.trim()) {
    return directHeader.trim();
  }
  const authHeader = req?.headers?.authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return "";
}

export function verifyIngestSecret(req: any): boolean {
  const expected = String(process.env.INGEST_CRON_SECRET || "").trim();
  if (!expected) return false;
  const provided = extractBearerOrHeaderSecret(req, "x-ingest-secret");
  return constantTimeTokenMatch(provided, expected);
}

export interface NewsIngestDeps {
  getAdminDb: () => any;
  AdminTimestamp: any;
  requireAdminAuth: any;
  isSafeExternalUrl: (url: string) => boolean;
  writeAuditLog: (
    adb: any,
    entry: {
      articleId: string;
      articleSlug: string;
      articleTitle?: string;
      actor: { uid: string; email: string; role: string };
      action: string;
      previousStatus: string;
      newStatus: string;
      note?: string;
    }
  ) => Promise<void>;
  getVerifiedAdminActor: (req: any) => { uid: string; email: string; role: string };
  enrichArticle?: (input: {
    title: string;
    description: string;
    sourceUrl: string;
    sourceName: string;
    category: string;
  }) => Promise<{ title?: string; excerpt?: string; content?: string; resolvedUrl?: string } | null>;
}

export function registerNewsIngestRoutes(app: any, deps: NewsIngestDeps): void {
  const requireIngestOrAdmin = (req: any, res: any, next: any) => {
    if (verifyIngestSecret(req)) {
      req.__ingestActor = {
        uid: "auto-rss-ingestor",
        email: "ingest@campusai.com.ng",
        role: "automation",
      };
      return next();
    }
    return deps.requireAdminAuth(req, res, next);
  };

  app.get("/api/admin/ingest-news/feeds", requireIngestOrAdmin, (_req: any, res: any) => {
    res.json({
      success: true,
      feeds: DEFAULT_EDUCATION_FEEDS,
      cooldownMs: INGEST_COOLDOWN_MS,
      lastIngestRunAt: lastIngestRunAt > 0 ? new Date(lastIngestRunAt).toISOString() : null,
      secretConfigured: Boolean(String(process.env.INGEST_CRON_SECRET || "").trim()),
    });
  });

  app.post("/api/admin/ingest-news", requireIngestOrAdmin, async (req: any, res: any) => {
    const adb = deps.getAdminDb();
    if (!adb) {
      return res.status(503).json({
        success: false,
        error: "Firebase Admin credentials unavailable on server.",
      });
    }

    const now = Date.now();
    const isAdminTrigger = !req.__ingestActor;
    const force = isAdminTrigger && req.body?.force === true;
    if (!force && lastIngestRunAt > 0 && now - lastIngestRunAt < INGEST_COOLDOWN_MS) {
      const waitSeconds = Math.ceil((INGEST_COOLDOWN_MS - (now - lastIngestRunAt)) / 1000);
      return res.status(429).json({
        success: false,
        error: `Ingestion ran recently. Please wait ${waitSeconds}s before retrying.`,
        retryAfterSeconds: waitSeconds,
      });
    }

    const actor = req.__ingestActor || deps.getVerifiedAdminActor(req);
    const maxPerFeed = Math.min(Math.max(1, Number(req.body?.maxPerFeed) || 5), 10);

    // Optional admin-supplied custom HTTPS RSS feeds (validated strictly against SSRF)
    const inputFeeds: NewsIngestFeed[] = Array.isArray(req.body?.feeds) && req.body.feeds.length > 0
      ? req.body.feeds
          .slice(0, 8)
          .filter((f: any) => f && typeof f.url === "string" && /^https:\/\//i.test(f.url.trim()) && deps.isSafeExternalUrl(f.url.trim()))
          .map((f: any, idx: number) => {
            const url = String(f.url).trim();
            let hostname = "";
            try { hostname = new URL(url).hostname.toLowerCase(); } catch {}
            const isJambHtml =
              f.type === "jamb_html" &&
              (hostname === "jamb.gov.ng" || hostname.endsWith(".jamb.gov.ng"));
            return {
              id: String(f.id || `custom_${idx + 1}`).slice(0, 60),
              name: String(f.name || "Custom Education Feed").slice(0, 120),
              url,
              defaultCategory: normalizeNewsCategory(String(f.defaultCategory || "National"), ""),
              type: isJambHtml ? ("jamb_html" as const) : ("rss" as const),
            };
          })
      : DEFAULT_EDUCATION_FEEDS;

    if (inputFeeds.length === 0) {
      return res.status(400).json({
        success: false,
        error: "No valid HTTPS RSS feed URLs provided.",
      });
    }

    const candidates: Array<{
      docId: string;
      feed: NewsIngestFeed;
      item: ParsedRssItem;
    }> = [];
    const seenIds = new Set<string>();
    const errors: Array<{ feedId: string; error: string }> = [];

    for (const feed of inputFeeds) {
      if (!deps.isSafeExternalUrl(feed.url)) {
        errors.push({ feedId: feed.id, error: "Blocked unsafe feed URL" });
        continue;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const isHtmlFeed = feed.type === "jamb_html";
        const resp = await fetch(feed.url, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "User-Agent": "CampusAI-NewsIngest/1.0 (+https://www.campusai.com.ng)",
            Accept: isHtmlFeed
              ? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8"
              : "application/rss+xml, application/xml, text/xml;q=0.9",
          },
        });
        if (!resp.ok) {
          errors.push({ feedId: feed.id, error: `HTTP ${resp.status}` });
          continue;
        }
        const contentLen = Number(resp.headers.get("content-length") || 0);
        if (contentLen > MAX_FEED_RESPONSE_BYTES) {
          errors.push({ feedId: feed.id, error: "Feed response too large" });
          continue;
        }
        const payload = await resp.text();
        if (payload.length > MAX_FEED_RESPONSE_BYTES) {
          errors.push({ feedId: feed.id, error: "Feed payload exceeded 1 MB limit" });
          continue;
        }

        const parsed = (
          isHtmlFeed
            ? parseJambNewsHtml(payload, feed.url)
            : parseRssItems(payload, feed.name)
        ).slice(0, maxPerFeed);
        for (const item of parsed) {
          if (!deps.isSafeExternalUrl(item.link)) continue;
          const docId = makeIngestDocId(item.link);
          if (seenIds.has(docId)) continue;
          seenIds.add(docId);
          candidates.push({ docId, feed, item });
        }
      } catch (err: any) {
        errors.push({ feedId: feed.id, error: err?.message || "Fetch error" });
      } finally {
        clearTimeout(timeout);
      }
    }

    lastIngestRunAt = now;

    if (candidates.length === 0) {
      return res.json({
        success: true,
        scanned: 0,
        created: 0,
        skippedExisting: 0,
        errors,
        items: [],
      });
    }

    // Quota-safe deduplication: batch-fetch only the candidate doc refs (NO collection scan)
    const newsCol = adb.collection("news");
    const refs = candidates.map((c) => newsCol.doc(c.docId));
    const existingSet = new Set<string>();
    if (typeof adb.getAll === "function") {
      const snaps = await adb.getAll(...refs);
      for (const snap of snaps || []) {
        if (snap && snap.exists) existingSet.add(snap.id);
      }
    } else {
      for (const ref of refs) {
        const snap = await ref.get();
        if (snap && snap.exists) existingSet.add(ref.id);
      }
    }

    const createdItems: Array<{ id: string; title: string; category: string; sourceUrl: string; rewritten: boolean }> = [];
    let skippedExisting = 0;
    let enrichedCount = 0;
    const maxEnrichPerRun = Math.min(Math.max(0, Number(req.body?.maxEnrichPerRun ?? 2)), 4);

    for (const candidate of candidates) {
      if (existingSet.has(candidate.docId)) {
        skippedExisting++;
        continue;
      }

      const category = normalizeNewsCategory(candidate.feed.defaultCategory, candidate.item.title);
      const parsedDate = candidate.item.pubDate ? new Date(candidate.item.pubDate) : new Date(now);
      const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date(now) : parsedDate;
      const dateStr = safeDate.toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
      });

      let finalTitle = candidate.item.title;
      let finalSourceUrl = candidate.item.link;
      let rewritten = false;
      let finalExcerpt = (
        candidate.item.description ||
        `Update from ${candidate.item.sourceName}. Review and verify before publishing.`
      ).slice(0, 320);
      let finalBody = candidate.item.description
        ? `${candidate.item.description}\n\n---\n\n**Source Attribution:** [Read original report on ${candidate.item.sourceName}](${finalSourceUrl})`
        : `**Editorial Brief:** New report spotted via ${candidate.item.sourceName}. Review the source link below and add key details before publishing.\n\n---\n\n**Source Attribution:** [Read original report on ${candidate.item.sourceName}](${finalSourceUrl})`;

      if (deps.enrichArticle && enrichedCount < maxEnrichPerRun) {
        try {
          const enriched = await deps.enrichArticle({
            title: candidate.item.title,
            description: candidate.item.description,
            sourceUrl: candidate.item.link,
            sourceName: candidate.item.sourceName,
            category,
          });
          if (enriched?.content && enriched.content.trim().length >= 80) {
            rewritten = true;
            enrichedCount++;
            if (enriched.title && enriched.title.trim().length >= 8) {
              finalTitle = stripHtmlTags(enriched.title).slice(0, 220);
            }
            if (enriched.resolvedUrl && deps.isSafeExternalUrl(enriched.resolvedUrl)) {
              finalSourceUrl = enriched.resolvedUrl.trim();
            }
            if (enriched.excerpt && enriched.excerpt.trim().length >= 20) {
              finalExcerpt = stripHtmlTags(enriched.excerpt).slice(0, 320);
            }
            finalBody = `${enriched.content.trim()}\n\n---\n\n**Source Attribution:** [Read original report on ${candidate.item.sourceName}](${finalSourceUrl})`;
          }
        } catch (enrichErr: any) {
          console.warn("[NewsIngest] Enrichment skipped:", enrichErr?.message || enrichErr);
        }
      }

      const baseSlug = slugifyHeadline(finalTitle) || candidate.docId;
      const slug = `${baseSlug}-${candidate.docId.slice(-6)}`.slice(0, 120);

      const docData = {
        id: candidate.docId,
        slug,
        title: finalTitle,
        excerpt: finalExcerpt,
        fullContent: finalBody,
        content: finalBody,
        category,
        status: "pending_review",
        isLive: false,
        sourceUrl: finalSourceUrl,
        sourceName: candidate.item.sourceName,
        ingestSource: rewritten ? "auto_rss_rewritten" : "auto_rss",
        ingestFeedId: candidate.feed.id,
        date: dateStr,
        publishDate: dateStr,
        ingestedAt: new Date(now).toISOString(),
        createdAt: deps.AdminTimestamp.now(),
        updatedAt: deps.AdminTimestamp.now(),
        views: 0,
        likes: 0,
      };

      await newsCol.doc(candidate.docId).set(docData);
      await deps.writeAuditLog(adb, {
        articleId: candidate.docId,
        articleSlug: slug,
        articleTitle: finalTitle,
        actor,
        action: rewritten ? "auto_ingest_rewritten_pending" : "auto_ingest_pending_review",
        previousStatus: "none",
        newStatus: "pending_review",
        note: `Ingested from ${candidate.feed.name} (${finalSourceUrl})`,
      });

      createdItems.push({
        id: candidate.docId,
        title: finalTitle,
        category,
        sourceUrl: finalSourceUrl,
        rewritten,
      });
    }

    return res.json({
      success: true,
      scanned: candidates.length,
      created: createdItems.length,
      skippedExisting,
      errors,
      items: createdItems,
    });
  });
}
