// @vitest-environment node
import http from "http";
import axios from "axios";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// In-memory mock store used when Admin SDK is active (zero real Firebase calls)
const mockState = vi.hoisted(() => {
  const apps: any[] = [];
  const store = new Map<string, Map<string, any>>();
  let autoIdSeq = 1;
  const verifyIdTokenMock = vi.fn();

  const ensureCollection = (name: string) => {
    if (!store.has(name)) {
      store.set(name, new Map<string, any>());
    }
    return store.get(name)!;
  };

  const reset = () => {
    apps.length = 0;
    store.clear();
    autoIdSeq = 1;
    verifyIdTokenMock.mockReset();
  };

  const buildQuery = (collectionName: string, filters: Array<{ field: string; op: string; val: any }> = [], limitVal?: number) => {
    const executeGet = async () => {
      const col = ensureCollection(collectionName);
      let entries = Array.from(col.entries()).map(([id, data]) => ({ id, data: { ...data } }));
      for (const f of filters) {
        entries = entries.filter((item) => {
          if (f.op === "==") return item.data?.[f.field] === f.val;
          return true;
        });
      }
      if (typeof limitVal === "number") {
        entries = entries.slice(0, limitVal);
      }
      const docs = entries.map((entry) => ({
        id: entry.id,
        exists: true,
        ref: makeDocRef(collectionName, entry.id),
        data: () => ({ ...entry.data }),
      }));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach: (cb: (doc: any) => void) => docs.forEach(cb),
      };
    };

    const qObj: any = {
      where: (field: string, op: string, val: any) => buildQuery(collectionName, [...filters, { field, op, val }], limitVal),
      orderBy: () => qObj,
      startAfter: () => qObj,
      limit: (n: number) => buildQuery(collectionName, filters, n),
      get: executeGet,
      count: () => ({
        get: async () => {
          const snap = await executeGet();
          return { data: () => ({ count: snap.size }) };
        },
      }),
    };
    return qObj;
  };

  const makeDocRef = (collectionName: string, docId: string): any => {
    const ref: any = {
      id: docId,
      get: async () => {
        const col = ensureCollection(collectionName);
        const found = col.get(docId);
        return {
          id: docId,
          ref,
          exists: found !== undefined,
          data: () => (found ? { ...found } : undefined),
        };
      },
      set: async (data: any, opts?: { merge?: boolean }) => {
        const col = ensureCollection(collectionName);
        if (opts?.merge && col.has(docId)) {
          col.set(docId, { ...col.get(docId), ...data });
        } else {
          col.set(docId, { ...data });
        }
      },
      update: async (updates: any) => {
        const col = ensureCollection(collectionName);
        const existing = col.get(docId);
        if (!existing) throw new Error(`Document ${collectionName}/${docId} not found`);
        col.set(docId, { ...existing, ...updates });
      },
      delete: async () => {
        ensureCollection(collectionName).delete(docId);
      },
    };
    return ref;
  };

  const mockFirestore = {
    collection: (name: string) => ({
      doc: (docId?: string) => makeDocRef(name, docId || `auto_${autoIdSeq++}`),
      add: async (data: any) => {
        const id = `auto_${autoIdSeq++}`;
        ensureCollection(name).set(id, { ...data });
        return makeDocRef(name, id);
      },
      where: (field: string, op: string, val: any) => buildQuery(name, [{ field, op, val }]),
      orderBy: () => buildQuery(name),
      limit: (n: number) => buildQuery(name, [], n),
      get: () => buildQuery(name).get(),
      count: () => buildQuery(name).count(),
    }),
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      let hasWritten = false;
      const queuedWrites: Array<() => Promise<void>> = [];
      const tx = {
        get: async (ref: any) => {
          if (hasWritten) {
            throw new Error("Firestore transaction read-after-write violation");
          }
          return ref.get();
        },
        set: (ref: any, data: any, opts?: { merge?: boolean }) => {
          hasWritten = true;
          queuedWrites.push(() => ref.set(data, opts));
        },
        update: (ref: any, data: any) => {
          hasWritten = true;
          queuedWrites.push(() => ref.update(data));
        },
      };
      const result = await fn(tx);
      for (const write of queuedWrites) {
        await write();
      }
      return result;
    },
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        delete: (ref: any) => ops.push(() => ref.delete()),
        set: (ref: any, data: any, opts?: any) => ops.push(() => ref.set(data, opts)),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };

  return { apps, store, ensureCollection, reset, mockFirestore, verifyIdTokenMock };
});

vi.mock("firebase-admin/app", () => ({
  initializeApp: vi.fn((options: any = {}, name = "[DEFAULT]") => {
    const app = { name, options };
    mockState.apps.push(app);
    return app;
  }),
  getApps: vi.fn(() => mockState.apps),
  getApp: vi.fn((name = "[DEFAULT]") => {
    const app = mockState.apps.find((a) => a.name === name);
    if (!app) throw new Error(`App ${name} not initialized`);
    return app;
  }),
  cert: vi.fn((sa: any) => ({ __mockCert: true, projectId: sa?.projectId || sa?.project_id })),
  applicationDefault: vi.fn(() => ({ __mockAdc: true })),
}));

vi.mock("firebase-admin/firestore", () => ({
  getFirestore: vi.fn(() => mockState.mockFirestore),
  Timestamp: {
    now: () => ({ toDate: () => new Date(), seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 }),
    fromMillis: (ms: number) => ({ toDate: () => new Date(ms), seconds: Math.floor(ms / 1000), nanoseconds: 0 }),
  },
  FieldValue: {
    increment: (n: number) => n,
    serverTimestamp: () => new Date().toISOString(),
  },
}));

vi.mock("firebase-admin/auth", () => ({
  getAuth: vi.fn(() => ({ verifyIdToken: mockState.verifyIdTokenMock })),
}));

// Prevent any server-side Client SDK network fallback from touching live Firestore during tests
vi.mock("firebase/app", () => ({
  initializeApp: vi.fn(() => ({ name: "[CLIENT_MOCK]" })),
  getApps: vi.fn(() => [{ name: "[CLIENT_MOCK]" }]),
}));

vi.mock("firebase/firestore", () => ({
  initializeFirestore: vi.fn(() => ({ __mockClientDb: true })),
  collection: vi.fn((_db: any, name: string) => ({ __collectionName: name })),
  query: vi.fn((...args: any[]) => ({ __queryArgs: args })),
  orderBy: vi.fn(),
  limit: vi.fn(),
  where: vi.fn(),
  startAfter: vi.fn(),
  doc: vi.fn(),
  getDoc: vi.fn(async () => ({ exists: () => false, data: () => ({}) })),
  getDocs: vi.fn(async () => ({ forEach: () => {}, size: 0, docs: [] })),
  getCountFromServer: vi.fn(async () => ({ data: () => ({ count: 0 }) })),
  Timestamp: {
    fromMillis: (ms: number) => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0 }),
  },
}));

import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { app, getAlocApiKey, getFirecrawlKeys, getGeminiKeys, getActiveApiKey, isPublicPdfAddress } from "./server";
import { resetFirebaseAdminForTesting } from "./firebaseAdmin";
import { resetR2ClientForTesting } from "./r2";

const ADMIN_CRED_ENV_KEYS = [
  "FIREBASE_SERVICE_ACCOUNT_KEY",
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "FIREBASE_CLIENT_EMAIL",
  "FIREBASE_PRIVATE_KEY",
  "FIREBASE_PROJECT_ID",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "FIREBASE_USE_ADC",
];

function clearAdminCredEnv() {
  for (const key of ADMIN_CRED_ENV_KEYS) {
    delete process.env[key];
  }
}

function enableMockAdminCredentials() {
  clearAdminCredEnv();
  process.env.FIREBASE_SERVICE_ACCOUNT_KEY = JSON.stringify({
    project_id: "planning-with-ai-e00fb",
    client_email: "mock-admin@planning-with-ai-e00fb.iam.gserviceaccount.com",
    private_key: "mock-private-key-line-1\\nline-2",
  });
}

const PAYMENT_ENV_KEYS = [
  "FLUTTERWAVE_SECRET_KEY",
  "FLUTTERWAVE_WEBHOOK_SECRET",
  "PROMO_VOUCHER_CODES",
  "RESEND_API_KEY",
];

function clearPaymentEnv() {
  for (const key of PAYMENT_ENV_KEYS) {
    delete process.env[key];
  }
}

describe("Server Backend Auth & Admin Security Integration (api/server.ts)", () => {
  let server: http.Server;
  let baseUrl = "";
  const savedEnv: Record<string, string | undefined> = {};
  const adminEmail = (process.env.ADMIN_EMAIL || "eiweh123@gmail.com").split(",")[0].trim().toLowerCase();
  let axiosGetSpy: any;

  const TOKENS = {
    adminEmail: "valid-admin-email-token",
    adminClaim: "valid-admin-claim-token",
    unverifiedAdminEmail: "unverified-admin-email-token",
    student1: "valid-student-1-token",
    student2: "valid-student-2-token",
  };

  function configureDefaultTokenVerifier() {
    mockState.verifyIdTokenMock.mockImplementation(async (token: string) => {
      if (token === TOKENS.adminEmail) {
        return { uid: "admin-uid-1", email: adminEmail, email_verified: true };
      }
      if (token === TOKENS.adminClaim) {
        return { uid: "admin-uid-2", email: "ops@campusai.com.ng", email_verified: false, role: "admin" };
      }
      if (token === TOKENS.unverifiedAdminEmail) {
        return { uid: "spoof-uid-1", email: adminEmail, email_verified: false };
      }
      if (token === TOKENS.student1) {
        return { uid: "user-student-1", email: "scholar@example.com", email_verified: true };
      }
      if (token === TOKENS.student2) {
        return { uid: "user-student-2", email: "other@example.com", email_verified: true };
      }
      throw new Error("Invalid or expired Firebase ID token");
    });
  }

  beforeAll(async () => {
    for (const key of [...ADMIN_CRED_ENV_KEYS, ...PAYMENT_ENV_KEYS]) {
      savedEnv[key] = process.env[key];
    }
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    for (const key of [...ADMIN_CRED_ENV_KEYS, ...PAYMENT_ENV_KEYS]) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    axiosGetSpy?.mockRestore();
    resetFirebaseAdminForTesting();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    mockState.reset();
    configureDefaultTokenVerifier();
    clearAdminCredEnv();
    clearPaymentEnv();
    axiosGetSpy?.mockRestore();
    axiosGetSpy = vi.spyOn(axios, "get").mockRejectedValue(new Error("Unexpected external HTTP call in test"));
    resetFirebaseAdminForTesting();
  });

  describe("Fail-closed authentication (401) & authorization (403) enforcement", () => {
    it("rejects missing, legacy hardcoded, and malformed tokens with 401 across admin and account endpoints", async () => {
      const protectedEndpoints: Array<{ path: string; method: string; body?: any; headers?: Record<string, string> }> = [
        { path: "/api/diag/firestore", method: "GET" },
        { path: "/api/diag/firestore", method: "GET", headers: { "x-admin-token": "CAMPUS@2026" } },
        { path: "/api/diag/keys", method: "GET", headers: { Authorization: "Bearer forged.jwt.token" } },
        { path: "/api/fstore-count", method: "POST", body: { collectionName: "users" } },
        { path: "/api/admin/recalibrate-traffic-and-users", method: "POST", body: { email: adminEmail, resetToReal: true } },
        { path: "/api/unilag/sync-firebase", method: "POST", body: {} },
        { path: "/api/admin/news/action", method: "POST", headers: { "x-admin-token": "CAMPUS@2026" }, body: { action: "delete", id: "news-123" } },
        { path: "/api/admin/clear-seo-cache", method: "POST", body: { slug: "test" } },
        { path: "/api/seed-manual", method: "POST", headers: { "x-admin-token": "CAMPUS@2026" }, body: { title: "Manual Seed Test" } },
        { path: "/api/activate-premium", method: "POST", body: { uid: "user-1", email: "student@example.com", voucherCode: "EMMANUEL2026" } },
        { path: "/api/restore-access", method: "POST", body: { uid: "user-1", email: "student@example.com" } },
        { path: "/api/verify-payment", method: "POST", body: { transaction_id: "tx-123", uid: "user-1" } },
      ];

      for (const ep of protectedEndpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`, {
          method: ep.method,
          headers: {
            "Content-Type": "application/json",
            ...(ep.headers || {}),
          },
          ...(ep.method !== "GET" ? { body: JSON.stringify(ep.body || {}) } : {}),
        });
        const payload = await res.json();
        expect(res.status, `Expected 401 for ${ep.method} ${ep.path}`).toBe(401);
        expect(payload.success).toBe(false);
      }
    });

    it("rejects authenticated non-admin students and unverified admin emails with 403", async () => {
      for (const callerToken of [TOKENS.student1, TOKENS.unverifiedAdminEmail]) {
        const adminGets = ["/api/diag/firestore", "/api/diag/keys"];
        for (const p of adminGets) {
          const res = await fetch(`${baseUrl}${p}`, {
            headers: { Authorization: `Bearer ${callerToken}` },
          });
          expect(res.status, `Expected 403 for GET ${p}`).toBe(403);
          expect((await res.json()).code).toBe("ADMIN_FORBIDDEN");
        }

        const countUsers = await fetch(`${baseUrl}/api/fstore-count`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${callerToken}`,
          },
          body: JSON.stringify({ collectionName: "users" }),
        });
        expect(countUsers.status).toBe(403);

        const newsAction = await fetch(`${baseUrl}/api/admin/news/action`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${callerToken}`,
          },
          body: JSON.stringify({ action: "delete", id: "news-1" }),
        });
        expect(newsAction.status).toBe(403);

        const overrideRes = await fetch(`${baseUrl}/api/activate-premium`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${callerToken}`,
          },
          body: JSON.stringify({ method: "admin_override" }),
        });
        expect(overrideRes.status).toBe(403);
        expect((await overrideRes.json()).code).toBe("ADMIN_FORBIDDEN");
      }

      // Non-admin trying to verify payment targeting another user's uid -> 403 UID_MISMATCH
      const mismatchRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({ transaction_id: "tx-abc", uid: "user-student-2" }),
      });
      expect(mismatchRes.status).toBe(403);
      expect((await mismatchRes.json()).code).toBe("UID_MISMATCH");
    });

    it("fails closed with 403 on Firecrawl webhook when unauthorized and 400 on SSRF target URLs", async () => {
      const whRes = await fetch(`${baseUrl}/api/webhooks/firecrawl`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ markdown: "# Spoofed update", url: "https://example.com" }),
      });
      expect(whRes.status).toBe(403);
      expect((await whRes.json()).code).toBe("WEBHOOK_UNAUTHORIZED");

      const ssrfUrls = [
        "http://127.0.0.1:8080/internal",
        "http://169.254.169.254/latest/meta-data/",
        "http://localhost:3000/api/diag/health",
        "http://10.0.0.5/secret",
      ];
      for (const badUrl of ssrfUrls) {
        const scrapeRes = await fetch(`${baseUrl}/api/firecrawl/scrape`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${TOKENS.adminClaim}`,
          },
          body: JSON.stringify({ url: badUrl }),
        });
        expect(scrapeRes.status, `Expected 400 SSRF block for ${badUrl}`).toBe(400);
      }
    });
  });

  describe("Fail-closed 503 behavior when Admin credentials are missing", () => {
    it("protects /api/diag/health behind admin auth and exposes minimal /api/health probe", async () => {
      const publicRes = await fetch(`${baseUrl}/api/health`);
      expect(publicRes.status).toBe(200);
      expect(await publicRes.json()).toEqual({ status: "ok" });

      const unauthDiag = await fetch(`${baseUrl}/api/diag/health`);
      expect(unauthDiag.status).toBe(401);

      const nonAdminDiag = await fetch(`${baseUrl}/api/diag/health`, {
        headers: { Authorization: `Bearer ${TOKENS.student1}` },
      });
      expect(nonAdminDiag.status).toBe(403);

      const res = await fetch(`${baseUrl}/api/diag/health`, {
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("ok");
      expect(body.adminSdkAvailable).toBe(false);
    });

    it("fails closed with 503 for authenticated callers when Admin DB credentials are missing", async () => {
      const endpoints: Array<{ path: string; method: string; headers?: Record<string, string>; body?: any }> = [
        {
          path: "/api/diag/firestore",
          method: "GET",
          headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
        },
        {
          path: "/api/fstore-count",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminClaim}` },
          body: { collectionName: "users" },
        },
        {
          path: "/api/admin/recalibrate-traffic-and-users",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
          body: { resetToReal: true },
        },
        {
          path: "/api/unilag/sync-firebase",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
          body: {},
        },
        {
          path: "/api/admin/news/action",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminClaim}` },
          body: { action: "delete", id: "news-123" },
        },
        {
          path: "/api/seed-manual",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
          body: { title: "Manual Seed Test" },
        },
        {
          path: "/api/activate-premium",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.student1}` },
          body: { voucherCode: "EMMANUEL2026" },
        },
        {
          path: "/api/restore-access",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.student1}` },
          body: {},
        },
        {
          path: "/api/verify-payment",
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.student1}` },
          body: { transaction_id: "tx-123", uid: "user-student-1" },
        },
        {
          path: "/api/cbt/report-question",
          method: "POST",
          body: { questionId: "q-101", comment: "Test report" },
        },
        {
          path: "/api/calculator/execute",
          method: "POST",
          body: { university: "University of Lagos", course: "Computer Science", jambScore: 290, postUtmeScore: 80 },
        },
        {
          path: "/api/webhooks/flutterwave",
          method: "POST",
          headers: { "verif-hash": "test-webhook-secret" },
          body: {
            event: "charge.completed",
            data: { id: "tx-1", status: "successful", amount: 500, currency: "NGN", customer: { email: "student@example.com" } },
          },
        },
      ];

      process.env.FLUTTERWAVE_WEBHOOK_SECRET = "test-webhook-secret";

      for (const ep of endpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`, {
          method: ep.method,
          headers: {
            "Content-Type": "application/json",
            ...(ep.headers || {}),
          },
          ...(ep.method !== "GET" ? { body: JSON.stringify(ep.body || {}) } : {}),
        });

        const payload = await res.json();
        expect(res.status, `Expected 503 for ${ep.method} ${ep.path}`).toBe(503);
        expect(payload.success).toBe(false);
        expect(payload.code).toBe("ADMIN_SDK_UNAVAILABLE");
      }
    });

    it("preserves public read-only and analytics endpoints without crashing", async () => {
      const newsRes = await fetch(`${baseUrl}/api/fstore-query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ collectionName: "news", limitCount: 5 }),
      });
      expect(newsRes.status).toBe(200);
      const newsJson = await newsRes.json();
      expect(newsJson.success).toBe(true);
      expect(Array.isArray(newsJson.data)).toBe(true);

      const metricsRes = await fetch(`${baseUrl}/api/stats/platform-real-metrics`);
      expect(metricsRes.status).toBe(200);
      const metricsJson = await metricsRes.json();
      expect(metricsJson.success).toBe(true);
      expect(typeof metricsJson.userCount).toBe("number");

      const usersCountRes = await fetch(`${baseUrl}/api/users/count`);
      expect(usersCountRes.status).toBe(200);
      const usersCountJson = await usersCountRes.json();
      expect(usersCountJson.success).toBe(true);
    });
  });

  describe("Authenticated Server-Side Admin & Scholar Operations with initialized Admin SDK", () => {
    it("verifies Firebase ID tokens and binds Admin, Payment, and Scholar identities securely", async () => {
      enableMockAdminCredentials();

      const healthRes = await fetch(`${baseUrl}/api/diag/health`, {
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(healthRes.status).toBe(200);
      expect((await healthRes.json()).adminSdkAvailable).toBe(true);

      // Admin via custom claim publishes news via /api/admin/news/action
      const publishRes = await fetch(`${baseUrl}/api/admin/news/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminClaim}`,
        },
        body: JSON.stringify({
          action: "publish",
          news: { title: "UNILAG 2026 Post-UTME Schedule", category: "Admission" },
        }),
      });
      expect(publishRes.status).toBe(200);
      const publishJson = await publishRes.json();
      expect(publishJson.success).toBe(true);
      expect(publishJson.id).toBeTruthy();

      // Verified Admin email reads /api/diag/firestore
      const diagRes = await fetch(`${baseUrl}/api/diag/firestore`, {
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(diagRes.status).toBe(200);
      const diagJson = await diagRes.json();
      expect(diagJson.success).toBe(true);
      expect(diagJson.newsCount).toBe(1);

      // Admin clears SEO cache cleanly
      const seoClearRes = await fetch(`${baseUrl}/api/admin/clear-seo-cache`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({ slug: "unilag-2026-post-utme-schedule" }),
      });
      expect(seoClearRes.status).toBe(200);

      // Seed a user document and verify /api/fstore-count for users succeeds for verified Admin
      mockState.ensureCollection("users").set("user-student-1", {
        email: "scholar@example.com",
        scholarCredits: 1,
        is_premium: false,
      });

      const countRes = await fetch(`${baseUrl}/api/fstore-count`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({ collectionName: "users" }),
      });
      expect(countRes.status).toBe(200);
      expect(await countRes.json()).toEqual({ success: true, count: 1 });

      // Flutterwave webhook requires valid signature + re-verifies with gateway & enforces idempotency via Admin SDK
      process.env.FLUTTERWAVE_WEBHOOK_SECRET = "test-wh-secret";
      process.env.FLUTTERWAVE_SECRET_KEY = "FLWSECK_TEST_MOCK";
      axiosGetSpy.mockImplementation(async (url: string) => {
        if (url.includes("/transactions/flw_tx_9001/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "flw_tx_9001",
                tx_ref: "ref-flw-9001",
                status: "successful",
                amount: 500,
                currency: "NGN",
                customer: { email: "scholar@example.com" },
                meta: { uid: "user-student-1", productType: "pack" },
              },
            },
          };
        }
        if (url.includes("/transactions/tx-dev-student2/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "tx-dev-student2",
                tx_ref: "ref-student-2",
                status: "successful",
                amount: 500,
                currency: "NGN",
                customer: { email: "other@example.com" },
                meta: { uid: "user-student-2", productType: "pack" },
              },
            },
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      });

      const webhookPayload = {
        event: "charge.completed",
        data: {
          id: "flw_tx_9001",
          tx_ref: "ref-flw-9001",
          status: "successful",
          amount: 500,
          currency: "NGN",
          customer: { email: "scholar@example.com" },
          meta: { uid: "user-student-1", productType: "pack" },
        },
      };

      const wh1 = await fetch(`${baseUrl}/api/webhooks/flutterwave`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "verif-hash": "test-wh-secret",
        },
        body: JSON.stringify(webhookPayload),
      });
      expect(wh1.status).toBe(200);
      expect(mockState.ensureCollection("users").get("user-student-1").is_premium).toBe(true);
      expect(mockState.ensureCollection("users").get("user-student-1").scholarCredits).toBe(6);

      const wh2 = await fetch(`${baseUrl}/api/webhooks/flutterwave`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "verif-hash": "test-wh-secret",
        },
        body: JSON.stringify(webhookPayload),
      });
      expect(wh2.status).toBe(200);
      expect((await wh2.json()).message).toBe("Webhook already processed");
      expect(mockState.ensureCollection("users").get("user-student-1").scholarCredits).toBe(6);

      // Student restores access using ONLY their verified Firebase token identity (ignores spoofed body email, adds 0 extra credits on repeat)
      const restoreRes = await fetch(`${baseUrl}/api/restore-access`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({ uid: "other-user", email: "victim@example.com" }),
      });
      expect(restoreRes.status).toBe(200);
      const restoreJson = await restoreRes.json();
      expect(restoreJson.success).toBe(true);
      expect(restoreJson.creditsAdded).toBe(0);
      expect(mockState.ensureCollection("users").get("user-student-1").scholarCredits).toBe(6);

      // Student cannot gain access using another user's email when student2 has no transactions
      const restoreOther = await fetch(`${baseUrl}/api/restore-access`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student2}`,
        },
        body: JSON.stringify({ email: "scholar@example.com" }),
      });
      expect(restoreOther.status).toBe(404);
      expect((await restoreOther.json()).success).toBe(false);

      // Authenticated payment verification grants credit to caller's verified uid
      const verifyPayRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student2}`,
        },
        body: JSON.stringify({ transaction_id: "tx-dev-student2", tx_ref: "ref-student-2", uid: "user-student-2", type: "pack" }),
      });
      expect(verifyPayRes.status).toBe(200);
      expect(mockState.ensureCollection("users").get("user-student-2")?.is_premium).toBe(true);
      expect(mockState.ensureCollection("users").get("user-student-2")?.scholarCredits).toBe(5);

      // Authenticated CBT question report binds userId strictly from verified Firebase token
      const cbtReportRes = await fetch(`${baseUrl}/api/cbt/report-question`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({ questionId: "q-42", reason: "Typo", userId: "spoofed-other-user" }),
      });
      expect(cbtReportRes.status).toBe(200);
      const cbtReports = Array.from(mockState.ensureCollection("question_reports").values());
      expect(cbtReports[0]?.userId).toBe("user-student-1");
      expect(cbtReports[0]?.userEmail).toBe("scholar@example.com");

      // Authenticated student voucher activation uses active Firestore voucher and binds strictly to req.authUser.uid
      mockState.ensureCollection("vouchers").set("SCHOLAR2026", {
        active: true,
        credits: 5,
        maxRedemptions: 10,
        redemptionCount: 0,
      });

      const activateRes = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student2}`,
        },
        body: JSON.stringify({ uid: "victim-uid", voucherCode: "SCHOLAR2026" }),
      });
      expect(activateRes.status).toBe(200);
      expect(mockState.ensureCollection("users").get("user-student-2")?.is_premium).toBe(true);
      expect(mockState.ensureCollection("users").get("user-student-2")?.scholarCredits).toBe(10);
      expect(mockState.ensureCollection("users").has("victim-uid")).toBe(false);

      // /api/calculator/execute binds authenticated caller identity & forces anonymous when unauthenticated
      const calcAuthedRes = await fetch(`${baseUrl}/api/calculator/execute`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({
          university: "University of Lagos",
          course: "Medicine and Surgery",
          jambScore: 300,
          postUtmeScore: 80,
          userEmail: "spoofed-victim@example.com",
        }),
      });
      expect(calcAuthedRes.status).toBe(200);
      const calcAuthedJson = await calcAuthedRes.json();
      expect(mockState.ensureCollection("predictions").get(calcAuthedJson.predictionId)?.userId).toBe("user-student-1");
      expect(mockState.ensureCollection("predictions").get(calcAuthedJson.predictionId)?.userEmail).toBe("scholar@example.com");

      const calcAnonRes = await fetch(`${baseUrl}/api/calculator/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          university: "University of Lagos",
          course: "Law",
          jambScore: 280,
          postUtmeScore: 75,
          userEmail: "spoofed@example.com",
        }),
      });
      expect(calcAnonRes.status).toBe(200);
      const calcAnonJson = await calcAnonRes.json();
      expect(mockState.ensureCollection("predictions").get(calcAnonJson.predictionId)?.userId).toBe("guest");
      expect(mockState.ensureCollection("predictions").get(calcAnonJson.predictionId)?.userEmail).toBe("guest@campusai.com.ng");
    });
  });

  describe("Stage 3: Payment Verification, Webhook Fail-Closed, Vouchers & Restore Anti-Replay", () => {
    it("fails closed when Flutterwave webhook or verification secrets are missing or webhook signature is forged", async () => {
      enableMockAdminCredentials();

      // Missing FLUTTERWAVE_WEBHOOK_SECRET -> 503 WEBHOOK_NOT_CONFIGURED
      const unconfiguredWh = await fetch(`${baseUrl}/api/webhooks/flutterwave`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "charge.completed", data: { id: "tx-missing-secret", status: "successful" } }),
      });
      expect(unconfiguredWh.status).toBe(503);
      expect((await unconfiguredWh.json()).code).toBe("WEBHOOK_NOT_CONFIGURED");

      // Missing FLUTTERWAVE_SECRET_KEY -> 503 PAYMENT_GATEWAY_UNCONFIGURED on /api/verify-payment
      const unconfiguredVerify = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({ transaction_id: "tx-123", type: "pack" }),
      });
      expect(unconfiguredVerify.status).toBe(503);
      expect((await unconfiguredVerify.json()).code).toBe("PAYMENT_GATEWAY_UNCONFIGURED");

      // Wrong or missing verif-hash -> 401 INVALID_SIGNATURE
      process.env.FLUTTERWAVE_WEBHOOK_SECRET = "real-wh-secret";
      const badSigWh = await fetch(`${baseUrl}/api/webhooks/flutterwave`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "verif-hash": "forged-secret",
        },
        body: JSON.stringify({ event: "charge.completed", data: { id: "tx-1", status: "successful" } }),
      });
      expect(badSigWh.status).toBe(401);
      expect((await badSigWh.json()).code).toBe("INVALID_SIGNATURE");
    });

    it("rejects currency tampering, underpayment, product substitution, and cross-user transaction theft", async () => {
      enableMockAdminCredentials();
      process.env.FLUTTERWAVE_SECRET_KEY = "FLWSECK_TEST_MOCK";

      mockState.ensureCollection("users").set("user-student-1", { email: "scholar@example.com", scholarCredits: 1, is_premium: false });
      mockState.ensureCollection("users").set("user-student-2", { email: "other@example.com", scholarCredits: 0, is_premium: false });

      axiosGetSpy.mockImplementation(async (url: string) => {
        if (url.includes("/transactions/tx-usd/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "tx-usd",
                tx_ref: "ref-usd",
                status: "successful",
                amount: 500,
                currency: "USD",
                customer: { email: "scholar@example.com" },
                meta: { uid: "user-student-1", productType: "pack" },
              },
            },
          };
        }
        if (url.includes("/transactions/tx-underpaid/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "tx-underpaid",
                tx_ref: "ref-underpaid",
                status: "successful",
                amount: 100,
                currency: "NGN",
                customer: { email: "scholar@example.com" },
                meta: { uid: "user-student-1" },
              },
            },
          };
        }
        if (url.includes("/transactions/tx-channel/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "tx-channel",
                tx_ref: "ref-channel",
                status: "successful",
                amount: 500,
                currency: "NGN",
                customer: { email: "scholar@example.com" },
                meta: { uid: "user-student-1", productType: "channel" },
              },
            },
          };
        }
        if (url.includes("/transactions/tx-owned-by-2/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "tx-owned-by-2",
                tx_ref: "ref-owned-2",
                status: "successful",
                amount: 500,
                currency: "NGN",
                customer: { email: "other@example.com" },
                meta: { uid: "user-student-2", productType: "pack" },
              },
            },
          };
        }
        if (url.includes("/transactions/tx-no-meta/verify")) {
          return {
            data: {
              status: "success",
              data: {
                id: "tx-no-meta",
                tx_ref: "ref-no-meta",
                status: "successful",
                amount: 500,
                currency: "NGN",
                customer: { email: "victim@example.com" },
              },
            },
          };
        }
        throw new Error(`Unexpected verify URL: ${url}`);
      });

      const usdRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-usd", type: "pack" }),
      });
      expect(usdRes.status).toBe(400);
      expect((await usdRes.json()).code).toBe("INVALID_CURRENCY");

      const underpaidRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-underpaid", type: "pack" }),
      });
      expect(underpaidRes.status).toBe(400);
      expect((await underpaidRes.json()).code).toBe("PAYMENT_AMOUNT_MISMATCH");

      const subRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-channel", type: "pack" }),
      });
      expect(subRes.status).toBe(400);
      expect((await subRes.json()).code).toBe("PRODUCT_TYPE_MISMATCH");

      const stolenMetaRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-owned-by-2", type: "pack" }),
      });
      expect(stolenMetaRes.status).toBe(403);
      expect((await stolenMetaRes.json()).code).toBe("PAYMENT_USER_MISMATCH");

      const stolenEmailRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-no-meta", type: "pack" }),
      });
      expect(stolenEmailRes.status).toBe(403);
      expect((await stolenEmailRes.json()).code).toBe("PAYMENT_USER_MISMATCH");

      // Legitimate claim by student2 succeeds once
      const claimRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student2}` },
        body: JSON.stringify({ transaction_id: "tx-owned-by-2", tx_ref: "ref-owned-2", type: "pack" }),
      });
      expect(claimRes.status).toBe(200);
      expect(mockState.ensureCollection("users").get("user-student-2")?.scholarCredits).toBe(5);

      // Even if a pre-existing tx record is referenced via verify_by_reference, another user cannot claim it (409)
      mockState.ensureCollection("transactions").set("tx-shared-victim", {
        transaction_id: "tx-shared-victim",
        tx_ref: "ref-shared-victim",
        uid: "user-student-2",
        email: "other@example.com",
        status: "success",
      });
      axiosGetSpy.mockResolvedValueOnce({
        data: {
          status: "success",
          data: {
            id: "tx-shared-victim",
            tx_ref: "ref-shared-victim",
            status: "successful",
            amount: 500,
            currency: "NGN",
            customer: { email: "scholar@example.com" },
          },
        },
      });
      const conflictRes = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-shared-victim", tx_ref: "ref-shared-victim", type: "pack" }),
      });
      expect(conflictRes.status).toBe(409);
      expect((await conflictRes.json()).code).toBe("TRANSACTION_ALREADY_CLAIMED");

      // Credits remained untouched on student1 across all rejected attempts
      expect(mockState.ensureCollection("users").get("user-student-1")?.is_premium).toBe(false);
      expect(mockState.ensureCollection("users").get("user-student-1")?.scholarCredits).toBe(1);
    });

    it("prevents replay double-crediting across verify-payment, webhooks, and repeated /api/restore-access calls", async () => {
      enableMockAdminCredentials();
      process.env.FLUTTERWAVE_SECRET_KEY = "FLWSECK_TEST_MOCK";
      process.env.FLUTTERWAVE_WEBHOOK_SECRET = "test-wh-secret";

      mockState.ensureCollection("users").set("user-student-1", {
        email: "scholar@example.com",
        scholarCredits: 2,
        is_premium: false,
      });

      axiosGetSpy.mockResolvedValue({
        data: {
          status: "success",
          data: {
            id: "tx-replay-1",
            tx_ref: "ref-replay-1",
            status: "successful",
            amount: 500,
            currency: "NGN",
            customer: { email: "scholar@example.com" },
            meta: { uid: "user-student-1", productType: "pack" },
          },
        },
      });

      // First verify grants +5 (total 7)
      const v1 = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-replay-1", tx_ref: "ref-replay-1", type: "pack" }),
      });
      expect(v1.status).toBe(200);
      expect((await v1.json()).entitlement?.scholarCredits).toBe(7);

      // Replay verify grants +0 (still 7)
      const v2 = await fetch(`${baseUrl}/api/verify-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ transaction_id: "tx-replay-1", tx_ref: "ref-replay-1", type: "pack" }),
      });
      expect(v2.status).toBe(200);
      const v2Json = await v2.json();
      expect(v2Json.alreadyProcessed).toBe(true);
      expect(mockState.ensureCollection("users").get("user-student-1")?.scholarCredits).toBe(7);

      // Replay via webhook also grants +0
      const whReplay = await fetch(`${baseUrl}/api/webhooks/flutterwave`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "verif-hash": "test-wh-secret" },
        body: JSON.stringify({
          event: "charge.completed",
          data: { id: "tx-replay-1", tx_ref: "ref-replay-1", status: "successful", amount: 500, currency: "NGN" },
        }),
      });
      expect(whReplay.status).toBe(200);
      expect((await whReplay.json()).message).toBe("Webhook already processed");
      expect(mockState.ensureCollection("users").get("user-student-1")?.scholarCredits).toBe(7);

      // Seed an uncredited webhook transaction (credited: false) from before user profile existed
      mockState.ensureCollection("transactions").set("tx-pending-recovery", {
        transaction_id: "tx-pending-recovery",
        tx_ref: "ref-pending-recovery",
        uid: null,
        email: "scholar@example.com",
        amount: 500,
        currency: "NGN",
        type: "pack",
        status: "success",
        credited: false,
      });

      // First restore-access credits pending tx once (+5 -> 12)
      const r1 = await fetch(`${baseUrl}/api/restore-access`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({}),
      });
      expect(r1.status).toBe(200);
      const r1Json = await r1.json();
      expect(r1Json.creditsAdded).toBe(5);
      expect(mockState.ensureCollection("users").get("user-student-1")?.scholarCredits).toBe(12);

      // Repeat restore-access adds 0 extra credits (cannot farm credits)
      const r2 = await fetch(`${baseUrl}/api/restore-access`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({}),
      });
      expect(r2.status).toBe(200);
      const r2Json = await r2.json();
      expect(r2Json.creditsAdded).toBe(0);
      expect(r2Json.alreadyRestored).toBe(true);
      expect(mockState.ensureCollection("users").get("user-student-1")?.scholarCredits).toBe(12);
    });

    it("blocks hardcoded legacy vouchers and enforces single-use per-user & max-redemption promo voucher rules", async () => {
      enableMockAdminCredentials();
      mockState.ensureCollection("users").set("user-student-1", { email: "scholar@example.com", scholarCredits: 1, is_premium: false });
      mockState.ensureCollection("users").set("user-student-2", { email: "other@example.com", scholarCredits: 1, is_premium: false });

      // Legacy hardcoded vouchers must fail closed
      for (const legacyCode of ["EMMANUEL2026", "CAMPUSAI_PROMO"]) {
        const res = await fetch(`${baseUrl}/api/activate-premium`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
          body: JSON.stringify({ voucherCode: legacyCode }),
        });
        expect(res.status).toBe(400);
        expect((await res.json()).code).toBe("INVALID_VOUCHER");
      }

      // Expired and inactive vouchers fail
      mockState.ensureCollection("vouchers").set("OLD2025", {
        active: true,
        credits: 5,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      mockState.ensureCollection("vouchers").set("DISABLED1", {
        active: false,
        credits: 5,
      });

      const expiredRes = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ voucherCode: "OLD2025" }),
      });
      expect(expiredRes.status).toBe(400);
      expect((await expiredRes.json()).code).toBe("VOUCHER_EXPIRED");

      const disabledRes = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ voucherCode: "DISABLED1" }),
      });
      expect(disabledRes.status).toBe(400);
      expect((await disabledRes.json()).code).toBe("VOUCHER_INACTIVE");

      // Active single-seat Firestore voucher can be redeemed once by student1, not replayed by student1, and not exceeded by student2
      mockState.ensureCollection("vouchers").set("LIMITED1", {
        active: true,
        credits: 5,
        maxRedemptions: 1,
        redemptionCount: 0,
      });

      const firstUse = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ voucherCode: "LIMITED1" }),
      });
      expect(firstUse.status).toBe(200);
      expect(mockState.ensureCollection("users").get("user-student-1")?.scholarCredits).toBe(6);

      const replayUse = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student1}` },
        body: JSON.stringify({ voucherCode: "LIMITED1" }),
      });
      expect(replayUse.status).toBe(409);
      expect((await replayUse.json()).code).toBe("VOUCHER_ALREADY_REDEEMED");

      const exhaustedUse = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student2}` },
        body: JSON.stringify({ voucherCode: "LIMITED1" }),
      });
      expect(exhaustedUse.status).toBe(400);
      expect((await exhaustedUse.json()).code).toBe("VOUCHER_EXHAUSTED");

      // Server env PROMO_VOUCHER_CODES supports one-time per-user claim tracking
      process.env.PROMO_VOUCHER_CODES = "CAMPUSVIP:3";
      const envVoucherUse = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student2}` },
        body: JSON.stringify({ voucherCode: "CAMPUSVIP" }),
      });
      expect(envVoucherUse.status).toBe(200);
      expect(mockState.ensureCollection("users").get("user-student-2")?.scholarCredits).toBe(4);

      const envVoucherReplay = await fetch(`${baseUrl}/api/activate-premium`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKENS.student2}` },
        body: JSON.stringify({ voucherCode: "CAMPUSVIP" }),
      });
      expect(envVoucherReplay.status).toBe(409);
      expect((await envVoucherReplay.json()).code).toBe("VOUCHER_ALREADY_REDEEMED");
    });
  });

  describe("ALOC & Secret Handling Safeguards", () => {
    it("fails closed when ALOC_API_KEY is unset and does not fall back to a hardcoded literal", async () => {
      const prevKey = process.env.ALOC_API_KEY;
      delete process.env.ALOC_API_KEY;
      try {
        expect(getAlocApiKey()).toBe("");

        const similarRes = await fetch(`${baseUrl}/api/aloc/similar/q-123`);
        expect(similarRes.status).toBe(503);
        const similarBody = await similarRes.json();
        expect(similarBody.success).toBe(false);
        expect(similarBody.error).toMatch(/ALOC_API_KEY/i);

        // /api/aloc/subjects serves safe fallback metadata without calling upstream when key is absent
        const subjectsRes = await fetch(`${baseUrl}/api/aloc/subjects`);
        expect(subjectsRes.status).toBe(200);
        const subjectsBody = await subjectsRes.json();
        expect(Array.isArray(subjectsBody.data)).toBe(true);
        expect(subjectsBody.data.length).toBeGreaterThan(0);

        process.env.ALOC_API_KEY = "ALOC_API_KEY=aloc_test_mock_token_12345";
        expect(getAlocApiKey()).toBe("aloc_test_mock_token_12345");
      } finally {
        if (prevKey === undefined) delete process.env.ALOC_API_KEY;
        else process.env.ALOC_API_KEY = prevKey;
      }
    });

    const withIsolatedProviderEnv = async (fn: () => Promise<void>) => {
      const snapshot = { ...process.env };
      try {
        for (const [key, value] of Object.entries(process.env)) {
          const upperKey = key.toUpperCase();
          const val = typeof value === "string" ? value : "";
          if (
            upperKey.includes("GEMINI") ||
            upperKey.includes("FIRECRAWL") ||
            upperKey.includes("RESEND") ||
            upperKey.includes("GOOGLE_API") ||
            val.includes("AIzaSy") ||
            val.includes("AQ.") ||
            val.startsWith("fc-") ||
            val.startsWith("re_")
          ) {
            delete process.env[key];
          }
        }
        await fn();
      } finally {
        for (const key of Object.keys(process.env)) {
          if (!(key in snapshot)) {
            delete process.env[key];
          }
        }
        for (const [key, value] of Object.entries(snapshot)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    };

    it("enforces admin auth, server-only RESEND_API_KEY, and fails closed when Resend is unconfigured", async () => {
      await withIsolatedProviderEnv(async () => {
        enableMockAdminCredentials();

        // Unauthenticated caller -> 401
        const unauthRes = await fetch(`${baseUrl}/api/admin/send-email`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            recipients: ["student@example.com"],
            subject: "Test",
            htmlContent: "<p>Hello</p>",
          }),
        });
        expect(unauthRes.status).toBe(401);

        // Non-admin student & unverified admin email -> 403 ADMIN_FORBIDDEN
        for (const callerToken of [TOKENS.student1, TOKENS.unverifiedAdminEmail]) {
          const forbiddenRes = await fetch(`${baseUrl}/api/admin/send-email`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${callerToken}`,
            },
            body: JSON.stringify({
              recipients: ["student@example.com"],
              subject: "Test",
              htmlContent: "<p>Hello</p>",
            }),
          });
          expect(forbiddenRes.status).toBe(403);
          expect((await forbiddenRes.json()).code).toBe("ADMIN_FORBIDDEN");
        }

        // Even with a spoofed browser-supplied apiKey or VITE_RESEND_API_KEY, server must fail closed with 503
        process.env.VITE_RESEND_API_KEY = "re_spoofed_vite_key_12345";
        const missingResendAdmin = await fetch(`${baseUrl}/api/admin/send-email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${TOKENS.adminEmail}`,
          },
          body: JSON.stringify({
            apiKey: "re_spoofed_browser_key_99999",
            recipients: ["student@example.com"],
            subject: "Test",
            htmlContent: "<p>Hello</p>",
          }),
        });
        expect(missingResendAdmin.status).toBe(503);
        const missingAdminBody = await missingResendAdmin.json();
        expect(missingAdminBody.success).toBe(false);
        expect(missingAdminBody.code).toBe("EMAIL_PROVIDER_UNCONFIGURED");
        expect(missingAdminBody.error).toMatch(/RESEND_API_KEY/i);

        // Public calculation email endpoint also fails closed with 503 when RESEND_API_KEY is unset
        const missingResendCalc = await fetch(`${baseUrl}/api/send-calculation-email`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${TOKENS.student1}`,
          },
          body: JSON.stringify({
            email: "scholar@example.com",
            university: "UNILAG",
            course: "Computer Science",
            aggregateScore: "74.5",
            departmentalCutoff: "70.0",
            verdict: "Strong Standing",
            probability: 85,
          }),
        });
        expect(missingResendCalc.status).toBe(503);
        const missingCalcBody = await missingResendCalc.json();
        expect(missingCalcBody.success).toBe(false);
        expect(missingCalcBody.code).toBe("EMAIL_PROVIDER_UNCONFIGURED");
      });
    });

    it("fails closed when FIRECRAWL_API_KEY is missing and ignores VITE_FIRECRAWL_API_KEY on the server", async () => {
      await withIsolatedProviderEnv(async () => {
        enableMockAdminCredentials();
        process.env.VITE_FIRECRAWL_API_KEY = "fc-vite_leaked_key_1234567890abcdef1234567890";

        expect(getFirecrawlKeys()).toEqual([]);

        const res = await fetch(`${baseUrl}/api/admin/firecrawl-research`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${TOKENS.adminEmail}`,
          },
          body: JSON.stringify({ universityName: "FUTA" }),
        });
        expect(res.status).toBe(503);
        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.code).toBe("FIRECRAWL_UNCONFIGURED");
        expect(body.error).toMatch(/FIRECRAWL_API_KEY/i);

        process.env.FIRECRAWL_API_KEY = "fc-server_valid_key_1234567890abcdef1234567890";
        expect(getFirecrawlKeys()).toEqual(["fc-server_valid_key_1234567890abcdef1234567890"]);
      });
    });

    it("fails closed when GEMINI_API_KEY is missing and ignores VITE_GEMINI_API_KEY on the server", async () => {
      await withIsolatedProviderEnv(async () => {
        process.env.VITE_GEMINI_API_KEY = "AIzaSyViteLeakedKey12345678901234567890123";

        expect(getActiveApiKey()).toBe("");
        expect(getGeminiKeys()).toEqual([]);

        const transcribeRes = await fetch(`${baseUrl}/api/ai/transcribe`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audioBase64: "dGVzdF9hdWRpb19wYXlsb2FkXzEyMzQ=", mimeType: "audio/webm" }),
        });
        expect(transcribeRes.status).toBe(503);
        const transcribeBody = await transcribeRes.json();
        expect(transcribeBody.success).toBe(false);
        expect(transcribeBody.code).toBe("GEMINI_UNCONFIGURED");

        const ttsRes = await fetch(`${baseUrl}/api/ai/tts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Hello candidate" }),
        });
        expect(ttsRes.status).toBe(503);
        const ttsBody = await ttsRes.json();
        expect(ttsBody.success).toBe(false);
        expect(ttsBody.code).toBe("GEMINI_UNCONFIGURED");

        const voiceRes = await fetch(`${baseUrl}/api/ai/voice-assistant`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userMessage: "What is FUTA cut-off?" }),
        });
        expect(voiceRes.status).toBe(503);
        const voiceBody = await voiceRes.json();
        expect(voiceBody.success).toBe(false);
        expect(voiceBody.code).toBe("GEMINI_UNCONFIGURED");

        process.env.GEMINI_API_KEY = "AIzaSyServerValidKey1234567890123456789012";
        expect(getActiveApiKey()).toBe("AIzaSyServerValidKey1234567890123456789012");
        expect(getGeminiKeys()).toContain("AIzaSyServerValidKey1234567890123456789012");
      });
    });

    it("protects /api/admin/r2/smoke-test behind admin auth, fails closed when unconfigured, and verifies upload/get/list/delete", async () => {
      const r2EnvKeys = [
        "R2_ACCOUNT_ID",
        "R2_ENDPOINT",
        "R2_BUCKET",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
      ];
      const savedR2: Record<string, string | undefined> = {};
      for (const k of r2EnvKeys) {
        savedR2[k] = process.env[k];
        delete process.env[k];
      }
      resetR2ClientForTesting();

      const mockObjects = new Map<string, Buffer>();
      const s3SendSpy = vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command: any) => {
        if (command instanceof PutObjectCommand) {
          mockObjects.set(command.input.Key!, Buffer.from(command.input.Body as Buffer));
          return { ETag: '"mock-etag"' };
        }
        if (command instanceof GetObjectCommand) {
          const buf = mockObjects.get(command.input.Key!);
          if (!buf) {
            const err: any = new Error("NoSuchKey");
            err.name = "NoSuchKey";
            throw err;
          }
          return { Body: { transformToByteArray: async () => new Uint8Array(buf) }, ContentType: "text/plain" };
        }
        if (command instanceof ListObjectsV2Command) {
          const prefix = command.input.Prefix || "";
          return {
            Contents: Array.from(mockObjects.entries())
              .filter(([k]) => k.startsWith(prefix))
              .map(([Key, buf]) => ({ Key, Size: buf.byteLength })),
            IsTruncated: false,
          };
        }
        if (command instanceof DeleteObjectCommand) {
          mockObjects.delete(command.input.Key!);
          return {};
        }
        throw new Error("Unexpected S3 command");
      });

      try {
        enableMockAdminCredentials();

        const unauthRes = await fetch(`${baseUrl}/api/admin/r2/smoke-test`, { method: "POST" });
        expect(unauthRes.status).toBe(401);

        const nonAdminRes = await fetch(`${baseUrl}/api/admin/r2/smoke-test`, {
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.student1}` },
        });
        expect(nonAdminRes.status).toBe(403);
        expect((await nonAdminRes.json()).code).toBe("ADMIN_FORBIDDEN");

        // Missing R2 credentials -> controlled 503 R2_UNCONFIGURED without crashing server
        const missingRes = await fetch(`${baseUrl}/api/admin/r2/smoke-test`, {
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
        });
        expect(missingRes.status).toBe(503);
        const missingBody = await missingRes.json();
        expect(missingBody.success).toBe(false);
        expect(missingBody.code).toBe("R2_UNCONFIGURED");
        expect(missingBody.missingEnvVars).toEqual(r2EnvKeys);

        // Configured R2 credentials -> upload, retrieve & verify, list, delete succeed
        process.env.R2_ACCOUNT_ID = "b9be6fd3d9d0156a484b04248f06acfd";
        process.env.R2_ENDPOINT = "https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com";
        process.env.R2_BUCKET = "campusai-historical-research";
        process.env.R2_ACCESS_KEY_ID = "mock-r2-access-key";
        process.env.R2_SECRET_ACCESS_KEY = "mock-r2-secret-key";
        resetR2ClientForTesting();

        const okRes = await fetch(`${baseUrl}/api/admin/r2/smoke-test`, {
          method: "POST",
          headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
        });
        expect(okRes.status).toBe(200);
        const okBody = await okRes.json();
        expect(okBody.success).toBe(true);
        expect(okBody.bucket).toBe("campusai-historical-research");
        expect(okBody.steps.upload.ok).toBe(true);
        expect(okBody.steps.retrieveAndVerify.contentMatched).toBe(true);
        expect(okBody.steps.list.foundInListing).toBe(true);
        expect(okBody.steps.delete.ok).toBe(true);
        expect(okBody.steps.cleanupVerified.ok).toBe(true);
        expect(mockObjects.size).toBe(0);
      } finally {
        s3SendSpy.mockRestore();
        for (const k of r2EnvKeys) {
          if (savedR2[k] === undefined) delete process.env[k];
          else process.env[k] = savedR2[k];
        }
        resetR2ClientForTesting();
      }
    });

    it("fails closed with 503 ADMIN_SDK_UNAVAILABLE on /api/admin/research/documents/meta/registry when Admin SDK is unavailable", async () => {
      // Unauthenticated -> 401
      const unauthRes = await fetch(`${baseUrl}/api/admin/research/documents/meta/registry`);
      expect(unauthRes.status).toBe(401);

      // Authenticated non-admin -> 403
      const nonAdminRes = await fetch(`${baseUrl}/api/admin/research/documents/meta/registry`, {
        headers: { Authorization: `Bearer ${TOKENS.student1}` },
      });
      expect(nonAdminRes.status).toBe(403);
      expect((await nonAdminRes.json()).code).toBe("ADMIN_FORBIDDEN");

      // Authenticated admin, but NO Admin SDK credentials -> must return 503 (never silent static fallback)
      const unavailRes = await fetch(`${baseUrl}/api/admin/research/documents/meta/registry`, {
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(unavailRes.status).toBe(503);
      const unavailBody = await unavailRes.json();
      expect(unavailBody.success).toBe(false);
      expect(unavailBody.code).toBe("ADMIN_SDK_UNAVAILABLE");

      // Authenticated admin WITH Admin SDK credentials -> 200 with canonical registry
      enableMockAdminCredentials();
      resetFirebaseAdminForTesting();
      const okRes = await fetch(`${baseUrl}/api/admin/research/documents/meta/registry`, {
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(okRes.status).toBe(200);
      const okBody = await okRes.json();
      expect(okBody.success).toBe(true);
      expect(Array.isArray(okBody.institutions)).toBe(true);
      expect(okBody.institutions.length).toBeGreaterThan(0);
    });

    it("blocks special-purpose IPv6 ranges in PDF SSRF validation and allows global unicast", () => {
      const blocked = [
        "::1",
        "::",
        "::ffff:127.0.0.1",
        "fe80::1",
        "fc00::1",
        "fd12:3456:789a::1",
        "2001:0000:4136:e378::1",
        "2001:0db8::1",
        "2001:2::1",
        "2002:7f00:0001::",
        "2002:a9fe:a9fe::",
      ];
      for (const addr of blocked) {
        expect(isPublicPdfAddress(addr), `Expected IPv6 ${addr} to be blocked`).toBe(false);
      }
      expect(isPublicPdfAddress("2606:4700:4700::1111")).toBe(true);
      expect(isPublicPdfAddress("2001:4860:4860::8888")).toBe(true);
    });

    it("enforces server-authoritative stats, global calculations, ad activation, comment deletion, and production CORS", async () => {
      enableMockAdminCredentials();
      resetFirebaseAdminForTesting();

      // 1. /api/stats/track
      const badStat = await fetch(`${baseUrl}/api/stats/track`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "arbitrary_override" }),
      });
      expect(badStat.status).toBe(400);

      const pageViewRes = await fetch(`${baseUrl}/api/stats/track`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "page_view", isNewVisitor: true }),
      });
      expect(pageViewRes.status).toBe(200);
      expect(mockState.ensureCollection("site_analytics").get("traffic")?.pageViews).toBe(1);
      expect(mockState.ensureCollection("site_analytics").get("traffic")?.uniqueVisitors).toBe(1);

      const calcStatRes = await fetch(`${baseUrl}/api/stats/track`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "simple_calculation" }),
      });
      expect(calcStatRes.status).toBe(200);
      const today = new Date().toISOString().split("T")[0];
      expect(mockState.ensureCollection("calculation_stats").get(today)?.count).toBe(1);

      // 2. /api/calculations/global guest & authed UID binding
      const guestLog = await fetch(`${baseUrl}/api/calculations/global`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: "spoofed-uid",
          university: "UNILAG",
          course: "Computer Science",
          aggregateScore: 76.5,
        }),
      });
      expect(guestLog.status).toBe(200);
      const guestLogJson = await guestLog.json();
      expect(guestLogJson.userId).toBe("guest");
      expect(guestLogJson.isGuest).toBe(true);

      const authLog = await fetch(`${baseUrl}/api/calculations/global`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({
          university: "UNILAG",
          course: "Medicine",
          aggregateScore: 81.2,
        }),
      });
      expect(authLog.status).toBe(200);
      const authLogJson = await authLog.json();
      expect(authLogJson.userId).toBe("user-student-1");
      expect(authLogJson.isGuest).toBe(false);

      // 3. /api/ads/activate fails closed without auth or gateway secret
      const unauthAd = await fetch(`${baseUrl}/api/ads/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adId: "ad-1", transactionId: "tx-1" }),
      });
      expect(unauthAd.status).toBe(401);

      const unconfAd = await fetch(`${baseUrl}/api/ads/activate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({ adId: "ad-1", transactionId: "tx-1" }),
      });
      expect(unconfAd.status).toBe(503);

      // 4. DELETE /api/discussions/:postId/comments/:commentId enforces ownership
      mockState.ensureCollection("discussions").set("disc-1", {
        authorId: "user-student-1",
        comments: [{ id: "c-1", authorId: "user-student-1", text: "Original comment" }],
      });

      const forbiddenDel = await fetch(`${baseUrl}/api/discussions/disc-1/comments/c-1`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${TOKENS.student2}` },
      });
      expect(forbiddenDel.status).toBe(403);
      expect(mockState.ensureCollection("discussions").get("disc-1")?.comments?.length).toBe(1);

      const ownerDel = await fetch(`${baseUrl}/api/discussions/disc-1/comments/c-1`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${TOKENS.student1}` },
      });
      expect(ownerDel.status).toBe(200);
      expect(mockState.ensureCollection("discussions").get("disc-1")?.comments?.length).toBe(0);

      // 5. Production CORS rejects untrusted Origin without reflecting it
      const prevNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        const corsRes = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: "https://evil.example.com" },
        });
        expect(corsRes.status).toBe(403);
        expect(corsRes.headers.get("access-control-allow-origin")).toBeNull();
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
      }
    });
  });
});
