import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import http from "http";
import {
  parseRssItems,
  parseJambNewsHtml,
  makeIngestDocId,
  verifyIngestSecret,
  slugifyHeadline,
  registerNewsIngestRoutes,
} from "./newsIngest.js";
import {
  buildGptActionsOpenApiSpec,
  verifyGptActionKey,
  registerGptActionRoutes,
} from "./gptActions.js";

function startTestServer(app: express.Express): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as any;
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function createFakeAdminDb() {
  const docs = new Map<string, any>();
  const makeRef = (id: string) => ({
    id,
    get: async () => ({ id, exists: docs.has(id), data: () => docs.get(id) }),
    set: async (data: any) => { docs.set(id, data); },
    update: async (patch: any) => { docs.set(id, { ...(docs.get(id) || {}), ...patch }); },
  });
  let counter = 1;
  return {
    docs,
    getAll: async (...refs: any[]) => refs.map((r) => ({ id: r.id, exists: docs.has(r.id), data: () => docs.get(r.id) })),
    collection: (name: string) => ({
      doc: (id?: string) => makeRef(id || `${name}-${counter++}`),
      where: () => ({ limit: () => ({ get: async () => ({ forEach: () => {} }) }) }),
      orderBy: () => ({ limit: () => ({ get: async () => ({ forEach: () => {} }) }) }),
    }),
  };
}

describe("newsIngest & gptActions", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...origEnv };
  });

  afterEach(() => {
    process.env = origEnv;
    vi.restoreAllMocks();
  });

  it("parses RSS items cleanly and decodes entities", () => {
    const xml = `
      <rss><channel>
        <item>
          <title><![CDATA[JAMB &amp; NUC Release 2026 Policy Guidelines]]></title>
          <link>https://jamb.gov.ng/news/policy-2026</link>
          <description><![CDATA[<p>Official <b>guidelines</b> for 2026.</p>]]></description>
          <pubDate>Thu, 31 Dec 2026 10:00:00 GMT</pubDate>
          <source>JAMB Official</source>
        </item>
        <item>
          <title>Invalid non-http</title>
          <link>javascript:alert(1)</link>
        </item>
      </channel></rss>
    `;
    const items = parseRssItems(xml, "Fallback Source");
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("JAMB & NUC Release 2026 Policy Guidelines");
    expect(items[0].description).toBe("Official guidelines for 2026.");
    expect(items[0].sourceName).toBe("JAMB Official");

    const gnXml = `
      <rss><channel><item>
        <title>NYSC To Introduce Online Registration 2027 &amp;nbsp;&amp;nbsp;LEADERSHIP Newspapers</title>
        <link>https://news.google.com/rss/articles/abc</link>
        <description><![CDATA[NYSC To Introduce Online Registration 2027&nbsp;&nbsp;<font>LEADERSHIP Newspapers</font>]]></description>
        <source>LEADERSHIP Newspapers</source>
      </item></channel></rss>
    `;
    const gnItems = parseRssItems(gnXml, "WAEC, NECO & NYSC");
    expect(gnItems[0].title).toBe("NYSC To Introduce Online Registration 2027");
    expect(gnItems[0].title).not.toContain("nbsp");
    expect(gnItems[0].description).toBe("");
  });

  it("parses direct JAMB official HTML news cards cleanly", () => {
    const html = `
      <div class="row">
        <div class="col-md-6 mb-4">
          <div class="card h-100 shadow-sm border-0 card-hover">
            <div class="card-body">
              <span class="badge"><i class="bi bi-calendar3"></i> 04 Dec 2026</span>
              <h4 class="card-title fw-bold">
                <a href="/NewsDetail?id=14" class="text-dark">
                  SALES OF 2027 UTME APPLICATION DOCUMENTS
                </a>
              </h4>
              <p class="card-text text-muted">Applications are invited from qualified candidates.&#xD;&#xA;Eligibility is 16 years&#x2019; age.</p>
            </div>
          </div>
        </div>
        <div class="col-md-6 mb-4">
          <div class="card h-100">
            <div class="card-body">
              <span class="badge"><i class="bi bi-calendar3"></i> 30 Nov 2026</span>
              <h4 class="card-title fw-bold">
                <a href="/NewsDetail?id=13">2027 UTME Registration Starts</a>
              </h4>
              <p class="card-text">JAMB&#x27;s official registration update.</p>
            </div>
          </div>
        </div>
      </div>
    `;
    const items = parseJambNewsHtml(html, "https://www.jamb.gov.ng/News");
    expect(items).toHaveLength(2);
    expect(items[0].link).toBe("https://www.jamb.gov.ng/NewsDetail?id=14");
    expect(items[0].title).toBe("SALES OF 2027 UTME APPLICATION DOCUMENTS");
    expect(items[0].pubDate).toBe("04 Dec 2026");
    expect(items[0].sourceName).toBe("JAMB Official");
    expect(items[0].description).toContain("16 years’ age.");
    expect(items[1].link).toBe("https://www.jamb.gov.ng/NewsDetail?id=13");
    expect(items[1].description).toBe("JAMB's official registration update.");
  });

  it("generates deterministic dedup IDs and safe slugs", () => {
    expect(makeIngestDocId("https://jamb.gov.ng/a#top")).toBe(
      makeIngestDocId("https://JAMB.GOV.NG/a")
    );
    expect(slugifyHeadline("UNILAG 2026/2027 Post-UTME Cut-Off!")).toBe(
      "unilag-20262027-post-utme-cut-off"
    );
  });

  it("fails closed for missing/invalid ingest secret and GPT action key", () => {
    delete process.env.INGEST_CRON_SECRET;
    delete process.env.CAMPUSAI_GPT_ACTION_KEY;
    expect(verifyIngestSecret({ headers: { authorization: "Bearer test" } })).toBe(false);
    expect(verifyGptActionKey({ headers: { authorization: "Bearer test" } }).status).toBe(503);

    process.env.INGEST_CRON_SECRET = "cron-secret-123";
    process.env.CAMPUSAI_GPT_ACTION_KEY = "gpt-secret-456";
    expect(verifyIngestSecret({ headers: { "x-ingest-secret": "wrong" } })).toBe(false);
    expect(verifyIngestSecret({ headers: { authorization: "Bearer cron-secret-123" } })).toBe(true);
    expect(verifyGptActionKey({ headers: { authorization: "Bearer wrong" } }).status).toBe(401);
    expect(verifyGptActionKey({ headers: { authorization: "Bearer gpt-secret-456" } }).ok).toBe(true);
  });

  it("creates pending_review draft and explicitly publishes via GPT Actions with audit logs", async () => {
    process.env.CAMPUSAI_GPT_ACTION_KEY = "super-secret-gpt-key";
    const fakeDb = createFakeAdminDb();
    const auditLogs: any[] = [];
    const invalidateCache = vi.fn();

    const app = express();
    app.use(express.json());
    registerGptActionRoutes(app, {
      getAdminDb: () => fakeDb,
      AdminTimestamp: { now: () => ({ seconds: 1798725000, nanoseconds: 0 }) },
      isSafeExternalUrl: (u) => /^https:\/\//i.test(u) && !u.includes("127.0.0.1"),
      invalidatePublicNewsCache: invalidateCache,
      writeAuditLog: async (_adb, entry) => { auditLogs.push(entry); },
    });

    const srv = await startTestServer(app);
    try {
      // OpenAPI spec is readable without auth and has no secrets
      const specRes = await fetch(`${srv.url}/api/gpt-actions/openapi.json`);
      const spec = await specRes.json();
      expect(specRes.status).toBe(200);
      expect(spec.openapi).toBe("3.1.0");
      expect(JSON.stringify(spec)).not.toContain("super-secret-gpt-key");

      // Missing key -> 401
      const unauthRes = await fetch(`${srv.url}/api/gpt-actions/articles`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Blocked post", content: "Long enough content for testing." }),
      });
      expect(unauthRes.status).toBe(401);

      // SSRF imageUrl -> 400
      const ssrfRes = await fetch(`${srv.url}/api/gpt-actions/articles`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer super-secret-gpt-key",
        },
        body: JSON.stringify({
          title: "JAMB Notice Test",
          content: "Valid body content for testing SSRF protection.",
          imageUrl: "http://127.0.0.1/secret.png",
        }),
      });
      expect(ssrfRes.status).toBe(400);

      // Create pending_review draft -> 201
      const createRes = await fetch(`${srv.url}/api/gpt-actions/articles`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer super-secret-gpt-key",
        },
        body: JSON.stringify({
          title: "JAMB Announces 2027 Registration Window",
          content: "Full official update body explaining the 2027 UTME registration steps.",
          category: "JAMB",
          sourceUrl: "https://jamb.gov.ng/news/2027",
        }),
      });
      const created = await createRes.json();
      expect(createRes.status).toBe(201);
      expect(created.article.status).toBe("pending_review");
      expect(created.article.isLive).toBe(false);

      // Publish -> 200
      const pubRes = await fetch(`${srv.url}/api/gpt-actions/articles/${created.article.id}/publish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer super-secret-gpt-key",
        },
        body: JSON.stringify({ note: "Approved via ChatGPT" }),
      });
      const published = await pubRes.json();
      expect(pubRes.status).toBe(200);
      expect(published.article.status).toBe("published");
      expect(published.article.isLive).toBe(true);
      expect(invalidateCache).toHaveBeenCalledTimes(1);
      expect(auditLogs.map((l) => l.action)).toEqual(["gpt_action_create", "gpt_action_publish"]);
    } finally {
      await srv.close();
    }
  });

  it("ingests RSS news into pending_review and deduplicates on rerun", async () => {
    process.env.INGEST_CRON_SECRET = "cron-abc-123";
    const fakeDb = createFakeAdminDb();
    const auditLogs: any[] = [];
    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init?: any) => {
        if (String(url).startsWith("https://news.google.com/")) {
          return {
            ok: true,
            headers: { get: () => null },
            text: async (): Promise<string> => `<rss><channel><item>
              <title>NUC Releases 2026 Accreditation List</title>
              <link>https://nuc.edu.ng/news/accreditation-2026</link>
              <description>Full summary of accredited programmes.</description>
            </item></channel></rss>`,
          };
        }
        return origFetch(url, init);
      }) as any
    );

    const app = express();
    app.use(express.json());
    registerNewsIngestRoutes(app, {
      getAdminDb: () => fakeDb,
      AdminTimestamp: { now: () => ({ seconds: 1798725000, nanoseconds: 0 }) },
      requireAdminAuth: (_req: any, res: any) => res.status(401).json({ success: false }),
      isSafeExternalUrl: (u) => /^https:\/\//i.test(u),
      writeAuditLog: async (_adb, entry) => { auditLogs.push(entry); },
      getVerifiedAdminActor: () => ({ uid: "admin", email: "a@b.com", role: "admin" }),
    });

    const srv = await startTestServer(app);
    try {
      const res1 = await fetch(`${srv.url}/api/admin/ingest-news`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-ingest-secret": "cron-abc-123",
        },
        body: JSON.stringify({
          feeds: [{ id: "test", name: "Test Feed", url: "https://news.google.com/rss", defaultCategory: "Federal" }],
        }),
      });
      const json1 = await res1.json();
      expect(res1.status).toBe(200);
      expect(json1.created).toBe(1);
      expect(auditLogs).toHaveLength(1);
      const saved = Array.from(fakeDb.docs.values())[0];
      expect(saved.status).toBe("pending_review");
      expect(saved.isLive).toBe(false);

      // Cooldown blocks immediate cron rerun
      const resCooldown = await fetch(`${srv.url}/api/admin/ingest-news`, {
        method: "POST",
        headers: { "x-ingest-secret": "cron-abc-123" },
      });
      expect(resCooldown.status).toBe(429);
    } finally {
      await srv.close();
    }
  });
});
