import crypto from "node:crypto";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  buildHistoricalEvidenceReasoningContext,
  classifyEvidenceRecord,
  getHistoricalKnowledgeBaseSummary,
  HISTORICAL_INTELLIGENCE_COLLECTIONS,
  processDocumentEvidenceForVault,
  queryHistoricalEvidence,
  runHistoricalStrategistReasoning,
  searchHistoricalEvidenceKnowledgeBase,
  type HistoricalIntelligenceDeps,
} from "./historicalIntelligence.js";
import { RESEARCH_COLLECTIONS } from "./researchDocuments.js";
import type { ResearchDocumentRecord } from "../src/types/researchDocuments.js";

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function buildTestPdf(pageTexts: Array<string | null>): Buffer {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObj("");
  const pagesId = addObj("");
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds: number[] = [];
  for (const text of pageTexts) {
    const escaped = text
      ? text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
      : "";
    const streamContent = text ? `BT /F1 12 Tf 50 750 Td (${escaped}) Tj ET` : "";
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(streamContent, "utf8")} >>\nstream\n${streamContent}\nendstream`
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

function createMockDb(initialDocs: Record<string, any> = {}) {
  const store = new Map<string, any>(Object.entries(initialDocs));
  const writes: Array<{ path: string; data: any; type: "set" | "update" }> = [];

  const makeDocRef = (path: string) => ({
    path,
    async get() {
      const data = store.get(path);
      return { exists: data !== undefined, data: () => data };
    },
    async set(data: any) {
      writes.push({ path, data, type: "set" });
      store.set(path, data);
    },
    async update(data: any) {
      writes.push({ path, data, type: "update" });
      store.set(path, { ...(store.get(path) || {}), ...data });
    },
    collection(sub: string) {
      return {
        doc(id: string) {
          return makeDocRef(`${path}/${sub}/${id}`);
        },
      };
    },
  });

  const db = {
    collection(name: string) {
      return {
        doc(id: string) {
          return makeDocRef(`${name}/${id}`);
        },
        where(field: string, _op: string, value: any) {
          const obj: any = {
            _filters: [{ field, value }],
            where(f2: string, _op2: string, v2: any) {
              obj._filters.push({ field: f2, value: v2 });
              return obj;
            },
            limit() {
              return obj;
            },
            async get() {
              const items: any[] = [];
              for (const [k, v] of store.entries()) {
                if (!k.startsWith(`${name}/`) || k.split("/").length !== 2) continue;
                const match = obj._filters.every((flt: any) => v?.[flt.field] === flt.value);
                if (match) items.push({ data: () => v });
              }
              return { forEach: (cb: (d: any) => void) => items.forEach(cb) };
            },
          };
          return obj;
        },
        limit() {
          return {
            async get() {
              const items: any[] = [];
              for (const [k, v] of store.entries()) {
                if (!k.startsWith(`${name}/`) || k.split("/").length !== 2) continue;
                items.push({ data: () => v });
              }
              return { forEach: (cb: (d: any) => void) => items.forEach(cb) };
            },
          };
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: any) => {
          writes.push({ path: ref.path, data, type: "set" });
          store.set(ref.path, data);
        },
        update: (ref: any, data: any) => {
          writes.push({ path: ref.path, data, type: "update" });
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...data });
        },
      };
      return fn(tx);
    },
    batch() {
      const ops: Array<{ path: string; data: any; type: "set" | "update" }> = [];
      return {
        set(ref: any, data: any) {
          ops.push({ path: ref.path, data, type: "set" });
        },
        update(ref: any, data: any) {
          ops.push({ path: ref.path, data, type: "update" });
        },
        async commit() {
          for (const op of ops) {
            writes.push(op);
            if (op.type === "set") store.set(op.path, op.data);
            else store.set(op.path, { ...(store.get(op.path) || {}), ...op.data });
          }
        },
      };
    },
  };

  return { db, store, writes };
}

function makeSampleDocAndVersion(
  buffer: Buffer,
  overrides?: Partial<ResearchDocumentRecord>
): { doc: ResearchDocumentRecord; version: any } {
  const hash = sha256(buffer);
  const doc: ResearchDocumentRecord = {
    documentId: "doc_test_1",
    institutionId: "unilag",
    institutionName: "University of Lagos",
    documentScope: "INSTITUTIONAL",
    coveredInstitutionIds: ["unilag"],
    academicSession: "2024/2025",
    coveredAcademicSessions: ["2024/2025"],
    documentCategory: "CUTOFF_LIST",
    title: "UNILAG 2024/2025 Cutoff Marks",
    originalFilename: "unilag-2024.pdf",
    contentType: "application/pdf",
    fileSize: buffer.length,
    sha256: hash,
    storageKey: "historical-research/doc_test_1/v1.pdf",
    sourceTier: "OFFICIAL_INSTITUTIONAL",
    verificationStatus: "VERIFIED",
    verificationReason: "Verified test record",
    verifiedBy: { actorType: "firebase_user", uid: "admin-1", email: "admin@example.com" },
    verifiedAt: "2024-09-01T00:00:00.000Z",
    publicationDate: "2024-08-20",
    statisticalReportingPeriod: null,
    sourceUrl: "https://unilag.edu.ng/cutoff",
    offlineProvenance: null,
    publisher: "UNILAG",
    uploadedBy: { actorType: "firebase_user", uid: "admin-1", email: "admin@example.com" },
    uploadedAt: "2024-08-25T00:00:00.000Z",
    updatedAt: "2024-08-25T00:00:00.000Z",
    version: 1,
    extractionStatus: "NOT_STARTED",
    extractedTextReference: null,
    notes: null,
    limitations: null,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    purgeState: "NONE",
    checksumSyncState: "SYNCED",
    evidenceLinkCount: 0,
    downloadOnly: false,
    ...overrides,
  };
  const version = {
    documentId: doc.documentId,
    version: 1,
    storageKey: doc.storageKey,
    sha256: hash,
    originalFilename: doc.originalFilename,
    contentType: doc.contentType,
    fileSize: buffer.length,
    isPurged: false,
  };
  return { doc, version };
}

function createMockStorage(buffer: Buffer): HistoricalIntelligenceDeps["storage"] {
  return {
    getObjectStream: vi.fn().mockImplementation(async () => ({
      stream: Readable.from([buffer]),
      contentLength: buffer.length,
      contentType: "application/pdf",
    })),
  } as any;
}

describe("api/historicalIntelligence.ts (Stage 2)", () => {
  it("fails closed with 503 when aiCaller dependency is not injected", async () => {
    const pdf = buildTestPdf(["UNILAG Computer Science merit cutoff is 78.5 for 2024/2025."]);
    const { doc, version } = makeSampleDocAndVersion(pdf);
    const { db, writes } = createMockDb({
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`]: doc,
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1/${RESEARCH_COLLECTIONS.VERSIONS_SUB}/1`]: version,
    });

    await expect(
      processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
        db,
        storage: createMockStorage(pdf),
      })
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "AI_CALLER_UNAVAILABLE",
    });

    expect(writes).toHaveLength(0);
  });

  it("extracts real PDF content from private R2, stores pages/jobs/evidence separately, preserves original doc, and flags conflicts", async () => {
    const pdf = buildTestPdf([
      "UNILAG 2024/2025 Merit Cutoff for Computer Science is 78.5 aggregate points.",
      null, // scanned page
      "National JAMB Statistics report: 1,980,000 candidates registered nationally.",
    ]);
    const { doc, version } = makeSampleDocAndVersion(pdf);
    const { db, store } = createMockDb({
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`]: doc,
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1/${RESEARCH_COLLECTIONS.VERSIONS_SUB}/1`]: version,
    });

    const aiCaller = vi.fn().mockResolvedValue({
      provider: "gemini",
      text: JSON.stringify([
        {
          departmentName: "Computer Science",
          sourceScope: "INSTITUTION_SPECIFIC",
          evidenceCategory: "CUTOFF",
          statement: "UNILAG Computer Science merit cutoff was 78.5 for 2024/2025.",
          pageNumber: 1,
        },
        {
          departmentName: "Computer Science",
          sourceScope: "INSTITUTION_SPECIFIC",
          evidenceCategory: "CUTOFF",
          statement: "UNILAG Computer Science merit cutoff was 72.0 for 2024/2025.",
          pageNumber: 1,
          confidence: 1.5, // out of range -> null
        },
        {
          departmentName: null,
          sourceScope: "NATIONAL_JAMB",
          evidenceCategory: "STATISTIC",
          statement: "1,980,000 candidates registered nationally with JAMB.",
          pageNumber: 3,
          confidence: 0.88,
        },
      ]),
    });

    const result = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(pdf),
      aiCaller,
    });

    // Prompt actually received extracted PDF text with page markers (not metadata only)
    const sentPrompt = aiCaller.mock.calls[0][0].messages[0].content;
    expect(sentPrompt).toContain("[PAGE 1]");
    expect(sentPrompt).toContain("78.5");
    expect(sentPrompt).toContain("[PAGE 3]");
    expect(sentPrompt).toContain("1,980,000");

    expect(result.success).toBe(true);
    expect(result.status).toBe("PARTIAL"); // page 2 needs OCR
    expect(result.diagnostics.pagesNeedingOcr).toEqual([2]);
    expect(result.diagnostics.ocrImplemented).toBe(false);
    expect(result.evidenceCount).toBe(3);
    expect(result.newEvidenceCount).toBe(3);

    // Conflicting cutoff numbers automatically flagged disputed; none auto-promoted to verified_official
    expect(result.evidence[0].verificationStatus).toBe("disputed");
    expect(result.evidence[0].conflictNote).toContain("78.5 vs 72.0");
    expect(result.evidence[0].confidence).toBeNull();
    expect(result.evidence[1].verificationStatus).toBe("disputed");
    expect(result.evidence[1].confidence).toBeNull();

    // National JAMB fact kept separate via sourceScope and starts pending_verification
    expect(result.evidence[2].sourceScope).toBe("NATIONAL_JAMB");
    expect(result.evidence[2].verificationStatus).toBe("pending_verification");
    expect(result.evidence[2].confidence).toBe(0.88);
    expect(result.evidence[2].pageNumber).toBe(3);

    // Extracted pages and job stored in separate collections
    const storedPage2 = store.get(
      `${HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTED_PAGES}/${result.jobId}_p2`
    );
    expect(storedPage2.requiresOcr).toBe(true);
    expect(store.get(`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS}/${result.jobId}`).status).toBe("PARTIAL");

    // Original document preserved intact (only evidenceLinkCount + updatedAt incremented for purge protection)
    const afterDoc = store.get(`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`);
    expect(afterDoc.title).toBe(doc.title);
    expect(afterDoc.storageKey).toBe(doc.storageKey);
    expect(afterDoc.sha256).toBe(doc.sha256);
    expect(afterDoc.verificationStatus).toBe("VERIFIED");
    expect(afterDoc.extractionStatus).toBe("NOT_STARTED");
    expect(afterDoc.evidenceLinkCount).toBe(3);
  });

  it("never fabricates evidence on invalid AI JSON and leaves original document untouched", async () => {
    const txt = Buffer.from("FUTA 2024/2025 admission cutoff for Civil Engineering is 62.5.", "utf8");
    const { doc, version } = makeSampleDocAndVersion(txt, {
      contentType: "text/plain" as any,
      originalFilename: "futa.txt",
    });
    const { db, store } = createMockDb({
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`]: doc,
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1/${RESEARCH_COLLECTIONS.VERSIONS_SUB}/1`]: version,
    });

    const result = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(txt),
      aiCaller: vi.fn().mockResolvedValue({ text: "not-valid-json", provider: "gemini" }),
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe("FAILED");
    expect(result.evidenceCount).toBe(0);
    expect(result.diagnostics.failedSections).toHaveLength(1);
    expect(store.get(`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`)).toEqual(doc);
  });

  it("prevents duplicate processing when COMPLETED or actively PROCESSING, and deduplicates on forceRetry", async () => {
    const txt = Buffer.from("OAU 2024/2025 admission policy requires minimum UTME score of 200.", "utf8");
    const { doc, version } = makeSampleDocAndVersion(txt, {
      contentType: "text/plain" as any,
      originalFilename: "oau.txt",
    });
    const { db, store } = createMockDb({
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`]: doc,
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1/${RESEARCH_COLLECTIONS.VERSIONS_SUB}/1`]: version,
    });

    const aiCaller = vi.fn().mockResolvedValue({
      provider: "gemini",
      text: JSON.stringify([
        {
          departmentName: null,
          sourceScope: "INSTITUTION_SPECIFIC",
          evidenceCategory: "POLICY",
          statement: "OAU minimum UTME score requirement is 200 for 2024/2025.",
          pageNumber: 1,
        },
      ]),
    });

    const first = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(txt),
      aiCaller,
    });
    expect(first.status).toBe("COMPLETED");
    expect(first.newEvidenceCount).toBe(1);

    // Second call skips duplicate work without invoking AI again
    const dup = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(txt),
      aiCaller,
    });
    expect(dup.status).toBe("ALREADY_PROCESSED");
    expect(dup.skippedDuplicate).toBe(true);
    expect(aiCaller).toHaveBeenCalledTimes(1);

    // Forced retry re-runs AI but deduplicates identical evidence records
    const retry = await processDocumentEvidenceForVault(
      "doc_test_1",
      { uid: "admin-1" },
      { db, storage: createMockStorage(txt), aiCaller },
      { forceRetry: true }
    );
    expect(retry.status).toBe("COMPLETED");
    expect(retry.newEvidenceCount).toBe(0);
    expect(store.get(`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`).evidenceLinkCount).toBe(1);

    // Active lease blocks concurrent worker
    const jobKey = `${HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS}/${first.jobId}`;
    store.set(jobKey, {
      ...store.get(jobKey),
      status: "PROCESSING",
      lockExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const concurrent = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(txt),
      aiCaller,
    });
    expect(concurrent.status).toBe("DUPLICATE_IN_PROGRESS");
    expect(concurrent.skippedDuplicate).toBe(true);
  });

  it("rejects corrupted R2 checksum mismatches without writing evidence", async () => {
    const pdf = buildTestPdf(["Valid PDF content that exceeds twenty five characters easily."]);
    const { doc, version } = makeSampleDocAndVersion(pdf);
    version.sha256 = "f".repeat(64); // mismatch
    const { db, store } = createMockDb({
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`]: doc,
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1/${RESEARCH_COLLECTIONS.VERSIONS_SUB}/1`]: version,
    });

    const result = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(pdf),
      aiCaller: vi.fn(),
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe("FAILED");
    expect(result.error).toContain("SHA-256 checksum");
    expect(store.get(`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`).evidenceLinkCount).toBe(0);
  });

  it("processes documents larger than the 4 MiB browser proxy cap directly from private R2", async () => {
    const padded = `JAMB 2024/2025 National Cutoff Reference\n${"Admission policy verified record. ".repeat(140_000)}`;
    const bigTxt = Buffer.from(padded, "utf8");
    expect(bigTxt.length).toBeGreaterThan(4 * 1024 * 1024);

    const { doc, version } = makeSampleDocAndVersion(bigTxt, {
      documentScope: "NATIONAL",
      contentType: "text/plain" as any,
      originalFilename: "large-national.txt",
    });
    const { db } = createMockDb({
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1`]: doc,
      [`${RESEARCH_COLLECTIONS.DOCUMENTS}/doc_test_1/${RESEARCH_COLLECTIONS.VERSIONS_SUB}/1`]: version,
    });

    const result = await processDocumentEvidenceForVault("doc_test_1", { uid: "admin-1" }, {
      db,
      storage: createMockStorage(bigTxt),
      aiCaller: vi.fn().mockResolvedValue({
        provider: "gemini",
        text: JSON.stringify([
          {
            evidenceCategory: "STATISTIC",
            statement: "Large national TXT document processed directly from R2.",
            pageNumber: 1,
          },
        ]),
      }),
    });

    expect(result.success).toBe(true);
    expect(result.diagnostics.sectionCount).toBeGreaterThan(1);
    expect(result.evidence[0].sourceScope).toBe("NATIONAL_JAMB");
  });

  it("filters evidence by simulationDate, sourceScope, departmentName, and queryText", async () => {
    const { db } = createMockDb({
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev1`]: {
        evidenceId: "ev1",
        institutionId: "unilag",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        publicationDate: "2024-08-01",
        statement: "Computer Science merit cutoff is 78.5.",
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev2`]: {
        evidenceId: "ev2",
        institutionId: "unilag",
        academicSession: "2024/2025",
        departmentName: "Law",
        sourceScope: "INSTITUTION_SPECIFIC",
        publicationDate: "2024-08-01",
        statement: "Law merit cutoff is 74.0.",
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev3`]: {
        evidenceId: "ev3",
        institutionId: "unilag",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        publicationDate: "2025-01-01",
        statement: "Future Computer Science revision 79.0.",
      },
    });

    const results = await queryHistoricalEvidence(
      {
        institutionId: "unilag",
        academicSession: "2024/2025",
        departmentName: "computer",
        sourceScope: "INSTITUTION_SPECIFIC",
        simulationDate: "2024-10-01",
        queryText: "78.5",
      },
      { db, storage: createMockStorage(Buffer.alloc(0)) }
    );

    expect(results.map((r) => r.evidenceId)).toEqual(["ev1"]);
  });

  describe("Stage 3 Searchable Historical Admission Evidence Knowledge Base", () => {
    const baseEvidenceDocs = {
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_futa_cs_official`]: {
        evidenceId: "ev_futa_cs_official",
        documentId: "doc_futa_2024",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "Federal University of Technology, Akure",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "FUTA Computer Science merit cutoff for 2024/2025 was 74.5.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-09-15",
        pageNumber: 3,
        sourceReference: "FUTA Cutoff PDF (2024/2025), Page 3",
        confidence: 0.4, // Intentionally lower than estimate to prove confidence is ignored
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_futa_cs_conflict`]: {
        evidenceId: "ev_futa_cs_conflict",
        documentId: "doc_futa_blog",
        documentVersion: 2,
        institutionId: "futa",
        institutionName: "Federal University of Technology, Akure",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "Secondary report listed FUTA Computer Science merit cutoff for 2024/2025 as 76.0.",
        sourceTier: "CREDIBLE_SECONDARY",
        verificationStatus: "verified_secondary",
        publicationDate: "2024-09-20",
        pageNumber: 7,
        sourceReference: "Secondary Report (2024/2025), Page 7",
        confidence: 0.99,
        conflictNote: null,
        requiresHumanReview: true,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_futa_cs_undated`]: {
        evidenceId: "ev_futa_cs_undated",
        documentId: "doc_futa_undated",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "Federal University of Technology, Akure",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "POLICY",
        statement: "Undated note about catchment screening.",
        sourceTier: "PERSONAL_RECOLLECTION",
        verificationStatus: "pending_verification",
        publicationDate: null,
        pageNumber: 1,
        sourceReference: "Undated Note, Page 1",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: true,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_futa_cs_future`]: {
        evidenceId: "ev_futa_cs_future",
        documentId: "doc_futa_2025",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "Federal University of Technology, Akure",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "Post-cutoff revision stated 75.2.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2025-05-10",
        pageNumber: 2,
        sourceReference: "Revision Memo, Page 2",
        confidence: 0.95,
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_futa_bio`]: {
        evidenceId: "ev_futa_bio",
        documentId: "doc_futa_bio",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "Federal University of Technology, Akure",
        academicSession: "2024/2025",
        departmentName: "Biomedicine",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "Biomedicine cutoff was 68.0.",
        sourceTier: "RECONSTRUCTED_ESTIMATE",
        verificationStatus: "estimated",
        publicationDate: "2024-09-01",
        pageNumber: 4,
        sourceReference: "Estimate Sheet, Page 4",
        confidence: 0.9,
        conflictNote: null,
        requiresHumanReview: true,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_unilag_cs`]: {
        evidenceId: "ev_unilag_cs",
        documentId: "doc_unilag_2024",
        documentVersion: 1,
        institutionId: "unilag",
        institutionName: "University of Lagos",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "UNILAG Computer Science merit cutoff was 79.8.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-09-05",
        pageNumber: 1,
        sourceReference: "UNILAG Cutoff List, Page 1",
        confidence: 0.95,
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_jamb_nat`]: {
        evidenceId: "ev_jamb_nat",
        documentId: "doc_jamb_2024",
        documentVersion: 1,
        institutionId: "national",
        institutionName: "National JAMB",
        academicSession: "2024/2025",
        departmentName: null,
        sourceScope: "NATIONAL_JAMB",
        evidenceCategory: "STATISTIC",
        statement: "National JAMB 2024/2025 applications exceeded 1.98 million candidates.",
        sourceTier: "OFFICIAL_NATIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-08-15",
        pageNumber: 5,
        sourceReference: "JAMB Policy Brief, Page 5",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_jamb_nat_future`]: {
        evidenceId: "ev_jamb_nat_future",
        documentId: "doc_jamb_2025",
        documentVersion: 1,
        institutionId: "national",
        institutionName: "National JAMB",
        academicSession: "2024/2025",
        departmentName: null,
        sourceScope: "NATIONAL_JAMB",
        evidenceCategory: "STATISTIC",
        statement: "Post-cutoff national summary published in 2025.",
        sourceTier: "OFFICIAL_NATIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2025-07-01",
        pageNumber: 9,
        sourceReference: "JAMB Late Summary, Page 9",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: false,
      },
    };

    it("enforces strict institution isolation, word-boundary department matching, and preserves conflicts & provenance", async () => {
      const { db } = createMockDb(baseEvidenceDocs);
      const res = await searchHistoricalEvidenceKnowledgeBase(
        {
          institutionId: "futa",
          departmentName: "Computer Science",
          academicSession: "2024/2025",
          evidenceCategory: "cutoff",
          simulationDate: "2024-10-01",
        },
        { db, storage: createMockStorage(Buffer.alloc(0)) }
      );

      expect(res.emptyRepository).toBe(false);
      expect(res.hasConflicts).toBe(true);
      expect(res.conflictGroups).toHaveLength(1);
      expect(res.conflictGroups[0].valuesDetected).toEqual(["74.5", "76.0"]);
      // Both conflicting records remain visible (never silently picks one!)
      expect(res.evidence.map((e) => e.evidenceId)).toEqual([
        "ev_futa_cs_official",
        "ev_futa_cs_conflict",
      ]);
      // Verified official ranks ahead of secondary despite LOWER confidence score (0.4 < 0.99)
      expect(res.diagnostics.confidenceIgnoredInRanking).toBe(true);
      expect(res.evidence[0].evidenceClass).toBe("verified_official");
      expect(res.evidence[0].documentId).toBe("doc_futa_2024");
      expect(res.evidence[0].documentVersion).toBe(1);
      expect(res.evidence[0].pageNumber).toBe(3);
      expect(res.evidence[0].sourceReference).toBe("FUTA Cutoff PDF (2024/2025), Page 3");
      expect(res.evidence[1].evidenceClass).toBe("verified_historical_sample");
      expect(res.evidence[1].isConflictingInResultSet).toBe(true);
      // Future record excluded, national JAMB NOT mixed into institution results
      expect(res.diagnostics.excludedPostCutoffCount).toBe(1);
      expect(res.nationalContext).toEqual([]);

      // Word-boundary prevents "Medicine" from matching "Biomedicine"
      const medRes = await searchHistoricalEvidenceKnowledgeBase(
        { institutionId: "futa", departmentName: "Medicine" },
        { db, storage: createMockStorage(Buffer.alloc(0)) }
      );
      expect(medRes.evidence).toEqual([]);
    });

    it("excludes undated evidence in strict historical mode and returns national context separately when requested", async () => {
      const { db } = createMockDb(baseEvidenceDocs);
      const strictRes = await searchHistoricalEvidenceKnowledgeBase(
        {
          institutionId: "futa",
          departmentName: "Computer Science",
          simulationDate: "2024-10-01",
          includeNationalContext: true,
        },
        { db, storage: createMockStorage(Buffer.alloc(0)) }
      );

      expect(strictRes.diagnostics.strictHistoricalMode).toBe(true);
      expect(strictRes.diagnostics.excludedUndatedCount).toBe(1);
      expect(strictRes.evidence.some((e) => e.evidenceId === "ev_futa_cs_undated")).toBe(false);
      // National JAMB context is returned separately and also respects simulationDate cutoff
      expect(strictRes.nationalContext.map((n) => n.evidenceId)).toEqual(["ev_jamb_nat"]);

      // Non-strict override explicitly surfaces undated record and reports undatedIncludedCount
      const nonStrictRes = await searchHistoricalEvidenceKnowledgeBase(
        {
          institutionId: "futa",
          departmentName: "Computer Science",
          simulationDate: "2024-10-01",
          strictHistoricalDate: false,
        },
        { db, storage: createMockStorage(Buffer.alloc(0)) }
      );
      expect(nonStrictRes.diagnostics.strictHistoricalMode).toBe(false);
      expect(nonStrictRes.diagnostics.undatedIncludedCount).toBe(1);
      expect(nonStrictRes.evidence.some((e) => e.evidenceId === "ev_futa_cs_undated")).toBe(true);
    });

    it("classifies evidence honestly and rejects invalid dates/categories/statuses", async () => {
      expect(
        classifyEvidenceRecord({
          verificationStatus: "verified_official",
          sourceTier: "OFFICIAL_NATIONAL",
          conflictNote: null,
        })
      ).toBe("verified_official");
      // Never falsely label non-official tier as verified_official
      expect(
        classifyEvidenceRecord({
          verificationStatus: "verified_official",
          sourceTier: "PERSONAL_RECOLLECTION",
          conflictNote: null,
        })
      ).toBe("verified_historical_sample");
      expect(
        classifyEvidenceRecord({
          verificationStatus: "estimated",
          sourceTier: "RECONSTRUCTED_ESTIMATE",
          conflictNote: null,
        })
      ).toBe("estimate");
      expect(
        classifyEvidenceRecord({
          verificationStatus: "pending_verification",
          sourceTier: "OFFICIAL_INSTITUTIONAL",
          conflictNote: null,
        })
      ).toBe("unresolved");
      expect(
        classifyEvidenceRecord({
          verificationStatus: "verified_official",
          sourceTier: "OFFICIAL_INSTITUTIONAL",
          conflictNote: "Conflicting memo reported 72.0.",
        })
      ).toBe("disputed");

      const { db } = createMockDb(baseEvidenceDocs);
      const deps = { db, storage: createMockStorage(Buffer.alloc(0)) };
      await expect(
        searchHistoricalEvidenceKnowledgeBase({ simulationDate: "2025-02-31" }, deps)
      ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_DATE_FILTER" });
      await expect(
        searchHistoricalEvidenceKnowledgeBase({ evidenceCategory: "INVALID_CAT" }, deps)
      ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_EVIDENCE_CATEGORY" });
      await expect(
        searchHistoricalEvidenceKnowledgeBase({ verificationStatus: "fake_status" as any }, deps)
      ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_VERIFICATION_STATUS" });
    });

    it("returns a clear empty-repository result and accurate read-only summary with zero fabricated evidence", async () => {
      const emptyDb = createMockDb({});
      const emptyRes = await searchHistoricalEvidenceKnowledgeBase(
        { institutionId: "futa", academicSession: "2024/2025" },
        { db: emptyDb.db, storage: createMockStorage(Buffer.alloc(0)) }
      );
      expect(emptyRes.emptyRepository).toBe(true);
      expect(emptyRes.evidence).toEqual([]);
      expect(emptyRes.nationalContext).toEqual([]);
      expect(emptyRes.hasConflicts).toBe(false);
      expect(emptyRes.message).toMatch(/no evidence has been fabricated/i);

      const emptySummary = await getHistoricalKnowledgeBaseSummary({
        db: emptyDb.db,
        storage: createMockStorage(Buffer.alloc(0)),
      });
      expect(emptySummary.readOnly).toBe(true);
      expect(emptySummary.hasEvidence).toBe(false);
      expect(emptySummary.evidenceCount).toBe(0);
      expect(emptyDb.writes).toHaveLength(0);

      const populatedDb = createMockDb({
        ...baseEvidenceDocs,
        [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS}/job1`]: { status: "COMPLETED" },
        [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTED_PAGES}/p1`]: { pageNumber: 1 },
      });
      const summary = await getHistoricalKnowledgeBaseSummary({
        db: populatedDb.db,
        storage: createMockStorage(Buffer.alloc(0)),
      });
      expect(summary.hasEvidence).toBe(true);
      expect(summary.evidenceCount).toBe(8);
      expect(summary.extractionJobCount).toBe(1);
      expect(summary.extractedPageCount).toBe(1);
      expect(summary.undatedEvidenceCount).toBe(1);
      expect(summary.bySourceScope.NATIONAL_JAMB).toBe(2);
      expect(summary.bySourceScope.INSTITUTION_SPECIFIC).toBe(6);
      expect(populatedDb.writes).toHaveLength(0);
    });
  });

  describe("Stage 4 Historical AI Admission Strategist Integration", () => {
    const strategistDocs = {
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_off`]: {
        evidenceId: "ev_off",
        documentId: "doc_futa_2024",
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
        pageNumber: 3,
        sourceReference: "FUTA Cutoff PDF, Page 3",
        confidence: 0.45,
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_sample`]: {
        evidenceId: "ev_sample",
        documentId: "doc_sample_2024",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "Observed admitted candidate aggregate sample of 76.2.",
        sourceTier: "CREDIBLE_SECONDARY",
        verificationStatus: "verified_secondary",
        publicationDate: "2024-09-15",
        pageNumber: 5,
        sourceReference: "Historical Sample Report, Page 5",
        confidence: 0.99,
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_est`]: {
        evidenceId: "ev_est",
        documentId: "doc_est_2024",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "QUOTA",
        statement: "Estimated catchment intake around 35 percent.",
        sourceTier: "RECONSTRUCTED_ESTIMATE",
        verificationStatus: "estimated",
        publicationDate: "2024-09-05",
        pageNumber: 2,
        sourceReference: "Estimate Memo, Page 2",
        confidence: 0.7,
        conflictNote: null,
        requiresHumanReview: true,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_pending`]: {
        evidenceId: "ev_pending",
        documentId: "doc_pend_2024",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "POLICY",
        statement: "Unconfirmed note on screening schedule.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "pending_verification",
        publicationDate: "2024-09-08",
        pageNumber: 1,
        sourceReference: "Unverified Draft, Page 1",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: true,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_undated`]: {
        evidenceId: "ev_undated",
        documentId: "doc_undated",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "POLICY",
        statement: "SECRET_UNDATED_FACT should never enter strict context.",
        sourceTier: "PERSONAL_RECOLLECTION",
        verificationStatus: "pending_verification",
        publicationDate: null,
        pageNumber: 1,
        sourceReference: "Undated Note, Page 1",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: true,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_future`]: {
        evidenceId: "ev_future",
        documentId: "doc_future_2025",
        documentVersion: 1,
        institutionId: "futa",
        institutionName: "FUTA",
        academicSession: "2024/2025",
        departmentName: "Computer Science",
        sourceScope: "INSTITUTION_SPECIFIC",
        evidenceCategory: "CUTOFF",
        statement: "SECRET_FUTURE_FACT published after simulation cutoff.",
        sourceTier: "OFFICIAL_INSTITUTIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2025-04-01",
        pageNumber: 4,
        sourceReference: "Future Revision, Page 4",
        confidence: 0.99,
        conflictNote: null,
        requiresHumanReview: false,
      },
      [`${HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE}/ev_nat`]: {
        evidenceId: "ev_nat",
        documentId: "doc_jamb_nat",
        documentVersion: 1,
        institutionId: "national",
        institutionName: "National JAMB",
        academicSession: "2024/2025",
        departmentName: null,
        sourceScope: "NATIONAL_JAMB",
        evidenceCategory: "STATISTIC",
        statement: "National JAMB 2024 applications exceeded 1.98 million.",
        sourceTier: "OFFICIAL_NATIONAL",
        verificationStatus: "verified_official",
        publicationDate: "2024-08-20",
        pageNumber: 6,
        sourceReference: "JAMB National Brief, Page 6",
        confidence: null,
        conflictNote: null,
        requiresHumanReview: false,
      },
    };

    it("rejects calls without explicit historicalMode: true and returns honest empty-KB refusal without invoking AI", async () => {
      const { db } = createMockDb({});
      const aiCaller = vi.fn();

      await expect(
        runHistoricalStrategistReasoning(
          { question: "What was FUTA cutoff?", historicalMode: false },
          { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
        )
      ).rejects.toMatchObject({ statusCode: 400, code: "HISTORICAL_MODE_REQUIRED" });

      const emptyRes = await runHistoricalStrategistReasoning(
        {
          question: "What was FUTA Computer Science cutoff in 2024/2025?",
          historicalMode: true,
          filters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            academicSession: "2024/2025",
            simulationDate: "2024-10-01",
          },
        },
        { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
      );

      expect(aiCaller).not.toHaveBeenCalled();
      expect(emptyRes.insufficientEvidence).toBe(true);
      expect(emptyRes.emptyRepository).toBe(true);
      expect(emptyRes.usedAi).toBe(false);
      expect(emptyRes.provenance).toEqual([]);
      expect(emptyRes.answer).toMatch(/insufficient historical evidence/i);
      expect(emptyRes.answer).toMatch(/no evidence has been fabricated/i);
    });

    it("injects only date-compliant evidence with quality labels, conflict exposure, national context separation, and provenance", async () => {
      const { db } = createMockDb(strategistDocs);
      const aiCaller = vi.fn(async (opts) => ({
        text: "Grounded answer citing doc_futa_2024 Page 3 and exposing conflict with doc_sample_2024 Page 5.",
        provider: "mock-gemini",
      }));

      const res = await runHistoricalStrategistReasoning(
        {
          question: "Summarize FUTA Computer Science 2024/2025 cutoffs, estimates, and pending rules.",
          historicalMode: true,
          baseSystemInstruction: "You are CampusAI, the Nigerian Admission Strategist.",
          filters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            academicSession: "2024/2025",
            simulationDate: "2024-10-01",
            includeNationalContext: true,
          },
        },
        { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
      );

      expect(aiCaller).toHaveBeenCalledTimes(1);
      const passedSys = aiCaller.mock.calls[0][0].systemInstruction as string;

      // Temporal isolation: future & undated records MUST NEVER enter prompt context
      expect(passedSys).not.toContain("SECRET_FUTURE_FACT");
      expect(passedSys).not.toContain("SECRET_UNDATED_FACT");
      expect(passedSys).toContain("As of historical date **2024-10-01**");

      // Evidence quality classifications & conflict disclosures preserved
      expect(passedSys).toContain("VERIFIED OFFICIAL");
      expect(passedSys).toContain("VERIFIED HISTORICAL SAMPLE");
      expect(passedSys).toContain("ESTIMATE");
      expect(passedSys).toContain("PENDING VERIFICATION");
      expect(passedSys).toContain("CONFLICT GROUPS");
      expect(passedSys).toContain("SEPARATE NATIONAL JAMB CONTEXT");
      expect(passedSys).toContain("doc_futa_2024");
      expect(passedSys).toContain("Page 3");
      expect(passedSys).toContain("2024-09-10");
      expect(passedSys).toContain("doc_jamb_nat");
      // Stage 4.1: Caller base/current-day system instructions must NOT contaminate historical mode
      expect(passedSys).not.toContain("You are CampusAI, the Nigerian Admission Strategist.");
      expect(passedSys).not.toContain("BASE STRATEGIST PERSONA");
      expect(passedSys).toContain("Isolated Historical Evidence Reasoning Mode");
      expect(passedSys).toContain("No External or Live Information");
      // External tools & live grounding explicitly disabled on AI caller options
      expect(aiCaller.mock.calls[0][0].disableExternalTools).toBe(true);
      expect(aiCaller.mock.calls[0][0].isolatedHistoricalMode).toBe(true);

      // Confidence score MUST NOT be presented as authority
      expect(passedSys).toContain("AI confidence scores were explicitly ignored");

      // Returned structured response preserves provenance & diagnostics
      expect(res.usedAi).toBe(true);
      expect(res.insufficientEvidence).toBe(false);
      expect(res.hasConflicts).toBe(true);
      expect(res.diagnostics.excludedPostCutoffCount).toBe(1);
      expect(res.diagnostics.excludedUndatedCount).toBe(1);
      expect(res.provenance.map((p) => p.documentId)).toEqual(
        expect.arrayContaining(["doc_futa_2024", "doc_sample_2024", "doc_est_2024", "doc_pend_2024"])
      );
      expect(res.provenance.some((p) => p.documentId === "doc_future_2025")).toBe(false);
      expect(res.provenance.some((p) => p.documentId === "doc_undated")).toBe(false);
      expect(res.nationalContextProvenance.map((p) => p.documentId)).toEqual(["doc_jamb_nat"]);
    });

    it("fails cleanly with 502 AI_PROVIDER_UNAVAILABLE instead of fabricating modern boilerplate when AI caller returns null", async () => {
      const { db } = createMockDb(strategistDocs);
      const aiCaller = vi.fn(async () => null);

      await expect(
        runHistoricalStrategistReasoning(
          {
            question: "What was FUTA Computer Science cutoff?",
            historicalMode: true,
            filters: {
              institutionId: "futa",
              departmentName: "Computer Science",
              simulationDate: "2024-10-01",
            },
          },
          { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
        )
      ).rejects.toMatchObject({ statusCode: 502, code: "AI_PROVIDER_UNAVAILABLE" });
    });

    it("formats context block without crashing on disputed/empty evidence sets", async () => {
      const { db } = createMockDb({});
      const emptySearch = await searchHistoricalEvidenceKnowledgeBase(
        { institutionId: "futa" },
        { db, storage: createMockStorage(Buffer.alloc(0)) }
      );
      const block = buildHistoricalEvidenceReasoningContext(emptySearch);
      expect(block).toContain("No institution-specific or primary evidence records matched");
    });

    it("Stage 4.1: forbids disabling strict historical date filtering and rejects invalid simulation dates", async () => {
      const { db } = createMockDb(strategistDocs);
      const aiCaller = vi.fn();

      await expect(
        runHistoricalStrategistReasoning(
          {
            question: "What was FUTA cutoff?",
            historicalMode: true,
            filters: {
              institutionId: "futa",
              simulationDate: "2024-10-01",
              strictHistoricalDate: false,
            },
          },
          { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
        )
      ).rejects.toMatchObject({ statusCode: 400, code: "STRICT_HISTORICAL_DATE_REQUIRED" });

      for (const badDate of ["", "   ", "2025-02-31", "2025-02-31T00:00:00Z", "not-a-date", 20241001 as any]) {
        await expect(
          runHistoricalStrategistReasoning(
            {
              question: "What was FUTA cutoff?",
              historicalMode: true,
              filters: { institutionId: "futa", simulationDate: badDate },
            },
            { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
          )
        ).rejects.toMatchObject({ statusCode: 400, code: "INVALID_DATE_FILTER" });
      }
      expect(aiCaller).not.toHaveBeenCalled();
    });

    it("Stage 4.1: excludes unparseable/fuzzy dates, blocks direct context leaks, and ignores caller systemInstruction/history", async () => {
      const docsWithFuzzyDates = {
        ...strategistDocs,
        "historical_evidence_records/ev_fuzzy_year": {
          evidenceId: "ev_fuzzy_year",
          documentId: "doc_fuzzy_year",
          documentVersion: 1,
          institutionId: "futa",
          institutionName: "FUTA",
          academicSession: "2024/2025",
          departmentName: "Computer Science",
          sourceScope: "INSTITUTION_SPECIFIC",
          evidenceCategory: "CUTOFF",
          statement: "SECRET_FUZZY_YEAR_ONLY_LEAK",
          sourceTier: "OFFICIAL_INSTITUTIONAL",
          verificationStatus: "verified_official",
          publicationDate: "2024",
          pageNumber: 1,
          sourceReference: "Fuzzy Year",
          confidence: null,
          conflictNote: null,
          requiresHumanReview: false,
        },
        "historical_evidence_records/ev_fuzzy_month": {
          evidenceId: "ev_fuzzy_month",
          documentId: "doc_fuzzy_month",
          documentVersion: 1,
          institutionId: "futa",
          institutionName: "FUTA",
          academicSession: "2024/2025",
          departmentName: "Computer Science",
          sourceScope: "INSTITUTION_SPECIFIC",
          evidenceCategory: "CUTOFF",
          statement: "SECRET_FUZZY_MONTH_LEAK",
          sourceTier: "OFFICIAL_INSTITUTIONAL",
          verificationStatus: "verified_official",
          publicationDate: "September 2024",
          pageNumber: 2,
          sourceReference: "Fuzzy Month",
          confidence: null,
          conflictNote: null,
          requiresHumanReview: false,
        },
        "historical_evidence_records/ev_rollover": {
          evidenceId: "ev_rollover",
          documentId: "doc_rollover",
          documentVersion: 1,
          institutionId: "futa",
          institutionName: "FUTA",
          academicSession: "2024/2025",
          departmentName: "Computer Science",
          sourceScope: "INSTITUTION_SPECIFIC",
          evidenceCategory: "CUTOFF",
          statement: "SECRET_ROLLOVER_DATE_LEAK",
          sourceTier: "OFFICIAL_INSTITUTIONAL",
          verificationStatus: "verified_official",
          publicationDate: "2024-02-31",
          pageNumber: 3,
          sourceReference: "Rollover Date",
          confidence: null,
          conflictNote: null,
          requiresHumanReview: false,
        },
      };

      const { db } = createMockDb(docsWithFuzzyDates);
      const aiCaller = vi.fn(async (_opts: any) => ({
        text: "Strict isolated response.",
        provider: "gemini",
      }));

      const res = await runHistoricalStrategistReasoning(
        {
          question: "What was FUTA Computer Science cutoff?",
          historicalMode: true,
          baseSystemInstruction: "MODERN_2026_2027_PROMPT_DO_NOT_LEAK",
          history: [
            { role: "user", content: "MODERN_HISTORY_TURN_DO_NOT_LEAK" },
            { role: "assistant", content: "MODERN_ANNOUNCEMENT_2027_DO_NOT_LEAK" },
          ],
          filters: {
            institutionId: "futa",
            departmentName: "Computer Science",
            academicSession: "2024/2025",
            simulationDate: "2024-10-01",
          },
        },
        { db, storage: createMockStorage(Buffer.alloc(0)), aiCaller }
      );

      expect(res.strictHistoricalMode).toBe(true);
      expect(aiCaller).toHaveBeenCalledTimes(1);
      const callOpts = aiCaller.mock.calls[0][0] as any;
      expect(callOpts.systemInstruction).not.toContain("SECRET_FUZZY_YEAR_ONLY_LEAK");
      expect(callOpts.systemInstruction).not.toContain("SECRET_FUZZY_MONTH_LEAK");
      expect(callOpts.systemInstruction).not.toContain("SECRET_ROLLOVER_DATE_LEAK");
      expect(callOpts.systemInstruction).not.toContain("SECRET_FUTURE_FACT");
      expect(callOpts.systemInstruction).not.toContain("SECRET_UNDATED_FACT");
      expect(callOpts.systemInstruction).not.toContain("MODERN_2026_2027_PROMPT_DO_NOT_LEAK");
      expect(callOpts.systemInstruction).not.toContain("2026/2027");
      expect(callOpts.messages).toEqual([
        { role: "user", content: "What was FUTA Computer Science cutoff?" },
      ]);
      expect(JSON.stringify(callOpts.messages)).not.toContain("MODERN_HISTORY_TURN_DO_NOT_LEAK");
      expect(JSON.stringify(callOpts.messages)).not.toContain("MODERN_ANNOUNCEMENT_2027_DO_NOT_LEAK");

      // Direct context-builder defense-in-depth even if handed contaminated records
      const contaminatedSearch = await searchHistoricalEvidenceKnowledgeBase(
        {
          institutionId: "futa",
          departmentName: "Computer Science",
          academicSession: "2024/2025",
        },
        { db, storage: createMockStorage(Buffer.alloc(0)) }
      );
      contaminatedSearch.diagnostics.simulationDateApplied = "2024-10-01";
      contaminatedSearch.diagnostics.strictHistoricalMode = true;
      const safeContext = buildHistoricalEvidenceReasoningContext(contaminatedSearch);
      expect(safeContext).not.toContain("SECRET_FUTURE_FACT");
      expect(safeContext).not.toContain("SECRET_UNDATED_FACT");
      expect(safeContext).not.toContain("SECRET_FUZZY_YEAR_ONLY_LEAK");
      expect(safeContext).not.toContain("SECRET_FUZZY_MONTH_LEAK");
      expect(safeContext).not.toContain("SECRET_ROLLOVER_DATE_LEAK");
      expect(safeContext).toContain("doc_futa_2024");
    });
  });
});
