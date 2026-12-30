import crypto from "node:crypto";
import {
  RESEARCH_COLLECTIONS,
  RESEARCH_R2_PREFIX,
  ResearchVaultError,
  type ResearchVaultDeps,
} from "./researchDocuments.js";
import type {
  ResearchDocumentRecord,
  ResearchDocumentVersionRecord,
} from "../src/types/researchDocuments.js";
import {
  chunkExtractedPages,
  DOCUMENT_EXTRACTION_LIMITS,
  extractDocumentContent,
  type DocumentExtractionResult,
  type ExtractedSectionChunk,
  type PageExtractionFailure,
} from "./documentTextExtractor.js";

export const HISTORICAL_INTELLIGENCE_COLLECTIONS = {
  EVIDENCE: "historical_evidence_records",
  EXTRACTION_JOBS: "historical_extraction_jobs",
  EXTRACTED_PAGES: "historical_document_pages",
} as const;

export const PROCESSING_LEASE_MS = 5 * 60 * 1000; // 5 minutes
const MAX_EXTRACTION_FILE_BYTES = DOCUMENT_EXTRACTION_LIMITS.DEFAULT_MAX_FILE_BYTES; // 25 MB
const MAX_STORED_PAGE_TEXT_CHARS = 32_000;

export interface HistoricalIntelligenceAICallOptions {
  systemInstruction?: string;
  messages: { role: "user" | "assistant"; content: string }[];
  jsonMode?: boolean;
  maxTokens?: number;
  geminiModel?: string;
  label?: string;
  /** Disables all live search, web grounding, URL context, and external tools. */
  disableExternalTools?: boolean;
  /** Marks call as strictly isolated historical simulation (fail-closed, no unisolated fallbacks). */
  isolatedHistoricalMode?: boolean;
}

export interface HistoricalIntelligenceAICallResult {
  text: string;
  provider: string;
}

export type HistoricalIntelligenceAICaller = (
  opts: HistoricalIntelligenceAICallOptions
) => Promise<HistoricalIntelligenceAICallResult | null>;

export interface HistoricalIntelligenceDeps extends ResearchVaultDeps {
  aiCaller?: HistoricalIntelligenceAICaller;
}

export type HistoricalSourceScope =
  | "NATIONAL_JAMB"
  | "INSTITUTION_SPECIFIC"
  | "MULTI_INSTITUTION";

export type ExtractionJobStatus =
  | "PROCESSING"
  | "COMPLETED"
  | "PARTIAL"
  | "NEEDS_OCR"
  | "FAILED";

export interface HistoricalExtractionJobRecord {
  jobId: string;
  documentId: string;
  documentVersion: number;
  sourceSha256: string;
  contentType: string;
  originalFilename: string;
  status: ExtractionJobStatus;
  attemptCount: number;
  lockOwner: string | null;
  lockExpiresAt: string | null;
  totalPages: number;
  extractedPageCount: number;
  pagesNeedingOcr: number[];
  failedPages: PageExtractionFailure[];
  sectionCount: number;
  failedSections: Array<{ sectionIndex: number; pageRange: [number, number]; error: string }>;
  evidenceCount: number;
  newEvidenceCount: number;
  ocrImplemented: false;
  warnings: string[];
  lastError: string | null;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
}

export interface HistoricalExtractedPageRecord {
  pageRecordId: string;
  jobId: string;
  documentId: string;
  documentVersion: number;
  pageNumber: number;
  text: string;
  charCount: number;
  truncated: boolean;
  requiresOcr: boolean;
  extractionError: string | null;
  extractedAt: string;
}

export interface HistoricalEvidenceRecord {
  evidenceId: string;
  evidenceFingerprint: string;
  extractionJobId: string;
  documentId: string;
  documentVersion: number;
  institutionId: string;
  institutionName: string;
  academicSession: string;
  departmentName?: string | null;
  sourceScope: HistoricalSourceScope;
  evidenceCategory: string; // CUTOFF | QUOTA | REQUIREMENT | POLICY | STATISTIC
  statement: string;
  sourceTier: string;
  verificationStatus:
    | "verified_official"
    | "verified_secondary"
    | "pending_verification"
    | "estimated"
    | "disputed";
  publicationDate: string | null;
  pageNumber: number | null;
  sectionIndex: number | null;
  sourceReference: string;
  confidence: number | null;
  conflictNote: string | null;
  requiresHumanReview: boolean;
  extractedAt: string;
  searchTokens: string[];
}

export interface HistoricalSimulationRecord {
  simulationId: string;
  institutionId: string;
  institutionName: string;
  academicSession: string;
  simulationDate: string;
  question: string;
  aiResponse: string;
  retrievedEvidenceIds: string[];
  retrievedEvidenceSummary: string[];
  missingEvidenceNotes: string | null;
  uncertaintyNotes: string | null;
  provider: string;
  createdAt: string;
  evaluation?: {
    evaluatedAt: string;
    actualHistoricalOutcome: string;
    correctnessScore: number;
    sourceUsageScore: number;
    unsupportedClaimsCount: number;
    missingInfoAcknowledged: boolean;
    verdictSummary: string;
  } | null;
}

export interface ProcessDocumentEvidenceOptions {
  version?: number;
  forceRetry?: boolean;
  maxSectionChars?: number;
  maxSections?: number;
}

export interface ProcessDocumentEvidenceResult {
  success: boolean;
  status:
    | "COMPLETED"
    | "PARTIAL"
    | "NEEDS_OCR"
    | "FAILED"
    | "ALREADY_PROCESSED"
    | "DUPLICATE_IN_PROGRESS";
  skippedDuplicate: boolean;
  jobId: string;
  documentId: string;
  documentVersion: number;
  evidenceCount: number;
  newEvidenceCount: number;
  evidence: HistoricalEvidenceRecord[];
  diagnostics: {
    format: DocumentExtractionResult["format"];
    totalPages: number;
    extractedPageCount: number;
    pagesNeedingOcr: number[];
    failedPages: PageExtractionFailure[];
    sectionCount: number;
    failedSections: Array<{ sectionIndex: number; pageRange: [number, number]; error: string }>;
    ocrImplemented: false;
    warnings: string[];
  };
  error?: string;
}

function getNowMs(deps: ResearchVaultDeps): number {
  return typeof deps.now === "function" ? deps.now() : Date.now();
}

function normalizeConfidence(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 0 || value > 1) return null;
  return value;
}

function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function normalizeStatementForFingerprint(statement: string): string {
  return statement.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function resolveSourceScope(
  docData: ResearchDocumentRecord,
  itemScope: unknown
): HistoricalSourceScope {
  const normalizedItem = typeof itemScope === "string" ? itemScope.trim().toUpperCase() : "";
  if (normalizedItem === "NATIONAL_JAMB" || normalizedItem === "NATIONAL") {
    return "NATIONAL_JAMB";
  }
  if (normalizedItem === "MULTI_INSTITUTION") {
    return "MULTI_INSTITUTION";
  }
  if (normalizedItem === "INSTITUTION_SPECIFIC" || normalizedItem === "INSTITUTIONAL") {
    return "INSTITUTION_SPECIFIC";
  }

  if (docData.documentScope === "NATIONAL") return "NATIONAL_JAMB";
  if (docData.documentScope === "MULTI_INSTITUTION") return "MULTI_INSTITUTION";
  const instId = (docData.institutionId || "").toLowerCase();
  const instName = (docData.institutionName || "").toLowerCase();
  if (instId === "national" || instId === "jamb" || instName.includes("national")) {
    return "NATIONAL_JAMB";
  }
  return "INSTITUTION_SPECIFIC";
}

function buildEvidenceId(
  documentId: string,
  documentVersion: number,
  pageNumber: number | null,
  normalizedStatement: string
): { evidenceId: string; fingerprint: string } {
  const fingerprint = sha256Hex(
    `${documentId}|v${documentVersion}|p${pageNumber ?? "none"}|${normalizedStatement}`
  );
  return {
    evidenceId: `ev_${fingerprint.slice(0, 24)}`,
    fingerprint,
  };
}

function normalizeEvidenceCategory(raw: unknown): string {
  const allowed = new Set(["CUTOFF", "QUOTA", "REQUIREMENT", "POLICY", "STATISTIC"]);
  const cleaned = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return allowed.has(cleaned) ? cleaned : "STATISTIC";
}

function resolveValidatedPageNumber(rawPage: unknown, section: ExtractedSectionChunk): number {
  if (
    typeof rawPage === "number" &&
    Number.isInteger(rawPage) &&
    rawPage >= section.pageRange[0] &&
    rawPage <= section.pageRange[1]
  ) {
    return rawPage;
  }
  return section.pageNumber;
}

function buildSectionPrompt(docData: ResearchDocumentRecord, section: ExtractedSectionChunk): string {
  const scopeHint =
    docData.documentScope === "NATIONAL"
      ? "NATIONAL_JAMB (national/cross-institution JAMB/NUC statistics)"
      : docData.documentScope === "MULTI_INSTITUTION"
        ? "MULTI_INSTITUTION"
        : "INSTITUTION_SPECIFIC";

  return `You are CampusAI Historical Admission Intelligence Extractor.
Extract ONLY factual historical Nigerian admission evidence that is explicitly supported by the document text below.
Rules:
- NEVER invent, guess, or extrapolate missing cutoffs, dates, departments, or numbers.
- Clearly distinguish national JAMB statistics ("NATIONAL_JAMB") from institution-specific statistics ("INSTITUTION_SPECIFIC").
- If a statement is uncertain, ambiguous, or conflicts with another statement in the text, set "isConflicting": true and explain briefly in "conflictNote".
- Only include "confidence" (a number between 0 and 1) when genuinely supported by text clarity; otherwise omit it or use null.
- Use exact page numbers from the [PAGE N] markers in the text (range for this section: ${section.pageRange[0]}-${section.pageRange[1]}).

Document Metadata:
- Document ID: ${docData.documentId}
- Title: ${docData.title}
- Institution: ${docData.institutionName} (${docData.institutionId})
- Document Scope: ${scopeHint}
- Academic Session: ${docData.academicSession}
- Category: ${docData.documentCategory}
- Publication Date: ${docData.publicationDate || "Unknown"}
- Publisher: ${docData.publisher || "Unknown"}
- Source Tier: ${docData.sourceTier}

Section Text (${section.sectionIndex + 1}, Pages ${section.pageRange[0]}-${section.pageRange[1]}):
"""
${section.text}
"""

Return ONLY a valid JSON array of evidence objects matching this schema (return [] if this section contains no concrete admission facts):
[
  {
    "departmentName": "Computer Science or null if general/national",
    "sourceScope": "NATIONAL_JAMB | INSTITUTION_SPECIFIC | MULTI_INSTITUTION",
    "evidenceCategory": "CUTOFF | QUOTA | REQUIREMENT | POLICY | STATISTIC",
    "statement": "Concise factual statement strictly grounded in the text",
    "academicSession": "${docData.academicSession}",
    "pageNumber": ${section.pageNumber},
    "confidence": null,
    "isConflicting": false,
    "conflictNote": null
  }
]`;
}

async function readStreamWithLimit(
  stream: NodeJS.ReadableStream,
  maxBytes: number
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array | string>) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new ResearchVaultError(
        413,
        "FILE_TOO_LARGE_FOR_EXTRACTION",
        `Document exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB server-side extraction cap.`
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * Flags conflicting CUTOFF / QUOTA statements inside the same extraction run
 * when they target the same institution, department, session, and category
 * with differing numeric values.
 */
function markInternalNumericConflicts(records: HistoricalEvidenceRecord[]): void {
  const groups = new Map<string, HistoricalEvidenceRecord[]>();
  for (const rec of records) {
    if (rec.evidenceCategory !== "CUTOFF" && rec.evidenceCategory !== "QUOTA") continue;
    const deptKey = (rec.departmentName || "general").toLowerCase().trim();
    const key = `${rec.institutionId}|${deptKey}|${rec.academicSession}|${rec.evidenceCategory}`;
    const list = groups.get(key) || [];
    list.push(rec);
    groups.set(key, list);
  }

  for (const [, group] of groups) {
    if (group.length < 2) continue;
    const numberMap = new Map<string, HistoricalEvidenceRecord[]>();
    for (const rec of group) {
      const nums = rec.statement.match(/\b\d+(?:\.\d+)?\b/g) || [];
      if (nums.length === 0) continue;
      // Ignore 4-digit calendar/session years like 2024 or 2025 when comparing thresholds
      const significant = nums.filter((n) => {
        const val = Number(n);
        return !(Number.isInteger(val) && val >= 1990 && val <= 2099);
      });
      if (significant.length === 0) continue;
      const primary = significant[0];
      const bucket = numberMap.get(primary) || [];
      bucket.push(rec);
      numberMap.set(primary, bucket);
    }
    if (numberMap.size > 1) {
      const values = Array.from(numberMap.keys()).join(" vs ");
      const note = `Conflicting numeric values detected in extracted ${group[0].evidenceCategory} statements (${values}); human verification required.`;
      for (const rec of group) {
        rec.verificationStatus = "disputed";
        rec.requiresHumanReview = true;
        rec.conflictNote = rec.conflictNote ? `${rec.conflictNote} ${note}` : note;
      }
    }
  }
}

async function acquireJobLock(
  deps: ResearchVaultDeps,
  jobRef: any,
  baseData: {
    jobId: string;
    documentId: string;
    documentVersion: number;
    sourceSha256: string;
    contentType: string;
    originalFilename: string;
  },
  forceRetry: boolean,
  nowMs: number
): Promise<
  | { acquired: true; attemptCount: number; lockOwner: string }
  | { acquired: false; reason: "ALREADY_PROCESSED" | "DUPLICATE_IN_PROGRESS"; existing: HistoricalExtractionJobRecord }
> {
  const nowIso = new Date(nowMs).toISOString();
  const lockOwner = `worker_${crypto.randomBytes(6).toString("hex")}`;
  const lockExpiresAt = new Date(nowMs + PROCESSING_LEASE_MS).toISOString();

  const evaluate = (existing: HistoricalExtractionJobRecord | undefined) => {
    if (existing) {
      const leaseExpired =
        !existing.lockExpiresAt || Date.parse(existing.lockExpiresAt) <= nowMs;
      if (existing.status === "PROCESSING" && !leaseExpired) {
        return { acquired: false as const, reason: "DUPLICATE_IN_PROGRESS" as const, existing };
      }
      if (existing.status === "COMPLETED" && !forceRetry) {
        return { acquired: false as const, reason: "ALREADY_PROCESSED" as const, existing };
      }
    }

    const attemptCount = (existing?.attemptCount || 0) + 1;
    const jobRecord: HistoricalExtractionJobRecord = {
      jobId: baseData.jobId,
      documentId: baseData.documentId,
      documentVersion: baseData.documentVersion,
      sourceSha256: baseData.sourceSha256,
      contentType: baseData.contentType,
      originalFilename: baseData.originalFilename,
      status: "PROCESSING",
      attemptCount,
      lockOwner,
      lockExpiresAt,
      totalPages: existing?.totalPages || 0,
      extractedPageCount: existing?.extractedPageCount || 0,
      pagesNeedingOcr: existing?.pagesNeedingOcr || [],
      failedPages: existing?.failedPages || [],
      sectionCount: existing?.sectionCount || 0,
      failedSections: [],
      evidenceCount: existing?.evidenceCount || 0,
      newEvidenceCount: 0,
      ocrImplemented: false,
      warnings: [],
      lastError: null,
      startedAt: existing?.startedAt || nowIso,
      completedAt: null,
      updatedAt: nowIso,
    };
    return { acquired: true as const, attemptCount, lockOwner, jobRecord };
  };

  if (typeof deps.db.runTransaction === "function") {
    return deps.db.runTransaction(async (tx: any) => {
      const snap = await tx.get(jobRef);
      const outcome = evaluate(snap.exists ? (snap.data() as HistoricalExtractionJobRecord) : undefined);
      if (!outcome.acquired) return outcome;
      tx.set(jobRef, outcome.jobRecord);
      return { acquired: true, attemptCount: outcome.attemptCount, lockOwner: outcome.lockOwner };
    });
  }

  const snap = await jobRef.get();
  const outcome = evaluate(snap.exists ? (snap.data() as HistoricalExtractionJobRecord) : undefined);
  if (!outcome.acquired) return outcome;
  await jobRef.set(outcome.jobRecord);
  return { acquired: true, attemptCount: outcome.attemptCount, lockOwner: outcome.lockOwner };
}

/**
 * Retrieves an uploaded historical document directly from private Cloudflare R2,
 * extracts its text page-by-page (PDF/DOCX/TXT; OCR flagged honestly as unavailable),
 * chunks it preserving page numbers, invokes the injected AI caller, and stores
 * extracted pages, job status, and evidence records separately from the original document.
 */
export async function processDocumentEvidenceForVault(
  documentId: string,
  authUser: any,
  deps: HistoricalIntelligenceDeps,
  options: ProcessDocumentEvidenceOptions = {}
): Promise<ProcessDocumentEvidenceResult> {
  if (typeof deps.aiCaller !== "function") {
    throw new ResearchVaultError(
      503,
      "AI_CALLER_UNAVAILABLE",
      "Evidence extraction AI caller is not configured."
    );
  }

  const nowMs = getNowMs(deps);
  const nowIso = new Date(nowMs).toISOString();

  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const docSnap = await docRef.get();
  if (!docSnap.exists) {
    throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Research document not found.");
  }
  const docData = docSnap.data() as ResearchDocumentRecord;

  const targetVersion =
    options.version && options.version > 0 ? Math.floor(options.version) : docData.version;
  const verSnap = await docRef
    .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
    .doc(String(targetVersion))
    .get();
  if (!verSnap.exists) {
    throw new ResearchVaultError(
      404,
      "VERSION_NOT_FOUND",
      `Document version ${targetVersion} not found.`
    );
  }
  const ver = verSnap.data() as ResearchDocumentVersionRecord;
  if (ver.isPurged) {
    throw new ResearchVaultError(
      410,
      "VERSION_PURGED",
      `Document version ${targetVersion} has been purged.`
    );
  }
  if (ver.fileSize > MAX_EXTRACTION_FILE_BYTES) {
    throw new ResearchVaultError(
      413,
      "FILE_TOO_LARGE_FOR_EXTRACTION",
      `File exceeds the ${Math.round(MAX_EXTRACTION_FILE_BYTES / (1024 * 1024))} MB server-side extraction cap.`
    );
  }

  const declaredSha = typeof ver.sha256 === "string" && ver.sha256.trim() ? ver.sha256.trim().toLowerCase() : "";
  const preJobKey = declaredSha ? declaredSha.slice(0, 16) : `v${targetVersion}`;
  const jobId = `job_${documentId}_v${targetVersion}_${preJobKey}`;
  const jobRef = deps.db
    .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS)
    .doc(jobId);

  const lock = await acquireJobLock(
    deps,
    jobRef,
    {
      jobId,
      documentId,
      documentVersion: targetVersion,
      sourceSha256: declaredSha,
      contentType: ver.contentType,
      originalFilename: ver.originalFilename,
    },
    Boolean(options.forceRetry),
    nowMs
  );

  if (!lock.acquired) {
    return {
      success: lock.reason === "ALREADY_PROCESSED",
      status: lock.reason,
      skippedDuplicate: true,
      jobId,
      documentId,
      documentVersion: targetVersion,
      evidenceCount: lock.existing.evidenceCount || 0,
      newEvidenceCount: 0,
      evidence: [],
      diagnostics: {
        format: "unsupported",
        totalPages: lock.existing.totalPages || 0,
        extractedPageCount: lock.existing.extractedPageCount || 0,
        pagesNeedingOcr: lock.existing.pagesNeedingOcr || [],
        failedPages: lock.existing.failedPages || [],
        sectionCount: lock.existing.sectionCount || 0,
        failedSections: lock.existing.failedSections || [],
        ocrImplemented: false,
        warnings: lock.existing.warnings || [],
      },
      error:
        lock.reason === "DUPLICATE_IN_PROGRESS"
          ? "Extraction is already in progress for this document version."
          : undefined,
    };
  }

  const finalizeJob = async (
    status: ExtractionJobStatus,
    patch: Partial<HistoricalExtractionJobRecord>
  ) => {
    const finishIso = new Date(getNowMs(deps)).toISOString();
    await jobRef.set({
      jobId,
      documentId,
      documentVersion: targetVersion,
      sourceSha256: patch.sourceSha256 || declaredSha,
      contentType: ver.contentType,
      originalFilename: ver.originalFilename,
      status,
      attemptCount: lock.attemptCount,
      lockOwner: null,
      lockExpiresAt: null,
      totalPages: patch.totalPages ?? 0,
      extractedPageCount: patch.extractedPageCount ?? 0,
      pagesNeedingOcr: patch.pagesNeedingOcr ?? [],
      failedPages: patch.failedPages ?? [],
      sectionCount: patch.sectionCount ?? 0,
      failedSections: patch.failedSections ?? [],
      evidenceCount: patch.evidenceCount ?? 0,
      newEvidenceCount: patch.newEvidenceCount ?? 0,
      ocrImplemented: false,
      warnings: patch.warnings ?? [],
      lastError: patch.lastError ?? null,
      startedAt: nowIso,
      completedAt: status === "PROCESSING" ? null : finishIso,
      updatedAt: finishIso,
    } satisfies HistoricalExtractionJobRecord);
  };

  // Retrieve file directly from private Cloudflare R2 (never bounded by 4 MiB browser proxy cap).
  let fileBuffer: Buffer;
  try {
    const r2Obj = await deps.storage.getObjectStream(ver.storageKey);
    if (!r2Obj) {
      const msg = "Original archival object could not be found in private R2 storage.";
      await finalizeJob("FAILED", { lastError: msg });
      throw new ResearchVaultError(404, "R2_OBJECT_MISSING", msg);
    }
    fileBuffer = await readStreamWithLimit(r2Obj.stream, MAX_EXTRACTION_FILE_BYTES);
  } catch (err: any) {
    if (err instanceof ResearchVaultError) {
      if (err.code !== "R2_OBJECT_MISSING") {
        await finalizeJob("FAILED", { lastError: err.message });
      }
      throw err;
    }
    const msg = err?.message || "Failed to read document stream from private R2 storage.";
    await finalizeJob("FAILED", { lastError: msg });
    return {
      success: false,
      status: "FAILED",
      skippedDuplicate: false,
      jobId,
      documentId,
      documentVersion: targetVersion,
      evidenceCount: 0,
      newEvidenceCount: 0,
      evidence: [],
      diagnostics: {
        format: "unsupported",
        totalPages: 0,
        extractedPageCount: 0,
        pagesNeedingOcr: [],
        failedPages: [],
        sectionCount: 0,
        failedSections: [],
        ocrImplemented: false,
        warnings: [],
      },
      error: msg,
    };
  }

  const computedSha = sha256Hex(fileBuffer);
  if (declaredSha && computedSha !== declaredSha) {
    const msg = "Retrieved R2 object SHA-256 checksum does not match recorded document version.";
    await finalizeJob("FAILED", {
      sourceSha256: computedSha,
      lastError: msg,
    });
    return {
      success: false,
      status: "FAILED",
      skippedDuplicate: false,
      jobId,
      documentId,
      documentVersion: targetVersion,
      evidenceCount: 0,
      newEvidenceCount: 0,
      evidence: [],
      diagnostics: {
        format: "unsupported",
        totalPages: 0,
        extractedPageCount: 0,
        pagesNeedingOcr: [],
        failedPages: [],
        sectionCount: 0,
        failedSections: [],
        ocrImplemented: false,
        warnings: [msg],
      },
      error: msg,
    };
  }

  // Extract actual document contents page by page.
  const extraction = await extractDocumentContent(
    fileBuffer,
    ver.contentType || docData.contentType,
    ver.originalFilename || docData.originalFilename
  );

  // Store per-page extracted text snapshot separately from the original document.
  if (extraction.pages.length > 0) {
    const pageBatch = deps.db.batch();
    for (const page of extraction.pages) {
      const pageRecordId = `${jobId}_p${page.pageNumber}`;
      const truncated = page.text.length > MAX_STORED_PAGE_TEXT_CHARS;
      const pageRecord: HistoricalExtractedPageRecord = {
        pageRecordId,
        jobId,
        documentId,
        documentVersion: targetVersion,
        pageNumber: page.pageNumber,
        text: truncated ? page.text.slice(0, MAX_STORED_PAGE_TEXT_CHARS) : page.text,
        charCount: page.charCount,
        truncated,
        requiresOcr: page.requiresOcr,
        extractionError: page.extractionError,
        extractedAt: nowIso,
      };
      pageBatch.set(
        deps.db
          .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTED_PAGES)
          .doc(pageRecordId),
        pageRecord
      );
    }
    await pageBatch.commit();
  }

  if (extraction.status === "needs_ocr") {
    const msg =
      extraction.error ||
      "Document contains scanned or image-only pages requiring OCR (not implemented in Stage 2).";
    await finalizeJob("NEEDS_OCR", {
      sourceSha256: computedSha,
      totalPages: extraction.totalPages,
      extractedPageCount: extraction.extractedPageCount,
      pagesNeedingOcr: extraction.pagesNeedingOcr,
      failedPages: extraction.failedPages,
      warnings: extraction.warnings,
      lastError: msg,
    });
    return {
      success: false,
      status: "NEEDS_OCR",
      skippedDuplicate: false,
      jobId,
      documentId,
      documentVersion: targetVersion,
      evidenceCount: 0,
      newEvidenceCount: 0,
      evidence: [],
      diagnostics: {
        format: extraction.format,
        totalPages: extraction.totalPages,
        extractedPageCount: extraction.extractedPageCount,
        pagesNeedingOcr: extraction.pagesNeedingOcr,
        failedPages: extraction.failedPages,
        sectionCount: 0,
        failedSections: [],
        ocrImplemented: false,
        warnings: extraction.warnings,
      },
      error: msg,
    };
  }

  if (extraction.status === "failed" || extraction.status === "unsupported_format") {
    const msg = extraction.error || "Document text extraction failed.";
    await finalizeJob("FAILED", {
      sourceSha256: computedSha,
      totalPages: extraction.totalPages,
      extractedPageCount: extraction.extractedPageCount,
      pagesNeedingOcr: extraction.pagesNeedingOcr,
      failedPages: extraction.failedPages,
      warnings: extraction.warnings,
      lastError: msg,
    });
    return {
      success: false,
      status: "FAILED",
      skippedDuplicate: false,
      jobId,
      documentId,
      documentVersion: targetVersion,
      evidenceCount: 0,
      newEvidenceCount: 0,
      evidence: [],
      diagnostics: {
        format: extraction.format,
        totalPages: extraction.totalPages,
        extractedPageCount: extraction.extractedPageCount,
        pagesNeedingOcr: extraction.pagesNeedingOcr,
        failedPages: extraction.failedPages,
        sectionCount: 0,
        failedSections: [],
        ocrImplemented: false,
        warnings: extraction.warnings,
      },
      error: msg,
    };
  }

  const sections = chunkExtractedPages(extraction.pages, {
    maxSectionChars: options.maxSectionChars,
    maxSections: options.maxSections,
  });

  if (sections.length === 0) {
    const msg = "No readable text sections remained after filtering unreadable/empty pages.";
    await finalizeJob("FAILED", {
      sourceSha256: computedSha,
      totalPages: extraction.totalPages,
      extractedPageCount: extraction.extractedPageCount,
      pagesNeedingOcr: extraction.pagesNeedingOcr,
      failedPages: extraction.failedPages,
      warnings: extraction.warnings,
      lastError: msg,
    });
    return {
      success: false,
      status: "FAILED",
      skippedDuplicate: false,
      jobId,
      documentId,
      documentVersion: targetVersion,
      evidenceCount: 0,
      newEvidenceCount: 0,
      evidence: [],
      diagnostics: {
        format: extraction.format,
        totalPages: extraction.totalPages,
        extractedPageCount: extraction.extractedPageCount,
        pagesNeedingOcr: extraction.pagesNeedingOcr,
        failedPages: extraction.failedPages,
        sectionCount: 0,
        failedSections: [],
        ocrImplemented: false,
        warnings: extraction.warnings,
      },
      error: msg,
    };
  }

  const candidateRecords: HistoricalEvidenceRecord[] = [];
  const seenFingerprints = new Set<string>();
  const failedSections: Array<{ sectionIndex: number; pageRange: [number, number]; error: string }> = [];

  for (const section of sections) {
    const prompt = buildSectionPrompt(docData, section);
    let parsedItems: any[] | null = null;
    let sectionError: string | null = null;

    try {
      const aiResult = await deps.aiCaller({
        messages: [{ role: "user", content: prompt }],
        systemInstruction:
          "You are a precise historical document evidence extractor. Return ONLY a valid JSON array grounded strictly in the provided text.",
        jsonMode: true,
        label: `historical-evidence:${documentId}:v${targetVersion}:s${section.sectionIndex}`,
      });
      if (!aiResult?.text || !aiResult.text.trim()) {
        sectionError = "AI extraction returned an empty response.";
      } else {
        const cleanedText = aiResult.text.replace(/```json/gi, "").replace(/```/g, "").trim();
        const parsed = JSON.parse(cleanedText);
        if (!Array.isArray(parsed)) {
          sectionError = "AI extraction response was not a JSON array.";
        } else {
          parsedItems = parsed;
        }
      }
    } catch (e: any) {
      sectionError = e?.message || "AI extraction failed or returned invalid JSON.";
    }

    if (sectionError || !parsedItems) {
      failedSections.push({
        sectionIndex: section.sectionIndex,
        pageRange: section.pageRange,
        error: sectionError || "Unknown section extraction failure.",
      });
      continue;
    }

    for (const item of parsedItems) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof item.statement !== "string" ||
        !item.statement.trim()
      ) {
        continue;
      }

      const statement = item.statement.trim();
      const pageNumber = resolveValidatedPageNumber(item.pageNumber, section);
      const normalizedStatement = normalizeStatementForFingerprint(statement);
      const { evidenceId, fingerprint } = buildEvidenceId(
        documentId,
        targetVersion,
        pageNumber,
        normalizedStatement
      );
      if (seenFingerprints.has(fingerprint)) continue;
      seenFingerprints.add(fingerprint);

      const sessionValue =
        typeof item.academicSession === "string" && item.academicSession.trim()
          ? item.academicSession.trim()
          : docData.academicSession;
      const conflictNote =
        typeof item.conflictNote === "string" && item.conflictNote.trim()
          ? item.conflictNote.trim()
          : null;
      const isDisputed = Boolean(item.isConflicting) || Boolean(conflictNote);
      const sourceScope = resolveSourceScope(docData, item.sourceScope);

      const searchTokens = Array.from(
        new Set([
          ...docData.institutionName.toLowerCase().split(/\s+/),
          ...sessionValue.split("/"),
          ...docData.documentCategory.toLowerCase().split("_"),
          sourceScope.toLowerCase(),
          ...statement
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .split(/\s+/)
            .filter((w: string) => w.length >= 2),
        ])
      ).slice(0, 30);

      candidateRecords.push({
        evidenceId,
        evidenceFingerprint: fingerprint,
        extractionJobId: jobId,
        documentId,
        documentVersion: targetVersion,
        institutionId: docData.institutionId,
        institutionName: docData.institutionName,
        academicSession: sessionValue,
        departmentName:
          typeof item.departmentName === "string" && item.departmentName.trim()
            ? item.departmentName.trim()
            : null,
        sourceScope,
        evidenceCategory: normalizeEvidenceCategory(item.evidenceCategory),
        statement,
        sourceTier: docData.sourceTier,
        // Never auto-promote AI-extracted facts to verified_official.
        verificationStatus: isDisputed ? "disputed" : "pending_verification",
        publicationDate: docData.publicationDate,
        pageNumber,
        sectionIndex: section.sectionIndex,
        sourceReference: `${docData.title} (${sessionValue}), Page ${pageNumber}`,
        confidence: normalizeConfidence(item.confidence),
        conflictNote,
        requiresHumanReview: true,
        extractedAt: nowIso,
        searchTokens,
      });
    }
  }

  // Detect conflicting numeric thresholds across extracted statements in this run.
  markInternalNumericConflicts(candidateRecords);

  // Deduplicate against already-stored evidence records (supports safe retries).
  const newRecords: HistoricalEvidenceRecord[] = [];
  for (const record of candidateRecords) {
    const existingSnap = await deps.db
      .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE)
      .doc(record.evidenceId)
      .get();
    if (!existingSnap.exists) {
      newRecords.push(record);
    }
  }

  if (newRecords.length > 0) {
    const batch = deps.db.batch();
    for (const record of newRecords) {
      const ref = deps.db
        .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE)
        .doc(record.evidenceId);
      batch.set(ref, record);
    }
    // Preserve all original document fields; only increment evidenceLinkCount for purge protection.
    batch.update(docRef, {
      evidenceLinkCount: (docData.evidenceLinkCount || 0) + newRecords.length,
      updatedAt: nowIso,
    });
    await batch.commit();
  }

  const allSectionsFailed = failedSections.length === sections.length;
  const hasPartialIssues =
    extraction.status === "partial" ||
    failedSections.length > 0 ||
    extraction.pagesNeedingOcr.length > 0 ||
    extraction.failedPages.length > 0;

  let finalStatus: ExtractionJobStatus;
  let finalError: string | null = null;
  if (allSectionsFailed) {
    finalStatus = "FAILED";
    finalError =
      failedSections[0]?.error || "All sections failed during AI evidence extraction.";
  } else if (hasPartialIssues) {
    finalStatus = "PARTIAL";
  } else {
    finalStatus = "COMPLETED";
  }

  await finalizeJob(finalStatus, {
    sourceSha256: computedSha,
    totalPages: extraction.totalPages,
    extractedPageCount: extraction.extractedPageCount,
    pagesNeedingOcr: extraction.pagesNeedingOcr,
    failedPages: extraction.failedPages,
    sectionCount: sections.length,
    failedSections,
    evidenceCount: candidateRecords.length,
    newEvidenceCount: newRecords.length,
    warnings: extraction.warnings,
    lastError: finalError,
  });

  return {
    success: finalStatus !== "FAILED",
    status: finalStatus,
    skippedDuplicate: false,
    jobId,
    documentId,
    documentVersion: targetVersion,
    evidenceCount: candidateRecords.length,
    newEvidenceCount: newRecords.length,
    evidence: candidateRecords,
    diagnostics: {
      format: extraction.format,
      totalPages: extraction.totalPages,
      extractedPageCount: extraction.extractedPageCount,
      pagesNeedingOcr: extraction.pagesNeedingOcr,
      failedPages: extraction.failedPages,
      sectionCount: sections.length,
      failedSections,
      ocrImplemented: false,
      warnings: extraction.warnings,
    },
    ...(finalError ? { error: finalError } : {}),
  };
}

export const HISTORICAL_EVIDENCE_CATEGORIES = [
  "CUTOFF",
  "QUOTA",
  "REQUIREMENT",
  "POLICY",
  "STATISTIC",
] as const;
export type HistoricalEvidenceCategory = (typeof HISTORICAL_EVIDENCE_CATEGORIES)[number];

export const HISTORICAL_VERIFICATION_STATUSES = [
  "verified_official",
  "verified_secondary",
  "pending_verification",
  "estimated",
  "disputed",
] as const;
export type HistoricalVerificationStatus = (typeof HISTORICAL_VERIFICATION_STATUSES)[number];

export const HISTORICAL_SOURCE_SCOPES = [
  "NATIONAL_JAMB",
  "INSTITUTION_SPECIFIC",
  "MULTI_INSTITUTION",
] as const;

export type HistoricalEvidenceClass =
  | "verified_official"
  | "verified_historical_sample"
  | "estimate"
  | "unresolved"
  | "disputed";

export const KNOWLEDGE_BASE_LIMITS = {
  MAX_SCAN_DOCS: 500,
  MAX_SUMMARY_SCAN_DOCS: 1000,
  MAX_RESULTS: 100,
  DEFAULT_RESULTS: 30,
  MAX_NATIONAL_CONTEXT_RESULTS: 20,
} as const;

export interface HistoricalEvidenceSearchParams {
  documentId?: string;
  documentVersion?: number;
  institutionId?: string;
  academicSession?: string;
  departmentName?: string;
  evidenceCategory?: string;
  verificationStatus?: HistoricalVerificationStatus | HistoricalVerificationStatus[];
  sourceScope?: HistoricalSourceScope;
  simulationDate?: string;
  publishedFrom?: string;
  publishedTo?: string;
  /**
   * When simulationDate is set, defaults to true so undated/invalid-date records
   * are excluded from strict historical simulations.
   */
  strictHistoricalDate?: boolean;
  /**
   * When querying a specific institutionId, optionally return relevant NATIONAL_JAMB
   * records in a separate `nationalContext` array without mixing them into `evidence`.
   */
  includeNationalContext?: boolean;
  queryText?: string;
  limit?: number;
}

export interface HistoricalEvidenceResultItem extends HistoricalEvidenceRecord {
  evidenceClass: HistoricalEvidenceClass;
  relevanceScore: number;
  isConflictingInResultSet: boolean;
}

export interface HistoricalEvidenceConflictGroup {
  conflictKey: string;
  institutionId: string;
  departmentName: string | null;
  academicSession: string;
  evidenceCategory: string;
  evidenceIds: string[];
  valuesDetected: string[];
  sources: Array<{
    evidenceId: string;
    documentId: string;
    documentVersion: number;
    pageNumber: number | null;
    sourceReference: string;
    verificationStatus: HistoricalVerificationStatus;
    publicationDate: string | null;
  }>;
  reason: string;
}

export interface HistoricalEvidenceSearchDiagnostics {
  scannedCount: number;
  scanLimitReached: boolean;
  totalMatchedBeforeLimit: number;
  returnedCount: number;
  nationalContextCount: number;
  excludedPostCutoffCount: number;
  excludedUndatedCount: number;
  excludedOutsideDateRangeCount: number;
  undatedIncludedCount: number;
  strictHistoricalMode: boolean;
  simulationDateApplied: string | null;
  publishedFromApplied: string | null;
  publishedToApplied: string | null;
  queryFilterUsed: string;
  confidenceIgnoredInRanking: true;
  byEvidenceClass: Record<HistoricalEvidenceClass, number>;
  bySourceScope: Record<HistoricalSourceScope, number>;
}

export interface HistoricalEvidenceSearchResponse {
  evidence: HistoricalEvidenceResultItem[];
  nationalContext: HistoricalEvidenceResultItem[];
  conflictGroups: HistoricalEvidenceConflictGroup[];
  hasConflicts: boolean;
  emptyRepository: boolean;
  message: string;
  diagnostics: HistoricalEvidenceSearchDiagnostics;
}

export interface HistoricalKnowledgeBaseSummary {
  checkedAt: string;
  readOnly: true;
  collections: {
    evidenceRecords: string;
    extractionJobs: string;
    extractedPages: string;
  };
  evidenceCount: number;
  evidenceScanLimitReached: boolean;
  extractionJobCount: number;
  extractionJobScanLimitReached: boolean;
  extractedPageCount: number;
  extractedPageScanLimitReached: boolean;
  undatedEvidenceCount: number;
  disputedEvidenceCount: number;
  requiresHumanReviewCount: number;
  byVerificationStatus: Record<string, number>;
  byEvidenceClass: Record<HistoricalEvidenceClass, number>;
  bySourceScope: Record<string, number>;
  byCategory: Record<string, number>;
  byAcademicSession: Record<string, number>;
  byInstitution: Array<{ institutionId: string; institutionName: string; count: number }>;
  jobsByStatus: Record<string, number>;
  hasEvidence: boolean;
  message: string;
}

const OFFICIAL_TIERS_SET = new Set(["OFFICIAL_INSTITUTIONAL", "OFFICIAL_NATIONAL"]);
const EVIDENCE_CATEGORIES_SET = new Set<string>(HISTORICAL_EVIDENCE_CATEGORIES);
const VERIFICATION_STATUSES_SET = new Set<string>(HISTORICAL_VERIFICATION_STATUSES);

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isValidUtcCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

const STRICT_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function parseStrictDateBoundMs(
  raw: string,
  bound: "start" | "end",
  fieldName: string
): { normalized: string; ms: number } {
  if (typeof raw !== "string") {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      `${fieldName} must be an ISO date (YYYY-MM-DD) or full ISO-8601 timestamp.`
    );
  }
  const trimmed = raw.trim();
  const dateOnlyMatch = STRICT_DATE_ONLY_RE.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (!isValidUtcCalendarDate(year, month, day)) {
      throw new ResearchVaultError(
        400,
        "INVALID_DATE_FILTER",
        `${fieldName} is not a valid calendar date (${trimmed}).`
      );
    }
    const iso =
      bound === "start"
        ? `${trimmed}T00:00:00.000Z`
        : `${trimmed}T23:59:59.999Z`;
    return { normalized: trimmed, ms: Date.parse(iso) };
  }

  const isoMatch = STRICT_ISO_TIMESTAMP_RE.exec(trimmed);
  if (!isoMatch) {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      `${fieldName} must be an ISO date (YYYY-MM-DD) or full ISO-8601 timestamp.`
    );
  }
  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  if (!isValidUtcCalendarDate(year, month, day)) {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      `${fieldName} is not a valid calendar date (${trimmed}).`
    );
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      `${fieldName} is not a valid date timestamp (${trimmed}).`
    );
  }
  return { normalized: trimmed, ms: parsed };
}

function parseStoredPublicationDateMs(raw: string | null | undefined): number | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dateOnlyMatch = STRICT_DATE_ONLY_RE.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (!isValidUtcCalendarDate(year, month, day)) return null;
    return Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  }
  const isoMatch = STRICT_ISO_TIMESTAMP_RE.exec(trimmed);
  if (!isoMatch) return null;
  const year = Number(isoMatch[1]);
  const month = Number(isoMatch[2]);
  const day = Number(isoMatch[3]);
  if (!isValidUtcCalendarDate(year, month, day)) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Classifies evidence strictly from stored verification status and source tier.
 * Never fabricates verification or promotes AI-extracted evidence to official status.
 */
export function classifyEvidenceRecord(
  record: Pick<HistoricalEvidenceRecord, "verificationStatus" | "sourceTier" | "conflictNote">
): HistoricalEvidenceClass {
  if (record.verificationStatus === "disputed" || Boolean(record.conflictNote && record.conflictNote.trim())) {
    return "disputed";
  }
  if (record.verificationStatus === "verified_official") {
    return OFFICIAL_TIERS_SET.has(record.sourceTier)
      ? "verified_official"
      : "verified_historical_sample";
  }
  if (record.verificationStatus === "verified_secondary") {
    return "verified_historical_sample";
  }
  if (record.verificationStatus === "estimated" || record.sourceTier === "RECONSTRUCTED_ESTIMATE") {
    return "estimate";
  }
  return "unresolved";
}

function extractSignificantNumericValues(statement: string): string[] {
  const nums = statement.match(/\b\d+(?:\.\d+)?\b/g) || [];
  return nums.filter((n) => {
    const val = Number(n);
    return !(Number.isInteger(val) && val >= 1990 && val <= 2099);
  });
}

function detectConflictGroups(
  records: HistoricalEvidenceRecord[]
): HistoricalEvidenceConflictGroup[] {
  const groups = new Map<string, HistoricalEvidenceRecord[]>();
  for (const rec of records) {
    const deptKey = (rec.departmentName || "general").toLowerCase().trim();
    const key = `${(rec.institutionId || "unknown").toLowerCase()}|${deptKey}|${rec.academicSession}|${rec.evidenceCategory}`;
    const list = groups.get(key) || [];
    list.push(rec);
    groups.set(key, list);
  }

  const conflicts: HistoricalEvidenceConflictGroup[] = [];
  for (const [conflictKey, group] of groups) {
    const disputedRecords = group.filter(
      (r) => r.verificationStatus === "disputed" || Boolean(r.conflictNote && r.conflictNote.trim())
    );
    const valuesSet = new Set<string>();
    const isNumericCategory =
      group[0].evidenceCategory === "CUTOFF" || group[0].evidenceCategory === "QUOTA";
    if (isNumericCategory && group.length >= 2) {
      for (const rec of group) {
        const sig = extractSignificantNumericValues(rec.statement || "");
        if (sig.length > 0) valuesSet.add(sig[0]);
      }
    }

    const hasNumericMismatch = valuesSet.size > 1;
    if (disputedRecords.length === 0 && !hasNumericMismatch) continue;

    const reasons: string[] = [];
    if (disputedRecords.length > 0) {
      reasons.push(
        `${disputedRecords.length} record(s) explicitly marked disputed or carrying conflict notes.`
      );
    }
    if (hasNumericMismatch) {
      reasons.push(
        `Conflicting numeric ${group[0].evidenceCategory} values across retrieved sources (${Array.from(valuesSet).join(" vs ")}).`
      );
    }

    conflicts.push({
      conflictKey,
      institutionId: group[0].institutionId,
      departmentName: group[0].departmentName || null,
      academicSession: group[0].academicSession,
      evidenceCategory: group[0].evidenceCategory,
      evidenceIds: group.map((r) => r.evidenceId),
      valuesDetected: Array.from(valuesSet),
      sources: group.map((r) => ({
        evidenceId: r.evidenceId,
        documentId: r.documentId,
        documentVersion: r.documentVersion,
        pageNumber: r.pageNumber,
        sourceReference: r.sourceReference,
        verificationStatus: r.verificationStatus,
        publicationDate: r.publicationDate,
      })),
      reason: reasons.join(" "),
    });
  }

  return conflicts;
}

function matchesDepartmentFilter(recordDept: string | null | undefined, filterRaw: string): boolean {
  const cleanedFilter = filterRaw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!cleanedFilter) return true;
  if (!recordDept || !recordDept.trim()) return false;
  const normalizedRec = recordDept
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (normalizedRec === cleanedFilter) return true;
  const tokens = cleanedFilter.split(/\s+/).filter(Boolean);
  return tokens.every((tok) => new RegExp(`\\b${escapeRegex(tok)}`).test(normalizedRec));
}

function computeRelevanceScore(
  rec: HistoricalEvidenceRecord,
  evidenceClass: HistoricalEvidenceClass,
  params: {
    deptFilter: string;
    queryTokens: string[];
    academicSession?: string;
    evidenceCategory?: string;
  }
): number {
  // Explicitly NEVER uses `rec.confidence` as proof of truth or ranking boost.
  let score = 0;

  if (params.deptFilter) {
    const recDept = (rec.departmentName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
    if (recDept === params.deptFilter) score += 40;
    else if (matchesDepartmentFilter(rec.departmentName, params.deptFilter)) score += 25;
  }

  if (params.queryTokens.length > 0) {
    const statementLower = (rec.statement || "").toLowerCase();
    const deptLower = (rec.departmentName || "").toLowerCase();
    const refLower = (rec.sourceReference || "").toLowerCase();
    for (const token of params.queryTokens) {
      const rx = new RegExp(`\\b${escapeRegex(token)}`);
      if (rx.test(deptLower)) score += 12;
      if (rx.test(statementLower)) score += 8;
      else if (statementLower.includes(token)) score += 4;
      if (rx.test(refLower)) score += 2;
    }
  }

  if (params.academicSession && params.academicSession !== "ALL" && rec.academicSession === params.academicSession) {
    score += 10;
  }
  if (params.evidenceCategory && rec.evidenceCategory === params.evidenceCategory) {
    score += 6;
  }

  // Keep disputed evidence visible right alongside verified evidence so conflicts are never buried.
  const classOrderScore: Record<HistoricalEvidenceClass, number> = {
    verified_official: 5,
    disputed: 4,
    verified_historical_sample: 3,
    unresolved: 2,
    estimate: 1,
  };
  score += classOrderScore[evidenceClass];

  return score;
}

function compareRankedItems(a: HistoricalEvidenceResultItem, b: HistoricalEvidenceResultItem): number {
  if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
  const dateA = parseStoredPublicationDateMs(a.publicationDate) ?? -1;
  const dateB = parseStoredPublicationDateMs(b.publicationDate) ?? -1;
  if (dateB !== dateA) return dateB - dateA;
  if (a.documentId !== b.documentId) return a.documentId.localeCompare(b.documentId);
  return (a.pageNumber ?? 0) - (b.pageNumber ?? 0);
}

/**
 * Rich, strict, read-only searchable historical admission evidence knowledge base.
 * Enforces publication-date cutoffs (excluding undated records in strict historical mode),
 * preserves disputed/conflicting records and full source provenance, isolates institutions
 * and departments cleanly, ignores AI confidence scores when ranking, and never fabricates data.
 */
export async function searchHistoricalEvidenceKnowledgeBase(
  params: HistoricalEvidenceSearchParams,
  deps: ResearchVaultDeps
): Promise<HistoricalEvidenceSearchResponse> {
  const normalizedCategory = params.evidenceCategory
    ? params.evidenceCategory.trim().toUpperCase()
    : undefined;
  if (normalizedCategory && normalizedCategory !== "ALL" && !EVIDENCE_CATEGORIES_SET.has(normalizedCategory)) {
    throw new ResearchVaultError(
      400,
      "INVALID_EVIDENCE_CATEGORY",
      `evidenceCategory must be one of: ${HISTORICAL_EVIDENCE_CATEGORIES.join(", ")}.`
    );
  }
  const activeCategory =
    normalizedCategory && normalizedCategory !== "ALL" ? normalizedCategory : undefined;

  const requestedStatuses = params.verificationStatus
    ? (Array.isArray(params.verificationStatus)
        ? params.verificationStatus
        : [params.verificationStatus]
      ).map((s) => String(s).trim().toLowerCase())
    : [];
  for (const st of requestedStatuses) {
    if (!VERIFICATION_STATUSES_SET.has(st)) {
      throw new ResearchVaultError(
        400,
        "INVALID_VERIFICATION_STATUS",
        `verificationStatus must be one of: ${HISTORICAL_VERIFICATION_STATUSES.join(", ")}.`
      );
    }
  }
  const statusFilterSet = requestedStatuses.length > 0 ? new Set(requestedStatuses) : null;

  if (params.simulationDate !== undefined && params.simulationDate !== null) {
    if (typeof params.simulationDate !== "string" || !params.simulationDate.trim()) {
      throw new ResearchVaultError(
        400,
        "INVALID_DATE_FILTER",
        "simulationDate must be a valid non-empty ISO date (YYYY-MM-DD) or ISO-8601 timestamp."
      );
    }
  }
  const simBound =
    typeof params.simulationDate === "string" && params.simulationDate.trim()
      ? parseStrictDateBoundMs(params.simulationDate, "end", "simulationDate")
      : null;
  const fromBound =
    typeof params.publishedFrom === "string" && params.publishedFrom.trim()
      ? parseStrictDateBoundMs(params.publishedFrom, "start", "publishedFrom")
      : null;
  const toBound =
    typeof params.publishedTo === "string" && params.publishedTo.trim()
      ? parseStrictDateBoundMs(params.publishedTo, "end", "publishedTo")
      : null;
  if (fromBound && toBound && fromBound.ms > toBound.ms) {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      "publishedFrom cannot be later than publishedTo."
    );
  }

  const strictHistoricalMode = simBound
    ? params.strictHistoricalDate !== false
    : params.strictHistoricalDate === true;
  const mustHaveValidPublicationDate = strictHistoricalMode || Boolean(fromBound) || Boolean(toBound);

  const instFilter =
    params.institutionId && params.institutionId.trim() && params.institutionId.trim().toUpperCase() !== "ALL"
      ? params.institutionId.trim().toLowerCase()
      : undefined;
  const sessionFilter =
    params.academicSession && params.academicSession.trim() && params.academicSession.trim().toUpperCase() !== "ALL"
      ? params.academicSession.trim()
      : undefined;
  const deptFilter = params.departmentName
    ? params.departmentName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
    : "";
  const queryTokens = params.queryText
    ? params.queryText
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 2)
    : [];

  // Use at most ONE high-selectivity equality clause in Firestore to stay bounded and avoid
  // requiring unindexed composite combinations in live Firestore.
  let q: any = deps.db.collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE);
  let queryFilterUsed = "none";
  if (params.documentId) {
    q = q.where("documentId", "==", params.documentId);
    queryFilterUsed = `documentId==${params.documentId}`;
  } else if (params.institutionId && params.institutionId.trim() && params.institutionId.trim().toUpperCase() !== "ALL") {
    q = q.where("institutionId", "==", params.institutionId.trim());
    queryFilterUsed = `institutionId==${params.institutionId.trim()}`;
  } else if (sessionFilter) {
    q = q.where("academicSession", "==", sessionFilter);
    queryFilterUsed = `academicSession==${sessionFilter}`;
  } else if (params.sourceScope) {
    q = q.where("sourceScope", "==", params.sourceScope);
    queryFilterUsed = `sourceScope==${params.sourceScope}`;
  } else if (activeCategory) {
    q = q.where("evidenceCategory", "==", activeCategory);
    queryFilterUsed = `evidenceCategory==${activeCategory}`;
  } else if (statusFilterSet && statusFilterSet.size === 1) {
    const onlyStatus = requestedStatuses[0];
    q = q.where("verificationStatus", "==", onlyStatus);
    queryFilterUsed = `verificationStatus==${onlyStatus}`;
  }

  const snap = await q.limit(KNOWLEDGE_BASE_LIMITS.MAX_SCAN_DOCS).get();
  const rawDocs: HistoricalEvidenceRecord[] = [];
  snap.forEach((d: any) => {
    const data = d.data() as HistoricalEvidenceRecord;
    if (data) rawDocs.push(data);
  });
  const scannedCount = rawDocs.length;
  const scanLimitReached = scannedCount >= KNOWLEDGE_BASE_LIMITS.MAX_SCAN_DOCS;

  let excludedPostCutoffCount = 0;
  let excludedUndatedCount = 0;
  let excludedOutsideDateRangeCount = 0;
  let undatedIncludedCount = 0;

  const filterRecord = (
    data: HistoricalEvidenceRecord,
    opts: { isNationalContextPass: boolean }
  ): boolean => {
    if (!opts.isNationalContextPass) {
      if (params.documentId && data.documentId !== params.documentId) return false;
      if (
        typeof params.documentVersion === "number" &&
        data.documentVersion !== params.documentVersion
      ) {
        return false;
      }
      if (instFilter) {
        if ((data.institutionId || "").toLowerCase() !== instFilter) return false;
        // Prevent national JAMB evidence from leaking into institution-specific queries
        if (!params.sourceScope && data.sourceScope === "NATIONAL_JAMB") return false;
      }
      if (params.sourceScope && data.sourceScope !== params.sourceScope) return false;
    } else if (data.sourceScope !== "NATIONAL_JAMB") {
      return false;
    }

    if (sessionFilter && data.academicSession !== sessionFilter) return false;
    if (activeCategory && (data.evidenceCategory || "").toUpperCase() !== activeCategory) {
      return false;
    }
    if (statusFilterSet && !statusFilterSet.has(String(data.verificationStatus || "").toLowerCase())) {
      return false;
    }

    const pubMs = parseStoredPublicationDateMs(data.publicationDate);
    if (pubMs === null) {
      if (mustHaveValidPublicationDate) {
        if (!opts.isNationalContextPass) excludedUndatedCount++;
        return false;
      }
      if (!opts.isNationalContextPass) undatedIncludedCount++;
    } else {
      if (simBound && pubMs > simBound.ms) {
        if (!opts.isNationalContextPass) excludedPostCutoffCount++;
        return false;
      }
      if ((fromBound && pubMs < fromBound.ms) || (toBound && pubMs > toBound.ms)) {
        if (!opts.isNationalContextPass) excludedOutsideDateRangeCount++;
        return false;
      }
    }

    if (!opts.isNationalContextPass && deptFilter) {
      if (!matchesDepartmentFilter(data.departmentName, deptFilter)) return false;
    }

    if (queryTokens.length > 0) {
      const haystack = `${data.statement || ""} ${data.departmentName || ""} ${data.institutionName || ""} ${data.sourceReference || ""} ${data.academicSession || ""}`.toLowerCase();
      if (!queryTokens.every((t) => haystack.includes(t))) return false;
    }

    return true;
  };

  const matched = rawDocs.filter((r) => filterRecord(r, { isNationalContextPass: false }));
  const conflictGroups = detectConflictGroups(matched);
  const conflictingIdSet = new Set<string>();
  for (const grp of conflictGroups) {
    for (const id of grp.evidenceIds) conflictingIdSet.add(id);
  }

  const byEvidenceClass: Record<HistoricalEvidenceClass, number> = {
    verified_official: 0,
    verified_historical_sample: 0,
    estimate: 0,
    unresolved: 0,
    disputed: 0,
  };
  const bySourceScope: Record<HistoricalSourceScope, number> = {
    NATIONAL_JAMB: 0,
    INSTITUTION_SPECIFIC: 0,
    MULTI_INSTITUTION: 0,
  };

  const ranked: HistoricalEvidenceResultItem[] = matched.map((rec) => {
    const evidenceClass = classifyEvidenceRecord(rec);
    byEvidenceClass[evidenceClass]++;
    if (rec.sourceScope in bySourceScope) {
      bySourceScope[rec.sourceScope]++;
    }
    return {
      ...rec,
      evidenceClass,
      relevanceScore: computeRelevanceScore(rec, evidenceClass, {
        deptFilter,
        queryTokens,
        academicSession: sessionFilter,
        evidenceCategory: activeCategory,
      }),
      isConflictingInResultSet: conflictingIdSet.has(rec.evidenceId),
    };
  });
  ranked.sort(compareRankedItems);

  const maxLimit = Math.max(
    1,
    Math.min(KNOWLEDGE_BASE_LIMITS.MAX_RESULTS, Number(params.limit) || KNOWLEDGE_BASE_LIMITS.DEFAULT_RESULTS)
  );
  const boundedEvidence = ranked.slice(0, maxLimit);

  // Separate NATIONAL_JAMB context retrieval only when explicitly requested.
  let nationalContext: HistoricalEvidenceResultItem[] = [];
  if (
    params.includeNationalContext === true &&
    instFilter &&
    (!params.sourceScope || params.sourceScope === "NATIONAL_JAMB")
  ) {
    const natSnap = await deps.db
      .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE)
      .where("sourceScope", "==", "NATIONAL_JAMB")
      .limit(100)
      .get();
    const natRaw: HistoricalEvidenceRecord[] = [];
    natSnap.forEach((d: any) => {
      const data = d.data() as HistoricalEvidenceRecord;
      if (data) natRaw.push(data);
    });
    const seenIds = new Set(boundedEvidence.map((e) => e.evidenceId));
    nationalContext = natRaw
      .filter((r) => !seenIds.has(r.evidenceId) && filterRecord(r, { isNationalContextPass: true }))
      .map((rec) => {
        const evidenceClass = classifyEvidenceRecord(rec);
        return {
          ...rec,
          evidenceClass,
          relevanceScore: computeRelevanceScore(rec, evidenceClass, {
            deptFilter: "",
            queryTokens,
            academicSession: sessionFilter,
            evidenceCategory: activeCategory,
          }),
          isConflictingInResultSet: conflictingIdSet.has(rec.evidenceId),
        };
      })
      .sort(compareRankedItems)
      .slice(0, KNOWLEDGE_BASE_LIMITS.MAX_NATIONAL_CONTEXT_RESULTS);
  }

  const emptyRepository = scannedCount === 0 && nationalContext.length === 0;
  let message: string;
  if (emptyRepository) {
    message =
      "No historical admission evidence records exist yet for this query. Upload and process historical research documents first; no evidence has been fabricated.";
  } else if (boundedEvidence.length === 0) {
    const dateNote =
      excludedUndatedCount > 0 || excludedPostCutoffCount > 0
        ? ` (${excludedPostCutoffCount} excluded after cutoff date, ${excludedUndatedCount} undated excluded in strict historical mode.)`
        : "";
    message = `No matching historical admission evidence records found for the supplied filters.${dateNote}`;
  } else if (conflictGroups.length > 0) {
    message = `Found ${boundedEvidence.length} evidence record(s) with ${conflictGroups.length} conflict group(s) preserved for human review.`;
  } else {
    message = `Found ${boundedEvidence.length} historical admission evidence record(s).`;
  }

  return {
    evidence: boundedEvidence,
    nationalContext,
    conflictGroups,
    hasConflicts: conflictGroups.length > 0,
    emptyRepository,
    message,
    diagnostics: {
      scannedCount,
      scanLimitReached,
      totalMatchedBeforeLimit: ranked.length,
      returnedCount: boundedEvidence.length,
      nationalContextCount: nationalContext.length,
      excludedPostCutoffCount,
      excludedUndatedCount,
      excludedOutsideDateRangeCount,
      undatedIncludedCount,
      strictHistoricalMode,
      simulationDateApplied: simBound ? simBound.normalized : null,
      publishedFromApplied: fromBound ? fromBound.normalized : null,
      publishedToApplied: toBound ? toBound.normalized : null,
      queryFilterUsed,
      confidenceIgnoredInRanking: true,
      byEvidenceClass,
      bySourceScope,
    },
  };
}

/**
 * Backward-compatible helper returning only the matched evidence records array.
 */
export async function queryHistoricalEvidence(
  params: HistoricalEvidenceSearchParams,
  deps: ResearchVaultDeps
): Promise<HistoricalEvidenceRecord[]> {
  const result = await searchHistoricalEvidenceKnowledgeBase(params, deps);
  return result.evidence;
}

/**
 * Strictly read-only summary across historical_evidence_records,
 * historical_extraction_jobs, and historical_document_pages.
 * Never mutates documents or fabricates missing records.
 */
export async function getHistoricalKnowledgeBaseSummary(
  deps: ResearchVaultDeps
): Promise<HistoricalKnowledgeBaseSummary> {
  const [evSnap, jobSnap, pageSnap] = await Promise.all([
    deps.db
      .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE)
      .limit(KNOWLEDGE_BASE_LIMITS.MAX_SUMMARY_SCAN_DOCS)
      .get(),
    deps.db
      .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS)
      .limit(KNOWLEDGE_BASE_LIMITS.MAX_SUMMARY_SCAN_DOCS)
      .get(),
    deps.db
      .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTED_PAGES)
      .limit(KNOWLEDGE_BASE_LIMITS.MAX_SUMMARY_SCAN_DOCS)
      .get(),
  ]);

  const byVerificationStatus: Record<string, number> = {};
  const byEvidenceClass: Record<HistoricalEvidenceClass, number> = {
    verified_official: 0,
    verified_historical_sample: 0,
    estimate: 0,
    unresolved: 0,
    disputed: 0,
  };
  const bySourceScope: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  const byAcademicSession: Record<string, number> = {};
  const institutionCounts = new Map<string, { institutionId: string; institutionName: string; count: number }>();

  let evidenceCount = 0;
  let undatedEvidenceCount = 0;
  let disputedEvidenceCount = 0;
  let requiresHumanReviewCount = 0;

  evSnap.forEach((d: any) => {
    const rec = d.data() as HistoricalEvidenceRecord;
    if (!rec) return;
    evidenceCount++;
    const status = rec.verificationStatus || "unknown";
    byVerificationStatus[status] = (byVerificationStatus[status] || 0) + 1;
    const evClass = classifyEvidenceRecord(rec);
    byEvidenceClass[evClass]++;
    if (evClass === "disputed") disputedEvidenceCount++;
    if (rec.requiresHumanReview) requiresHumanReviewCount++;
    if (parseStoredPublicationDateMs(rec.publicationDate) === null) undatedEvidenceCount++;

    const scope = rec.sourceScope || "UNKNOWN";
    bySourceScope[scope] = (bySourceScope[scope] || 0) + 1;
    const cat = rec.evidenceCategory || "UNKNOWN";
    byCategory[cat] = (byCategory[cat] || 0) + 1;
    const sess = rec.academicSession || "UNKNOWN";
    byAcademicSession[sess] = (byAcademicSession[sess] || 0) + 1;

    const instKey = (rec.institutionId || "unknown").toLowerCase();
    const existingInst = institutionCounts.get(instKey);
    if (existingInst) {
      existingInst.count++;
    } else {
      institutionCounts.set(instKey, {
        institutionId: rec.institutionId || "unknown",
        institutionName: rec.institutionName || "Unknown",
        count: 1,
      });
    }
  });

  const jobsByStatus: Record<string, number> = {};
  let extractionJobCount = 0;
  jobSnap.forEach((d: any) => {
    const job = d.data() as HistoricalExtractionJobRecord;
    if (!job) return;
    extractionJobCount++;
    const st = job.status || "UNKNOWN";
    jobsByStatus[st] = (jobsByStatus[st] || 0) + 1;
  });

  let extractedPageCount = 0;
  pageSnap.forEach((d: any) => {
    if (d.data()) extractedPageCount++;
  });

  const evidenceScanLimitReached = evidenceCount >= KNOWLEDGE_BASE_LIMITS.MAX_SUMMARY_SCAN_DOCS;
  const extractionJobScanLimitReached = extractionJobCount >= KNOWLEDGE_BASE_LIMITS.MAX_SUMMARY_SCAN_DOCS;
  const extractedPageScanLimitReached = extractedPageCount >= KNOWLEDGE_BASE_LIMITS.MAX_SUMMARY_SCAN_DOCS;

  const hasEvidence = evidenceCount > 0;
  const message = hasEvidence
    ? `Knowledge base contains ${evidenceCount} extracted evidence record(s) across ${institutionCounts.size} institution(s) (${extractionJobCount} extraction job(s), ${extractedPageCount} extracted page(s)).`
    : `Knowledge base is currently empty (0 evidence records, ${extractionJobCount} extraction job(s), ${extractedPageCount} extracted page(s)). Uploaded documents must be processed before evidence can be retrieved.`;

  return {
    checkedAt: new Date(getNowMs(deps)).toISOString(),
    readOnly: true,
    collections: {
      evidenceRecords: HISTORICAL_INTELLIGENCE_COLLECTIONS.EVIDENCE,
      extractionJobs: HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS,
      extractedPages: HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTED_PAGES,
    },
    evidenceCount,
    evidenceScanLimitReached,
    extractionJobCount,
    extractionJobScanLimitReached,
    extractedPageCount,
    extractedPageScanLimitReached,
    undatedEvidenceCount,
    disputedEvidenceCount,
    requiresHumanReviewCount,
    byVerificationStatus,
    byEvidenceClass,
    bySourceScope,
    byCategory,
    byAcademicSession,
    byInstitution: Array.from(institutionCounts.values()).sort((a, b) => b.count - a.count),
    jobsByStatus,
    hasEvidence,
    message,
  };
}

/**
 * Strictly read-only inspection of extraction job statuses, optional extracted page
 * diagnostics, and extracted evidence records stored separately for a document.
 */
export async function getDocumentExtractionStatus(
  documentId: string,
  deps: ResearchVaultDeps,
  options?: { includePages?: boolean; includeEvidence?: boolean; version?: number }
): Promise<{
  documentId: string;
  latestJob: HistoricalExtractionJobRecord | null;
  jobs: HistoricalExtractionJobRecord[];
  pages?: HistoricalExtractedPageRecord[];
  evidence?: HistoricalEvidenceRecord[];
  evidenceCount: number;
}> {
  const docSnap = await deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId).get();
  if (!docSnap.exists) {
    throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Research document not found.");
  }

  const jobsSnap = await deps.db
    .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTION_JOBS)
    .where("documentId", "==", documentId)
    .limit(50)
    .get();
  const jobs: HistoricalExtractionJobRecord[] = [];
  jobsSnap.forEach((d: any) => {
    const job = d.data() as HistoricalExtractionJobRecord;
    if (!options?.version || job.documentVersion === options.version) {
      jobs.push(job);
    }
  });
  jobs.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));

  const evidence = await queryHistoricalEvidence(
    { documentId, limit: 100 },
    deps
  );

  let pages: HistoricalExtractedPageRecord[] | undefined;
  if (options?.includePages) {
    const pagesSnap = await deps.db
      .collection(HISTORICAL_INTELLIGENCE_COLLECTIONS.EXTRACTED_PAGES)
      .where("documentId", "==", documentId)
      .limit(300)
      .get();
    pages = [];
    pagesSnap.forEach((d: any) => {
      const page = d.data() as HistoricalExtractedPageRecord;
      if (!options?.version || page.documentVersion === options.version) {
        pages!.push(page);
      }
    });
    pages.sort((a, b) => a.documentVersion - b.documentVersion || a.pageNumber - b.pageNumber);
  }

  return {
    documentId,
    latestJob: jobs[0] || null,
    jobs,
    ...(pages !== undefined ? { pages } : {}),
    ...(options?.includeEvidence === false ? {} : { evidence }),
    evidenceCount: evidence.length,
  };
}

export interface ResearchVaultInventoryReport {
  checkedAt: string;
  readOnly: true;
  firestoreDocumentCount: number;
  activeDocumentCount: number;
  deletedDocumentCount: number;
  totalVersionRecords: number;
  r2ObjectCount: number;
  r2StagingObjectCount: number;
  documents: Array<{
    documentId: string;
    title: string;
    institutionId: string;
    academicSession: string;
    version: number;
    contentType: string;
    fileSize: number;
    isDeleted: boolean;
    storageKey: string;
    r2Present: boolean;
    r2Size: number | null;
    evidenceLinkCount: number;
  }>;
  missingR2Objects: Array<{ documentId: string; version: number; storageKey: string; expectedSize: number }>;
  orphanedR2Objects: Array<{ key: string; size: number }>;
  inconsistentRecords: Array<{ documentId: string; version?: number; issue: string }>;
}

/**
 * Strictly read-only reconciliation between Firestore Research Vault documents/versions
 * and objects stored in the private Cloudflare R2 prefix. Never modifies any record or object.
 */
export async function checkResearchVaultInventory(
  deps: ResearchVaultDeps
): Promise<ResearchVaultInventoryReport> {
  const docsSnap = await deps.db
    .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
    .limit(500)
    .get();

  const rawDocs: ResearchDocumentRecord[] = [];
  docsSnap.forEach((d: any) => rawDocs.push(d.data() as ResearchDocumentRecord));

  const r2Listing = await deps.storage.listObjects(`${RESEARCH_R2_PREFIX}/`, 1000);
  const stagingPrefix = `${RESEARCH_R2_PREFIX}/_staging/`;
  const r2NonStagingMap = new Map<string, { key: string; size: number }>();
  let r2StagingObjectCount = 0;

  for (const obj of r2Listing) {
    if (obj.key.startsWith(stagingPrefix)) {
      r2StagingObjectCount++;
    } else {
      r2NonStagingMap.set(obj.key, obj);
    }
  }

  const referencedKeys = new Set<string>();
  const missingR2Objects: ResearchVaultInventoryReport["missingR2Objects"] = [];
  const inconsistentRecords: ResearchVaultInventoryReport["inconsistentRecords"] = [];
  const documents: ResearchVaultInventoryReport["documents"] = [];

  let activeDocumentCount = 0;
  let deletedDocumentCount = 0;
  let totalVersionRecords = 0;

  for (const doc of rawDocs) {
    if (doc.isDeleted) deletedDocumentCount++;
    else activeDocumentCount++;

    if (!doc.storageKey) {
      inconsistentRecords.push({ documentId: doc.documentId, issue: "Document record is missing storageKey." });
    }
    if (!doc.sha256) {
      inconsistentRecords.push({ documentId: doc.documentId, issue: "Document record is missing sha256." });
    }

    const verRefCol = deps.db
      .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
      .doc(doc.documentId)
      .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB);
    const verSnap = typeof verRefCol.limit === "function"
      ? await verRefCol.limit(100).get()
      : await verRefCol.get();

    const versions: ResearchDocumentVersionRecord[] = [];
    verSnap.forEach((v: any) => versions.push(v.data() as ResearchDocumentVersionRecord));

    if (versions.length === 0) {
      inconsistentRecords.push({
        documentId: doc.documentId,
        issue: "Document record has no version subcollection entries.",
      });
    }

    for (const ver of versions) {
      totalVersionRecords++;
      if (!ver.storageKey) {
        inconsistentRecords.push({
          documentId: doc.documentId,
          version: ver.version,
          issue: "Version record is missing storageKey.",
        });
        continue;
      }
      if (!ver.sha256) {
        inconsistentRecords.push({
          documentId: doc.documentId,
          version: ver.version,
          issue: "Version record is missing sha256.",
        });
      }
      if (ver.isPurged) continue;

      referencedKeys.add(ver.storageKey);
      const r2Obj = r2NonStagingMap.get(ver.storageKey);
      if (!r2Obj) {
        missingR2Objects.push({
          documentId: doc.documentId,
          version: ver.version,
          storageKey: ver.storageKey,
          expectedSize: ver.fileSize,
        });
      } else if (typeof r2Obj.size === "number" && r2Obj.size !== ver.fileSize) {
        inconsistentRecords.push({
          documentId: doc.documentId,
          version: ver.version,
          issue: `R2 object size (${r2Obj.size}) does not match version fileSize (${ver.fileSize}).`,
        });
      }
    }

    const currentR2 = doc.storageKey ? r2NonStagingMap.get(doc.storageKey) : undefined;
    if (doc.storageKey) referencedKeys.add(doc.storageKey);

    documents.push({
      documentId: doc.documentId,
      title: doc.title,
      institutionId: doc.institutionId,
      academicSession: doc.academicSession,
      version: doc.version,
      contentType: doc.contentType,
      fileSize: doc.fileSize,
      isDeleted: Boolean(doc.isDeleted),
      storageKey: doc.storageKey,
      r2Present: Boolean(currentR2),
      r2Size: currentR2 ? currentR2.size : null,
      evidenceLinkCount: doc.evidenceLinkCount ?? 0,
    });
  }

  const orphanedR2Objects: Array<{ key: string; size: number }> = [];
  for (const [key, obj] of r2NonStagingMap.entries()) {
    if (!referencedKeys.has(key)) {
      orphanedR2Objects.push({ key, size: obj.size });
    }
  }

  return {
    checkedAt: new Date(getNowMs(deps)).toISOString(),
    readOnly: true,
    firestoreDocumentCount: rawDocs.length,
    activeDocumentCount,
    deletedDocumentCount,
    totalVersionRecords,
    r2ObjectCount: r2NonStagingMap.size,
    r2StagingObjectCount,
    documents,
    missingR2Objects,
    orphanedR2Objects,
    inconsistentRecords,
  };
}

// ─── Stage 4: Historical AI Admission Strategist Reasoning Integration ────────

export interface HistoricalStrategistProvenanceItem {
  evidenceId: string;
  documentId: string;
  documentVersion: number;
  pageNumber: number | null;
  sourceReference: string;
  publicationDate: string | null;
  sourceScope: HistoricalSourceScope;
  evidenceCategory: string;
  sourceTier: string;
  verificationStatus: HistoricalVerificationStatus;
  evidenceClass: HistoricalEvidenceClass;
  requiresHumanReview: boolean;
  isConflictingInResultSet: boolean;
  conflictNote: string | null;
}

export interface HistoricalStrategistInput {
  question: string;
  historicalMode: boolean;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  baseSystemInstruction?: string;
  filters?: HistoricalEvidenceSearchParams;
  maxTokens?: number;
}

export interface HistoricalStrategistResponse {
  answer: string;
  provider: string;
  historicalMode: true;
  usedAi: boolean;
  insufficientEvidence: boolean;
  emptyRepository: boolean;
  simulationDateApplied: string | null;
  strictHistoricalMode: boolean;
  hasConflicts: boolean;
  conflictGroups: HistoricalEvidenceConflictGroup[];
  provenance: HistoricalStrategistProvenanceItem[];
  nationalContextProvenance: HistoricalStrategistProvenanceItem[];
  diagnostics: HistoricalEvidenceSearchDiagnostics;
}

const EVIDENCE_CLASS_GUIDANCE: Record<HistoricalEvidenceClass, string> = {
  verified_official:
    "VERIFIED OFFICIAL — may support official historical claims within its stated scope and date.",
  verified_historical_sample:
    "VERIFIED HISTORICAL SAMPLE — treat strictly as a historical observation, NOT as a universal requirement.",
  estimate:
    "ESTIMATE — MUST be explicitly described as an estimate, never as a confirmed official fact.",
  unresolved:
    "PENDING VERIFICATION — unconfirmed; state clearly that it awaits independent verification.",
  disputed:
    "DISPUTED / CONFLICTING — expose all conflicting findings and sources; NEVER silently choose one.",
};

function toProvenanceItem(item: HistoricalEvidenceResultItem): HistoricalStrategistProvenanceItem {
  return {
    evidenceId: item.evidenceId,
    documentId: item.documentId,
    documentVersion: item.documentVersion,
    pageNumber: item.pageNumber,
    sourceReference: item.sourceReference,
    publicationDate: item.publicationDate,
    sourceScope: item.sourceScope,
    evidenceCategory: item.evidenceCategory,
    sourceTier: item.sourceTier,
    verificationStatus: item.verificationStatus,
    evidenceClass: item.evidenceClass,
    requiresHumanReview: Boolean(item.requiresHumanReview),
    isConflictingInResultSet: item.isConflictingInResultSet,
    conflictNote: item.conflictNote,
  };
}

function formatEvidenceItemForPrompt(item: HistoricalEvidenceResultItem, index: number): string {
  const pubDisplay = item.publicationDate ? item.publicationDate : "Unknown (undated)";
  const pageDisplay = item.pageNumber !== null ? `Page ${item.pageNumber}` : "Page N/A";
  const deptDisplay = item.departmentName ? item.departmentName : "General / Not department-specific";
  const lines = [
    `[${index + 1}] Evidence ID: ${item.evidenceId}`,
    `  Quality Class: ${EVIDENCE_CLASS_GUIDANCE[item.evidenceClass]}`,
    `  Verification Status: ${item.verificationStatus} | Source Tier: ${item.sourceTier}`,
    `  Scope: ${item.sourceScope} | Institution: ${item.institutionName} (${item.institutionId})`,
    `  Department: ${deptDisplay} | Session: ${item.academicSession} | Category: ${item.evidenceCategory}`,
    `  Publication Date: ${pubDisplay}`,
    `  Provenance: Document ID ${item.documentId}, Version v${item.documentVersion}, ${pageDisplay}, Reference: ${item.sourceReference}`,
    `  Statement: ${item.statement}`,
  ];
  if (item.conflictNote) {
    lines.push(`  Conflict Note: ${item.conflictNote}`);
  }
  return lines.join("\n");
}

function enforceStrictDateComplianceOnItems<T extends { publicationDate: string | null }>(
  items: T[],
  strictBound: { normalized: string; ms: number } | null,
  mustHaveValidDate: boolean
): { safe: T[]; blockedCount: number } {
  if (!strictBound && !mustHaveValidDate) {
    return { safe: items, blockedCount: 0 };
  }
  const safe: T[] = [];
  let blockedCount = 0;
  for (const item of items) {
    const pubMs = parseStoredPublicationDateMs(item.publicationDate);
    if (pubMs === null) {
      if (mustHaveValidDate) {
        blockedCount++;
        continue;
      }
      safe.push(item);
      continue;
    }
    if (strictBound && pubMs > strictBound.ms) {
      blockedCount++;
      continue;
    }
    safe.push(item);
  }
  return { safe, blockedCount };
}

/**
 * Formats ONLY already-filtered, date-compliant knowledge base results into a
 * grounded prompt context block. Defense-in-depth re-validates every record against
 * the strict historical cutoff date so post-cutoff or undated/unparseable records
 * can NEVER enter the AI prompt even if called directly.
 */
export function buildHistoricalEvidenceReasoningContext(
  searchResult: HistoricalEvidenceSearchResponse
): string {
  const rawSimDate = searchResult.diagnostics.simulationDateApplied;
  const simBound = rawSimDate
    ? parseStrictDateBoundMs(rawSimDate, "end", "simulationDateApplied")
    : null;
  const mustHaveValidDate = Boolean(simBound) || searchResult.diagnostics.strictHistoricalMode;

  const safeEvidence = enforceStrictDateComplianceOnItems(
    searchResult.evidence,
    simBound,
    mustHaveValidDate
  ).safe;
  const safeNational = enforceStrictDateComplianceOnItems(
    searchResult.nationalContext,
    simBound,
    mustHaveValidDate
  ).safe;
  const safeConflictGroups = searchResult.conflictGroups
    .map((grp) => ({
      ...grp,
      sources: enforceStrictDateComplianceOnItems(
        grp.sources,
        simBound,
        mustHaveValidDate
      ).safe,
    }))
    .filter((grp) => grp.sources.length > 0);

  const sections: string[] = [];

  sections.push("=== RETRIEVED HISTORICAL ADMISSION EVIDENCE ===");
  if (safeEvidence.length > 0) {
    sections.push(
      safeEvidence.map((item, idx) => formatEvidenceItemForPrompt(item, idx)).join("\n\n")
    );
  } else {
    sections.push("No institution-specific or primary evidence records matched the active filters.");
  }

  if (safeNational.length > 0) {
    sections.push(
      "\n=== SEPARATE NATIONAL JAMB CONTEXT (NOT INSTITUTION-SPECIFIC REQUIREMENTS) ===\n" +
        safeNational
          .map((item, idx) => formatEvidenceItemForPrompt(item, idx))
          .join("\n\n")
    );
  }

  if (safeConflictGroups.length > 0) {
    const conflictText = safeConflictGroups
      .map((grp, idx) => {
        const srcList = grp.sources
          .map(
            (s) =>
              `${s.documentId} v${s.documentVersion}, Page ${s.pageNumber ?? "N/A"}, Published ${s.publicationDate || "Unknown"} (${s.verificationStatus})`
          )
          .join("; ");
        return `[Conflict ${idx + 1}] ${grp.institutionId} | ${grp.departmentName || "General"} | ${grp.academicSession} | ${grp.evidenceCategory}\n  Reason: ${grp.reason}\n  Competing Sources: ${srcList}`;
      })
      .join("\n");
    sections.push(`\n=== CONFLICT GROUPS (MUST REPORT ALL SIDES — DO NOT PICK ONE) ===\n${conflictText}`);
  }

  const d = searchResult.diagnostics;
  const exclusionNotes = [
    `Strict historical date mode: ${mustHaveValidDate ? "ENABLED" : "DISABLED"}`,
    `Simulation cutoff date: ${simBound ? simBound.normalized : "None specified"}`,
    `Excluded post-cutoff records: ${d.excludedPostCutoffCount}`,
    `Excluded undated records: ${d.excludedUndatedCount}`,
    `Undated records included (non-strict only): ${mustHaveValidDate ? 0 : d.undatedIncludedCount}`,
    "Ranking note: AI confidence scores were explicitly ignored during retrieval ranking.",
  ];
  sections.push(`\n=== RETRIEVAL & MISSING EVIDENCE DIAGNOSTICS ===\n- ${exclusionNotes.join("\n- ")}`);

  return sections.join("\n\n");
}

/**
 * Builds a hermetically isolated per-request system instruction for historical reasoning.
 * Intentionally ignores caller-supplied base/current-day system instructions so modern
 * session prompts, portal boilerplate, or future announcements can NEVER contaminate
 * historical simulation reasoning.
 */
export function buildHistoricalStrategistSystemInstruction(
  _baseInstruction: string | undefined,
  evidenceContextBlock: string,
  searchResult: HistoricalEvidenceSearchResponse
): string {
  const simAnchor = searchResult.diagnostics.simulationDateApplied
    ? `As of historical date **${searchResult.diagnostics.simulationDateApplied}**`
    : "Within the retrieved historical admission evidence scope";

  const strictRules = `### HISTORICAL EVIDENCE REASONING MODE (STRICT ISOLATION)
- **Temporal Anchor Override**: Reason strictly **${simAnchor}**. Do NOT apply any post-cutoff, current-day, or future admission rules, portal statuses, announcements, cut-offs, quotas, or session assumptions outside the retrieved historical evidence block.
- **No External or Live Information**: Do NOT use web search, live browsing, current announcements, or external knowledge published after the simulation date.
- **Evidence-Grounded Claims Only**: Rely ONLY on the retrieved historical admission evidence block below. NEVER invent admission requirements, screening formulas, cut-off marks, quotas, deadlines, or publication dates.
- **Respect Evidence Quality Labels**:
  - **VERIFIED OFFICIAL** evidence may support official historical claims within its stated scope and date.
  - **VERIFIED HISTORICAL SAMPLE** evidence MUST be framed as a historical observation, NOT a universal requirement.
  - **ESTIMATE** evidence MUST be explicitly described as an estimate, never as a confirmed official fact.
  - **PENDING VERIFICATION** evidence MUST be treated as unconfirmed and awaiting independent verification.
  - **DISPUTED / CONFLICTING** evidence MUST expose ALL conflicting findings and sources side-by-side; NEVER silently pick one.
- **Scope Separation**: Keep \`NATIONAL_JAMB\` statistics clearly separated from \`INSTITUTION_SPECIFIC\` requirements and rules.
- **Mandatory Source Provenance**: Whenever citing a historical fact, include its **Document ID**, **Version**, **Page number**, **Publication Date**, and **Source Reference** exactly as provided below.
- **Acknowledge Missing Evidence**: If the retrieved evidence does not answer part of the question, state clearly that the evidence is missing or unavailable within the historical date boundary.

${evidenceContextBlock}`;

  return `You are **CampusAI**, operating exclusively in **Isolated Historical Evidence Reasoning Mode**.\n\n${strictRules}`;
}

/**
 * Deterministic honest response when the knowledge base is empty or zero records
 * survive strict historical filters. Avoids invoking an LLM to guess or pretend.
 */
export function formatInsufficientHistoricalEvidenceResponse(
  searchResult: HistoricalEvidenceSearchResponse,
  question: string
): string {
  const d = searchResult.diagnostics;
  if (searchResult.emptyRepository) {
    return (
      `Insufficient historical evidence: The CampusAI historical admission evidence knowledge base currently contains **no matching records** for "${question}". ` +
      `Uploaded historical research documents have not yet been processed into extracted evidence for this query, so I cannot make verified historical claims about cut-offs, quotas, requirements, deadlines, or policies. No evidence has been fabricated.`
    );
  }
  const exclusions: string[] = [];
  if (d.excludedPostCutoffCount > 0) {
    exclusions.push(`${d.excludedPostCutoffCount} record(s) excluded because they were published after ${d.simulationDateApplied}`);
  }
  if (d.excludedUndatedCount > 0) {
    exclusions.push(`${d.excludedUndatedCount} undated record(s) excluded under strict historical date mode`);
  }
  if (d.excludedOutsideDateRangeCount > 0) {
    exclusions.push(`${d.excludedOutsideDateRangeCount} record(s) fell outside the requested publication date range`);
  }
  const exclusionSummary = exclusions.length > 0 ? ` Exclusions applied: ${exclusions.join("; ")}.` : "";
  return (
    `Insufficient historical evidence: No eligible historical admission evidence records matched your query and active historical restrictions.${exclusionSummary} ` +
    `I will not invent missing admission requirements, screening formulas, cut-off marks, quotas, deadlines, or publication dates.`
  );
}

/**
 * Integrates the existing Stage 3 `searchHistoricalEvidenceKnowledgeBase` directly
 * into the CampusAI AI Admission Strategist reasoning workflow.
 * - Requires explicit `historicalMode: true`
 * - Enforces strict publication-date cutoffs & excludes undated evidence by default
 * - Returns an honest deterministic insufficient-evidence response if nothing survives filtering
 * - Calls the injected `aiCaller` (never falls back to modern/2026 sovereign boilerplate)
 */
export async function runHistoricalStrategistReasoning(
  input: HistoricalStrategistInput,
  deps: HistoricalIntelligenceDeps
): Promise<HistoricalStrategistResponse> {
  if (input.historicalMode !== true) {
    throw new ResearchVaultError(
      400,
      "HISTORICAL_MODE_REQUIRED",
      "Historical Strategist reasoning requires explicit historicalMode: true."
    );
  }

  const question = typeof input.question === "string" ? input.question.trim() : "";
  if (!question) {
    throw new ResearchVaultError(400, "INVALID_QUESTION", "question must be a non-empty string.");
  }
  if (question.length > 4000) {
    throw new ResearchVaultError(413, "QUESTION_TOO_LONG", "question exceeds the 4000 character limit.");
  }

  const filters: HistoricalEvidenceSearchParams = { ...(input.filters || {}) };

  const hasSimulationDateParam =
    filters.simulationDate !== undefined && filters.simulationDate !== null;
  let validatedSimBound: { normalized: string; ms: number } | null = null;
  if (hasSimulationDateParam) {
    if (typeof filters.simulationDate !== "string" || !filters.simulationDate.trim()) {
      throw new ResearchVaultError(
        400,
        "INVALID_DATE_FILTER",
        "simulationDate must be a valid non-empty ISO date (YYYY-MM-DD) or ISO-8601 timestamp."
      );
    }
    validatedSimBound = parseStrictDateBoundMs(filters.simulationDate, "end", "simulationDate");
    filters.simulationDate = validatedSimBound.normalized;
  }

  // Stage 4.1: Strict historical date filtering can NEVER be disabled in historical mode
  // when a simulationDate is supplied (or explicitly rejected if caller tries to disable it).
  if (filters.strictHistoricalDate === false) {
    throw new ResearchVaultError(
      400,
      "STRICT_HISTORICAL_DATE_REQUIRED",
      "Strict historical date filtering cannot be disabled in historical mode."
    );
  }
  if (filters.strictHistoricalDate !== undefined && typeof filters.strictHistoricalDate !== "boolean") {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      "strictHistoricalDate must be a boolean when provided."
    );
  }
  if (validatedSimBound) {
    filters.strictHistoricalDate = true;
  }

  const searchResult = await searchHistoricalEvidenceKnowledgeBase(filters, deps);

  // Fail-closed invariant check: guarantee strict mode stayed active and no post-cutoff
  // or undated/unparseable record survived retrieval when simulationDate was supplied.
  if (validatedSimBound) {
    if (!searchResult.diagnostics.strictHistoricalMode) {
      throw new ResearchVaultError(
        500,
        "HISTORICAL_ISOLATION_VIOLATION",
        "Strict historical date filtering invariant failed during evidence retrieval."
      );
    }
    const evCheck = enforceStrictDateComplianceOnItems(searchResult.evidence, validatedSimBound, true);
    const natCheck = enforceStrictDateComplianceOnItems(searchResult.nationalContext, validatedSimBound, true);
    if (evCheck.blockedCount > 0 || natCheck.blockedCount > 0) {
      throw new ResearchVaultError(
        500,
        "HISTORICAL_ISOLATION_VIOLATION",
        "Post-cutoff or undated evidence was detected after historical retrieval filtering."
      );
    }
  }

  const provenance = searchResult.evidence.map(toProvenanceItem);
  const nationalContextProvenance = searchResult.nationalContext.map(toProvenanceItem);

  // Honest insufficient-evidence response: do not ask the LLM to guess or pretend.
  if (searchResult.evidence.length === 0 && searchResult.nationalContext.length === 0) {
    return {
      answer: formatInsufficientHistoricalEvidenceResponse(searchResult, question),
      provider: "none",
      historicalMode: true,
      usedAi: false,
      insufficientEvidence: true,
      emptyRepository: searchResult.emptyRepository,
      simulationDateApplied: searchResult.diagnostics.simulationDateApplied,
      strictHistoricalMode: searchResult.diagnostics.strictHistoricalMode,
      hasConflicts: false,
      conflictGroups: [],
      provenance: [],
      nationalContextProvenance: [],
      diagnostics: searchResult.diagnostics,
    };
  }

  if (typeof deps.aiCaller !== "function") {
    throw new ResearchVaultError(
      503,
      "AI_CALLER_UNAVAILABLE",
      "AI reasoning caller is not configured for historical strategist mode."
    );
  }

  const contextBlock = buildHistoricalEvidenceReasoningContext(searchResult);
  // Stage 4.1: Intentionally ignore caller baseSystemInstruction so current-year/ordinary
  // strategist prompts and boilerplate can never contaminate historical mode.
  const systemInstruction = buildHistoricalStrategistSystemInstruction(
    undefined,
    contextBlock,
    searchResult
  );

  // Stage 4.1: Intentionally do NOT forward ordinary student conversation history into
  // isolated historical reasoning so post-cutoff announcements or modern session assumptions
  // from prior turns cannot leak into historical answers.
  const aiResult = await deps.aiCaller({
    systemInstruction,
    messages: [{ role: "user", content: question }],
    maxTokens: input.maxTokens ?? 2000,
    label: "historical-strategist",
    disableExternalTools: true,
    isolatedHistoricalMode: true,
  });

  if (!aiResult?.text || !aiResult.text.trim()) {
    throw new ResearchVaultError(
      502,
      "AI_PROVIDER_UNAVAILABLE",
      "AI provider failed to generate a grounded historical reasoning response without live external tools."
    );
  }

  return {
    answer: aiResult.text,
    provider: aiResult.provider,
    historicalMode: true,
    usedAi: true,
    insufficientEvidence: false,
    emptyRepository: false,
    simulationDateApplied: searchResult.diagnostics.simulationDateApplied,
    strictHistoricalMode: searchResult.diagnostics.strictHistoricalMode,
    hasConflicts: searchResult.hasConflicts,
    conflictGroups: searchResult.conflictGroups,
    provenance,
    nationalContextProvenance,
    diagnostics: searchResult.diagnostics,
  };
}

