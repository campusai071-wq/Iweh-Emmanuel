// @vitest-environment node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { CopyObjectCommand } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { R2ConfigurationError } from "./r2";
import {
  RESEARCH_COLLECTIONS,
  ResearchVaultError,
  ResearchVaultStorageAdapter,
  attachCfDestinationIfNoneMatch,
  buildPermanentKey,
  buildSealedKey,
  buildStagingKey,
  cleanupExpiredUploadSessions,
  completeDocumentUpload,
  getResearchDocumentDetail,
  hardPurgeResearchDocument,
  initiateDocumentUpload,
  initiateNewVersionUpload,
  listResearchDocuments,
  negotiateDocumentAccess,
  restoreResearchDocument,
  sendResearchVaultError,
  softDeleteResearchDocument,
  streamValidateObject,
  updateResearchDocumentMetadata,
  updateResearchDocumentVerification,
} from "./researchDocuments";
import { RESEARCH_VAULT_LIMITS } from "../src/types/researchDocuments";

// ─── Minimal In-Memory Firestore Fake ────────────────────────────────────────

function deepClone<T>(val: T): T {
  if (val === undefined) return undefined as T;
  return JSON.parse(JSON.stringify(val));
}

function getFieldValue(data: Record<string, any>, id: string, field: string) {
  if (field === "__name__") return id;
  return data[field];
}

class FakeDocRef {
  constructor(private db: FakeFirestore, public readonly path: string) {}
  get id(): string {
    const parts = this.path.split("/");
    return parts[parts.length - 1];
  }
  collection(name: string): FakeCollectionRef {
    return new FakeCollectionRef(this.db, `${this.path}/${name}`);
  }
  async get() {
    const data = this.db.docs.get(this.path);
    return {
      exists: data !== undefined,
      id: this.id,
      ref: this,
      data: () => (data !== undefined ? deepClone(data) : undefined),
    };
  }
  async set(data: any) {
    this.db.docs.set(this.path, deepClone(data));
  }
  async update(patch: Record<string, any>) {
    const cur = this.db.docs.get(this.path);
    if (!cur) throw new Error(`Document does not exist: ${this.path}`);
    this.db.docs.set(this.path, { ...deepClone(cur), ...deepClone(patch) });
  }
  async delete() {
    this.db.docs.delete(this.path);
  }
}

class FakeQuery {
  constructor(
    protected db: FakeFirestore,
    protected colPath: string,
    protected filters: Array<{ field: string; op: string; value: any }> = [],
    protected orderings: Array<{ field: string; dir: "asc" | "desc" }> = [],
    protected startAfterVals: any[] | null = null,
    protected maxLimit: number | null = null
  ) {}

  where(field: string, op: string, value: any): FakeQuery {
    return new FakeQuery(
      this.db,
      this.colPath,
      [...this.filters, { field, op, value }],
      this.orderings,
      this.startAfterVals,
      this.maxLimit
    );
  }

  orderBy(field: string, dir: "asc" | "desc" = "asc"): FakeQuery {
    return new FakeQuery(
      this.db,
      this.colPath,
      this.filters,
      [...this.orderings, { field, dir }],
      this.startAfterVals,
      this.maxLimit
    );
  }

  startAfter(...values: any[]): FakeQuery {
    return new FakeQuery(
      this.db,
      this.colPath,
      this.filters,
      this.orderings,
      values,
      this.maxLimit
    );
  }

  limit(n: number): FakeQuery {
    return new FakeQuery(
      this.db,
      this.colPath,
      this.filters,
      this.orderings,
      this.startAfterVals,
      n
    );
  }

  private compareDocs(
    a: { id: string; data: any },
    b: { id: string; data: any }
  ): number {
    for (const ord of this.orderings) {
      const av = getFieldValue(a.data, a.id, ord.field);
      const bv = getFieldValue(b.data, b.id, ord.field);
      if (av === bv) continue;
      if (av === undefined || av === null) return ord.dir === "asc" ? -1 : 1;
      if (bv === undefined || bv === null) return ord.dir === "asc" ? 1 : -1;
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return ord.dir === "asc" ? cmp : -cmp;
    }
    return 0;
  }

  async get() {
    const colGroup = this.colPath.split("/").pop() || this.colPath;
    this.db.executedQueries.push({
      collectionGroup: colGroup,
      filters: [...this.filters],
      orderings: [...this.orderings],
    });
    const prefix = `${this.colPath}/`;
    let rows: Array<{ id: string; path: string; data: any }> = [];
    for (const [p, d] of this.db.docs.entries()) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes("/")) continue;
      rows.push({ id: rest, path: p, data: deepClone(d) });
    }

    for (const f of this.filters) {
      rows = rows.filter((row) => {
        const val = getFieldValue(row.data, row.id, f.field);
        if (f.op === "==") return val === f.value;
        if (f.op === "array-contains") return Array.isArray(val) && val.includes(f.value);
        return true;
      });
    }

    if (this.orderings.length > 0) {
      rows.sort((a, b) => this.compareDocs(a, b));
    }

    if (this.startAfterVals && this.orderings.length > 0) {
      const cursorVals = this.startAfterVals;
      rows = rows.filter((row) => {
        for (let i = 0; i < Math.min(this.orderings.length, cursorVals.length); i++) {
          const ord = this.orderings[i];
          const rv = getFieldValue(row.data, row.id, ord.field);
          const cv = cursorVals[i];
          if (rv === cv) continue;
          const gt = rv > cv;
          return ord.dir === "asc" ? gt : !gt;
        }
        return false;
      });
    }

    if (this.maxLimit !== null) {
      rows = rows.slice(0, this.maxLimit);
    }

    const docs = rows.map((row) => ({
      id: row.id,
      exists: true,
      ref: new FakeDocRef(this.db, row.path),
      data: () => deepClone(row.data),
    }));

    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
      forEach: (cb: (doc: any) => void) => docs.forEach(cb),
    };
  }
}

class FakeCollectionRef extends FakeQuery {
  constructor(db: FakeFirestore, colPath: string) {
    super(db, colPath);
  }
  doc(id?: string): FakeDocRef {
    const docId = id ?? crypto.randomUUID();
    return new FakeDocRef(this.db, `${this.colPath}/${docId}`);
  }
}

class FakeFirestore {
  docs = new Map<string, any>();
  executedQueries: Array<{
    collectionGroup: string;
    filters: Array<{ field: string; op: string; value: any }>;
    orderings: Array<{ field: string; dir: "asc" | "desc" }>;
  }> = [];
  txHook: ((txIndex: number) => void) | null = null;
  private txCount = 0;

  collection(name: string): FakeCollectionRef {
    return new FakeCollectionRef(this, name);
  }

  batch() {
    const ops: Array<() => void> = [];
    return {
      set: (ref: FakeDocRef, data: any) => {
        ops.push(() => this.docs.set(ref.path, deepClone(data)));
      },
      update: (ref: FakeDocRef, patch: Record<string, any>) => {
        ops.push(() => {
          const cur = this.docs.get(ref.path);
          if (!cur) throw new Error(`Batch update missing doc: ${ref.path}`);
          this.docs.set(ref.path, { ...deepClone(cur), ...deepClone(patch) });
        });
      },
      delete: (ref: FakeDocRef) => {
        ops.push(() => this.docs.delete(ref.path));
      },
      commit: async () => {
        for (const fn of ops) fn();
      },
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    this.txCount++;
    if (this.txHook) this.txHook(this.txCount);
    const writes: Array<() => void> = [];
    const tx = {
      get: async (ref: FakeDocRef) => ref.get(),
      set: (ref: FakeDocRef, data: any) => {
        writes.push(() => this.docs.set(ref.path, deepClone(data)));
      },
      update: (ref: FakeDocRef, patch: Record<string, any>) => {
        writes.push(() => {
          const cur = this.docs.get(ref.path);
          if (!cur) throw new Error(`Tx update missing doc: ${ref.path}`);
          this.docs.set(ref.path, { ...deepClone(cur), ...deepClone(patch) });
        });
      },
      delete: (ref: FakeDocRef) => {
        writes.push(() => this.docs.delete(ref.path));
      },
    };
    const result = await fn(tx);
    for (const w of writes) w();
    return result;
  }
}

// ─── Minimal In-Memory R2 Adapter ───────────────────────────────────────────

function createFakeStorage() {
  const objects = new Map<string, { body: Buffer; contentType: string; etag: string }>();
  const deleteFailures = new Set<string>();
  const calls: Array<{ op: string; key?: string; dst?: string; contentType?: string }> = [];

  const putRaw = (key: string, body: Buffer, contentType: string) => {
    const etag = `"${crypto.createHash("md5").update(body).digest("hex")}"`;
    objects.set(key, { body: Buffer.from(body), contentType, etag });
    return etag;
  };

  const adapter: ResearchVaultStorageAdapter = {
    async createPresignedPutUrl({ key, contentType }) {
      calls.push({ op: "presign_put", key, contentType });
      return `https://r2.test.local/${encodeURIComponent(key)}?sig=redacted`;
    },
    async createPresignedGetUrl({ key, contentType, expiresInSeconds }) {
      calls.push({ op: "presign_get", key, contentType });
      return `https://r2.test.local/${encodeURIComponent(key)}?exp=${expiresInSeconds}&sig=redacted`;
    },
    async headObject(key) {
      const obj = objects.get(key);
      if (!obj) return { exists: false };
      return { exists: true, etag: obj.etag, contentType: obj.contentType, contentLength: obj.body.length };
    },
    async copyObjectToSealed({ sourceKey, destinationKey, sourceIfMatchEtag }) {
      calls.push({ op: "copy_sealed", key: sourceKey, dst: destinationKey });
      const src = objects.get(sourceKey);
      if (!src) throw new Error("NoSuchKey");
      if (sourceIfMatchEtag && src.etag !== sourceIfMatchEtag) {
        const err: any = new Error("PreconditionFailed");
        err.$metadata = { httpStatusCode: 412 };
        throw err;
      }
      const etag = putRaw(destinationKey, src.body, src.contentType);
      return { etag };
    },
    async copySealedToPermanentConditional({ sourceKey, destinationKey, sourceIfMatchEtag }) {
      calls.push({ op: "copy_permanent", key: sourceKey, dst: destinationKey });
      if (objects.has(destinationKey)) {
        const err: any = new Error("PreconditionFailed");
        err.Code = "PreconditionFailed";
        err.$metadata = { httpStatusCode: 412 };
        throw err;
      }
      const src = objects.get(sourceKey);
      if (!src) throw new Error("NoSuchKey");
      if (sourceIfMatchEtag && src.etag !== sourceIfMatchEtag) {
        const err: any = new Error("PreconditionFailed");
        err.$metadata = { httpStatusCode: 412 };
        throw err;
      }
      const etag = putRaw(destinationKey, src.body, src.contentType);
      return { etag };
    },
    async getObjectStream(key) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        stream: Readable.from([obj.body]),
        contentType: obj.contentType,
        contentLength: obj.body.length,
        etag: obj.etag,
      };
    },
    async listObjects(prefix, maxKeys = 1000) {
      const out: Array<{ key: string; size: number }> = [];
      for (const [k, v] of objects.entries()) {
        if (k.startsWith(prefix)) out.push({ key: k, size: v.body.length });
        if (out.length >= maxKeys) break;
      }
      return out;
    },
    async deleteObject(key) {
      calls.push({ op: "delete", key });
      if (deleteFailures.has(key)) throw new Error(`Simulated delete failure for ${key}`);
      objects.delete(key);
    },
  };

  return { adapter, objects, deleteFailures, calls, putRaw };
}

// ─── Sample Binary Payloads ─────────────────────────────────────────────────

function makePdf(tag = "sample"): Buffer {
  return Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% ${tag}\ntrailer << >>\nstartxref\n0\n%%EOF\n`, "utf8");
}
function makePng(): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("IHDRtest")]);
}
function makeJpeg(): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIFtest")]);
}
function makeWebp(): Buffer {
  return Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x10, 0, 0, 0]), Buffer.from("WEBPtest")]);
}
function makeTiffLe(): Buffer {
  return Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0x00]), Buffer.from("tiffdata")]);
}
function makeTiffBe(): Buffer {
  return Buffer.concat([Buffer.from([0x4d, 0x4d, 0x00, 0x2a]), Buffer.from("tiffdata")]);
}
function makeBigTiff(): Buffer {
  return Buffer.concat([Buffer.from([0x49, 0x49, 0x2b, 0x00]), Buffer.from("bigtiffdata")]);
}
function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

const ADMIN_USER = {
  uid: "admin-uid-1",
  email: "eiweh123@gmail.com",
  emailVerified: true,
  isAdmin: true,
};

function makeBaseInitiateBody(pdf: Buffer, overrides: Record<string, any> = {}) {
  return {
    documentScope: "INSTITUTIONAL",
    institutionId: "unilag",
    academicSession: "2024/2025",
    documentCategory: "CUTOFF_LIST",
    title: "UNILAG 2024/2025 Merit Cutoff List",
    originalFilename: "unilag_cutoff_2024.pdf",
    contentType: "application/pdf",
    fileSize: pdf.length,
    sha256: sha256(pdf),
    sourceTier: "OFFICIAL_INSTITUTIONAL",
    publisher: "University of Lagos Senate",
    publicationDate: "2024-10-15",
    sourceUrl: "https://unilag.edu.ng/admissions/cutoff-2024.pdf",
    ...overrides,
  };
}

// ─── Test Suites ────────────────────────────────────────────────────────────

describe("Phase 2B Historical Research Document Vault (api/researchDocuments.ts)", () => {
  it("validates magic bytes for PDF, PNG, JPEG, WebP, classic TIFF, BigTIFF and blocks SVG/HTML", async () => {
    const cases = [
      { buf: makePdf(), mime: "application/pdf", eof: true },
      { buf: makePng(), mime: "image/png" },
      { buf: makeJpeg(), mime: "image/jpeg" },
      { buf: makeWebp(), mime: "image/webp" },
      { buf: makeTiffLe(), mime: "image/tiff" },
      { buf: makeTiffBe(), mime: "image/tiff" },
      { buf: makeBigTiff(), mime: "image/tiff" },
    ];
    for (const c of cases) {
      const res = await streamValidateObject(Readable.from([c.buf]), 1024 * 1024);
      expect(res.detectedMime).toBe(c.mime);
      expect(res.looksLikeMarkupOrSvg).toBe(false);
      if (c.eof) expect(res.pdfHasEofMarker).toBe(true);
    }

    const svgRes = await streamValidateObject(
      Readable.from([Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>")]),
      1024 * 1024
    );
    expect(svgRes.looksLikeMarkupOrSvg).toBe(true);
    expect(svgRes.detectedMime).toBeNull();

    const htmlRes = await streamValidateObject(Readable.from([Buffer.from("<!DOCTYPE html><html></html>")]), 1024 * 1024);
    expect(htmlRes.looksLikeMarkupOrSvg).toBe(true);
  });

  it("rejects PDFs missing %%EOF within trailing 2048 bytes", async () => {
    const pdfWithoutEof = Buffer.concat([Buffer.from("%PDF-1.4\n%%EOF\n"), Buffer.alloc(2100, 0x20)]);
    const res = await streamValidateObject(Readable.from([pdfWithoutEof]), 1024 * 1024);
    expect(res.detectedMime).toBe("application/pdf");
    expect(res.pdfHasEofMarker).toBe(false);
  });

  it("attaches approved cf-copy-destination-if-none-match middleware without CopyObject IfNoneMatch", async () => {
    const cmd = new CopyObjectCommand({
      Bucket: "campusai-historical-research",
      CopySource: "campusai-historical-research/_sealed/s1/a1/doc.pdf",
      Key: "historical-research/doc_1/v1.pdf",
    });
    attachCfDestinationIfNoneMatch(cmd);

    let capturedHeaders: Record<string, any> = {};
    const resolved = cmd.middlewareStack.resolve(
      (async (args: any) => {
        capturedHeaders = args.request.headers;
        return { output: { $metadata: {} }, response: {} };
      }) as any,
      {
        clientName: "S3Client",
        commandName: "CopyObjectCommand",
        inputFilterSensitiveLog: (x: any) => x,
        outputFilterSensitiveLog: (x: any) => x,
      }
    );
    await resolved({ input: cmd.input, request: { headers: {} } } as any);

    expect(capturedHeaders["cf-copy-destination-if-none-match"]).toBe("*");
    expect(cmd.input.IfNoneMatch).toBeUndefined();
  });

  it("validates institution slugs, scopes, academic sessions, source URLs, and official provenance", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const pdf = makePdf("meta");
    const deps = { db, storage: storage.adapter };

    // Malformed / unregistered academic session
    await expect(initiateDocumentUpload(makeBaseInitiateBody(pdf, { academicSession: "2024/2026" }), ADMIN_USER, deps)).rejects.toMatchObject({
      code: "INVALID_ACADEMIC_SESSION",
    });
    await expect(initiateDocumentUpload(makeBaseInitiateBody(pdf, { academicSession: "2010/2011" }), ADMIN_USER, deps)).rejects.toMatchObject({
      code: "INVALID_ACADEMIC_SESSION",
    });

    // Unknown institution slug
    await expect(initiateDocumentUpload(makeBaseInitiateBody(pdf, { institutionId: "nonexistent-uni" }), ADMIN_USER, deps)).rejects.toMatchObject({
      code: "UNKNOWN_INSTITUTION",
    });

    // MULTI_INSTITUTION requires >= 2 institutions
    await expect(
      initiateDocumentUpload(
        makeBaseInitiateBody(pdf, { documentScope: "MULTI_INSTITUTION", coveredInstitutionIds: ["unilag"] }),
        ADMIN_USER,
        deps
      )
    ).rejects.toMatchObject({ code: "INVALID_MULTI_INSTITUTION" });

    // Unsafe URLs rejected
    await expect(
      initiateDocumentUpload(makeBaseInitiateBody(pdf, { sourceUrl: "javascript:alert(1)" }), ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "INVALID_SOURCE_URL" });
    await expect(
      initiateDocumentUpload(makeBaseInitiateBody(pdf, { sourceUrl: "https://user:pass@unilag.edu.ng/doc.pdf" }), ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "INVALID_SOURCE_URL" });
    await expect(
      initiateDocumentUpload(makeBaseInitiateBody(pdf, { sourceUrl: `https://unilag.edu.ng/${"a".repeat(2050)}` }), ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "INVALID_SOURCE_URL" });

    // Official tier without publisher/date/provenance rejected
    await expect(
      initiateDocumentUpload(makeBaseInitiateBody(pdf, { sourceUrl: null, offlineProvenance: null }), ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "PROVENANCE_REQUIRED" });

    // MIME/category incompatibility rejected (ADMISSION_BROCHURE only allows PDF)
    const png = makePng();
    await expect(
      initiateDocumentUpload(
        makeBaseInitiateBody(png, { documentCategory: "ADMISSION_BROCHURE", contentType: "image/png", sha256: sha256(png) }),
        ADMIN_USER,
        deps
      )
    ).rejects.toMatchObject({ code: "MIME_CATEGORY_MISMATCH" });

    // NATIONAL scope succeeds and presigns strictly to _staging/
    const ok = await initiateDocumentUpload(
      makeBaseInitiateBody(pdf, {
        documentScope: "NATIONAL",
        sourceTier: "OFFICIAL_NATIONAL",
        publisher: "JAMB",
        sourceUrl: null,
        offlineProvenance: "Physical JAMB brochure archive",
      }),
      ADMIN_USER,
      deps
    );
    expect(ok.session.stagingKey).toMatch(/^historical-research\/_staging\//);
    expect(ok.requiredHeaders["Content-Type"]).toBe("application/pdf");
  });

  it("completes full staging -> sealed -> permanent upload flow and enforces lease concurrency", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    let now = Date.parse("2026-12-27T12:00:00.000Z");
    const pdf = makePdf("full-flow");
    const deps = { db, storage: storage.adapter, now: () => now };

    const init = await initiateDocumentUpload(makeBaseInitiateBody(pdf), ADMIN_USER, deps);
    storage.putRaw(init.session.stagingKey, pdf, "application/pdf");

    // Simulate active lease held by another worker
    const sessionRef = db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(init.session.sessionId);
    await sessionRef.update({
      status: "VERIFYING",
      leaseOwnerAttemptId: "other-attempt",
      verifyLeaseExpiresAt: new Date(now + 60_000).toISOString(),
    });
    await expect(completeDocumentUpload(init.session.sessionId, ADMIN_USER, deps)).rejects.toMatchObject({
      code: "VERIFICATION_IN_PROGRESS",
    });

    // Advance clock past expired lease -> recovery succeeds!
    now += 95_000;
    const completed = await completeDocumentUpload(init.session.sessionId, ADMIN_USER, deps);
    expect(completed.document.version).toBe(1);
    expect(completed.document.verificationStatus).toBe("PENDING");
    expect(completed.document.storageKey).toMatch(/^historical-research\/doc_/);
    expect(storage.calls.some((c) => c.op === "copy_sealed")).toBe(true);
    expect(storage.calls.some((c) => c.op === "copy_permanent")).toBe(true);

    // Temp staging & sealed objects cleaned up best-effort
    expect(storage.objects.has(init.session.stagingKey)).toBe(false);
    expect(storage.objects.has(completed.document.storageKey)).toBe(true);

    // Checksum aggregate created cleanly
    const agg = (await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256(pdf)).get()).data();
    expect(agg.activeCount).toBe(1);
    expect(agg.totalCount).toBe(1);
    expect(agg.purgedCount).toBe(0);
    expect(agg.canonicalDocumentId).toBe(completed.document.documentId);
  });

  it("enforces SHA-256 mismatch and compensating cleanup when Tx 2 fails after promotion", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const pdf = makePdf("tamper");
    // Same byte length as `pdf` so FILE_SIZE_MISMATCH passes and SHA256_MISMATCH is directly exercised
    const wrongPdf = makePdf("tampex");
    const deps = { db, storage: storage.adapter };

    const init = await initiateDocumentUpload(makeBaseInitiateBody(pdf), ADMIN_USER, deps);
    storage.putRaw(init.session.stagingKey, wrongPdf, "application/pdf");
    await expect(completeDocumentUpload(init.session.sessionId, ADMIN_USER, deps)).rejects.toMatchObject({
      code: "SHA256_MISMATCH",
    });

    // Compensating cleanup on Tx 2 failure after R2 promotion
    const init2 = await initiateDocumentUpload(makeBaseInitiateBody(pdf), ADMIN_USER, deps);
    storage.putRaw(init2.session.stagingKey, pdf, "application/pdf");
    db.txHook = (n) => {
      if (n === 3) throw new Error("Simulated Firestore commit failure");
    };
    await expect(completeDocumentUpload(init2.session.sessionId, ADMIN_USER, deps)).rejects.toThrow(
      "Simulated Firestore commit failure"
    );
    db.txHook = null;

    // Permanent key must be removed during compensating cleanup
    const permObjects = await storage.adapter.listObjects(`historical-research/${init2.session.documentId}/`);
    expect(permObjects.length).toBe(0);
  });

  it("enforces version reservation lock, blocks duplicate version bytes, and handles duplicate checksum ack", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const pdfV1 = makePdf("v1");
    const pdfV2 = makePdf("v2");
    const deps = { db, storage: storage.adapter };

    // Upload doc A v1
    const initA = await initiateDocumentUpload(makeBaseInitiateBody(pdfV1), ADMIN_USER, deps);
    storage.putRaw(initA.session.stagingKey, pdfV1, "application/pdf");
    const docA = (await completeDocumentUpload(initA.session.sessionId, ADMIN_USER, deps)).document;

    // Cross-doc duplicate requires explicit ack
    await expect(
      initiateDocumentUpload(makeBaseInitiateBody(pdfV1, { title: "Duplicate Copy" }), ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "DUPLICATE_CHECKSUM_ACK_REQUIRED" });

    // Acknowledged cross-doc duplicate succeeds and increments aggregate
    const initB = await initiateDocumentUpload(
      makeBaseInitiateBody(pdfV1, {
        title: "Duplicate Copy Acknowledged",
        duplicateAcknowledged: true,
        duplicateReason: "Archived separately for policy comparison",
      }),
      ADMIN_USER,
      deps
    );
    storage.putRaw(initB.session.stagingKey, pdfV1, "application/pdf");
    const docB = (await completeDocumentUpload(initB.session.sessionId, ADMIN_USER, deps)).document;

    const aggAfterDup = (await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256(pdfV1)).get()).data();
    expect(aggAfterDup.activeCount).toBe(2);
    expect(aggAfterDup.totalCount).toBe(2);

    // Same-document duplicate version bytes rejected
    await expect(
      initiateNewVersionUpload(
        docA.documentId,
        { originalFilename: "same.pdf", contentType: "application/pdf", fileSize: pdfV1.length, sha256: sha256(pdfV1) },
        ADMIN_USER,
        deps
      )
    ).rejects.toMatchObject({ code: "DUPLICATE_VERSION_BYTES" });

    // Version reservation lock prevents concurrent v2 uploads
    const verInit = await initiateNewVersionUpload(
      docA.documentId,
      { originalFilename: "v2.pdf", contentType: "application/pdf", fileSize: pdfV2.length, sha256: sha256(pdfV2) },
      ADMIN_USER,
      deps
    );
    await expect(
      initiateNewVersionUpload(
        docA.documentId,
        { originalFilename: "v2b.pdf", contentType: "application/pdf", fileSize: pdfV2.length, sha256: sha256(pdfV2) },
        ADMIN_USER,
        deps
      )
    ).rejects.toMatchObject({ code: "VERSION_RESERVATION_ACTIVE" });

    storage.putRaw(verInit.session.stagingKey, pdfV2, "application/pdf");
    const completedV2 = await completeDocumentUpload(verInit.session.sessionId, ADMIN_USER, deps);
    expect(completedV2.document.version).toBe(2);
    expect(completedV2.document.verificationStatus).toBe("PENDING");

    // Soft-delete canonical doc A -> re-elects doc B as canonical!
    await softDeleteResearchDocument(docA.documentId, { reason: "Superseded" }, ADMIN_USER, deps);
    const aggAfterDelete = (await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256(pdfV1)).get()).data();
    expect(aggAfterDelete.activeCount).toBe(1);
    expect(aggAfterDelete.canonicalDocumentId).toBe(docB.documentId);
  });

  it("enforces source-tier verification rules and resets verification to PENDING on tier change", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const pdf = makePdf("verify");
    const deps = { db, storage: storage.adapter };

    const init = await initiateDocumentUpload(makeBaseInitiateBody(pdf), ADMIN_USER, deps);
    storage.putRaw(init.session.stagingKey, pdf, "application/pdf");
    const doc = (await completeDocumentUpload(init.session.sessionId, ADMIN_USER, deps)).document;

    // Official tier VERIFIED requires reason
    await expect(
      updateResearchDocumentVerification(doc.documentId, { verificationStatus: "VERIFIED" }, ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "VERIFICATION_RULE_VIOLATION" });

    const verified = await updateResearchDocumentVerification(
      doc.documentId,
      { verificationStatus: "VERIFIED", verificationReason: "Confirmed against Senate gazette." },
      ADMIN_USER,
      deps
    );
    expect(verified.verificationStatus).toBe("VERIFIED");

    // Changing source tier automatically resets verification to PENDING
    const updatedTier = await updateResearchDocumentMetadata(
      doc.documentId,
      { sourceTier: "RECONSTRUCTED_ESTIMATE" },
      ADMIN_USER,
      deps
    );
    expect(updatedTier.sourceTier).toBe("RECONSTRUCTED_ESTIMATE");
    expect(updatedTier.verificationStatus).toBe("PENDING");

    // RECONSTRUCTED_ESTIMATE cannot be marked VERIFIED
    await expect(
      updateResearchDocumentVerification(
        doc.documentId,
        { verificationStatus: "VERIFIED", verificationReason: "Attempt override" },
        ADMIN_USER,
        deps
      )
    ).rejects.toMatchObject({ code: "VERIFICATION_RULE_VIOLATION" });
  });

  it("handles soft delete, restore, hard purge gates, idempotent retry, and audit log retention", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const pdf = makePdf("purge");
    const deps = { db, storage: storage.adapter };

    const init = await initiateDocumentUpload(makeBaseInitiateBody(pdf), ADMIN_USER, deps);
    storage.putRaw(init.session.stagingKey, pdf, "application/pdf");
    const doc = (await completeDocumentUpload(init.session.sessionId, ADMIN_USER, deps)).document;

    // Cannot purge before confirmation or soft-delete
    await expect(hardPurgeResearchDocument(doc.documentId, {}, ADMIN_USER, deps)).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
    });
    await expect(
      hardPurgeResearchDocument(doc.documentId, { confirmPermanentDelete: true }, ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "MUST_SOFT_DELETE_FIRST" });

    // Soft-delete -> restore -> soft-delete
    await softDeleteResearchDocument(doc.documentId, { reason: "Cleanup" }, ADMIN_USER, deps);
    const restored = await restoreResearchDocument(doc.documentId, { reason: "Undo" }, ADMIN_USER, deps);
    expect(restored.isDeleted).toBe(false);
    await softDeleteResearchDocument(doc.documentId, { reason: "Confirmed removal" }, ADMIN_USER, deps);

    // Block purge if evidenceLinkCount > 0
    await db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(doc.documentId).update({ evidenceLinkCount: 2 });
    await expect(
      hardPurgeResearchDocument(doc.documentId, { confirmPermanentDelete: true }, ADMIN_USER, deps)
    ).rejects.toMatchObject({ code: "DOCUMENT_REFERENCED" });
    await db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(doc.documentId).update({ evidenceLinkCount: 0 });

    // Simulate transient R2 delete failure -> halts before deleting Firestore metadata, safe to retry
    storage.deleteFailures.add(doc.storageKey);
    await expect(
      hardPurgeResearchDocument(doc.documentId, { confirmPermanentDelete: true }, ADMIN_USER, deps)
    ).rejects.toThrow("Simulated delete failure");
    storage.deleteFailures.delete(doc.storageKey);

    // Checksum aggregate marked PURGED once (never decrements totalCount!)
    const midAgg = (await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256(pdf)).get()).data();
    expect(midAgg.totalCount).toBe(1);
    expect(midAgg.activeCount).toBe(0);
    expect(midAgg.purgedCount).toBe(1);

    // Retry purge -> succeeds cleanly and does NOT double-increment purgedCount
    const purged = await hardPurgeResearchDocument(
      doc.documentId,
      { confirmPermanentDelete: true, reason: "Final purge" },
      ADMIN_USER,
      deps
    );
    expect(purged.purged).toBe(true);
    expect(purged.remainingR2Keys).toEqual([]);

    const finalAgg = (await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256(pdf)).get()).data();
    expect(finalAgg.totalCount).toBe(1);
    expect(finalAgg.activeCount).toBe(0);
    expect(finalAgg.purgedCount).toBe(1);

    // Parent doc gone, audit logs retained
    expect((await db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(doc.documentId).get()).exists).toBe(false);
    const audits = await db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).where("documentId", "==", doc.documentId).get();
    expect(audits.size).toBeGreaterThanOrEqual(4);
  });

  it("syncs and purges multi-page documents (> 50 versions) across pagination boundaries", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const deps = { db, storage: storage.adapter };
    const docId = "doc_multipage";
    const nowIso = "2026-12-27T12:00:00.000Z";

    await db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(docId).set({
      documentId: docId,
      institutionId: "unilag",
      institutionName: "University of Lagos",
      isDeleted: true,
      purgeState: "NONE",
      evidenceLinkCount: 0,
      version: 55,
    });

    for (let v = 1; v <= 55; v++) {
      const sha = sha256(Buffer.from(`version-${v}`));
      const key = buildPermanentKey(docId, v, `s${v}`, `a${v}`, `v${v}.pdf`);
      storage.putRaw(key, Buffer.from(`%PDF-1.4 v${v}`), "application/pdf");
      await db
        .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
        .doc(docId)
        .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
        .doc(String(v))
        .set({ documentId: docId, version: v, storageKey: key, sha256: sha });
      await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha).set({
        sha256: sha,
        activeCount: 1,
        totalCount: 1,
        purgedCount: 0,
        canonicalDocumentId: docId,
        canonicalVersion: v,
        firstSeenAt: nowIso,
        updatedAt: nowIso,
      });
      await db
        .collection(RESEARCH_COLLECTIONS.CHECKSUMS)
        .doc(sha)
        .collection(RESEARCH_COLLECTIONS.CHECKSUM_REFS_SUB)
        .doc(`${docId}_v${v}`)
        .set({
          refId: `${docId}_v${v}`,
          sha256: sha,
          documentId: docId,
          version: v,
          active: true,
          opStatus: "ACTIVE",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
    }

    const res = await hardPurgeResearchDocument(docId, { confirmPermanentDelete: true }, ADMIN_USER, deps);
    expect(res.purged).toBe(true);
    expect(res.deletedR2Keys.length).toBe(55);

    // Verify version 55 (second page) checksum ref was properly purged
    const v55Sha = sha256(Buffer.from("version-55"));
    const v55Agg = (await db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(v55Sha).get()).data();
    expect(v55Agg.activeCount).toBe(0);
    expect(v55Agg.purgedCount).toBe(1);
    expect(v55Agg.totalCount).toBe(1);
  });

  it("respects active lease + 60s buffer, 15-min grace period, and permanent key safety during cleanup", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    const now = Date.parse("2026-12-27T12:00:00.000Z");
    const deps = { db, storage: storage.adapter, now: () => now };

    const sActiveLease = "s-active-lease";
    const sGrace = "s-grace";
    const sExpired = "s-expired";
    const stagingActive = buildStagingKey(sActiveLease, "a.pdf");
    const stagingGrace = buildStagingKey(sGrace, "b.pdf");
    const stagingExpired = buildStagingKey(sExpired, "c.pdf");
    const sealedExpired = buildSealedKey(sExpired, "a1", "c.pdf");
    const permReferenced = buildPermanentKey("doc_ref", 1, sExpired, "a1", "c.pdf");

    storage.putRaw(stagingActive, makePdf("a"), "application/pdf");
    storage.putRaw(stagingGrace, makePdf("b"), "application/pdf");
    storage.putRaw(stagingExpired, makePdf("c"), "application/pdf");
    storage.putRaw(sealedExpired, makePdf("c"), "application/pdf");
    storage.putRaw(permReferenced, makePdf("c"), "application/pdf");

    await db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(sActiveLease).set({
      sessionId: sActiveLease,
      documentId: "d1",
      reservedVersion: 1,
      status: "VERIFYING",
      cleanupState: "PENDING_CLEANUP",
      verifyLeaseExpiresAt: new Date(now + 10_000).toISOString(),
      presignedUrlExpiresAt: new Date(now - 3_600_000).toISOString(),
      sessionCompletionExpiresAt: new Date(now - 3_600_000).toISOString(),
      stagingKey: stagingActive,
    });

    await db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(sGrace).set({
      sessionId: sGrace,
      documentId: "d2",
      reservedVersion: 1,
      status: "PENDING_UPLOAD",
      cleanupState: "PENDING_CLEANUP",
      presignedUrlExpiresAt: new Date(now - 300_000).toISOString(), // only 5m ago (< 15m grace)
      sessionCompletionExpiresAt: new Date(now - 300_000).toISOString(),
      stagingKey: stagingGrace,
    });

    await db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(sExpired).set({
      sessionId: sExpired,
      documentId: "doc_ref",
      reservedVersion: 1,
      status: "FAILED",
      cleanupState: "PENDING_CLEANUP",
      presignedUrlExpiresAt: new Date(now - 3_600_000).toISOString(),
      sessionCompletionExpiresAt: new Date(now - 3_600_000).toISOString(),
      stagingKey: stagingExpired,
      sealedKey: sealedExpired,
      permanentKey: permReferenced,
    });
    await db
      .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
      .doc("doc_ref")
      .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
      .doc("1")
      .set({ storageKey: permReferenced });

    const out = await cleanupExpiredUploadSessions(ADMIN_USER, deps);
    expect(out.skippedActiveLease).toEqual([sActiveLease]);
    expect(out.skippedWithinGraceWindow).toEqual([sGrace]);
    expect(out.cleanedSessions).toEqual([sExpired]);

    expect(storage.objects.has(stagingActive)).toBe(true);
    expect(storage.objects.has(stagingGrace)).toBe(true);
    expect(storage.objects.has(stagingExpired)).toBe(false);
    expect(storage.objects.has(sealedExpired)).toBe(false);
    expect(storage.objects.has(permReferenced)).toBe(true);
  });

  it("paginates with cursor and negotiates stream/presigned_get/TIFF downloadOnly access properly", async () => {
    const db = new FakeFirestore();
    const storage = createFakeStorage();
    let tick = Date.parse("2026-12-27T10:00:00.000Z");
    const deps = { db, storage: storage.adapter, now: () => (tick += 1000) };

    const docs: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const pdf = makePdf(`page-${i}`);
      const init = await initiateDocumentUpload(makeBaseInitiateBody(pdf, { title: `Cutoff Doc ${i}` }), ADMIN_USER, deps);
      storage.putRaw(init.session.stagingKey, pdf, "application/pdf");
      const done = await completeDocumentUpload(init.session.sessionId, ADMIN_USER, deps);
      docs.push(done.document.documentId);
    }

    const page1 = await listResearchDocuments({ limit: 2 }, deps);
    expect(page1.items.length).toBe(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await listResearchDocuments({ limit: 2, cursor: page1.nextCursor }, deps);
    expect(page2.items.length).toBe(1);
    expect(page2.hasMore).toBe(false);

    // Small file -> stream mode
    const smallAccess = await negotiateDocumentAccess(docs[0], { intent: "preview" }, ADMIN_USER, deps);
    expect(smallAccess.mode).toBe("stream");
    expect(smallAccess.downloadOnly).toBe(false);

    // > 4 MiB file -> presigned_get (60s)
    const bigDocId = "doc_big";
    await db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(bigDocId).set({
      documentId: bigDocId,
      version: 1,
      isDeleted: false,
      purgeState: "NONE",
      contentType: "application/pdf",
      fileSize: RESEARCH_VAULT_LIMITS.STREAM_ACCESS_MAX_BYTES + 10,
      originalFilename: "big.pdf",
      storageKey: "historical-research/doc_big/v1.pdf",
    });
    await db
      .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
      .doc(bigDocId)
      .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
      .doc("1")
      .set({
        documentId: bigDocId,
        version: 1,
        contentType: "application/pdf",
        fileSize: RESEARCH_VAULT_LIMITS.STREAM_ACCESS_MAX_BYTES + 10,
        originalFilename: "big.pdf",
        storageKey: "historical-research/doc_big/v1.pdf",
        downloadOnly: false,
      });
    const bigAccess = await negotiateDocumentAccess(bigDocId, { intent: "preview" }, ADMIN_USER, deps);
    expect(bigAccess.mode).toBe("presigned_get");
    expect(bigAccess.expiresInSeconds).toBe(60);

    // TIFF -> always downloadOnly
    const tiff = makeTiffLe();
    const tiffInit = await initiateDocumentUpload(
      makeBaseInitiateBody(tiff, {
        originalFilename: "scan.tif",
        contentType: "image/tiff",
        fileSize: tiff.length,
        sha256: sha256(tiff),
      }),
      ADMIN_USER,
      deps
    );
    storage.putRaw(tiffInit.session.stagingKey, tiff, "image/tiff");
    const tiffDoc = (await completeDocumentUpload(tiffInit.session.sessionId, ADMIN_USER, deps)).document;
    const tiffAccess = await negotiateDocumentAccess(tiffDoc.documentId, { intent: "preview" }, ADMIN_USER, deps);
    expect(tiffAccess.downloadOnly).toBe(true);
    expect(tiffAccess.mode).toBe("stream");

    const detail = await getResearchDocumentDetail(tiffDoc.documentId, deps);
    expect(detail.versions.length).toBe(1);
    expect(detail.auditLogs.length).toBeGreaterThanOrEqual(1);
  });

  it("covers every supported includeDeleted / onlyDeleted / default listResearchDocuments query combination with firestore.indexes.json", async () => {
    const indexConfig = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), "firestore.indexes.json"), "utf8")
    ) as {
      indexes: Array<{
        collectionGroup: string;
        fields: Array<{ fieldPath: string; order?: string; arrayConfig?: string }>;
      }>;
    };

    const isQueryIndexed = (q: {
      collectionGroup: string;
      filters: Array<{ field: string; op: string }>;
      orderings: Array<{ field: string; dir: "asc" | "desc" }>;
    }) => {
      // Single-field equality queries (no composite ordering) are covered by built-in indexes
      if (q.orderings.length === 0 && q.filters.length <= 1) return true;
      // Built-in collection orderBy(uploadedAt DESC, __name__ DESC) with no where clauses
      if (q.filters.length === 0 && q.orderings.length <= 2) return true;

      return indexConfig.indexes.some((idx) => {
        if (idx.collectionGroup !== q.collectionGroup) return false;
        const filterPart = idx.fields.slice(0, q.filters.length);
        const orderPart = idx.fields.slice(q.filters.length);
        if (orderPart.length !== q.orderings.length) return false;

        const allFiltersMatch = q.filters.every((f) =>
          filterPart.some((inf) =>
            f.op === "array-contains"
              ? inf.fieldPath === f.field && inf.arrayConfig === "CONTAINS"
              : inf.fieldPath === f.field && inf.order === "ASCENDING"
          )
        );
        const allOrdersMatch = q.orderings.every((o, i) => {
          const expectedDir = o.dir === "desc" ? "DESCENDING" : "ASCENDING";
          return orderPart[i]?.fieldPath === o.field && orderPart[i]?.order === expectedDir;
        });
        return allFiltersMatch && allOrdersMatch;
      });
    };

    const db = new FakeFirestore();
    const storage = createFakeStorage();
    let tick = Date.parse("2026-12-27T11:00:00.000Z");
    const deps = { db, storage: storage.adapter, now: () => (tick += 1000) };

    // Create 1 active and 1 soft-deleted document matching the same institution/session/tier/token
    const pdfA = makePdf("active-doc");
    const initA = await initiateDocumentUpload(
      makeBaseInitiateBody(pdfA, { title: "UNILAG Active Cutoff" }),
      ADMIN_USER,
      deps
    );
    storage.putRaw(initA.session.stagingKey, pdfA, "application/pdf");
    await completeDocumentUpload(initA.session.sessionId, ADMIN_USER, deps);

    const pdfB = makePdf("deleted-doc");
    const initB = await initiateDocumentUpload(
      makeBaseInitiateBody(pdfB, { title: "UNILAG Deleted Cutoff" }),
      ADMIN_USER,
      deps
    );
    storage.putRaw(initB.session.stagingKey, pdfB, "application/pdf");
    const docB = (await completeDocumentUpload(initB.session.sessionId, ADMIN_USER, deps)).document;
    await softDeleteResearchDocument(docB.documentId, { reason: "Archived" }, ADMIN_USER, deps);

    const primaryFilters: Array<Record<string, any>> = [
      {},
      { institutionId: "unilag" },
      { academicSession: "2024/2025" },
      { sourceTier: "OFFICIAL_INSTITUTIONAL" },
      { verificationStatus: "PENDING" },
      { q: "unilag" },
    ];

    const modes: Array<{ params: Record<string, any>; expectedCount: number; label: string }> = [
      { params: {}, expectedCount: 1, label: "default (active only)" },
      { params: { onlyDeleted: true }, expectedCount: 1, label: "onlyDeleted=true" },
      { params: { includeDeleted: true }, expectedCount: 2, label: "includeDeleted=true" },
    ];

    for (const mode of modes) {
      for (const filter of primaryFilters) {
        db.executedQueries.length = 0;
        const result = await listResearchDocuments({ ...mode.params, ...filter }, deps);
        expect(result.items.length, `${mode.label} + ${JSON.stringify(filter)}`).toBe(mode.expectedCount);
        expect(db.executedQueries.length).toBe(1);
        expect(
          isQueryIndexed(db.executedQueries[0]),
          `Missing Firestore index for ${mode.label} + ${JSON.stringify(filter)}: ${JSON.stringify(db.executedQueries[0])}`
        ).toBe(true);
      }
    }

    // Verify cleanupExpiredUploadSessions query is index-covered and unused composite index was removed
    db.executedQueries.length = 0;
    await cleanupExpiredUploadSessions(ADMIN_USER, deps);
    expect(db.executedQueries.length).toBe(1);
    expect(isQueryIndexed(db.executedQueries[0])).toBe(true);
    expect(
      indexConfig.indexes.some((idx) => idx.collectionGroup === "historical_research_upload_sessions")
    ).toBe(false);

    // Verify audit log query used by getResearchDocumentDetail matches index
    db.executedQueries.length = 0;
    await getResearchDocumentDetail(docB.documentId, deps);
    const auditQuery = db.executedQueries.find((q) => q.collectionGroup === RESEARCH_COLLECTIONS.AUDIT_LOGS);
    expect(auditQuery).toBeTruthy();
    expect(isQueryIndexed(auditQuery!)).toBe(true);

    // Verify unused coveredInstitutionIds / coveredAcademicSessions indexes were removed
    expect(
      indexConfig.indexes.some((idx) =>
        idx.fields.some((f) => f.fieldPath === "coveredInstitutionIds" || f.fieldPath === "coveredAcademicSessions")
      )
    ).toBe(false);
  });

  it("sanitizes unexpected internal errors in sendResearchVaultError and preserves expected error types", () => {
    const makeRes = () => {
      const state: { status: number; body: any } = { status: 0, body: null };
      return {
        state,
        status(code: number) {
          state.status = code;
          return this;
        },
        json(payload: any) {
          state.body = payload;
          return this;
        },
      };
    };

    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Unexpected internal error containing sensitive fragments must NOT leak raw message to client
      const res1 = makeRes();
      const leakedSecret = "super_secret_key_value_12345";
      sendResearchVaultError(
        res1,
        new Error(
          `S3 boom with Bearer eyJhbGciOi.fake.token and X-Amz-Signature=${leakedSecret} secretAccessKey="${leakedSecret}"`
        )
      );
      expect(res1.state.status).toBe(500);
      expect(res1.state.body).toEqual({
        success: false,
        code: "RESEARCH_VAULT_ERROR",
        error: "An unexpected internal error occurred while processing the Historical Research Vault request.",
      });
      expect(JSON.stringify(res1.state.body)).not.toContain(leakedSecret);
      expect(JSON.stringify(res1.state.body)).not.toContain("eyJhbGciOi");

      // Server-side log must also redact sensitive values
      expect(consoleSpy).toHaveBeenCalledTimes(1);
      const loggedStr = JSON.stringify(consoleSpy.mock.calls[0]);
      expect(loggedStr).not.toContain(leakedSecret);
      expect(loggedStr).not.toContain("eyJhbGciOi");
      expect(loggedStr).toContain("[REDACTED]");

      // Explicit ResearchVaultError preserved
      const res2 = makeRes();
      sendResearchVaultError(res2, new ResearchVaultError(409, "VERSION_RESERVATION_ACTIVE", "Upload locked."));
      expect(res2.state.status).toBe(409);
      expect(res2.state.body).toEqual({
        success: false,
        code: "VERSION_RESERVATION_ACTIVE",
        error: "Upload locked.",
      });

      // Explicit R2ConfigurationError preserved
      const res3 = makeRes();
      sendResearchVaultError(res3, new R2ConfigurationError("Missing R2_BUCKET", "R2_UNCONFIGURED", ["R2_BUCKET"]));
      expect(res3.state.status).toBe(503);
      expect(res3.state.body).toEqual({
        success: false,
        code: "R2_UNCONFIGURED",
        error: "Missing R2_BUCKET",
        missingEnvVars: ["R2_BUCKET"],
      });
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
