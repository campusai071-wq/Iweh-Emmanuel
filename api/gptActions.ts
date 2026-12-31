import {
  hasNewsStatusConflict,
  normalizeNewsCategory,
  normalizeNewsRecord,
} from "../src/utils/newsNormalization.js";
import { constantTimeTokenMatch, extractBearerOrHeaderSecret, slugifyHeadline } from "./newsIngest.js";

function sanitizePlainText(input: unknown, maxLen: number): string {
  return String(input || "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .trim()
    .slice(0, maxLen);
}

export function verifyGptActionKey(req: any): { ok: boolean; status: number; error?: string } {
  const expected = String(process.env.CAMPUSAI_GPT_ACTION_KEY || "").trim();
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: "CAMPUSAI_GPT_ACTION_KEY is not configured on the server.",
    };
  }
  const provided = extractBearerOrHeaderSecret(req, "x-api-key");
  if (!constantTimeTokenMatch(provided, expected)) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized: invalid or missing API key.",
    };
  }
  return { ok: true, status: 200 };
}

export function buildGptActionsOpenApiSpec(serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "CampusAI Admin Actions",
      version: "1.0.0",
      description:
        "Private admin-only API allowing a personal Custom GPT (or authorized AI assistant) to inspect, draft, and publish CampusAI News articles with full audit logging.",
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          description: "Set to CAMPUSAI_GPT_ACTION_KEY from your server environment variables.",
        },
      },
      schemas: {
        CreateArticleRequest: {
          type: "object",
          required: ["title", "content"],
          properties: {
            title: { type: "string", description: "Headline of the article." },
            excerpt: { type: "string", description: "Short 1-2 sentence summary." },
            content: { type: "string", description: "Article body (markdown or plain text)." },
            category: {
              type: "string",
              description: "e.g. JAMB, Admission, Federal, State, Private, WAEC / NECO, Scholarships, NYSC, Polytechnic, National.",
            },
            imageUrl: { type: "string", description: "Optional public HTTPS cover image URL." },
            sourceUrl: { type: "string", description: "Optional official source link for attribution." },
            sourceName: { type: "string", description: "Optional source name (e.g. JAMB Official)." },
            status: {
              type: "string",
              enum: ["draft", "pending_review"],
              default: "pending_review",
              description: "New articles always start unpublished until explicitly published.",
            },
          },
        },
        PublishArticleRequest: {
          type: "object",
          properties: {
            note: { type: "string", description: "Optional editorial approval note for the audit log." },
            confirmResolveConflict: {
              type: "boolean",
              default: false,
              description: "Required only if explicitly resolving a conflicted draft/live record.",
            },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      "/api/gpt-actions/articles": {
        get: {
          operationId: "listArticles",
          summary: "List recent CampusAI news articles (max 50)",
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 20 } },
            {
              name: "status",
              in: "query",
              schema: { type: "string", enum: ["draft", "pending_review", "published", "scheduled", "archived"] },
            },
          ],
          responses: {
            "200": { description: "Recent articles list" },
            "401": { description: "Unauthorized" },
          },
        },
        post: {
          operationId: "createArticleDraft",
          summary: "Create a new CampusAI news article as draft or pending_review",
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/CreateArticleRequest" } },
            },
          },
          responses: {
            "201": { description: "Article draft created" },
            "400": { description: "Invalid input" },
            "401": { description: "Unauthorized" },
          },
        },
      },
      "/api/gpt-actions/articles/{id}/publish": {
        post: {
          operationId: "publishArticle",
          summary: "Explicitly publish an existing CampusAI news article",
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
          ],
          requestBody: {
            required: false,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/PublishArticleRequest" } },
            },
          },
          responses: {
            "200": { description: "Article published" },
            "404": { description: "Article not found" },
            "409": { description: "Conflict resolution confirmation required" },
            "401": { description: "Unauthorized" },
          },
        },
      },
    },
  };
}

export interface GptActionsDeps {
  getAdminDb: () => any;
  AdminTimestamp: any;
  isSafeExternalUrl: (url: string) => boolean;
  invalidatePublicNewsCache: () => void;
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
}

const GPT_ACTION_ACTOR = {
  uid: "admin-gpt-action",
  email: "gpt-action@campusai.com.ng",
  role: "admin_action",
};

export function registerGptActionRoutes(app: any, deps: GptActionsDeps): void {
  const requireGptKey = (req: any, res: any, next: any) => {
    const check = verifyGptActionKey(req);
    if (!check.ok) {
      return res.status(check.status).json({ success: false, error: check.error });
    }
    return next();
  };

  // Public OpenAPI 3.1 schema (contains NO secrets) for importing into a private Custom GPT
  app.get("/api/gpt-actions/openapi.json", (req: any, res: any) => {
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || "www.campusai.com.ng")
      .split(",")[0]
      .trim();
    const isLocal = /^localhost(?::\d+)?$|^127\.0\.0\.1(?::\d+)?$/.test(host);
    const serverUrl = isLocal ? `http://${host}` : "https://www.campusai.com.ng";
    res.json(buildGptActionsOpenApiSpec(serverUrl));
  });

  // List recent articles (bounded at 50 max, base64 images stripped)
  app.get("/api/gpt-actions/articles", requireGptKey, async (req: any, res: any) => {
    try {
      const adb = deps.getAdminDb();
      if (!adb) {
        return res.status(503).json({ success: false, error: "Database unavailable." });
      }
      const limitNum = Math.min(Math.max(1, Number(req.query?.limit) || 20), 50);
      const statusFilter = typeof req.query?.status === "string" ? req.query.status.trim().toLowerCase() : "";

      let query: any = adb.collection("news");
      if (statusFilter && ["draft", "pending_review", "published", "scheduled", "archived"].includes(statusFilter)) {
        query = query.where("status", "==", statusFilter);
      } else if (typeof query.orderBy === "function") {
        query = query.orderBy("createdAt", "desc");
      }

      const snap = await query.limit(limitNum).get();
      const articles: any[] = [];
      snap.forEach((doc: any) => {
        const raw = { id: doc.id, ...doc.data() };
        articles.push({
          id: raw.id,
          slug: raw.slug || raw.id,
          title: raw.title || "",
          category: raw.category || "",
          status: raw.status || (raw.isLive === true ? "published" : "draft"),
          isLive: Boolean(raw.isLive),
          hasConflict: hasNewsStatusConflict(raw),
          date: raw.date || raw.publishDate || "",
          views: Number(raw.views) || 0,
          sourceUrl: raw.sourceUrl || "",
        });
      });

      return res.json({ success: true, count: articles.length, articles });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to list articles." });
    }
  });

  // Create draft or pending_review article (never auto-publishes or creates conflicted records)
  app.post("/api/gpt-actions/articles", requireGptKey, async (req: any, res: any) => {
    try {
      const adb = deps.getAdminDb();
      if (!adb) {
        return res.status(503).json({ success: false, error: "Database unavailable." });
      }
      const body = req.body || {};
      const title = sanitizePlainText(body.title, 240);
      const content = sanitizePlainText(body.content, 20000);
      if (!title || title.length < 5) {
        return res.status(400).json({ success: false, error: "title is required (min 5 characters)." });
      }
      if (!content || content.length < 20) {
        return res.status(400).json({ success: false, error: "content is required (min 20 characters)." });
      }

      const imageUrl = typeof body.imageUrl === "string" ? body.imageUrl.trim() : "";
      if (imageUrl && !deps.isSafeExternalUrl(imageUrl)) {
        return res.status(400).json({ success: false, error: "imageUrl must be a safe public http(s) URL." });
      }
      const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";
      if (sourceUrl && !deps.isSafeExternalUrl(sourceUrl)) {
        return res.status(400).json({ success: false, error: "sourceUrl must be a safe public http(s) URL." });
      }

      const status = body.status === "draft" ? "draft" : "pending_review";
      const category = normalizeNewsCategory(String(body.category || "National"), title);
      const excerpt = sanitizePlainText(body.excerpt || content.slice(0, 240), 320);
      const sourceName = sanitizePlainText(body.sourceName || "CampusAI Editorial", 120);
      const now = new Date();
      const dateStr = now.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
      const baseSlug = slugifyHeadline(title) || `article-${Date.now()}`;
      const docRef = adb.collection("news").doc();
      const slug = `${baseSlug}-${docRef.id.slice(0, 6)}`.slice(0, 120);

      const record = {
        id: docRef.id,
        slug,
        title,
        excerpt,
        fullContent: content,
        content,
        category,
        status,
        isLive: false,
        ...(imageUrl ? { image: imageUrl } : {}),
        ...(sourceUrl ? { sourceUrl } : {}),
        sourceName,
        ingestSource: "gpt_action",
        date: dateStr,
        publishDate: dateStr,
        createdAt: deps.AdminTimestamp.now(),
        updatedAt: deps.AdminTimestamp.now(),
        views: 0,
        likes: 0,
      };

      await docRef.set(record);
      await deps.writeAuditLog(adb, {
        articleId: docRef.id,
        articleSlug: slug,
        articleTitle: title,
        actor: GPT_ACTION_ACTOR,
        action: "gpt_action_create",
        previousStatus: "none",
        newStatus: status,
        note: `Created via private GPT Action (${sourceName})`,
      });

      return res.status(201).json({
        success: true,
        article: {
          id: docRef.id,
          slug,
          title,
          category,
          status,
          isLive: false,
          url: `https://www.campusai.com.ng/news/${slug}`,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to create article." });
    }
  });

  // Explicitly publish an existing article
  app.post("/api/gpt-actions/articles/:id/publish", requireGptKey, async (req: any, res: any) => {
    try {
      const adb = deps.getAdminDb();
      if (!adb) {
        return res.status(503).json({ success: false, error: "Database unavailable." });
      }
      const articleId = String(req.params?.id || "").trim();
      if (!articleId || articleId.includes("/")) {
        return res.status(400).json({ success: false, error: "Invalid article ID." });
      }

      const ref = adb.collection("news").doc(articleId);
      const snap = await ref.get();
      if (!snap || !snap.exists) {
        return res.status(404).json({ success: false, error: "Article not found." });
      }

      const existing = { id: snap.id, ...snap.data() };
      const normalized = normalizeNewsRecord(existing, { fallbackId: snap.id, defaultIsLive: false });
      const prevStatus = String(existing.status || (existing.isLive ? "published" : "draft"));

      if (hasNewsStatusConflict(normalized) && req.body?.confirmResolveConflict !== true) {
        return res.status(409).json({
          success: false,
          error: "Article has a conflicting isLive/status state. Pass confirmResolveConflict: true to publish explicitly.",
        });
      }

      const nowIso = new Date().toISOString();
      await ref.update({
        status: "published",
        isLive: true,
        publishedAt: nowIso,
        updatedAt: deps.AdminTimestamp.now(),
      });
      deps.invalidatePublicNewsCache();

      await deps.writeAuditLog(adb, {
        articleId: snap.id,
        articleSlug: String(existing.slug || snap.id),
        articleTitle: String(existing.title || ""),
        actor: GPT_ACTION_ACTOR,
        action: "gpt_action_publish",
        previousStatus: prevStatus,
        newStatus: "published",
        note: sanitizePlainText(req.body?.note || "Published via private GPT Action", 500),
      });

      return res.json({
        success: true,
        article: {
          id: snap.id,
          slug: existing.slug || snap.id,
          status: "published",
          isLive: true,
          url: `https://www.campusai.com.ng/news/${existing.slug || snap.id}`,
        },
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to publish article." });
    }
  });
}
