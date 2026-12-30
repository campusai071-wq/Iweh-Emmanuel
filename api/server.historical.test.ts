// @vitest-environment node
import http from "http";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import axios from "axios";
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// Isolated in-memory mock store for Stage 2 Historical Evidence API integration tests
// (zero real Firebase, R2, or Gemini calls).
const mockState = vi.hoisted(() => {
  const apps: any[] = [];
  const store = new Map<string, Map<string, any>>();
  let autoIdSeq = 1;
  const verifyIdTokenMock = vi.fn();
  const generateContentMock = vi.fn();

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
    generateContentMock.mockReset();
  };

  const buildQuery = (
    collectionName: string,
    filters: Array<{ field: string; op: string; val: any }> = [],
    limitVal?: number
  ) => {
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
      where: (field: string, op: string, val: any) =>
        buildQuery(collectionName, [...filters, { field, op, val }], limitVal),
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

  const makeCollectionRef = (name: string): any => ({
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
  });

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
      collection: (subName: string) => makeCollectionRef(`${collectionName}/${docId}/${subName}`),
    };
    return ref;
  };

  const mockFirestore = {
    collection: (name: string) => makeCollectionRef(name),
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
        update: (ref: any, data: any) => ops.push(() => ref.update(data)),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };

  return {
    apps,
    store,
    ensureCollection,
    reset,
    mockFirestore,
    verifyIdTokenMock,
    generateContentMock,
  };
});

vi.mock("@google/genai", () => ({
  Type: {
    OBJECT: "OBJECT",
    STRING: "STRING",
    NUMBER: "NUMBER",
    INTEGER: "INTEGER",
    BOOLEAN: "BOOLEAN",
    ARRAY: "ARRAY",
  },
  GoogleGenAI: class MockGoogleGenAI {
    models = {
      generateContent: (...args: any[]) => mockState.generateContentMock(...args),
    };
  },
}));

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
import { app } from "./server";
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

const R2_ENV_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ENDPOINT",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
];

const AI_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
  "HUGGINGFACE_API_KEY",
  "DEEPSEEK_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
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

describe("Stage 2 Historical Evidence Extraction & Read-Only Inventory Routes (api/server.ts)", () => {
  let server: http.Server;
  let baseUrl = "";
  const savedEnv: Record<string, string | undefined> = {};
  const adminEmail = (process.env.ADMIN_EMAIL || "eiweh123@gmail.com").split(",")[0].trim().toLowerCase();
  let axiosGetSpy: any;

  const TOKENS = {
    adminEmail: "valid-admin-email-token",
    student1: "valid-student-1-token",
  };

  function configureDefaultTokenVerifier() {
    mockState.verifyIdTokenMock.mockImplementation(async (token: string) => {
      if (token === TOKENS.adminEmail) {
        return { uid: "admin-uid-1", email: adminEmail, email_verified: true };
      }
      if (token === TOKENS.student1) {
        return { uid: "user-student-1", email: "scholar@example.com", email_verified: true };
      }
      throw new Error("Invalid or expired Firebase ID token");
    });
  }

  function withMockR2AndAi<T>(
    fn: (ctx: { mockObjects: Map<string, Buffer>; writeCommands: string[] }) => Promise<T>
  ): Promise<T> {
    const saved: Record<string, string | undefined> = {};
    for (const k of [...R2_ENV_KEYS, ...AI_ENV_KEYS]) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    process.env.R2_ACCOUNT_ID = "b9be6fd3d9d0156a484b04248f06acfd";
    process.env.R2_ENDPOINT = "https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com";
    process.env.R2_BUCKET = "campusai-historical-research";
    process.env.R2_ACCESS_KEY_ID = "mock-r2-access-key";
    process.env.R2_SECRET_ACCESS_KEY = "mock-r2-secret-key";
    process.env.GEMINI_API_KEY = "mock-gemini-key-for-stage2-tests";
    resetR2ClientForTesting();

    const mockObjects = new Map<string, Buffer>();
    const writeCommands: string[] = [];

    const s3SendSpy = vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command: any) => {
      if (command instanceof GetObjectCommand) {
        const buf = mockObjects.get(command.input.Key!);
        if (!buf) {
          const err: any = new Error("NoSuchKey");
          err.name = "NoSuchKey";
          throw err;
        }
        return {
          Body: Readable.from([buf]),
          ContentLength: buf.length,
        };
      }
      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix || "";
        const contents = Array.from(mockObjects.entries())
          .filter(([k]) => k.startsWith(prefix))
          .map(([Key, buf]) => ({ Key, Size: buf.length }));
        return { Contents: contents, IsTruncated: false };
      }
      if (command instanceof PutObjectCommand) {
        writeCommands.push(`PUT:${command.input.Key}`);
        throw new Error("Unexpected PutObjectCommand during Stage 2 test");
      }
      if (command instanceof DeleteObjectCommand) {
        writeCommands.push(`DELETE:${command.input.Key}`);
        throw new Error("Unexpected DeleteObjectCommand during Stage 2 test");
      }
      throw new Error(`Unexpected S3 command: ${command?.constructor?.name}`);
    });

    return fn({ mockObjects, writeCommands }).finally(() => {
      s3SendSpy.mockRestore();
      for (const k of [...R2_ENV_KEYS, ...AI_ENV_KEYS]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      resetR2ClientForTesting();
    });
  }

  function seedVaultDoc(
    docId: string,
    content: string,
    opts?: {
      storageKey?: string;
      institutionId?: string;
      institutionName?: string;
      academicSession?: string;
      title?: string;
      isDeleted?: boolean;
      fileSizeOverride?: number;
    }
  ) {
    const buf = Buffer.from(content, "utf-8");
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const storageKey = opts?.storageKey || `historical-research/${docId}/v1/report.txt`;
    const now = "2026-01-10T10:00:00.000Z";
    const fileSize = opts?.fileSizeOverride ?? buf.length;

    const docRecord = {
      documentId: docId,
      title: opts?.title || "FUTA Historical Admission Report",
      description: "Test document",
      institutionId: opts?.institutionId || "futa",
      institutionName: opts?.institutionName || "Federal University of Technology, Akure",
      academicSession: opts?.academicSession || "2024/2025",
      documentCategory: "cutoff_list",
      sourceTier: "OFFICIAL_INSTITUTIONAL",
      publicationDate: "2025-02-01",
      originalFileName: "report.txt",
      contentType: "text/plain",
      fileSize,
      sha256,
      storageKey,
      version: 1,
      verificationStatus: "pending_review",
      extractionStatus: "not_started",
      evidenceLinkCount: 0,
      isDeleted: Boolean(opts?.isDeleted),
      uploadedAt: now,
      updatedAt: now,
    };

    mockState.ensureCollection("historical_research_documents").set(docId, docRecord);
    mockState.ensureCollection(`historical_research_documents/${docId}/versions`).set("1", {
      version: 1,
      documentId: docId,
      originalFileName: "report.txt",
      contentType: "text/plain",
      fileSize,
      sha256,
      storageKey,
      isPurged: false,
      uploadedAt: now,
    });

    return { buf, sha256, storageKey, docRecord };
  }

  beforeAll(async () => {
    for (const key of [...ADMIN_CRED_ENV_KEYS, ...R2_ENV_KEYS, ...AI_ENV_KEYS]) {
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
    for (const key of [...ADMIN_CRED_ENV_KEYS, ...R2_ENV_KEYS, ...AI_ENV_KEYS]) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    axiosGetSpy?.mockRestore();
    resetFirebaseAdminForTesting();
    resetR2ClientForTesting();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    mockState.reset();
    configureDefaultTokenVerifier();
    clearAdminCredEnv();
    axiosGetSpy?.mockRestore();
    axiosGetSpy = vi.spyOn(axios, "get").mockRejectedValue(new Error("Unexpected external HTTP call in test"));
    resetFirebaseAdminForTesting();
  });

  it("enforces 401, 403, and 503 ADMIN_SDK_UNAVAILABLE on all four Stage 2 routes", async () => {
    const routes = [
      { method: "GET", path: "/api/admin/research/documents/meta/inventory" },
      { method: "POST", path: "/api/admin/research/documents/doc_stage2_test/extract-evidence" },
      { method: "GET", path: "/api/admin/research/documents/doc_stage2_test/extraction-status" },
      { method: "GET", path: "/api/admin/research/evidence" },
    ];

    for (const r of routes) {
      const unauth = await fetch(`${baseUrl}${r.path}`, { method: r.method });
      expect(unauth.status, `${r.method} ${r.path} unauth`).toBe(401);

      const nonAdmin = await fetch(`${baseUrl}${r.path}`, {
        method: r.method,
        headers: { Authorization: `Bearer ${TOKENS.student1}` },
      });
      expect(nonAdmin.status, `${r.method} ${r.path} non-admin`).toBe(403);
      expect((await nonAdmin.json()).code).toBe("ADMIN_FORBIDDEN");

      // Admin token present, Admin SDK credentials missing -> fail closed 503
      const unavail = await fetch(`${baseUrl}${r.path}`, {
        method: r.method,
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(unavail.status, `${r.method} ${r.path} sdk unavailable`).toBe(503);
      expect((await unavail.json()).code).toBe("ADMIN_SDK_UNAVAILABLE");
    }
  });

  it("rejects invalid IDs, versions, sourceScope, and missing documents with 400/404", async () => {
    enableMockAdminCredentials();
    resetFirebaseAdminForTesting();

    const badIdPost = await fetch(`${baseUrl}/api/admin/research/documents/a/extract-evidence`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(badIdPost.status).toBe(400);
    expect((await badIdPost.json()).code).toBe("INVALID_DOCUMENT_ID");

    const badIdStatus = await fetch(`${baseUrl}/api/admin/research/documents/bad%20id!/extraction-status`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(badIdStatus.status).toBe(400);
    expect((await badIdStatus.json()).code).toBe("INVALID_DOCUMENT_ID");

    const badIdEv = await fetch(`${baseUrl}/api/admin/research/evidence?documentId=x!`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(badIdEv.status).toBe(400);
    expect((await badIdEv.json()).code).toBe("INVALID_DOCUMENT_ID");

    const badVersion = await fetch(`${baseUrl}/api/admin/research/documents/doc_valid_123/extract-evidence`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKENS.adminEmail}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ version: 0 }),
    });
    expect(badVersion.status).toBe(400);
    expect((await badVersion.json()).code).toBe("INVALID_VERSION");

    const badVersionStatus = await fetch(`${baseUrl}/api/admin/research/documents/doc_valid_123/extraction-status?version=-1`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(badVersionStatus.status).toBe(400);
    expect((await badVersionStatus.json()).code).toBe("INVALID_VERSION");

    const badScope = await fetch(`${baseUrl}/api/admin/research/evidence?sourceScope=UNKNOWN_SCOPE`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(badScope.status).toBe(400);
    expect((await badScope.json()).code).toBe("INVALID_SOURCE_SCOPE");

    const missingPost = await fetch(`${baseUrl}/api/admin/research/documents/doc_missing_999/extract-evidence`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(missingPost.status).toBe(404);
    expect((await missingPost.json()).code).toBe("DOCUMENT_NOT_FOUND");

    const missingStatus = await fetch(`${baseUrl}/api/admin/research/documents/doc_missing_999/extraction-status`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(missingStatus.status).toBe(404);
    expect((await missingStatus.json()).code).toBe("DOCUMENT_NOT_FOUND");
  });

  it("runs mocked extraction end-to-end, preserves original vault doc, blocks duplicates, and supports status/evidence queries", async () => {
    enableMockAdminCredentials();
    resetFirebaseAdminForTesting();

    await withMockR2AndAi(async ({ mockObjects, writeCommands }) => {
      const seeded = seedVaultDoc(
        "doc_futa_2024",
        "FUTA Computer Science merit cutoff for 2024/2025 was 74.5.\fPage 2: FUTA Software Engineering merit cutoff was 71.2."
      );
      mockObjects.set(seeded.storageKey, seeded.buf);

      mockState.generateContentMock.mockResolvedValue({
        text: JSON.stringify([
          {
            departmentName: "Computer Science",
            academicSession: "2024/2025",
            evidenceCategory: "cutoff_score",
            sourceScope: "INSTITUTION_SPECIFIC",
            pageNumber: 1,
            statement: "FUTA Computer Science merit cutoff for 2024/2025 was 74.5.",
            confidence: 0.92,
          },
          {
            departmentName: "Software Engineering",
            academicSession: "2024/2025",
            evidenceCategory: "cutoff_score",
            sourceScope: "INSTITUTION_SPECIFIC",
            pageNumber: 2,
            statement: "FUTA Software Engineering merit cutoff for 2024/2025 was 71.2.",
          },
        ]),
      });

      // 1. Trigger extraction
      const extractRes = await fetch(`${baseUrl}/api/admin/research/documents/doc_futa_2024/extract-evidence`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TOKENS.adminEmail}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ version: 1 }),
      });
      expect(extractRes.status).toBe(200);
      const extractBody = await extractRes.json();
      expect(extractBody.success).toBe(true);
      expect(extractBody.status).toBe("COMPLETED");
      expect(extractBody.skippedDuplicate).toBe(false);
      expect(extractBody.evidenceCount).toBe(2);
      expect(extractBody.newEvidenceCount).toBe(2);

      // Verify zero R2 writes
      expect(writeCommands).toEqual([]);

      // Verify separate collections populated & never auto-promoted to verified_official
      expect(mockState.ensureCollection("historical_extraction_jobs").size).toBe(1);
      expect(mockState.ensureCollection("historical_document_pages").size).toBe(2);
      const storedEvidence = Array.from(mockState.ensureCollection("historical_evidence_records").values());
      expect(storedEvidence.length).toBe(2);
      for (const rec of storedEvidence) {
        expect(rec.verificationStatus).toBe("pending_verification");
        expect(rec.requiresHumanReview).toBe(true);
      }

      // Verify original vault document metadata & R2 linkage preserved
      const preservedDoc = mockState.ensureCollection("historical_research_documents").get("doc_futa_2024");
      expect(preservedDoc.title).toBe(seeded.docRecord.title);
      expect(preservedDoc.storageKey).toBe(seeded.storageKey);
      expect(preservedDoc.sha256).toBe(seeded.sha256);
      expect(preservedDoc.verificationStatus).toBe("pending_review");
      expect(preservedDoc.extractionStatus).toBe("not_started");
      expect(preservedDoc.evidenceLinkCount).toBe(2);

      // 2. Duplicate trigger without forceRetry -> skipped safely
      const dupRes = await fetch(`${baseUrl}/api/admin/research/documents/doc_futa_2024/extract-evidence`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TOKENS.adminEmail}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });
      expect(dupRes.status).toBe(200);
      const dupBody = await dupRes.json();
      expect(dupBody.status).toBe("ALREADY_PROCESSED");
      expect(dupBody.skippedDuplicate).toBe(true);

      // 3. forceRetry: true -> idempotent deduplication (zero new duplicate evidence rows)
      const retryRes = await fetch(`${baseUrl}/api/admin/research/documents/doc_futa_2024/extract-evidence`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${TOKENS.adminEmail}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ forceRetry: true }),
      });
      expect(retryRes.status).toBe(200);
      const retryBody = await retryRes.json();
      expect(retryBody.status).toBe("COMPLETED");
      expect(retryBody.newEvidenceCount).toBe(0);
      expect(mockState.ensureCollection("historical_evidence_records").size).toBe(2);

      // 4. Inspect extraction status with pages & evidence
      const statusRes = await fetch(
        `${baseUrl}/api/admin/research/documents/doc_futa_2024/extraction-status?includePages=true`,
        { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
      );
      expect(statusRes.status).toBe(200);
      const statusBody = await statusRes.json();
      expect(statusBody.success).toBe(true);
      expect(statusBody.documentId).toBe("doc_futa_2024");
      expect(statusBody.latestJob?.status).toBe("COMPLETED");
      expect(statusBody.pages?.length).toBe(2);
      expect(statusBody.evidence?.length).toBe(2);
      expect(statusBody.evidenceCount).toBe(2);

      const statusNoEv = await fetch(
        `${baseUrl}/api/admin/research/documents/doc_futa_2024/extraction-status?includeEvidence=false`,
        { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
      );
      expect(statusNoEv.status).toBe(200);
      const statusNoEvBody = await statusNoEv.json();
      expect(statusNoEvBody.evidence).toBeUndefined();
      expect(statusNoEvBody.evidenceCount).toBe(2);

      // 5. Query extracted evidence with filters
      const filteredEvRes = await fetch(
        `${baseUrl}/api/admin/research/evidence?documentId=doc_futa_2024&sourceScope=INSTITUTION_SPECIFIC&departmentName=Computer&queryText=74.5`,
        { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
      );
      expect(filteredEvRes.status).toBe(200);
      const filteredEvBody = await filteredEvRes.json();
      expect(filteredEvBody.count).toBe(1);
      expect(filteredEvBody.evidence[0].departmentName).toBe("Computer Science");
    });
  });

  it("returns 422 FAILED with zero fabricated evidence when AI extraction fails or returns invalid JSON", async () => {
    enableMockAdminCredentials();
    resetFirebaseAdminForTesting();

    await withMockR2AndAi(async ({ mockObjects, writeCommands }) => {
      const seeded = seedVaultDoc(
        "doc_fail_ai",
        "National JAMB 2022 quota and admissions statistics summary."
      );
      mockObjects.set(seeded.storageKey, seeded.buf);

      mockState.generateContentMock.mockResolvedValue({
        text: "NOT_VALID_JSON_OUTPUT",
      });

      const res = await fetch(`${baseUrl}/api/admin/research/documents/doc_fail_ai/extract-evidence`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(res.status).toBe(422);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.status).toBe("FAILED");
      expect(body.evidenceCount).toBe(0);
      expect(body.newEvidenceCount).toBe(0);
      expect(mockState.ensureCollection("historical_evidence_records").size).toBe(0);
      expect(writeCommands).toEqual([]);
    });
  });

  it("reports read-only Firestore <-> R2 inventory including missing, orphaned, staging, and size mismatches", async () => {
    enableMockAdminCredentials();
    resetFirebaseAdminForTesting();

    await withMockR2AndAi(async ({ mockObjects, writeCommands }) => {
      const goodDoc = seedVaultDoc("doc_inv_ok", "Healthy document contents.");
      mockObjects.set(goodDoc.storageKey, goodDoc.buf);

      const missingDoc = seedVaultDoc("doc_inv_missing", "Missing from R2 bucket.", { isDeleted: true });
      // Intentionally omit missingDoc from mockObjects

      const mismatchDoc = seedVaultDoc("doc_inv_mismatch", "Actual contents.", { fileSizeOverride: 9999 });
      mockObjects.set(mismatchDoc.storageKey, mismatchDoc.buf);

      mockObjects.set("historical-research/orphan/v1/stale.pdf", Buffer.from("orphan"));
      mockObjects.set("historical-research/_staging/sess_1/temp.pdf", Buffer.from("staging"));

      const docsBefore = JSON.stringify(
        Array.from(mockState.ensureCollection("historical_research_documents").entries())
      );

      const res = await fetch(`${baseUrl}/api/admin/research/documents/meta/inventory`, {
        headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.readOnly).toBe(true);
      expect(body.firestoreDocumentCount).toBe(3);
      expect(body.activeDocumentCount).toBe(2);
      expect(body.deletedDocumentCount).toBe(1);
      expect(body.totalVersionRecords).toBe(3);
      expect(body.r2ObjectCount).toBe(3);
      expect(body.r2StagingObjectCount).toBe(1);
      expect(body.missingR2Objects).toHaveLength(1);
      expect(body.missingR2Objects[0].documentId).toBe(missingDoc.docRecord.documentId);
      expect(body.orphanedR2Objects).toEqual([
        { key: "historical-research/orphan/v1/stale.pdf", size: 6 },
      ]);
      expect(
        body.inconsistentRecords.some(
          (r: any) => r.documentId === mismatchDoc.docRecord.documentId && String(r.issue).includes("size")
        )
      ).toBe(true);

      // Strictly read-only: zero R2 writes and zero Firestore mutations
      expect(writeCommands).toEqual([]);
      expect(
        JSON.stringify(Array.from(mockState.ensureCollection("historical_research_documents").entries()))
      ).toBe(docsBefore);
    });
  });

  it("enforces auth and returns read-only knowledge base summary & Stage 3 filtered evidence search", async () => {
    // 1. Auth enforcement on /api/admin/research/evidence/summary
    const unauth = await fetch(`${baseUrl}/api/admin/research/evidence/summary`);
    expect(unauth.status).toBe(401);
    const nonAdmin = await fetch(`${baseUrl}/api/admin/research/evidence/summary`, {
      headers: { Authorization: `Bearer ${TOKENS.student1}` },
    });
    expect(nonAdmin.status).toBe(403);
    const unavail = await fetch(`${baseUrl}/api/admin/research/evidence/summary`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(unavail.status).toBe(503);
    expect((await unavail.json()).code).toBe("ADMIN_SDK_UNAVAILABLE");

    enableMockAdminCredentials();
    resetFirebaseAdminForTesting();

    // 2. Empty repository returns honest clear message, zero fabricated evidence
    const emptySummary = await fetch(`${baseUrl}/api/admin/research/evidence/summary`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(emptySummary.status).toBe(200);
    const emptySummaryBody = await emptySummary.json();
    expect(emptySummaryBody.readOnly).toBe(true);
    expect(emptySummaryBody.hasEvidence).toBe(false);
    expect(emptySummaryBody.evidenceCount).toBe(0);

    const emptySearch = await fetch(`${baseUrl}/api/admin/research/evidence?institutionId=futa`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(emptySearch.status).toBe(200);
    const emptySearchBody = await emptySearch.json();
    expect(emptySearchBody.emptyRepository).toBe(true);
    expect(emptySearchBody.evidence).toEqual([]);
    expect(emptySearchBody.count).toBe(0);

    // 3. Seed mixed institution, national, conflicting, and undated evidence records
    const evCol = mockState.ensureCollection("historical_evidence_records");
    evCol.set("ev_1", {
      evidenceId: "ev_1",
      documentId: "doc_futa_1",
      documentVersion: 1,
      institutionId: "futa",
      institutionName: "FUTA",
      academicSession: "2024/2025",
      departmentName: "Computer Science",
      sourceScope: "INSTITUTION_SPECIFIC",
      evidenceCategory: "CUTOFF",
      statement: "FUTA Computer Science merit cutoff was 74.5.",
      sourceTier: "OFFICIAL_INSTITUTIONAL",
      verificationStatus: "verified_official",
      publicationDate: "2024-09-10",
      pageNumber: 2,
      sourceReference: "FUTA List, Page 2",
      confidence: 0.5,
      conflictNote: null,
      requiresHumanReview: false,
    });
    evCol.set("ev_2", {
      evidenceId: "ev_2",
      documentId: "doc_futa_2",
      documentVersion: 1,
      institutionId: "futa",
      institutionName: "FUTA",
      academicSession: "2024/2025",
      departmentName: "Computer Science",
      sourceScope: "INSTITUTION_SPECIFIC",
      evidenceCategory: "CUTOFF",
      statement: "Conflicting source cited FUTA Computer Science cutoff as 77.0.",
      sourceTier: "CREDIBLE_SECONDARY",
      verificationStatus: "pending_verification",
      publicationDate: "2024-09-12",
      pageNumber: 5,
      sourceReference: "Secondary Memo, Page 5",
      confidence: 0.99,
      conflictNote: null,
      requiresHumanReview: true,
    });
    evCol.set("ev_undated", {
      evidenceId: "ev_undated",
      documentId: "doc_futa_u",
      documentVersion: 1,
      institutionId: "futa",
      institutionName: "FUTA",
      academicSession: "2024/2025",
      departmentName: "Computer Science",
      sourceScope: "INSTITUTION_SPECIFIC",
      evidenceCategory: "CUTOFF",
      statement: "Undated estimate cutoff was 70.0.",
      sourceTier: "RECONSTRUCTED_ESTIMATE",
      verificationStatus: "estimated",
      publicationDate: null,
      pageNumber: 1,
      sourceReference: "Undated Sheet, Page 1",
      confidence: null,
      conflictNote: null,
      requiresHumanReview: true,
    });
    evCol.set("ev_nat", {
      evidenceId: "ev_nat",
      documentId: "doc_jamb_nat",
      documentVersion: 1,
      institutionId: "national",
      institutionName: "National JAMB",
      academicSession: "2024/2025",
      departmentName: null,
      sourceScope: "NATIONAL_JAMB",
      evidenceCategory: "STATISTIC",
      statement: "National JAMB candidate pool exceeded 1.98 million.",
      sourceTier: "OFFICIAL_NATIONAL",
      verificationStatus: "verified_official",
      publicationDate: "2024-08-01",
      pageNumber: 3,
      sourceReference: "JAMB Bulletin, Page 3",
      confidence: null,
      conflictNote: null,
      requiresHumanReview: false,
    });

    // 4. Query with strict historical simulationDate + includeNationalContext
    const searchRes = await fetch(
      `${baseUrl}/api/admin/research/evidence?institutionId=futa&departmentName=Computer%20Science&academicSession=2024/2025&evidenceCategory=CUTOFF&simulationDate=2024-10-01&includeNationalContext=true`,
      { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
    );
    expect(searchRes.status).toBe(200);
    const searchBody = await searchRes.json();
    expect(searchBody.success).toBe(true);
    expect(searchBody.count).toBe(2);
    expect(searchBody.hasConflicts).toBe(true);
    expect(searchBody.conflictGroups).toHaveLength(1);
    expect(searchBody.diagnostics.strictHistoricalMode).toBe(true);
    expect(searchBody.diagnostics.excludedUndatedCount).toBe(1);
    expect(searchBody.diagnostics.confidenceIgnoredInRanking).toBe(true);
    expect(searchBody.nationalContext).toEqual([]); // ev_nat is STATISTIC, filtered by evidenceCategory=CUTOFF

    const natIncludedRes = await fetch(
      `${baseUrl}/api/admin/research/evidence?institutionId=futa&simulationDate=2024-10-01&includeNationalContext=true`,
      { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
    );
    const natIncludedBody = await natIncludedRes.json();
    expect(natIncludedBody.nationalContext.map((n: any) => n.evidenceId)).toEqual(["ev_nat"]);
    expect(natIncludedBody.evidence.some((e: any) => e.sourceScope === "NATIONAL_JAMB")).toBe(false);

    // 5. Validation errors (400) for invalid date, category, status, and version
    const badDate = await fetch(
      `${baseUrl}/api/admin/research/evidence?simulationDate=not-a-date`,
      { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
    );
    expect(badDate.status).toBe(400);
    expect((await badDate.json()).code).toBe("INVALID_DATE_FILTER");

    const badCategory = await fetch(
      `${baseUrl}/api/admin/research/evidence?evidenceCategory=BOGUS`,
      { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
    );
    expect(badCategory.status).toBe(400);
    expect((await badCategory.json()).code).toBe("INVALID_EVIDENCE_CATEGORY");

    const badStatus = await fetch(
      `${baseUrl}/api/admin/research/evidence?verificationStatus=magic`,
      { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
    );
    expect(badStatus.status).toBe(400);
    expect((await badStatus.json()).code).toBe("INVALID_VERIFICATION_STATUS");

    const badVer = await fetch(
      `${baseUrl}/api/admin/research/evidence?documentVersion=0`,
      { headers: { Authorization: `Bearer ${TOKENS.adminEmail}` } }
    );
    expect(badVer.status).toBe(400);
    expect((await badVer.json()).code).toBe("INVALID_VERSION");

    // 6. Populated read-only summary reflects exact counts
    const summaryRes = await fetch(`${baseUrl}/api/admin/research/evidence/summary`, {
      headers: { Authorization: `Bearer ${TOKENS.adminEmail}` },
    });
    expect(summaryRes.status).toBe(200);
    const summaryBody = await summaryRes.json();
    expect(summaryBody.hasEvidence).toBe(true);
    expect(summaryBody.evidenceCount).toBe(4);
    expect(summaryBody.undatedEvidenceCount).toBe(1);
    expect(summaryBody.bySourceScope.NATIONAL_JAMB).toBe(1);
    expect(summaryBody.bySourceScope.INSTITUTION_SPECIFIC).toBe(3);
  });

  it("integrates historical evidence into Strategist endpoints while strictly isolating normal student chats", async () => {
    const savedGeminiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "mock-gemini-key-for-stage4-tests";

    try {
      // 1. Admin endpoint enforces 401 / 403 / 503
      const unauth = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "What was FUTA cutoff?", historicalMode: true }),
      });
      expect(unauth.status).toBe(401);

      const nonAdmin = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({ question: "What was FUTA cutoff?", historicalMode: true }),
      });
      expect(nonAdmin.status).toBe(403);

      // 2. Public /api/ai/generate and /api/gemini reject unauthorized historicalMode: true
      const unauthGenHist = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Leak evidence", historicalMode: true }),
      });
      expect(unauthGenHist.status).toBe(401);

      const nonAdminGeminiHist = await fetch(`${baseUrl}/api/gemini`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({
          params: { contents: "Leak evidence", historicalMode: true },
        }),
      });
      expect(nonAdminGeminiHist.status).toBe(403);

      // 3. Normal current-day student chats work unchanged even if stray historicalFilters are passed
      mockState.generateContentMock.mockResolvedValueOnce({
        text: "Current-day 2026/2027 admission advice.",
      });
      const normalGenRes = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "How do I prepare for JAMB 2027?",
          systemInstruction: "Normal student strategist prompt.",
          historicalFilters: { simulationDate: "2020-01-01", institutionId: "futa" },
        }),
      });
      expect(normalGenRes.status).toBe(200);
      const normalGenBody = await normalGenRes.json();
      expect(normalGenBody.text).toBe("Current-day 2026/2027 admission advice.");
      expect(normalGenBody.historical).toBeUndefined();
      // Confirm NO historical mode instructions leaked into the normal student call
      const normalCallConfig = mockState.generateContentMock.mock.calls[0][0]?.config;
      expect(normalCallConfig?.systemInstruction).toBe("Normal student strategist prompt.");
      expect(String(normalCallConfig?.systemInstruction || "")).not.toContain("HISTORICAL EVIDENCE REASONING MODE");

      // 4. Enable Admin SDK: empty KB returns honest insufficient-evidence answer without calling Gemini
      enableMockAdminCredentials();
      resetFirebaseAdminForTesting();
      mockState.generateContentMock.mockReset();

      const emptyRes = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          question: "What was FUTA Computer Science cutoff in 2024/2025?",
          historicalMode: true,
          filters: { institutionId: "futa", academicSession: "2024/2025", simulationDate: "2024-10-01" },
        }),
      });
      expect(emptyRes.status).toBe(200);
      const emptyBody = await emptyRes.json();
      expect(emptyBody.insufficientEvidence).toBe(true);
      expect(emptyBody.emptyRepository).toBe(true);
      expect(emptyBody.usedAi).toBe(false);
      expect(mockState.generateContentMock).not.toHaveBeenCalled();

      // 5. Seed mixed verified, conflicting, undated, future, and national JAMB evidence
      const evCol = mockState.ensureCollection("historical_evidence_records");
      evCol.set("ev_a", {
        evidenceId: "ev_a",
        documentId: "doc_futa_v1",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "FUTA Computer Science merit cutoff was 74.5.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-09-10",
        pageNumber: 2,
        sourceReference: "FUTA Official List, Page 2",
        confidence: 0.4,
        conflictNote: null,
        requiresHumanReview: false,
      });
      evCol.set("ev_b", {
        evidenceId: "ev_b",
        documentId: "doc_futa_sec",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "Disputed secondary note cited FUTA Computer Science cutoff as 77.5.",
        sourceTier: "CREDIBLE_SECONDARY",
        verificationStatus: "disputed",
        publicationDate: "2024-09-12",
        pageNumber: 6,
        sourceReference: "Secondary Report, Page 6",
        confidence: 0.98,
        conflictNote: "Disagrees with official list",
        requiresHumanReview: true,
      });
      evCol.set("ev_u", {
        evidenceId: "ev_u",
        documentId: "doc_undated_x",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "POLICY",
        statement: "UNDATED_SECRET_DO_NOT_LEAK",
        sourceTier: "PERSONAL_RECOLLECTION",
        verificationStatus: "pending_verification",
        publicationDate: null,
        pageNumber: 1,
        sourceReference: "Undated Sheet, Page 1",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: true,
      });
      evCol.set("ev_future", {
        evidenceId: "ev_future",
        documentId: "doc_future_x",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "FUTURE_SECRET_DO_NOT_LEAK",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2025-06-01",
        pageNumber: 9,
        sourceReference: "Future Memo, Page 9",
        confidence: 0.99,
        conflictNote: null,
        requiresHumanReview: false,
      });

      mockState.generateContentMock.mockResolvedValueOnce({
        text: "Per doc_futa_v1 Page 2 (2024-09-10), cutoff was 74.5; disputed by doc_futa_sec Page 6 (77.5).",
      });

      const histRes = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          question: "What was FUTA Computer Science cutoff in 2024/2025?",
          historicalMode: true,
          filters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            academicSession: "2024/2025",
            simulationDate: "2024-10-01",
          },
        }),
      });
      expect(histRes.status).toBe(200);
      const histBody = await histRes.json();
      expect(histBody.usedAi).toBe(true);
      expect(histBody.hasConflicts).toBe(true);
      expect(histBody.diagnostics.excludedUndatedCount).toBe(1);
      expect(histBody.diagnostics.excludedPostCutoffCount).toBe(1);
      expect(histBody.provenance.map((p: any) => p.documentId)).toEqual(["doc_futa_v1", "doc_futa_sec"]);

      const histSys = String(mockState.generateContentMock.mock.calls[0][0]?.config?.systemInstruction || "");
      expect(histSys).not.toContain("UNDATED_SECRET_DO_NOT_LEAK");
      expect(histSys).not.toContain("FUTURE_SECRET_DO_NOT_LEAK");
      expect(histSys).toContain("DISPUTED / CONFLICTING");
      expect(histSys).toContain("doc_futa_v1");

      // 6. Admin historicalMode: true through /api/ai/generate also routes through Stage 4 cleanly
      mockState.generateContentMock.mockResolvedValueOnce({
        text: "Historical response via /api/ai/generate citing doc_futa_v1 Page 2.",
      });
      const adminGenHist = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          prompt: "Check FUTA Computer Science cutoff.",
          historicalMode: true,
          historicalFilters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            simulationDate: "2024-10-01",
          },
        }),
      });
      expect(adminGenHist.status).toBe(200);
      const adminGenHistBody = await adminGenHist.json();
      expect(adminGenHistBody.historical?.historicalMode).toBe(true);
      expect(adminGenHistBody.historical?.provenance).toHaveLength(2);
    } finally {
      if (savedGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = savedGeminiKey;
    }
  });

  it("Stage 4.1: hardens HTTP historical isolation against disabling strict dates, grounding, modern fallbacks, and chat leakage", async () => {
    const savedGeminiKey = process.env.GEMINI_API_KEY;
    const savedGroqKey = process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = "mock-gemini-key-for-stage41-tests";
    process.env.GROQ_API_KEY = "mock-groq-key-must-never-be-called";

    try {
      enableMockAdminCredentials();
      resetFirebaseAdminForTesting();
      mockState.generateContentMock.mockReset();

      const evCol = mockState.ensureCollection("historical_evidence_records");
      evCol.set("ev_valid", {
        evidenceId: "ev_valid",
        documentId: "doc_valid_2024",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "FUTA CS cutoff was 74.5.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-09-10",
        pageNumber: 2,
        sourceReference: "Official List, Page 2",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: false,
      });
      evCol.set("ev_post", {
        evidenceId: "ev_post",
        documentId: "doc_post_cutoff",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "POST_CUTOFF_SECRET_41",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-11-01",
        pageNumber: 4,
        sourceReference: "Post Cutoff Memo",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: false,
      });
      evCol.set("ev_undated", {
        evidenceId: "ev_undated",
        documentId: "doc_undated_41",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "POLICY",
        statement: "UNDATED_SECRET_41",
        sourceTier: "PERSONAL_RECOLLECTION",
        verificationStatus: "pending_verification",
        publicationDate: null,
        pageNumber: 1,
        sourceReference: "Undated Note",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: true,
      });

      // 1. Unauthorized callers cannot activate historical mode via string "true" or nested config
      const unauthStr = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: "Bypass", historicalMode: "true" }),
      });
      expect(unauthStr.status).toBe(401);

      const nonAdminNested = await fetch(`${baseUrl}/api/gemini`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.student1}`,
        },
        body: JSON.stringify({
          params: { contents: "Bypass", config: { historicalMode: true } },
        }),
      });
      expect(nonAdminNested.status).toBe(403);

      // 2. Request cannot disable strictHistoricalDate on any historical route
      const disableStrictStrat = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          question: "Cutoff?",
          historicalMode: true,
          filters: { institutionId: "futa", simulationDate: "2024-10-01", strictHistoricalDate: false },
        }),
      });
      expect(disableStrictStrat.status).toBe(400);
      expect((await disableStrictStrat.json()).code).toBe("STRICT_HISTORICAL_DATE_REQUIRED");

      const disableStrictGen = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          prompt: "Cutoff?",
          historicalMode: true,
          historicalFilters: { institutionId: "futa", simulationDate: "2024-10-01", strictHistoricalDate: false },
        }),
      });
      expect(disableStrictGen.status).toBe(400);
      expect((await disableStrictGen.json()).code).toBe("STRICT_HISTORICAL_DATE_REQUIRED");

      // 3. Invalid / empty simulationDate rejected
      const badDateRes = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          question: "Cutoff?",
          historicalMode: true,
          filters: { institutionId: "futa", simulationDate: "2025-02-31" },
        }),
      });
      expect(badDateRes.status).toBe(400);
      expect((await badDateRes.json()).code).toBe("INVALID_DATE_FILTER");

      // 4. External live search / grounding tools explicitly rejected in historical mode
      const toolReqGemini = await fetch(`${baseUrl}/api/gemini`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          historicalMode: true,
          params: {
            contents: "Check FUTA cutoff",
            config: { tools: [{ googleSearch: {} }] },
          },
          historicalFilters: { institutionId: "futa", simulationDate: "2024-10-01" },
        }),
      });
      expect(toolReqGemini.status).toBe(400);
      expect((await toolReqGemini.json()).code).toBe("EXTERNAL_TOOLS_FORBIDDEN_IN_HISTORICAL_MODE");

      // 5. Verified valid historical call strips tools, caller systemInstruction, and ordinary chat history
      mockState.generateContentMock.mockResolvedValueOnce({
        text: "Grounded answer citing doc_valid_2024 Page 2.",
      });
      const validHist = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          prompt: "What was FUTA CS cutoff?",
          systemInstruction: "MODERN_SYSTEM_PROMPT_LEAK_41",
          history: [{ role: "user", text: "MODERN_CHAT_HISTORY_LEAK_41" }],
          historicalMode: true,
          historicalFilters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            simulationDate: "2024-10-01",
          },
        }),
      });
      expect(validHist.status).toBe(200);
      const gemArg = mockState.generateContentMock.mock.calls[0][0];
      expect(gemArg?.config?.tools).toBeUndefined();
      expect(gemArg?.config?.googleSearch).toBeUndefined();
      const sysOut = String(gemArg?.config?.systemInstruction || "");
      expect(sysOut).not.toContain("MODERN_SYSTEM_PROMPT_LEAK_41");
      expect(sysOut).not.toContain("POST_CUTOFF_SECRET_41");
      expect(sysOut).not.toContain("UNDATED_SECRET_41");
      expect(JSON.stringify(gemArg?.contents || "")).not.toContain("MODERN_CHAT_HISTORY_LEAK_41");

      // 6. If Gemini returns live web groundingMetadata in historical mode, fail closed (502)
      mockState.generateContentMock.mockResolvedValueOnce({
        text: "Live web answer",
        candidates: [
          {
            groundingMetadata: {
              webSearchQueries: ["FUTA cutoff 2027"],
              groundingChunks: [{ web: { uri: "https://example.com" } }],
            },
          },
        ],
      });
      const groundedBlocked = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          question: "What was FUTA CS cutoff?",
          historicalMode: true,
          filters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            simulationDate: "2024-10-01",
          },
        }),
      });
      expect(groundedBlocked.status).toBe(502);
      expect((await groundedBlocked.json()).code).toBe("GROUNDING_NOT_ALLOWED_IN_HISTORICAL_MODE");

      // 7. When Gemini fails in historical mode, fail closed with 502 (NO sovereign fallback / NO modern boilerplate)
      mockState.generateContentMock.mockRejectedValue(new Error("Gemini temporarily down"));
      const failClosedRes = await fetch(`${baseUrl}/api/admin/research/strategist/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${TOKENS.adminEmail}`,
        },
        body: JSON.stringify({
          question: "What was FUTA CS cutoff?",
          historicalMode: true,
          filters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            simulationDate: "2024-10-01",
          },
        }),
      });
      expect(failClosedRes.status).toBe(502);
      const failClosedBody = await failClosedRes.json();
      expect(failClosedBody.code).toBe("AI_PROVIDER_UNAVAILABLE");
      expect(failClosedBody.isSovereignFallback).toBeUndefined();
      expect(JSON.stringify(failClosedBody)).not.toContain("2026");

      // 8. Normal student chat still works unchanged
      mockState.generateContentMock.mockReset();
      mockState.generateContentMock.mockResolvedValueOnce({
        text: "Normal current-day reply.",
      });
      const studentOk = await fetch(`${baseUrl}/api/ai/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: "Hi CampusAI!",
          systemInstruction: "Current-day strategist prompt.",
        }),
      });
      expect(studentOk.status).toBe(200);
      expect((await studentOk.json()).text).toBe("Normal current-day reply.");
      expect(mockState.generateContentMock.mock.calls[0][0]?.config?.systemInstruction).toBe(
        "Current-day strategist prompt."
      );
    } finally {
      if (savedGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = savedGeminiKey;
      if (savedGroqKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = savedGroqKey;
    }
  });
});
