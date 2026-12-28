import crypto from "node:crypto";
import type { Readable } from "node:stream";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  ACADEMIC_SESSIONS_REGISTRY,
  buildSearchTokens,
  getMaxAllowedBytesForUpload,
  isMimeAllowedForCategory,
  isValidIsoDateString,
  isValidSha256Hex,
  RESEARCH_DOCUMENT_CATEGORIES,
  RESEARCH_DOCUMENT_SCOPES,
  RESEARCH_SOURCE_TIERS,
  RESEARCH_VAULT_LIMITS,
  RESEARCH_VERIFICATION_STATUSES,
  sanitizeContentDispositionFilename,
  sanitizeVaultFilename,
  validateAcademicSession,
  validateClassificationTransition,
  validateSourceUrl,
  type ResearchActorInfo,
  type ResearchAllowedMimeType,
  type ResearchAuditLogRecord,
  type ResearchChecksumRecord,
  type ResearchChecksumReferenceRecord,
  type ResearchDocumentAccessResponse,
  type ResearchDocumentCategory,
  type ResearchDocumentRecord,
  type ResearchDocumentScope,
  type ResearchDocumentVersionRecord,
  type ResearchInstitutionOption,
  type ResearchListResponse,
  type ResearchSourceTier,
  type ResearchUploadSessionPublic,
  type ResearchVerificationStatus,
} from "../src/types/researchDocuments.js";
import universityData from "../src/data/universities.js";
import {
  normalizeR2ObjectKey,
  R2ConfigurationError,
  resolveR2Config,
  type R2ResolvedConfig,
} from "./r2.js";

// ─── Firestore Collection Names (Strictly Isolated) ─────────────────────────

export const RESEARCH_COLLECTIONS = {
  DOCUMENTS: "historical_research_documents",
  VERSIONS_SUB: "versions",
  UPLOAD_SESSIONS: "historical_research_upload_sessions",
  AUDIT_LOGS: "historical_research_audit_logs",
  CHECKSUMS: "historical_research_checksums",
  CHECKSUM_REFS_SUB: "references",
} as const;

export const RESEARCH_R2_PREFIX = "historical-research";

// ─── Errors ─────────────────────────────────────────────────────────────────

export class ResearchVaultError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ResearchVaultError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

// ─── Dependency Injection Interfaces (Clean Testability) ────────────────────

export interface ResearchVaultStorageAdapter {
  createPresignedPutUrl(params: {
    key: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string>;
  createPresignedGetUrl(params: {
    key: string;
    contentType: string;
    disposition: string;
    expiresInSeconds: number;
  }): Promise<string>;
  headObject(key: string): Promise<{
    exists: boolean;
    etag?: string;
    contentType?: string;
    contentLength?: number;
  }>;
  copyObjectToSealed(params: {
    sourceKey: string;
    destinationKey: string;
    sourceIfMatchEtag: string;
  }): Promise<{ etag?: string }>;
  copySealedToPermanentConditional(params: {
    sourceKey: string;
    destinationKey: string;
    sourceIfMatchEtag?: string;
  }): Promise<{ etag?: string }>;
  getObjectStream(key: string): Promise<{
    stream: Readable;
    contentType?: string;
    contentLength?: number;
    etag?: string;
  } | null>;
  listObjects(prefix: string, maxKeys?: number): Promise<Array<{ key: string; size: number }>>;
  deleteObject(key: string): Promise<void>;
}

export interface ResearchVaultDeps {
  db: any; // FirebaseFirestore.Firestore
  storage: ResearchVaultStorageAdapter;
  now?: () => number;
  randomUUID?: () => string;
  maxByteOverrides?: { pdf?: number; scan?: number; screenshot?: number };
}

// ─── Canonical R2 Key Builders ──────────────────────────────────────────────

export function buildStagingKey(sessionId: string, filename: string): string {
  return normalizeR2ObjectKey(
    `${RESEARCH_R2_PREFIX}/_staging/${sessionId}/${sanitizeVaultFilename(filename)}`
  );
}

export function buildSealedKey(sessionId: string, attemptId: string, filename: string): string {
  return normalizeR2ObjectKey(
    `${RESEARCH_R2_PREFIX}/_sealed/${sessionId}/${attemptId}/${sanitizeVaultFilename(filename)}`
  );
}

export function buildPermanentKey(
  documentId: string,
  version: number,
  sessionId: string,
  attemptId: string,
  filename: string
): string {
  return normalizeR2ObjectKey(
    `${RESEARCH_R2_PREFIX}/${documentId}/v${version}-${sessionId}-${attemptId}-${sanitizeVaultFilename(filename)}`
  );
}

function encodeCopySource(bucket: string, key: string): string {
  return `${bucket}/${key
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/")}`;
}

/**
 * Approved Cloudflare R2 CopyObject create-only middleware.
 * Uses `cf-copy-destination-if-none-match: *` (verified live in Phase 2A to return 412).
 * NEVER uses CopyObjectCommand({ IfNoneMatch: "*" }), which R2 silently ignored in Phase 2A.
 */
export function attachCfDestinationIfNoneMatch(cmd: CopyObjectCommand): CopyObjectCommand {
  cmd.middlewareStack.add(
    (next) => async (args: any) => {
      if (args?.request?.headers && typeof args.request.headers === "object") {
        args.request.headers["cf-copy-destination-if-none-match"] = "*";
      }
      return next(args);
    },
    {
      step: "build",
      name: "campusaiCfCopyDestinationIfNoneMatch",
      override: true,
    }
  );
  return cmd;
}

// ─── Production R2 Adapter (Does Not Modify api/r2.ts) ──────────────────────

let cachedVaultS3Sig = "";
let cachedVaultS3Client: S3Client | null = null;

function getVaultS3Client(cfg?: R2ResolvedConfig): { client: S3Client; config: R2ResolvedConfig } {
  const config = cfg ?? resolveR2Config();
  const sig = crypto
    .createHash("sha256")
    .update(`${config.endpoint}|${config.bucket}|${config.accessKeyId}|${config.secretAccessKey}`)
    .digest("hex");

  if (!cachedVaultS3Client || cachedVaultS3Sig !== sig) {
    cachedVaultS3Client = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
    cachedVaultS3Sig = sig;
  }
  return { client: cachedVaultS3Client, config };
}

export function createR2VaultStorageAdapter(overrideConfig?: R2ResolvedConfig): ResearchVaultStorageAdapter {
  return {
    async createPresignedPutUrl({ key, contentType, contentLength, expiresInSeconds }) {
      const normalized = normalizeR2ObjectKey(key);
      if (!normalized.startsWith(`${RESEARCH_R2_PREFIX}/_staging/`)) {
        throw new ResearchVaultError(
          400,
          "INVALID_STAGING_KEY",
          "Browser presigned PUT URLs are strictly restricted to staging keys."
        );
      }
      const { client, config } = getVaultS3Client(overrideConfig);
      return getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: normalized,
          ContentType: contentType,
          ContentLength: contentLength,
        }),
        {
          expiresIn: expiresInSeconds,
          // AWS SDK v3.1197.0 adds content-type to unsignableHeaders by default; override explicitly
          signableHeaders: new Set(["content-type"]),
        }
      );
    },

    async createPresignedGetUrl({ key, contentType, disposition, expiresInSeconds }) {
      const normalized = normalizeR2ObjectKey(key);
      const { client, config } = getVaultS3Client(overrideConfig);
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: normalized,
          ResponseContentType: contentType,
          ResponseContentDisposition: disposition,
        }),
        { expiresIn: expiresInSeconds }
      );
    },

    async headObject(key) {
      const normalized = normalizeR2ObjectKey(key);
      const { client, config } = getVaultS3Client(overrideConfig);
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: normalized }));
        return {
          exists: true,
          etag: res.ETag,
          contentType: res.ContentType,
          contentLength: res.ContentLength,
        };
      } catch (err: any) {
        if (err?.name === "NotFound" || err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
          return { exists: false };
        }
        throw err;
      }
    },

    async copyObjectToSealed({ sourceKey, destinationKey, sourceIfMatchEtag }) {
      const src = normalizeR2ObjectKey(sourceKey);
      const dst = normalizeR2ObjectKey(destinationKey);
      const { client, config } = getVaultS3Client(overrideConfig);
      const res = await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodeCopySource(config.bucket, src),
          Key: dst,
          CopySourceIfMatch: sourceIfMatchEtag,
        })
      );
      return { etag: res.CopyObjectResult?.ETag };
    },

    async copySealedToPermanentConditional({ sourceKey, destinationKey, sourceIfMatchEtag }) {
      const src = normalizeR2ObjectKey(sourceKey);
      const dst = normalizeR2ObjectKey(destinationKey);
      const { client, config } = getVaultS3Client(overrideConfig);
      const cmd = attachCfDestinationIfNoneMatch(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodeCopySource(config.bucket, src),
          Key: dst,
          ...(sourceIfMatchEtag ? { CopySourceIfMatch: sourceIfMatchEtag } : {}),
        })
      );
      const res = await client.send(cmd);
      return { etag: res.CopyObjectResult?.ETag };
    },

    async getObjectStream(key) {
      const normalized = normalizeR2ObjectKey(key);
      const { client, config } = getVaultS3Client(overrideConfig);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: normalized }));
        if (!res.Body) return null;
        return {
          stream: res.Body as Readable,
          contentType: res.ContentType,
          contentLength: res.ContentLength,
          etag: res.ETag,
        };
      } catch (err: any) {
        if (err?.name === "NoSuchKey" || err?.Code === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
          return null;
        }
        throw err;
      }
    },

    async listObjects(prefix, maxKeys = 1000) {
      const cleanPrefix = prefix.trim().replace(/^\/+/, "");
      const { client, config } = getVaultS3Client(overrideConfig);
      const results: Array<{ key: string; size: number }> = [];
      let token: string | undefined;
      do {
        const remaining = Math.max(1, maxKeys - results.length);
        const res = await client.send(
          new ListObjectsV2Command({
            Bucket: config.bucket,
            Prefix: cleanPrefix || undefined,
            MaxKeys: Math.min(1000, remaining),
            ContinuationToken: token,
          })
        );
        for (const item of res.Contents ?? []) {
          if (item.Key) {
            results.push({ key: item.Key, size: item.Size ?? 0 });
          }
        }
        token = res.IsTruncated && results.length < maxKeys ? res.NextContinuationToken : undefined;
      } while (token);
      return results;
    },

    async deleteObject(key) {
      const normalized = normalizeR2ObjectKey(key);
      const { client, config } = getVaultS3Client(overrideConfig);
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: normalized }));
    },
  };
}

// ─── Streaming Binary Signature & SHA-256 Validator (Bounded Memory) ────────

export interface StreamValidationResult {
  actualSizeBytes: number;
  actualSha256: string;
  detectedMime: ResearchAllowedMimeType | null;
  pdfHasEofMarker: boolean;
  looksLikeMarkupOrSvg: boolean;
}

const HEAD_CAPTURE_BYTES = 64;
const TAIL_CAPTURE_BYTES = 2048;

export function detectMagicMime(head: Buffer): {
  mime: ResearchAllowedMimeType | null;
  looksLikeMarkupOrSvg: boolean;
} {
  if (head.length === 0) return { mime: null, looksLikeMarkupOrSvg: false };

  // Block SVG, XML, HTML, scripts immediately
  const headText = head.toString("utf8").trimStart().toLowerCase();
  if (
    headText.startsWith("<svg") ||
    headText.startsWith("<?xml") ||
    headText.startsWith("<!doctype html") ||
    headText.startsWith("<html") ||
    headText.startsWith("<script")
  ) {
    return { mime: null, looksLikeMarkupOrSvg: true };
  }

  // PDF: %PDF-
  if (head.length >= 5 && head.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { mime: "application/pdf", looksLikeMarkupOrSvg: false };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    head.length >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  ) {
    return { mime: "image/png", looksLikeMarkupOrSvg: false };
  }

  // JPEG: FF D8 FF
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { mime: "image/jpeg", looksLikeMarkupOrSvg: false };
  }

  // WebP: RIFF....WEBP
  if (
    head.length >= 12 &&
    head.subarray(0, 4).toString("ascii") === "RIFF" &&
    head.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { mime: "image/webp", looksLikeMarkupOrSvg: false };
  }

  // Classic TIFF (LE: II*\0, BE: MM\0*) and BigTIFF (LE: II+\0, BE: MM\0+)
  if (head.length >= 4) {
    const isLeClassic = head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0x00;
    const isBeClassic = head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2a;
    const isLeBig = head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2b && head[3] === 0x00;
    const isBeBig = head[0] === 0x4d && head[1] === 0x4d && head[2] === 0x00 && head[3] === 0x2b;
    if (isLeClassic || isBeClassic || isLeBig || isBeBig) {
      return { mime: "image/tiff", looksLikeMarkupOrSvg: false };
    }
  }

  return { mime: null, looksLikeMarkupOrSvg: false };
}

/**
 * Streams an object once with bounded memory (<= 64 B head + <= 2048 B tail)
 * while computing incremental SHA-256 and checking magic bytes + PDF %%EOF.
 */
export async function streamValidateObject(
  stream: Readable,
  maxBytes: number
): Promise<StreamValidationResult> {
  const hash = crypto.createHash("sha256");
  let actualSizeBytes = 0;
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);

  for await (const rawChunk of stream) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    actualSizeBytes += chunk.byteLength;
    if (actualSizeBytes > maxBytes) {
      if (typeof (stream as any).destroy === "function") {
        (stream as any).destroy();
      }
      throw new ResearchVaultError(
        413,
        "FILE_TOO_LARGE",
        `Uploaded object exceeds maximum allowed size of ${maxBytes} bytes.`
      );
    }

    hash.update(chunk);

    if (head.byteLength < HEAD_CAPTURE_BYTES) {
      const need = HEAD_CAPTURE_BYTES - head.byteLength;
      head = Buffer.concat([head, chunk.subarray(0, need)]);
    }

    if (chunk.byteLength >= TAIL_CAPTURE_BYTES) {
      tail = Buffer.from(chunk.subarray(chunk.byteLength - TAIL_CAPTURE_BYTES));
    } else {
      const combined = Buffer.concat([tail, chunk]);
      tail =
        combined.byteLength > TAIL_CAPTURE_BYTES
          ? combined.subarray(combined.byteLength - TAIL_CAPTURE_BYTES)
          : combined;
    }
  }

  const { mime, looksLikeMarkupOrSvg } = detectMagicMime(head);
  const pdfHasEofMarker = mime === "application/pdf" && tail.toString("latin1").includes("%%EOF");

  return {
    actualSizeBytes,
    actualSha256: hash.digest("hex"),
    detectedMime: mime,
    pdfHasEofMarker,
    looksLikeMarkupOrSvg,
  };
}

// ─── Canonical Institution Registry ─────────────────────────────────────────

let cachedStaticInstitutions: Map<string, ResearchInstitutionOption> | null = null;

// Pure server-safe mirror of the 6 core institutional slugs from admission_institutions defaults
// (avoids pulling the client Firebase Web SDK into api/server.ts via admissionsService.ts).
const CORE_CANONICAL_INSTITUTIONS: readonly ResearchInstitutionOption[] = [
  { id: "unilag", name: "University of Lagos (UNILAG)", category: "Federal" },
  { id: "ui", name: "University of Ibadan (UI)", category: "Federal" },
  { id: "abu", name: "Ahmadu Bello University (ABU)", category: "Federal" },
  { id: "unn", name: "University of Nigeria, Nsukka (UNN)", category: "Federal" },
  { id: "oau", name: "Obafemi Awolowo University (OAU)", category: "Federal" },
  { id: "lasu", name: "Lagos State University (LASU)", category: "State" },
];

export function getCanonicalStaticInstitutions(): ResearchInstitutionOption[] {
  if (!cachedStaticInstitutions) {
    const map = new Map<string, ResearchInstitutionOption>();
    for (const item of CORE_CANONICAL_INSTITUTIONS) {
      map.set(item.id, item);
    }
    for (const u of universityData as Array<{ name: string; slug: string; category?: string }>) {
      const id = String(u.slug || "").trim().toLowerCase();
      if (id && !map.has(id)) {
        map.set(id, { id, name: u.name, category: u.category });
      }
    }
    cachedStaticInstitutions = map;
  }
  return Array.from(cachedStaticInstitutions.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadCanonicalInstitutions(db?: any): Promise<Map<string, ResearchInstitutionOption>> {
  const map = new Map<string, ResearchInstitutionOption>();
  for (const inst of getCanonicalStaticInstitutions()) {
    map.set(inst.id, inst);
  }
  if (db) {
    try {
      const snap = await db.collection("admission_institutions").limit(500).get();
      snap.forEach((docSnap: any) => {
        const data = docSnap.data() || {};
        const id = String(docSnap.id || "").trim().toLowerCase();
        if (id && typeof data.name === "string" && data.name.trim()) {
          map.set(id, {
            id,
            name: data.name.trim(),
            category: typeof data.category === "string" ? data.category : undefined,
          });
        }
      });
    } catch {
      // Static canonical fallback stays intact
    }
  }
  return map;
}

// ─── Actor Resolution ───────────────────────────────────────────────────────

export function deriveActorFromAuthUser(authUser: any): ResearchActorInfo {
  if (!authUser || typeof authUser !== "object") {
    throw new ResearchVaultError(401, "AUTH_REQUIRED", "Verified administrator identity is required.");
  }
  const uid = String(authUser.uid || "").trim();
  if (!uid) {
    throw new ResearchVaultError(401, "AUTH_REQUIRED", "Verified administrator UID is missing.");
  }
  const isMachineToken = uid === "server-admin-token";
  return {
    actorType: isMachineToken ? "machine_admin_token" : "firebase_user",
    uid,
    email: typeof authUser.email === "string" ? authUser.email.trim().toLowerCase() : null,
  };
}

// ─── Safe String Field Helpers ──────────────────────────────────────────────

function cleanOptionalText(raw: unknown, maxLen: number): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function getEnvByteOverrides(): { pdf: number; scan: number; screenshot: number } {
  const parseCap = (envKey: string, fallback: number) => {
    const val = Number(process.env[envKey]);
    return Number.isFinite(val) && val >= 1024 && val <= 100 * 1024 * 1024 ? Math.floor(val) : fallback;
  };
  return {
    pdf: parseCap("RESEARCH_VAULT_MAX_PDF_BYTES", RESEARCH_VAULT_LIMITS.DEFAULT_MAX_PDF_BYTES),
    scan: parseCap("RESEARCH_VAULT_MAX_SCAN_IMAGE_BYTES", RESEARCH_VAULT_LIMITS.DEFAULT_MAX_SCAN_IMAGE_BYTES),
    screenshot: parseCap(
      "RESEARCH_VAULT_MAX_SCREENSHOT_BYTES",
      RESEARCH_VAULT_LIMITS.DEFAULT_MAX_SCREENSHOT_BYTES
    ),
  };
}

function getNowMs(deps: ResearchVaultDeps): number {
  return deps.now ? deps.now() : Date.now();
}

function getUuid(deps: ResearchVaultDeps): string {
  return deps.randomUUID ? deps.randomUUID() : crypto.randomUUID();
}

function toPublicSession(data: any): ResearchUploadSessionPublic {
  return {
    sessionId: data.sessionId,
    documentId: data.documentId,
    mode: data.mode,
    reservedVersion: data.reservedVersion,
    status: data.status,
    promotionState: data.promotionState,
    cleanupState: data.cleanupState,
    stagingKey: data.stagingKey,
    presignedUrlExpiresAt: data.presignedUrlExpiresAt,
    sessionCompletionExpiresAt: data.sessionCompletionExpiresAt,
    declaredFilename: data.declaredFilename,
    declaredContentType: data.declaredContentType,
    declaredFileSize: data.declaredFileSize,
    declaredSha256: data.declaredSha256,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    lastError: data.lastError ?? null,
  };
}

// ─── Metadata Validation Helper ─────────────────────────────────────────────

interface ValidatedInitiateInput {
  documentScope: ResearchDocumentScope;
  institutionId: string;
  institutionName: string;
  coveredInstitutionIds: string[];
  academicSession: string;
  coveredAcademicSessions: string[];
  documentCategory: ResearchDocumentCategory;
  title: string;
  originalFilename: string;
  contentType: ResearchAllowedMimeType;
  fileSize: number;
  sha256: string;
  sourceTier: ResearchSourceTier;
  publicationDate: string | null;
  statisticalReportingPeriod: string | null;
  sourceUrl: string | null;
  offlineProvenance: string | null;
  publisher: string | null;
  notes: string | null;
  limitations: string | null;
  duplicateAcknowledged: boolean;
  duplicateReason: string | null;
}

async function validateInitiateInput(
  body: any,
  deps: ResearchVaultDeps
): Promise<ValidatedInitiateInput> {
  if (!body || typeof body !== "object") {
    throw new ResearchVaultError(400, "INVALID_PAYLOAD", "Request body must be a JSON object.");
  }

  const documentScope = String(body.documentScope || "INSTITUTIONAL").toUpperCase() as ResearchDocumentScope;
  if (!RESEARCH_DOCUMENT_SCOPES.includes(documentScope)) {
    throw new ResearchVaultError(400, "INVALID_SCOPE", `Invalid documentScope: ${body.documentScope}`);
  }

  const documentCategory = String(body.documentCategory || "").toUpperCase() as ResearchDocumentCategory;
  if (!RESEARCH_DOCUMENT_CATEGORIES.includes(documentCategory)) {
    throw new ResearchVaultError(400, "INVALID_CATEGORY", `Invalid documentCategory: ${body.documentCategory}`);
  }

  const contentType = String(body.contentType || "").trim().toLowerCase();
  if (!isMimeAllowedForCategory(documentCategory, contentType)) {
    throw new ResearchVaultError(
      400,
      "MIME_CATEGORY_MISMATCH",
      `MIME type "${contentType}" is not allowed for category "${documentCategory}".`
    );
  }

  const fileSize = Number(body.fileSize);
  if (!Number.isInteger(fileSize) || fileSize <= 0) {
    throw new ResearchVaultError(400, "INVALID_FILE_SIZE", "fileSize must be a positive integer byte count.");
  }
  const overrides = deps.maxByteOverrides ?? getEnvByteOverrides();
  const maxAllowed = getMaxAllowedBytesForUpload(documentCategory, contentType, overrides);
  if (fileSize > maxAllowed) {
    throw new ResearchVaultError(
      413,
      "FILE_TOO_LARGE",
      `File size ${fileSize} bytes exceeds limit of ${maxAllowed} bytes for ${documentCategory} (${contentType}).`
    );
  }

  if (!isValidSha256Hex(body.sha256)) {
    throw new ResearchVaultError(400, "INVALID_SHA256", "sha256 must be a 64-character lowercase/uppercase hex digest.");
  }
  const sha256 = String(body.sha256).trim().toLowerCase();

  const title = cleanOptionalText(body.title, RESEARCH_VAULT_LIMITS.MAX_TITLE_LENGTH);
  if (!title || title.length < 3) {
    throw new ResearchVaultError(400, "INVALID_TITLE", "title must be at least 3 characters.");
  }

  const rawFilename = typeof body.originalFilename === "string" ? body.originalFilename.trim() : "";
  if (!rawFilename) {
    throw new ResearchVaultError(400, "INVALID_FILENAME", "originalFilename is required.");
  }
  const originalFilename = sanitizeVaultFilename(rawFilename);

  const sessionCheck = validateAcademicSession(body.academicSession);
  if (!sessionCheck.valid || !sessionCheck.normalized) {
    throw new ResearchVaultError(400, "INVALID_ACADEMIC_SESSION", sessionCheck.error || "Invalid academic session.");
  }
  const academicSession = sessionCheck.normalized;

  const coveredAcademicSessionsSet = new Set<string>([academicSession]);
  if (Array.isArray(body.coveredAcademicSessions)) {
    if (body.coveredAcademicSessions.length > RESEARCH_VAULT_LIMITS.MAX_ACADEMIC_SESSIONS_COUNT) {
      throw new ResearchVaultError(400, "TOO_MANY_SESSIONS", "Too many coveredAcademicSessions.");
    }
    for (const s of body.coveredAcademicSessions) {
      const check = validateAcademicSession(s);
      if (!check.valid || !check.normalized) {
        throw new ResearchVaultError(400, "INVALID_COVERED_SESSION", check.error || `Invalid covered session: ${s}`);
      }
      coveredAcademicSessionsSet.add(check.normalized);
    }
  }

  const institutions = await loadCanonicalInstitutions(deps.db);
  let institutionId = String(body.institutionId || "").trim().toLowerCase();
  let institutionName = "";
  const coveredInstSet = new Set<string>();

  if (documentScope === "NATIONAL") {
    institutionId = "national";
    institutionName = "National / Cross-Institution (JAMB / NUC / Federal)";
    if (Array.isArray(body.coveredInstitutionIds)) {
      for (const id of body.coveredInstitutionIds.slice(0, RESEARCH_VAULT_LIMITS.MAX_COVERED_INSTITUTIONS_COUNT)) {
        const norm = String(id || "").trim().toLowerCase();
        if (norm && institutions.has(norm)) coveredInstSet.add(norm);
      }
    }
  } else if (documentScope === "MULTI_INSTITUTION") {
    institutionId = "multi";
    institutionName = "Multiple Institutions";
    const rawList = Array.isArray(body.coveredInstitutionIds) ? body.coveredInstitutionIds : [];
    if (rawList.length < 2) {
      throw new ResearchVaultError(
        400,
        "INVALID_MULTI_INSTITUTION",
        "MULTI_INSTITUTION documents require at least 2 canonical coveredInstitutionIds."
      );
    }
    for (const id of rawList.slice(0, RESEARCH_VAULT_LIMITS.MAX_COVERED_INSTITUTIONS_COUNT)) {
      const norm = String(id || "").trim().toLowerCase();
      if (!institutions.has(norm)) {
        throw new ResearchVaultError(400, "UNKNOWN_INSTITUTION", `Unknown canonical institutionId: "${id}".`);
      }
      coveredInstSet.add(norm);
    }
  } else {
    const found = institutions.get(institutionId);
    if (!found) {
      throw new ResearchVaultError(
        400,
        "UNKNOWN_INSTITUTION",
        `Unknown canonical institutionId "${institutionId}". Use a registered CampusAI institution slug.`
      );
    }
    institutionName = found.name;
    coveredInstSet.add(found.id);
  }

  // New uploads NEVER auto-classify as official unless admin explicitly selects it; default is CREDIBLE_SECONDARY
  const sourceTier = String(body.sourceTier || "CREDIBLE_SECONDARY").toUpperCase() as ResearchSourceTier;
  if (!RESEARCH_SOURCE_TIERS.includes(sourceTier)) {
    throw new ResearchVaultError(400, "INVALID_SOURCE_TIER", `Invalid sourceTier: ${body.sourceTier}`);
  }

  const urlCheck = validateSourceUrl(body.sourceUrl);
  if (!urlCheck.valid) {
    throw new ResearchVaultError(400, "INVALID_SOURCE_URL", urlCheck.error || "Invalid sourceUrl.");
  }
  const sourceUrl = urlCheck.normalized ?? null;
  const offlineProvenance = cleanOptionalText(body.offlineProvenance, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  const publisher = cleanOptionalText(body.publisher, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  const publicationDateRaw = cleanOptionalText(body.publicationDate, 40);
  if (publicationDateRaw && !isValidIsoDateString(publicationDateRaw)) {
    throw new ResearchVaultError(400, "INVALID_PUBLICATION_DATE", "publicationDate must be an ISO date (YYYY-MM-DD).");
  }
  const statisticalReportingPeriod = cleanOptionalText(
    body.statisticalReportingPeriod,
    RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH
  );

  // Enforce provenance metadata on official tiers at upload time (status always starts PENDING)
  const classificationCheck = validateClassificationTransition({
    sourceTier,
    verificationStatus: "PENDING",
    sourceUrl,
    offlineProvenance,
    publisher,
    publicationDate: publicationDateRaw,
    verificationReason: null,
  });
  if (!classificationCheck.valid) {
    throw new ResearchVaultError(400, "PROVENANCE_REQUIRED", classificationCheck.error || "Provenance required.");
  }

  const duplicateAcknowledged = Boolean(body.duplicateAcknowledged);
  const duplicateReason = cleanOptionalText(body.duplicateReason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);

  return {
    documentScope,
    institutionId,
    institutionName,
    coveredInstitutionIds: Array.from(coveredInstSet),
    academicSession,
    coveredAcademicSessions: Array.from(coveredAcademicSessionsSet),
    documentCategory,
    title,
    originalFilename,
    contentType,
    fileSize,
    sha256,
    sourceTier,
    publicationDate: publicationDateRaw,
    statisticalReportingPeriod,
    sourceUrl,
    offlineProvenance,
    publisher,
    notes: cleanOptionalText(body.notes, RESEARCH_VAULT_LIMITS.MAX_TEXT_FIELD_LENGTH),
    limitations: cleanOptionalText(body.limitations, RESEARCH_VAULT_LIMITS.MAX_TEXT_FIELD_LENGTH),
    duplicateAcknowledged,
    duplicateReason,
  };
}

// ─── Audit Log Writer Helper ────────────────────────────────────────────────

function buildAuditDoc(
  deps: ResearchVaultDeps,
  entry: Omit<ResearchAuditLogRecord, "auditId" | "timestamp">
): ResearchAuditLogRecord {
  return {
    auditId: getUuid(deps),
    timestamp: new Date(getNowMs(deps)).toISOString(),
    ...entry,
  };
}

// ─── Checksum Duplicate Pre-Check Helper ────────────────────────────────────

async function checkDuplicateChecksumPolicy(
  deps: ResearchVaultDeps,
  sha256: string,
  duplicateAcknowledged: boolean,
  duplicateReason: string | null
): Promise<void> {
  const checksumSnap = await deps.db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256).get();
  if (!checksumSnap.exists) return;
  const data = checksumSnap.data() as ResearchChecksumRecord;
  if ((data.activeCount ?? 0) > 0 && !duplicateAcknowledged) {
    throw new ResearchVaultError(
      409,
      "DUPLICATE_CHECKSUM_ACK_REQUIRED",
      `Identical document bytes (SHA-256) already exist in the vault (${data.canonicalDocumentId} v${data.canonicalVersion}). Explicit duplicate acknowledgement and reason are required.`,
      {
        sha256,
        activeCount: data.activeCount,
        canonicalDocumentId: data.canonicalDocumentId,
        canonicalVersion: data.canonicalVersion,
      }
    );
  }
  if ((data.activeCount ?? 0) > 0 && duplicateAcknowledged && (!duplicateReason || duplicateReason.length < 5)) {
    throw new ResearchVaultError(
      400,
      "DUPLICATE_REASON_REQUIRED",
      "A clear duplicateReason (at least 5 characters) is required when acknowledging a duplicate checksum."
    );
  }
}

// ─── Canonical Active Checksum Reference Re-Election ────────────────────────

async function reelectCanonicalChecksumIfNeeded(
  deps: ResearchVaultDeps,
  sha256: string
): Promise<void> {
  const checksumRef = deps.db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(sha256);
  const refsCol = checksumRef.collection(RESEARCH_COLLECTIONS.CHECKSUM_REFS_SUB);

  // Bounded single-candidate lookup for oldest active reference
  const candidateSnap = await refsCol
    .where("active", "==", true)
    .orderBy("createdAt", "asc")
    .limit(1)
    .get();

  const candidate = candidateSnap.empty ? null : (candidateSnap.docs[0].data() as ResearchChecksumReferenceRecord);

  await deps.db.runTransaction(async (tx: any) => {
    const aggSnap = await tx.get(checksumRef);
    if (!aggSnap.exists) return;
    const agg = aggSnap.data() as ResearchChecksumRecord;

    if ((agg.activeCount ?? 0) <= 0) {
      tx.update(checksumRef, {
        canonicalDocumentId: null,
        canonicalVersion: null,
        updatedAt: new Date(getNowMs(deps)).toISOString(),
      });
      return;
    }

    if (!candidate) return;

    // Verify candidate doc reference is still active inside transaction
    const candDocRef = refsCol.doc(candidate.refId);
    const candSnap = await tx.get(candDocRef);
    if (candSnap.exists && candSnap.data()?.active === true) {
      tx.update(checksumRef, {
        canonicalDocumentId: candidate.documentId,
        canonicalVersion: candidate.version,
        updatedAt: new Date(getNowMs(deps)).toISOString(),
      });
    }
  });
}

// ─── 1. Initiate Upload (New Document) ──────────────────────────────────────

export async function initiateDocumentUpload(
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<{
  session: ResearchUploadSessionPublic;
  presignedPutUrl: string;
  requiredHeaders: { "Content-Type": string };
}> {
  const actor = deriveActorFromAuthUser(authUser);
  const input = await validateInitiateInput(body, deps);
  await checkDuplicateChecksumPolicy(deps, input.sha256, input.duplicateAcknowledged, input.duplicateReason);

  const nowMs = getNowMs(deps);
  const nowIso = new Date(nowMs).toISOString();
  const sessionId = getUuid(deps);
  const documentId = `doc_${getUuid(deps).replace(/-/g, "").slice(0, 20)}`;
  const stagingKey = buildStagingKey(sessionId, input.originalFilename);
  const presignedExpiresIso = new Date(nowMs + RESEARCH_VAULT_LIMITS.PRESIGNED_PUT_TTL_SECONDS * 1000).toISOString();
  const sessionExpiresIso = new Date(
    nowMs + RESEARCH_VAULT_LIMITS.SESSION_COMPLETION_TTL_SECONDS * 1000
  ).toISOString();

  const presignedPutUrl = await deps.storage.createPresignedPutUrl({
    key: stagingKey,
    contentType: input.contentType,
    contentLength: input.fileSize,
    expiresInSeconds: RESEARCH_VAULT_LIMITS.PRESIGNED_PUT_TTL_SECONDS,
  });

  const sessionRecord = {
    sessionId,
    documentId,
    mode: "NEW_DOCUMENT" as const,
    reservedVersion: 1,
    status: "PENDING_UPLOAD" as const,
    promotionState: "NONE" as const,
    cleanupState: "PENDING_CLEANUP" as const,
    stagingKey,
    sealedKey: null,
    permanentKey: null,
    leaseOwnerAttemptId: null,
    verifyLeaseExpiresAt: null,
    attemptCount: 0,
    presignedUrlExpiresAt: presignedExpiresIso,
    sessionCompletionExpiresAt: sessionExpiresIso,
    declaredFilename: input.originalFilename,
    declaredContentType: input.contentType,
    declaredFileSize: input.fileSize,
    declaredSha256: input.sha256,
    metadataSnapshot: input,
    createdBy: actor,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastError: null,
  };

  await deps.db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(sessionId).set(sessionRecord);

  return {
    session: toPublicSession(sessionRecord),
    presignedPutUrl,
    requiredHeaders: { "Content-Type": input.contentType },
  };
}

// ─── 2. Initiate New Version Upload (Transactional Reservation Lock) ────────

export async function initiateNewVersionUpload(
  documentId: string,
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<{
  session: ResearchUploadSessionPublic;
  presignedPutUrl: string;
  requiredHeaders: { "Content-Type": string };
}> {
  const actor = deriveActorFromAuthUser(authUser);
  if (!documentId || typeof documentId !== "string") {
    throw new ResearchVaultError(400, "INVALID_DOCUMENT_ID", "Valid documentId is required.");
  }

  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const existingSnap = await docRef.get();
  if (!existingSnap.exists) {
    throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
  }
  const existingDoc = existingSnap.data() as ResearchDocumentRecord;

  const contentType = String(body?.contentType || "").trim().toLowerCase();
  if (!isMimeAllowedForCategory(existingDoc.documentCategory, contentType)) {
    throw new ResearchVaultError(
      400,
      "MIME_CATEGORY_MISMATCH",
      `MIME type "${contentType}" is not allowed for category "${existingDoc.documentCategory}".`
    );
  }
  const fileSize = Number(body?.fileSize);
  const overrides = deps.maxByteOverrides ?? getEnvByteOverrides();
  const maxAllowed = getMaxAllowedBytesForUpload(existingDoc.documentCategory, contentType, overrides);
  if (!Number.isInteger(fileSize) || fileSize <= 0 || fileSize > maxAllowed) {
    throw new ResearchVaultError(
      fileSize > maxAllowed ? 413 : 400,
      fileSize > maxAllowed ? "FILE_TOO_LARGE" : "INVALID_FILE_SIZE",
      `fileSize must be between 1 and ${maxAllowed} bytes.`
    );
  }
  if (!isValidSha256Hex(body?.sha256)) {
    throw new ResearchVaultError(400, "INVALID_SHA256", "sha256 must be a 64-char hex digest.");
  }
  const sha256 = String(body.sha256).trim().toLowerCase();
  if (sha256 === existingDoc.sha256) {
    throw new ResearchVaultError(
      409,
      "DUPLICATE_VERSION_BYTES",
      "New version bytes cannot be identical to the current document version."
    );
  }

  const originalFilename = sanitizeVaultFilename(String(body?.originalFilename || existingDoc.originalFilename));
  const duplicateAcknowledged = Boolean(body?.duplicateAcknowledged);
  const duplicateReason = cleanOptionalText(body?.duplicateReason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  await checkDuplicateChecksumPolicy(deps, sha256, duplicateAcknowledged, duplicateReason);

  const nowMs = getNowMs(deps);
  const nowIso = new Date(nowMs).toISOString();
  const sessionId = getUuid(deps);
  const stagingKey = buildStagingKey(sessionId, originalFilename);
  const presignedExpiresIso = new Date(nowMs + RESEARCH_VAULT_LIMITS.PRESIGNED_PUT_TTL_SECONDS * 1000).toISOString();
  const sessionExpiresIso = new Date(
    nowMs + RESEARCH_VAULT_LIMITS.SESSION_COMPLETION_TTL_SECONDS * 1000
  ).toISOString();

  // Reserve version atomically with Firestore transaction lock
  let reservedVersion = 0;
  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
    }
    const current = snap.data() as ResearchDocumentRecord;
    if (current.isDeleted || current.purgeState !== "NONE") {
      throw new ResearchVaultError(
        409,
        "DOCUMENT_LOCKED",
        "Cannot upload a new version to a soft-deleted or purging document."
      );
    }
    if (current.pendingVersionUpload) {
      const pendingExp = Date.parse(current.pendingVersionUpload.expiresAt);
      if (Number.isFinite(pendingExp) && pendingExp > nowMs) {
        throw new ResearchVaultError(
          409,
          "VERSION_RESERVATION_ACTIVE",
          `Version ${current.pendingVersionUpload.reservedVersion} upload is already in progress (session ${current.pendingVersionUpload.sessionId}).`
        );
      }
    }

    reservedVersion = (current.version ?? 1) + 1;
    tx.update(docRef, {
      pendingVersionUpload: {
        sessionId,
        reservedVersion,
        expiresAt: sessionExpiresIso,
      },
      updatedAt: nowIso,
    });
  });

  const presignedPutUrl = await deps.storage.createPresignedPutUrl({
    key: stagingKey,
    contentType,
    contentLength: fileSize,
    expiresInSeconds: RESEARCH_VAULT_LIMITS.PRESIGNED_PUT_TTL_SECONDS,
  });

  const sessionRecord = {
    sessionId,
    documentId,
    mode: "NEW_VERSION" as const,
    reservedVersion,
    status: "PENDING_UPLOAD" as const,
    promotionState: "NONE" as const,
    cleanupState: "PENDING_CLEANUP" as const,
    stagingKey,
    sealedKey: null,
    permanentKey: null,
    leaseOwnerAttemptId: null,
    verifyLeaseExpiresAt: null,
    attemptCount: 0,
    presignedUrlExpiresAt: presignedExpiresIso,
    sessionCompletionExpiresAt: sessionExpiresIso,
    declaredFilename: originalFilename,
    declaredContentType: contentType,
    declaredFileSize: fileSize,
    declaredSha256: sha256,
    metadataSnapshot: {
      duplicateAcknowledged,
      duplicateReason,
      notes: cleanOptionalText(body?.notes, RESEARCH_VAULT_LIMITS.MAX_TEXT_FIELD_LENGTH),
      limitations: cleanOptionalText(body?.limitations, RESEARCH_VAULT_LIMITS.MAX_TEXT_FIELD_LENGTH),
    },
    createdBy: actor,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastError: null,
  };

  await deps.db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(sessionId).set(sessionRecord);

  return {
    session: toPublicSession(sessionRecord),
    presignedPutUrl,
    requiredHeaders: { "Content-Type": contentType },
  };
}

// ─── 3. Complete Upload (Lease -> Seal -> Stream Validate -> Promote -> Commit) ─

export async function completeDocumentUpload(
  sessionId: string,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<{
  document: ResearchDocumentRecord;
  version: ResearchDocumentVersionRecord;
  session: ResearchUploadSessionPublic;
}> {
  const actor = deriveActorFromAuthUser(authUser);
  if (!sessionId || typeof sessionId !== "string") {
    throw new ResearchVaultError(400, "INVALID_SESSION_ID", "Valid sessionId is required.");
  }

  const sessionRef = deps.db.collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS).doc(sessionId);
  const attemptId = getUuid(deps);
  const nowMs = getNowMs(deps);
  const nowIso = new Date(nowMs).toISOString();
  const leaseExpiresIso = new Date(nowMs + RESEARCH_VAULT_LIMITS.VERIFY_LEASE_TTL_SECONDS * 1000).toISOString();

  // Transaction 1: Claim verification lease (NEVER hold tx open during R2 I/O)
  let sessionData: any;
  let alreadyCompleted = false;
  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(sessionRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "SESSION_NOT_FOUND", "Upload session not found.");
    }
    const s = snap.data();

    if (s.status === "COMPLETED") {
      alreadyCompleted = true;
      sessionData = s;
      return;
    }
    if (s.status === "EXPIRED") {
      throw new ResearchVaultError(410, "SESSION_EXPIRED", "Upload session has expired.");
    }

    const sessionExpiryMs = Date.parse(s.sessionCompletionExpiresAt);
    if (Number.isFinite(sessionExpiryMs) && nowMs > sessionExpiryMs) {
      tx.update(sessionRef, {
        status: "EXPIRED",
        updatedAt: nowIso,
        lastError: "Session completion window expired.",
      });
      throw new ResearchVaultError(410, "SESSION_EXPIRED", "Upload session completion window expired.");
    }

    if (s.status === "VERIFYING") {
      const leaseExpMs = s.verifyLeaseExpiresAt ? Date.parse(s.verifyLeaseExpiresAt) : 0;
      if (Number.isFinite(leaseExpMs) && nowMs < leaseExpMs) {
        throw new ResearchVaultError(
          409,
          "VERIFICATION_IN_PROGRESS",
          "Another verification worker currently holds the lease for this upload session."
        );
      }
    }

    const nextAttempt = (s.attemptCount ?? 0) + 1;
    const sealedKey = buildSealedKey(sessionId, attemptId, s.declaredFilename);
    const permanentKey = buildPermanentKey(
      s.documentId,
      s.reservedVersion,
      sessionId,
      attemptId,
      s.declaredFilename
    );

    tx.update(sessionRef, {
      status: "VERIFYING",
      promotionState: "SEALING",
      leaseOwnerAttemptId: attemptId,
      verifyLeaseExpiresAt: leaseExpiresIso,
      attemptCount: nextAttempt,
      sealedKey,
      permanentKey,
      updatedAt: nowIso,
      lastError: null,
    });

    sessionData = {
      ...s,
      status: "VERIFYING",
      promotionState: "SEALING",
      leaseOwnerAttemptId: attemptId,
      verifyLeaseExpiresAt: leaseExpiresIso,
      attemptCount: nextAttempt,
      sealedKey,
      permanentKey,
    };
  });

  if (alreadyCompleted) {
    const docSnap = await deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(sessionData.documentId).get();
    const verSnap = await deps.db
      .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
      .doc(sessionData.documentId)
      .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
      .doc(String(sessionData.reservedVersion))
      .get();
    return {
      document: docSnap.data() as ResearchDocumentRecord,
      version: verSnap.data() as ResearchDocumentVersionRecord,
      session: toPublicSession(sessionData),
    };
  }

  let promotedPermanentKey: string | null = null;
  let commitSucceeded = false;

  const revertSessionPending = async (message: string, failed = false) => {
    try {
      await deps.db.runTransaction(async (tx: any) => {
        const snap = await tx.get(sessionRef);
        if (!snap.exists) return;
        const s = snap.data();
        if (s.leaseOwnerAttemptId !== attemptId) return; // Fencing check
        tx.update(sessionRef, {
          status: failed ? "FAILED" : "PENDING_UPLOAD",
          promotionState: "NONE",
          verifyLeaseExpiresAt: null,
          updatedAt: new Date(getNowMs(deps)).toISOString(),
          lastError: message.slice(0, 400),
        });
      });
    } catch {
      // Preserve error surface
    }
  };

  try {
    // ── Step 4: Seal browser-writable staging object into server-only sealed key ──
    const stagingHead = await deps.storage.headObject(sessionData.stagingKey);
    if (!stagingHead.exists || !stagingHead.etag) {
      await revertSessionPending("Uploaded object not found in staging yet.", false);
      throw new ResearchVaultError(
        404,
        "UPLOAD_NOT_FOUND",
        "No object was found at the staging key yet. Ensure the browser PUT completed and retry."
      );
    }

    const sealedCopy = await deps.storage.copyObjectToSealed({
      sourceKey: sessionData.stagingKey,
      destinationKey: sessionData.sealedKey,
      sourceIfMatchEtag: stagingHead.etag,
    });

    // ── Step 5: Stream-validate sealed object (bounded memory, incremental SHA-256) ──
    const sealedObj = await deps.storage.getObjectStream(sessionData.sealedKey);
    if (!sealedObj) {
      await revertSessionPending("Sealed staging copy could not be retrieved.", true);
      throw new ResearchVaultError(502, "SEALED_OBJECT_MISSING", "Sealed copy could not be retrieved from R2.");
    }

    const overrides = deps.maxByteOverrides ?? getEnvByteOverrides();
    const docCategory: ResearchDocumentCategory =
      sessionData.mode === "NEW_DOCUMENT"
        ? sessionData.metadataSnapshot.documentCategory
        : ((
            await deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(sessionData.documentId).get()
          ).data()?.documentCategory as ResearchDocumentCategory) || "OTHER_PRIMARY_SOURCE";

    const maxAllowed = getMaxAllowedBytesForUpload(docCategory, sessionData.declaredContentType, overrides);
    const validation = await streamValidateObject(sealedObj.stream, maxAllowed);

    if (validation.looksLikeMarkupOrSvg) {
      await revertSessionPending("Rejected SVG/HTML/XML content.", true);
      throw new ResearchVaultError(400, "DISALLOWED_FILE_TYPE", "SVG, HTML, XML, and script files are rejected.");
    }
    if (!validation.detectedMime || validation.detectedMime !== sessionData.declaredContentType) {
      await revertSessionPending(
        `File signature (${validation.detectedMime || "unknown"}) does not match declared Content-Type (${sessionData.declaredContentType}).`,
        true
      );
      throw new ResearchVaultError(
        400,
        "FILE_SIGNATURE_MISMATCH",
        `File content signature (${validation.detectedMime || "unknown"}) does not match declared MIME type "${sessionData.declaredContentType}".`
      );
    }
    if (!isMimeAllowedForCategory(docCategory, validation.detectedMime)) {
      await revertSessionPending("Detected MIME type is disallowed for document category.", true);
      throw new ResearchVaultError(
        400,
        "MIME_CATEGORY_MISMATCH",
        `Detected MIME "${validation.detectedMime}" is not allowed for category "${docCategory}".`
      );
    }
    if (sealedObj.contentType && sealedObj.contentType.split(";")[0].trim().toLowerCase() !== sessionData.declaredContentType) {
      await revertSessionPending(
        `Stored Content-Type "${sealedObj.contentType}" does not match declared "${sessionData.declaredContentType}".`,
        true
      );
      throw new ResearchVaultError(
        400,
        "STORED_CONTENT_TYPE_MISMATCH",
        `Stored object Content-Type "${sealedObj.contentType}" does not match declared "${sessionData.declaredContentType}".`
      );
    }
    if (validation.actualSizeBytes !== sessionData.declaredFileSize) {
      await revertSessionPending(
        `Actual size ${validation.actualSizeBytes} bytes does not match declared ${sessionData.declaredFileSize} bytes.`,
        true
      );
      throw new ResearchVaultError(
        400,
        "FILE_SIZE_MISMATCH",
        `Actual file size (${validation.actualSizeBytes} bytes) does not match declared size (${sessionData.declaredFileSize} bytes).`
      );
    }
    if (validation.actualSha256 !== sessionData.declaredSha256) {
      await revertSessionPending("SHA-256 checksum mismatch.", true);
      throw new ResearchVaultError(
        400,
        "SHA256_MISMATCH",
        "Computed SHA-256 of the uploaded object does not match the declared SHA-256."
      );
    }
    if (validation.detectedMime === "application/pdf" && !validation.pdfHasEofMarker) {
      await revertSessionPending("PDF missing %%EOF marker within trailing 2048 bytes.", true);
      throw new ResearchVaultError(
        400,
        "INVALID_PDF_STRUCTURE",
        "Uploaded PDF is missing a valid %%EOF trailer marker within the final 2048 bytes."
      );
    }

    // Fenced checkpoint before R2 promotion
    await deps.db.runTransaction(async (tx: any) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists) throw new ResearchVaultError(404, "SESSION_NOT_FOUND", "Upload session missing.");
      const s = snap.data();
      if (s.leaseOwnerAttemptId !== attemptId || s.status !== "VERIFYING") {
        throw new ResearchVaultError(409, "STALE_LEASE", "Verification lease was superseded by another worker.");
      }
      tx.update(sessionRef, {
        promotionState: "PROMOTING",
        updatedAt: new Date(getNowMs(deps)).toISOString(),
      });
    });

    // ── Step 6: Promote sealed -> unique permanent key using cf-copy-destination-if-none-match: * ──
    await deps.storage.copySealedToPermanentConditional({
      sourceKey: sessionData.sealedKey,
      destinationKey: sessionData.permanentKey,
      sourceIfMatchEtag: sealedObj.etag || sealedCopy.etag,
    });
    promotedPermanentKey = sessionData.permanentKey;

    // Verify permanent object existence, size, and integrity
    const permObj = await deps.storage.getObjectStream(sessionData.permanentKey);
    if (!permObj) {
      throw new ResearchVaultError(502, "PERMANENT_VERIFY_FAILED", "Promoted permanent object could not be read back.");
    }
    const permValidation = await streamValidateObject(permObj.stream, maxAllowed);
    if (
      permValidation.actualSizeBytes !== validation.actualSizeBytes ||
      permValidation.actualSha256 !== validation.actualSha256
    ) {
      throw new ResearchVaultError(
        502,
        "PERMANENT_INTEGRITY_MISMATCH",
        "Permanent object integrity verification failed after promotion."
      );
    }

    // ── Step 7: Fenced Firestore Transaction 2 (Commit metadata, version, checksum, audit, session) ──
    const commitIso = new Date(getNowMs(deps)).toISOString();
    const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(sessionData.documentId);
    const versionRef = docRef
      .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
      .doc(String(sessionData.reservedVersion));
    const checksumRef = deps.db
      .collection(RESEARCH_COLLECTIONS.CHECKSUMS)
      .doc(validation.actualSha256);
    const checksumRefDocId = `${sessionData.documentId}_v${sessionData.reservedVersion}`;
    const checksumSubRef = checksumRef
      .collection(RESEARCH_COLLECTIONS.CHECKSUM_REFS_SUB)
      .doc(checksumRefDocId);

    let committedDoc!: ResearchDocumentRecord;
    let committedVersion!: ResearchDocumentVersionRecord;

    await deps.db.runTransaction(async (tx: any) => {
      const freshSessionSnap = await tx.get(sessionRef);
      if (!freshSessionSnap.exists) {
        throw new ResearchVaultError(404, "SESSION_NOT_FOUND", "Upload session missing during commit.");
      }
      const freshSession = freshSessionSnap.data();
      if (freshSession.leaseOwnerAttemptId !== attemptId || freshSession.status !== "VERIFYING") {
        throw new ResearchVaultError(409, "STALE_LEASE", "Verification lease lost before Firestore commit.");
      }

      const existingDocSnap = await tx.get(docRef);
      const existingChecksumSnap = await tx.get(checksumRef);
      const existingSubRefSnap = await tx.get(checksumSubRef);

      const downloadOnly = validation.detectedMime === "image/tiff";

      if (sessionData.mode === "NEW_DOCUMENT") {
        const meta = sessionData.metadataSnapshot as ValidatedInitiateInput;
        committedDoc = {
          documentId: sessionData.documentId,
          institutionId: meta.institutionId,
          institutionName: meta.institutionName,
          documentScope: meta.documentScope,
          coveredInstitutionIds: meta.coveredInstitutionIds,
          academicSession: meta.academicSession,
          coveredAcademicSessions: meta.coveredAcademicSessions,
          documentCategory: meta.documentCategory,
          title: meta.title,
          originalFilename: meta.originalFilename,
          contentType: meta.contentType,
          fileSize: validation.actualSizeBytes,
          sha256: validation.actualSha256,
          storageKey: sessionData.permanentKey,
          sourceTier: meta.sourceTier,
          verificationStatus: "PENDING",
          verificationReason: null,
          verifiedBy: null,
          verifiedAt: null,
          publicationDate: meta.publicationDate,
          statisticalReportingPeriod: meta.statisticalReportingPeriod,
          sourceUrl: meta.sourceUrl,
          offlineProvenance: meta.offlineProvenance,
          publisher: meta.publisher,
          uploadedBy: sessionData.createdBy,
          uploadedAt: commitIso,
          updatedAt: commitIso,
          version: 1,
          extractionStatus: "NOT_STARTED",
          extractedTextReference: null,
          notes: meta.notes,
          limitations: meta.limitations,
          isDeleted: false,
          deletedAt: null,
          deletedBy: null,
          purgeState: "NONE",
          checksumSyncState: "SYNCED",
          evidenceLinkCount: 0,
          downloadOnly,
          pendingVersionUpload: null,
          searchTokens: buildSearchTokens([
            meta.title,
            meta.institutionName,
            meta.institutionId,
            meta.publisher,
            meta.originalFilename,
            meta.academicSession,
            meta.documentCategory,
          ]),
        };

        committedVersion = {
          documentId: sessionData.documentId,
          version: 1,
          storageKey: sessionData.permanentKey,
          sha256: validation.actualSha256,
          originalFilename: meta.originalFilename,
          contentType: meta.contentType,
          fileSize: validation.actualSizeBytes,
          uploadedAt: commitIso,
          uploadedBy: sessionData.createdBy,
          sessionId,
          attemptId,
          extractionStatus: "NOT_STARTED",
          extractedTextReference: null,
          sourceTier: meta.sourceTier,
          verificationStatus: "PENDING",
          verificationReason: null,
          verifiedBy: null,
          verifiedAt: null,
          downloadOnly,
          duplicateAcknowledged: meta.duplicateAcknowledged,
          duplicateReason: meta.duplicateReason,
          isPurged: false,
          purgedAt: null,
        };

        tx.set(docRef, committedDoc);
      } else {
        if (!existingDocSnap.exists) {
          throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Target document no longer exists.");
        }
        const prev = existingDocSnap.data() as ResearchDocumentRecord;
        if (prev.isDeleted || prev.purgeState !== "NONE") {
          throw new ResearchVaultError(409, "DOCUMENT_LOCKED", "Target document is deleted or purging.");
        }
        if (prev.sha256 === validation.actualSha256) {
          throw new ResearchVaultError(
            409,
            "DUPLICATE_VERSION_BYTES",
            "New version bytes match the current committed version."
          );
        }

        const snapMeta = sessionData.metadataSnapshot || {};
        committedVersion = {
          documentId: sessionData.documentId,
          version: sessionData.reservedVersion,
          storageKey: sessionData.permanentKey,
          sha256: validation.actualSha256,
          originalFilename: sessionData.declaredFilename,
          contentType: sessionData.declaredContentType,
          fileSize: validation.actualSizeBytes,
          uploadedAt: commitIso,
          uploadedBy: sessionData.createdBy,
          sessionId,
          attemptId,
          extractionStatus: "NOT_STARTED",
          extractedTextReference: null,
          sourceTier: prev.sourceTier,
          verificationStatus: "PENDING", // New version ALWAYS starts PENDING
          verificationReason: null,
          verifiedBy: null,
          verifiedAt: null,
          downloadOnly,
          duplicateAcknowledged: Boolean(snapMeta.duplicateAcknowledged),
          duplicateReason: snapMeta.duplicateReason ?? null,
          isPurged: false,
          purgedAt: null,
        };

        committedDoc = {
          ...prev,
          originalFilename: sessionData.declaredFilename,
          contentType: sessionData.declaredContentType,
          fileSize: validation.actualSizeBytes,
          sha256: validation.actualSha256,
          storageKey: sessionData.permanentKey,
          version: sessionData.reservedVersion,
          verificationStatus: "PENDING",
          verificationReason: null,
          verifiedBy: null,
          verifiedAt: null,
          uploadedBy: sessionData.createdBy,
          uploadedAt: commitIso,
          updatedAt: commitIso,
          downloadOnly,
          pendingVersionUpload: null,
          notes: snapMeta.notes ?? prev.notes,
          limitations: snapMeta.limitations ?? prev.limitations,
          searchTokens: buildSearchTokens([
            prev.title,
            prev.institutionName,
            prev.institutionId,
            prev.publisher,
            sessionData.declaredFilename,
            prev.academicSession,
            prev.documentCategory,
          ]),
        };

        tx.set(docRef, committedDoc);
      }

      tx.set(versionRef, committedVersion);

      // Update bounded checksum aggregate + subcollection reference
      if (!existingSubRefSnap.exists) {
        if (!existingChecksumSnap.exists) {
          const newAgg: ResearchChecksumRecord = {
            sha256: validation.actualSha256,
            activeCount: 1,
            totalCount: 1,
            purgedCount: 0,
            canonicalDocumentId: committedDoc.documentId,
            canonicalVersion: committedVersion.version,
            firstSeenAt: commitIso,
            updatedAt: commitIso,
          };
          tx.set(checksumRef, newAgg);
        } else {
          const prevAgg = existingChecksumSnap.data() as ResearchChecksumRecord;
          const nextActive = (prevAgg.activeCount ?? 0) + 1;
          const nextTotal = (prevAgg.totalCount ?? 0) + 1;
          tx.update(checksumRef, {
            activeCount: nextActive,
            totalCount: nextTotal,
            canonicalDocumentId: prevAgg.canonicalDocumentId ?? committedDoc.documentId,
            canonicalVersion: prevAgg.canonicalVersion ?? committedVersion.version,
            updatedAt: commitIso,
          });
        }

        const newRefDoc: ResearchChecksumReferenceRecord = {
          refId: checksumRefDocId,
          sha256: validation.actualSha256,
          documentId: committedDoc.documentId,
          version: committedVersion.version,
          institutionId: committedDoc.institutionId,
          academicSession: committedDoc.academicSession,
          active: true,
          opStatus: "ACTIVE",
          duplicateAcknowledged: Boolean(committedVersion.duplicateAcknowledged),
          duplicateReason: committedVersion.duplicateReason ?? null,
          createdAt: commitIso,
          updatedAt: commitIso,
        };
        tx.set(checksumSubRef, newRefDoc);
      }

      // Immutable audit entry
      const auditDoc = buildAuditDoc(deps, {
        action: sessionData.mode === "NEW_DOCUMENT" ? "DOCUMENT_UPLOADED" : "VERSION_UPLOADED",
        documentId: committedDoc.documentId,
        version: committedVersion.version,
        sessionId,
        actor,
        previousState: null,
        nextState: {
          title: committedDoc.title,
          institutionId: committedDoc.institutionId,
          academicSession: committedDoc.academicSession,
          sourceTier: committedDoc.sourceTier,
          verificationStatus: committedDoc.verificationStatus,
          sha256: committedVersion.sha256,
          fileSize: committedVersion.fileSize,
          storageKey: committedVersion.storageKey,
        },
        reason: committedVersion.duplicateReason ?? null,
      });
      tx.set(deps.db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).doc(auditDoc.auditId), auditDoc);

      tx.update(sessionRef, {
        status: "COMPLETED",
        promotionState: "PERMANENT_VERIFIED",
        cleanupState: "PENDING_CLEANUP",
        verifyLeaseExpiresAt: null,
        updatedAt: commitIso,
        lastError: null,
      });
    });

    commitSucceeded = true;

    // Best-effort immediate cleanup of sealed/staging only after commit succeeds
    try {
      await deps.storage.deleteObject(sessionData.sealedKey);
      await deps.storage.deleteObject(sessionData.stagingKey);
      await sessionRef.update({
        cleanupState: "CLEANED",
        updatedAt: new Date(getNowMs(deps)).toISOString(),
      });
    } catch {
      // Leave cleanupState = 'PENDING_CLEANUP' for deterministic scheduled sweep
    }

    const updatedSessionSnap = await sessionRef.get();
    return {
      document: committedDoc,
      version: committedVersion,
      session: toPublicSession(updatedSessionSnap.data() || { ...sessionData, status: "COMPLETED" }),
    };
  } catch (err: any) {
    // Compensating cleanup ONLY if permanent object was written by this attempt and Tx 2 did not commit
    if (promotedPermanentKey && !commitSucceeded) {
      try {
        await deps.storage.deleteObject(promotedPermanentKey);
      } catch {
        // Keep session info intact so ops/cleanup can retry safely
      }
      await revertSessionPending(err?.message || "Metadata commit failed after promotion.", true);
    } else if (!(err instanceof ResearchVaultError)) {
      await revertSessionPending(err?.message || "Upload completion failed.", true);
    }
    throw err;
  }
}

// ─── 4. List & Search Documents (Bounded Scan <= 300, Cursor Pagination) ─────

export async function listResearchDocuments(
  queryParams: Record<string, any>,
  deps: ResearchVaultDeps
): Promise<ResearchListResponse> {
  const limit = Math.max(1, Math.min(50, Number(queryParams.limit) || 20));
  const includeDeleted = queryParams.includeDeleted === "true" || queryParams.includeDeleted === true;
  const isDeletedFilter = includeDeleted ? true : false;
  const onlyDeleted = queryParams.onlyDeleted === "true" || queryParams.onlyDeleted === true;

  const institutionId = cleanOptionalText(queryParams.institutionId, 80)?.toLowerCase() ?? null;
  const academicSession = cleanOptionalText(queryParams.academicSession, 20) ?? null;
  const sourceTier = cleanOptionalText(queryParams.sourceTier, 40)?.toUpperCase() ?? null;
  const verificationStatus = cleanOptionalText(queryParams.verificationStatus, 20)?.toUpperCase() ?? null;
  const documentCategory = cleanOptionalText(queryParams.documentCategory, 40)?.toUpperCase() ?? null;
  const searchRaw = cleanOptionalText(queryParams.q, 100)?.toLowerCase() ?? null;
  const searchToken = searchRaw
    ? searchRaw
        .replace(/[^a-z0-9]+/g, " ")
        .trim()
        .split(/\s+/)
        .find((w) => w.length >= 2) ?? null
    : null;

  let q: any = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS);
  if (!includeDeleted || onlyDeleted) {
    q = q.where("isDeleted", "==", onlyDeleted ? true : isDeletedFilter);
  }

  // Apply at most ONE primary indexed equality/array-contains filter to match firestore.indexes.json
  let primaryFilterUsed = "";
  if (searchToken) {
    q = q.where("searchTokens", "array-contains", searchToken);
    primaryFilterUsed = "searchTokens";
  } else if (institutionId) {
    q = q.where("institutionId", "==", institutionId);
    primaryFilterUsed = "institutionId";
  } else if (academicSession) {
    q = q.where("academicSession", "==", academicSession);
    primaryFilterUsed = "academicSession";
  } else if (sourceTier) {
    q = q.where("sourceTier", "==", sourceTier);
    primaryFilterUsed = "sourceTier";
  } else if (verificationStatus) {
    q = q.where("verificationStatus", "==", verificationStatus);
    primaryFilterUsed = "verificationStatus";
  }

  q = q.orderBy("uploadedAt", "desc").orderBy("__name__", "desc");

  if (typeof queryParams.cursor === "string" && queryParams.cursor.trim()) {
    try {
      const parsed = JSON.parse(Buffer.from(queryParams.cursor.trim(), "base64url").toString("utf8"));
      if (parsed?.uploadedAt && parsed?.documentId) {
        q = q.startAfter(parsed.uploadedAt, parsed.documentId);
      }
    } catch {
      throw new ResearchVaultError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
    }
  }

  const maxScan = RESEARCH_VAULT_LIMITS.MAX_LIST_SCAN_DOCS;
  const batchSnap = await q.limit(maxScan + 1).get();
  const rawDocs: ResearchDocumentRecord[] = [];
  batchSnap.forEach((d: any) => rawDocs.push(d.data() as ResearchDocumentRecord));

  const hasMoreInDb = rawDocs.length > maxScan;
  const toScan = hasMoreInDb ? rawDocs.slice(0, maxScan) : rawDocs;

  const items: ResearchDocumentRecord[] = [];
  let lastScanned: ResearchDocumentRecord | null = null;
  let hasMore = false;

  for (let i = 0; i < toScan.length; i++) {
    const doc = toScan[i];
    lastScanned = doc;

    if (onlyDeleted && !doc.isDeleted) continue;
    if (!includeDeleted && !onlyDeleted && doc.isDeleted) continue;
    if (institutionId && primaryFilterUsed !== "institutionId") {
      if (doc.institutionId !== institutionId && !doc.coveredInstitutionIds?.includes(institutionId)) {
        continue;
      }
    }
    if (academicSession && primaryFilterUsed !== "academicSession") {
      if (doc.academicSession !== academicSession && !doc.coveredAcademicSessions?.includes(academicSession)) {
        continue;
      }
    }
    if (sourceTier && primaryFilterUsed !== "sourceTier" && doc.sourceTier !== sourceTier) continue;
    if (verificationStatus && primaryFilterUsed !== "verificationStatus" && doc.verificationStatus !== verificationStatus) {
      continue;
    }
    if (documentCategory && doc.documentCategory !== documentCategory) continue;
    if (searchRaw) {
      const haystack = `${doc.title} ${doc.institutionName} ${doc.institutionId} ${doc.publisher || ""} ${doc.originalFilename}`.toLowerCase();
      if (!haystack.includes(searchRaw)) continue;
    }

    items.push(doc);
    if (items.length >= limit) {
      hasMore = i < toScan.length - 1 || hasMoreInDb;
      break;
    }
  }

  if (items.length < limit && hasMoreInDb) {
    hasMore = true;
  }

  const nextCursor =
    hasMore && lastScanned
      ? Buffer.from(
          JSON.stringify({ uploadedAt: lastScanned.uploadedAt, documentId: lastScanned.documentId }),
          "utf8"
        ).toString("base64url")
      : null;

  return {
    items,
    nextCursor,
    hasMore,
    scannedCount: toScan.length,
    scanLimitReached: hasMoreInDb && items.length < limit,
  };
}

// ─── 5. Retrieve Document + Version History + Audit Logs ────────────────────

export async function getResearchDocumentDetail(
  documentId: string,
  deps: ResearchVaultDeps
): Promise<{
  document: ResearchDocumentRecord;
  versions: ResearchDocumentVersionRecord[];
  auditLogs: ResearchAuditLogRecord[];
}> {
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const docSnap = await docRef.get();
  if (!docSnap.exists) {
    throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
  }
  const versionsSnap = await docRef
    .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
    .orderBy("version", "desc")
    .limit(50)
    .get();
  const versions: ResearchDocumentVersionRecord[] = [];
  versionsSnap.forEach((v: any) => versions.push(v.data() as ResearchDocumentVersionRecord));

  const auditSnap = await deps.db
    .collection(RESEARCH_COLLECTIONS.AUDIT_LOGS)
    .where("documentId", "==", documentId)
    .orderBy("timestamp", "desc")
    .limit(50)
    .get();
  const auditLogs: ResearchAuditLogRecord[] = [];
  auditSnap.forEach((a: any) => auditLogs.push(a.data() as ResearchAuditLogRecord));

  return {
    document: docSnap.data() as ResearchDocumentRecord,
    versions,
    auditLogs,
  };
}

// ─── 6. Update Metadata & Source Classification ─────────────────────────────

export async function updateResearchDocumentMetadata(
  documentId: string,
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<ResearchDocumentRecord> {
  const actor = deriveActorFromAuthUser(authUser);
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const nowIso = new Date(getNowMs(deps)).toISOString();

  let updatedDoc!: ResearchDocumentRecord;

  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
    }
    const prev = snap.data() as ResearchDocumentRecord;
    if (prev.purgeState !== "NONE") {
      throw new ResearchVaultError(409, "DOCUMENT_PURGING", "Cannot edit a document undergoing purge.");
    }

    const title = body.title !== undefined
      ? cleanOptionalText(body.title, RESEARCH_VAULT_LIMITS.MAX_TITLE_LENGTH)
      : prev.title;
    if (!title || title.length < 3) {
      throw new ResearchVaultError(400, "INVALID_TITLE", "title must be at least 3 characters.");
    }

    let sourceTier = prev.sourceTier;
    if (body.sourceTier !== undefined) {
      const nextTier = String(body.sourceTier).toUpperCase() as ResearchSourceTier;
      if (!RESEARCH_SOURCE_TIERS.includes(nextTier)) {
        throw new ResearchVaultError(400, "INVALID_SOURCE_TIER", `Invalid sourceTier: ${body.sourceTier}`);
      }
      sourceTier = nextTier;
    }

    const sourceTierChanged = sourceTier !== prev.sourceTier;
    const urlCheck = body.sourceUrl !== undefined ? validateSourceUrl(body.sourceUrl) : { valid: true, normalized: prev.sourceUrl };
    if (!urlCheck.valid) {
      throw new ResearchVaultError(400, "INVALID_SOURCE_URL", urlCheck.error || "Invalid sourceUrl.");
    }
    const sourceUrl = urlCheck.normalized ?? null;
    const offlineProvenance =
      body.offlineProvenance !== undefined
        ? cleanOptionalText(body.offlineProvenance, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH)
        : prev.offlineProvenance;
    const publisher =
      body.publisher !== undefined
        ? cleanOptionalText(body.publisher, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH)
        : prev.publisher;
    const publicationDate =
      body.publicationDate !== undefined
        ? cleanOptionalText(body.publicationDate, 40)
        : prev.publicationDate;
    if (publicationDate && !isValidIsoDateString(publicationDate)) {
      throw new ResearchVaultError(400, "INVALID_PUBLICATION_DATE", "publicationDate must be YYYY-MM-DD.");
    }
    const statisticalReportingPeriod =
      body.statisticalReportingPeriod !== undefined
        ? cleanOptionalText(body.statisticalReportingPeriod, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH)
        : prev.statisticalReportingPeriod;
    const notes =
      body.notes !== undefined
        ? cleanOptionalText(body.notes, RESEARCH_VAULT_LIMITS.MAX_TEXT_FIELD_LENGTH)
        : prev.notes;
    const limitations =
      body.limitations !== undefined
        ? cleanOptionalText(body.limitations, RESEARCH_VAULT_LIMITS.MAX_TEXT_FIELD_LENGTH)
        : prev.limitations;

    // Rule 5: Changing source tier ALWAYS resets verificationStatus to PENDING
    const verificationStatus: ResearchVerificationStatus = sourceTierChanged
      ? "PENDING"
      : prev.verificationStatus;
    const verificationReason = sourceTierChanged ? null : prev.verificationReason;
    const verifiedBy = sourceTierChanged ? null : prev.verifiedBy;
    const verifiedAt = sourceTierChanged ? null : prev.verifiedAt;

    const transitionCheck = validateClassificationTransition({
      sourceTier,
      verificationStatus,
      sourceUrl,
      offlineProvenance,
      publisher,
      publicationDate,
      verificationReason,
    });
    if (!transitionCheck.valid) {
      throw new ResearchVaultError(400, "CLASSIFICATION_INVALID", transitionCheck.error || "Invalid classification.");
    }

    updatedDoc = {
      ...prev,
      title,
      sourceTier,
      verificationStatus,
      verificationReason,
      verifiedBy,
      verifiedAt,
      sourceUrl,
      offlineProvenance,
      publisher,
      publicationDate,
      statisticalReportingPeriod,
      notes,
      limitations,
      updatedAt: nowIso,
      searchTokens: buildSearchTokens([
        title,
        prev.institutionName,
        prev.institutionId,
        publisher,
        prev.originalFilename,
        prev.academicSession,
        prev.documentCategory,
      ]),
    };

    tx.set(docRef, updatedDoc);

    const versionRef = docRef.collection(RESEARCH_COLLECTIONS.VERSIONS_SUB).doc(String(prev.version));
    if (sourceTierChanged) {
      tx.update(versionRef, {
        sourceTier,
        verificationStatus: "PENDING",
        verificationReason: null,
        verifiedBy: null,
        verifiedAt: null,
      });
    }

    const auditDoc = buildAuditDoc(deps, {
      action: sourceTierChanged ? "CLASSIFICATION_CHANGED" : "METADATA_UPDATED",
      documentId,
      version: prev.version,
      sessionId: null,
      actor,
      previousState: {
        title: prev.title,
        sourceTier: prev.sourceTier,
        verificationStatus: prev.verificationStatus,
        sourceUrl: prev.sourceUrl,
        publisher: prev.publisher,
        publicationDate: prev.publicationDate,
      },
      nextState: {
        title: updatedDoc.title,
        sourceTier: updatedDoc.sourceTier,
        verificationStatus: updatedDoc.verificationStatus,
        sourceUrl: updatedDoc.sourceUrl,
        publisher: updatedDoc.publisher,
        publicationDate: updatedDoc.publicationDate,
      },
      reason: cleanOptionalText(body.reason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH),
    });
    tx.set(deps.db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).doc(auditDoc.auditId), auditDoc);
  });

  return updatedDoc;
}

// ─── 7. Update Verification Status ──────────────────────────────────────────

export async function updateResearchDocumentVerification(
  documentId: string,
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<ResearchDocumentRecord> {
  const actor = deriveActorFromAuthUser(authUser);
  const nextStatus = String(body?.verificationStatus || "").toUpperCase() as ResearchVerificationStatus;
  if (!RESEARCH_VERIFICATION_STATUSES.includes(nextStatus)) {
    throw new ResearchVaultError(400, "INVALID_VERIFICATION_STATUS", `Invalid verificationStatus: ${body?.verificationStatus}`);
  }

  const reason = cleanOptionalText(body?.verificationReason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const nowIso = new Date(getNowMs(deps)).toISOString();

  let updatedDoc!: ResearchDocumentRecord;
  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
    }
    const prev = snap.data() as ResearchDocumentRecord;
    if (prev.isDeleted || prev.purgeState !== "NONE") {
      throw new ResearchVaultError(409, "DOCUMENT_LOCKED", "Cannot verify a deleted or purging document.");
    }

    const check = validateClassificationTransition({
      sourceTier: prev.sourceTier,
      verificationStatus: nextStatus,
      sourceUrl: prev.sourceUrl,
      offlineProvenance: prev.offlineProvenance,
      publisher: prev.publisher,
      publicationDate: prev.publicationDate,
      verificationReason: reason,
    });
    if (!check.valid) {
      throw new ResearchVaultError(400, "VERIFICATION_RULE_VIOLATION", check.error || "Transition rejected.");
    }

    const verifiedBy = nextStatus === "VERIFIED" ? actor : null;
    const verifiedAt = nextStatus === "VERIFIED" ? nowIso : null;

    updatedDoc = {
      ...prev,
      verificationStatus: nextStatus,
      verificationReason: reason,
      verifiedBy,
      verifiedAt,
      updatedAt: nowIso,
    };

    tx.set(docRef, updatedDoc);
    tx.update(docRef.collection(RESEARCH_COLLECTIONS.VERSIONS_SUB).doc(String(prev.version)), {
      verificationStatus: nextStatus,
      verificationReason: reason,
      verifiedBy,
      verifiedAt,
    });

    const auditDoc = buildAuditDoc(deps, {
      action: "VERIFICATION_UPDATED",
      documentId,
      version: prev.version,
      sessionId: null,
      actor,
      previousState: {
        sourceTier: prev.sourceTier,
        verificationStatus: prev.verificationStatus,
        verificationReason: prev.verificationReason,
      },
      nextState: {
        sourceTier: updatedDoc.sourceTier,
        verificationStatus: updatedDoc.verificationStatus,
        verificationReason: updatedDoc.verificationReason,
      },
      reason,
    });
    tx.set(deps.db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).doc(auditDoc.auditId), auditDoc);
  });

  return updatedDoc;
}

// ─── 8. Negotiate Access & Stream Small Files ───────────────────────────────

export async function negotiateDocumentAccess(
  documentId: string,
  options: { version?: number; intent?: "preview" | "download" },
  authUser: any,
  deps: ResearchVaultDeps
): Promise<ResearchDocumentAccessResponse> {
  deriveActorFromAuthUser(authUser);

  const docSnap = await deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId).get();
  if (!docSnap.exists) {
    throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
  }
  const doc = docSnap.data() as ResearchDocumentRecord;
  if (doc.purgeState === "PURGED") {
    throw new ResearchVaultError(410, "DOCUMENT_PURGED", "Document has been permanently purged.");
  }

  const targetVersion = options.version && options.version > 0 ? Math.floor(options.version) : doc.version;
  const verSnap = await deps.db
    .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
    .doc(documentId)
    .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
    .doc(String(targetVersion))
    .get();
  if (!verSnap.exists) {
    throw new ResearchVaultError(404, "VERSION_NOT_FOUND", `Version ${targetVersion} not found.`);
  }
  const ver = verSnap.data() as ResearchDocumentVersionRecord;
  if (ver.isPurged) {
    throw new ResearchVaultError(410, "VERSION_PURGED", `Version ${targetVersion} has been permanently purged.`);
  }

  const downloadOnly = ver.contentType === "image/tiff" || ver.downloadOnly;
  const effectiveIntent = downloadOnly || options.intent === "download" ? "download" : "preview";
  const safeName = sanitizeContentDispositionFilename(ver.originalFilename);
  const disposition = `${effectiveIntent === "download" ? "attachment" : "inline"}; filename="${safeName}"`;

  if (ver.fileSize <= RESEARCH_VAULT_LIMITS.STREAM_ACCESS_MAX_BYTES) {
    return {
      documentId,
      version: targetVersion,
      mode: "stream",
      contentType: ver.contentType,
      originalFilename: ver.originalFilename,
      fileSize: ver.fileSize,
      downloadOnly,
      url: `/api/admin/research/documents/${encodeURIComponent(documentId)}/file?version=${targetVersion}&intent=${effectiveIntent}`,
      note: downloadOnly
        ? "Archival TIFF — download original to view."
        : "Authenticated backend stream response.",
    };
  }

  const signedGetUrl = await deps.storage.createPresignedGetUrl({
    key: ver.storageKey,
    contentType: ver.contentType,
    disposition,
    expiresInSeconds: RESEARCH_VAULT_LIMITS.PRESIGNED_GET_TTL_SECONDS,
  });

  return {
    documentId,
    version: targetVersion,
    mode: "presigned_get",
    contentType: ver.contentType,
    originalFilename: ver.originalFilename,
    fileSize: ver.fileSize,
    downloadOnly,
    url: signedGetUrl,
    expiresInSeconds: RESEARCH_VAULT_LIMITS.PRESIGNED_GET_TTL_SECONDS,
    note: "Short-lived presigned GET URL (reusable until expiry; not single-use).",
  };
}

export async function getDocumentFileStream(
  documentId: string,
  options: { version?: number; intent?: "preview" | "download" },
  authUser: any,
  deps: ResearchVaultDeps
): Promise<{
  stream: Readable;
  contentType: ResearchAllowedMimeType;
  contentLength: number;
  disposition: string;
}> {
  deriveActorFromAuthUser(authUser);

  const docSnap = await deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId).get();
  if (!docSnap.exists) {
    throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
  }
  const doc = docSnap.data() as ResearchDocumentRecord;
  const targetVersion = options.version && options.version > 0 ? Math.floor(options.version) : doc.version;
  const verSnap = await deps.db
    .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
    .doc(documentId)
    .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
    .doc(String(targetVersion))
    .get();
  if (!verSnap.exists) {
    throw new ResearchVaultError(404, "VERSION_NOT_FOUND", `Version ${targetVersion} not found.`);
  }
  const ver = verSnap.data() as ResearchDocumentVersionRecord;
  if (ver.isPurged) {
    throw new ResearchVaultError(410, "VERSION_PURGED", `Version ${targetVersion} has been purged.`);
  }
  if (ver.fileSize > RESEARCH_VAULT_LIMITS.STREAM_ACCESS_MAX_BYTES) {
    throw new ResearchVaultError(
      413,
      "USE_PRESIGNED_ACCESS",
      "File exceeds 4 MiB buffered proxy cap. Request a short-lived presigned GET URL via /access."
    );
  }

  const obj = await deps.storage.getObjectStream(ver.storageKey);
  if (!obj) {
    throw new ResearchVaultError(404, "R2_OBJECT_MISSING", "Original archival object could not be found in R2.");
  }

  const downloadOnly = ver.contentType === "image/tiff" || ver.downloadOnly;
  const effectiveIntent = downloadOnly || options.intent === "download" ? "download" : "preview";
  const safeName = sanitizeContentDispositionFilename(ver.originalFilename);

  return {
    stream: obj.stream,
    contentType: ver.contentType,
    contentLength: ver.fileSize,
    disposition: `${effectiveIntent === "download" ? "attachment" : "inline"}; filename="${safeName}"`,
  };
}

// ─── 9. Soft Delete, Restore & Retryable Hard Purge ─────────────────────────

async function syncDocumentChecksumRefs(
  deps: ResearchVaultDeps,
  documentId: string,
  targetOp: "DEACTIVATE" | "RESTORE" | "PURGE"
): Promise<{ processed: number; fullySynced: boolean }> {
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const pageSize = RESEARCH_VAULT_LIMITS.MAX_PURGE_PAGE_SIZE;
  const affectedChecksums = new Set<string>();
  const nowIso = new Date(getNowMs(deps)).toISOString();

  let processed = 0;
  let lastVersionCursor: number | null = null;
  let fullySynced = false;

  for (let page = 0; page < 100; page++) {
    let q: any = docRef
      .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
      .orderBy("version", "asc")
      .limit(pageSize);
    if (lastVersionCursor !== null) {
      q = q.startAfter(lastVersionCursor);
    }

    const versionsSnap = await q.get();
    const versions: ResearchDocumentVersionRecord[] = [];
    versionsSnap.forEach((v: any) => versions.push(v.data() as ResearchDocumentVersionRecord));

    if (versions.length === 0) {
      fullySynced = true;
      break;
    }

    for (const ver of versions) {
      const checksumRef = deps.db.collection(RESEARCH_COLLECTIONS.CHECKSUMS).doc(ver.sha256);
      const refId = `${documentId}_v${ver.version}`;
      const subRef = checksumRef.collection(RESEARCH_COLLECTIONS.CHECKSUM_REFS_SUB).doc(refId);

      await deps.db.runTransaction(async (tx: any) => {
        const aggSnap = await tx.get(checksumRef);
        const subSnap = await tx.get(subRef);
        if (!aggSnap.exists || !subSnap.exists) return;

        const agg = aggSnap.data() as ResearchChecksumRecord;
        const refData = subSnap.data() as ResearchChecksumReferenceRecord;

        if (targetOp === "DEACTIVATE") {
          if (refData.active === true && refData.opStatus === "ACTIVE") {
            const nextActive = Math.max(0, (agg.activeCount ?? 1) - 1);
            tx.update(checksumRef, {
              activeCount: nextActive,
              ...(agg.canonicalDocumentId === documentId && agg.canonicalVersion === ver.version
                ? { canonicalDocumentId: null, canonicalVersion: null }
                : {}),
              updatedAt: nowIso,
            });
            tx.update(subRef, { active: false, opStatus: "DEACTIVATED", updatedAt: nowIso });
            affectedChecksums.add(ver.sha256);
          }
        } else if (targetOp === "RESTORE") {
          if (refData.active === false && refData.opStatus === "DEACTIVATED") {
            const nextActive = (agg.activeCount ?? 0) + 1;
            tx.update(checksumRef, {
              activeCount: nextActive,
              canonicalDocumentId: agg.canonicalDocumentId ?? documentId,
              canonicalVersion: agg.canonicalVersion ?? ver.version,
              updatedAt: nowIso,
            });
            tx.update(subRef, { active: true, opStatus: "ACTIVE", updatedAt: nowIso });
            affectedChecksums.add(ver.sha256);
          }
        } else if (targetOp === "PURGE") {
          if (refData.opStatus !== "PURGED") {
            const wasActive = refData.active === true;
            const nextActive = wasActive ? Math.max(0, (agg.activeCount ?? 1) - 1) : agg.activeCount ?? 0;
            const nextPurged = (agg.purgedCount ?? 0) + 1;
            // NEVER decrement totalCount!
            tx.update(checksumRef, {
              activeCount: nextActive,
              purgedCount: nextPurged,
              ...(agg.canonicalDocumentId === documentId && agg.canonicalVersion === ver.version
                ? { canonicalDocumentId: null, canonicalVersion: null }
                : {}),
              updatedAt: nowIso,
            });
            tx.update(subRef, { active: false, opStatus: "PURGED", updatedAt: nowIso });
            affectedChecksums.add(ver.sha256);
          }
        }
      });
    }

    processed += versions.length;
    lastVersionCursor = versions[versions.length - 1].version;

    if (versions.length < pageSize) {
      fullySynced = true;
      break;
    }
  }

  // Re-elect canonical active references safely outside transactions
  for (const sha of affectedChecksums) {
    await reelectCanonicalChecksumIfNeeded(deps, sha);
  }

  return { processed, fullySynced };
}

export async function softDeleteResearchDocument(
  documentId: string,
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<ResearchDocumentRecord> {
  const actor = deriveActorFromAuthUser(authUser);
  const reason = cleanOptionalText(body?.reason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const nowIso = new Date(getNowMs(deps)).toISOString();

  let updated!: ResearchDocumentRecord;
  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
    }
    const prev = snap.data() as ResearchDocumentRecord;
    if (prev.purgeState !== "NONE") {
      throw new ResearchVaultError(409, "DOCUMENT_PURGING", "Document is already purging or purged.");
    }
    updated = {
      ...prev,
      isDeleted: true,
      deletedAt: prev.isDeleted ? prev.deletedAt : nowIso,
      deletedBy: prev.isDeleted ? prev.deletedBy : actor,
      checksumSyncState: "PENDING_DEACTIVATE",
      updatedAt: nowIso,
    };
    tx.set(docRef, updated);

    const auditDoc = buildAuditDoc(deps, {
      action: "DOCUMENT_SOFT_DELETED",
      documentId,
      version: prev.version,
      sessionId: null,
      actor,
      previousState: { isDeleted: prev.isDeleted },
      nextState: { isDeleted: true },
      reason,
    });
    tx.set(deps.db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).doc(auditDoc.auditId), auditDoc);
  });

  await syncDocumentChecksumRefs(deps, documentId, "DEACTIVATE");
  await docRef.update({ checksumSyncState: "SYNCED", updatedAt: new Date(getNowMs(deps)).toISOString() });
  updated.checksumSyncState = "SYNCED";
  return updated;
}

export async function restoreResearchDocument(
  documentId: string,
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<ResearchDocumentRecord> {
  const actor = deriveActorFromAuthUser(authUser);
  const reason = cleanOptionalText(body?.reason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const nowIso = new Date(getNowMs(deps)).toISOString();

  let updated!: ResearchDocumentRecord;
  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
    }
    const prev = snap.data() as ResearchDocumentRecord;
    if (prev.purgeState !== "NONE") {
      throw new ResearchVaultError(409, "DOCUMENT_PURGING", "Cannot restore a document undergoing hard purge.");
    }
    updated = {
      ...prev,
      isDeleted: false,
      deletedAt: null,
      deletedBy: null,
      checksumSyncState: "PENDING_RESTORE",
      updatedAt: nowIso,
    };
    tx.set(docRef, updated);

    const auditDoc = buildAuditDoc(deps, {
      action: "DOCUMENT_RESTORED",
      documentId,
      version: prev.version,
      sessionId: null,
      actor,
      previousState: { isDeleted: prev.isDeleted },
      nextState: { isDeleted: false },
      reason,
    });
    tx.set(deps.db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).doc(auditDoc.auditId), auditDoc);
  });

  await syncDocumentChecksumRefs(deps, documentId, "RESTORE");
  await docRef.update({ checksumSyncState: "SYNCED", updatedAt: new Date(getNowMs(deps)).toISOString() });
  updated.checksumSyncState = "SYNCED";
  return updated;
}

export async function hardPurgeResearchDocument(
  documentId: string,
  body: any,
  authUser: any,
  deps: ResearchVaultDeps
): Promise<{
  documentId: string;
  purged: boolean;
  deletedR2Keys: string[];
  remainingR2Keys: string[];
  checksumSyncState: string;
}> {
  const actor = deriveActorFromAuthUser(authUser);
  if (body?.confirmPermanentDelete !== true) {
    throw new ResearchVaultError(
      400,
      "CONFIRMATION_REQUIRED",
      "confirmPermanentDelete: true is required to permanently purge a document."
    );
  }
  const reason = cleanOptionalText(body?.reason, RESEARCH_VAULT_LIMITS.MAX_SHORT_TEXT_LENGTH);
  const docRef = deps.db.collection(RESEARCH_COLLECTIONS.DOCUMENTS).doc(documentId);
  const nowIso = new Date(getNowMs(deps)).toISOString();

  await deps.db.runTransaction(async (tx: any) => {
    const snap = await tx.get(docRef);
    if (!snap.exists) {
      throw new ResearchVaultError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
    }
    const doc = snap.data() as ResearchDocumentRecord;
    if (!doc.isDeleted) {
      throw new ResearchVaultError(
        409,
        "MUST_SOFT_DELETE_FIRST",
        "Only soft-deleted documents can be permanently purged."
      );
    }
    if ((doc.evidenceLinkCount ?? 0) > 0) {
      throw new ResearchVaultError(
        409,
        "DOCUMENT_REFERENCED",
        `Cannot purge document while evidenceLinkCount is ${doc.evidenceLinkCount}.`
      );
    }
    tx.update(docRef, {
      purgeState: "PURGING",
      checksumSyncState: "PENDING_PURGE",
      updatedAt: nowIso,
    });
  });

  // Step 1: Idempotently mark all checksum references PURGED in bounded pages (<= 50)
  const syncResult = await syncDocumentChecksumRefs(deps, documentId, "PURGE");
  if (!syncResult.fullySynced) {
    throw new ResearchVaultError(
      500,
      "PURGE_CHECKSUM_SYNC_INCOMPLETE",
      "Hard purge halted because not all version checksum references could be synchronized in this pass. Safe to retry."
    );
  }
  await docRef.update({
    checksumSyncState: "SYNCED",
    updatedAt: new Date(getNowMs(deps)).toISOString(),
  });

  // Step 2: Delete all R2 objects strictly under historical-research/{documentId}/
  const docPrefix = `${RESEARCH_R2_PREFIX}/${documentId}/`;
  const existingObjects = await deps.storage.listObjects(docPrefix, 1000);
  const deletedR2Keys: string[] = [];
  for (const obj of existingObjects) {
    if (!obj.key.startsWith(docPrefix)) continue;
    await deps.storage.deleteObject(obj.key);
    deletedR2Keys.push(obj.key);
  }

  // Step 3: Strict gate — verify zero R2 objects remain before deleting Firestore metadata!
  const remaining = await deps.storage.listObjects(docPrefix, 1000);
  const remainingR2Keys = remaining.map((o) => o.key);
  if (remainingR2Keys.length > 0) {
    throw new ResearchVaultError(
      502,
      "PURGE_R2_INCOMPLETE",
      `Hard purge halted: ${remainingR2Keys.length} R2 object(s) still remain under ${docPrefix}. Safe to retry.`,
      { remainingR2Keys }
    );
  }

  // Step 4: Delete version records in bounded batches & parent document while retaining audit logs forever!
  for (let page = 0; page < 100; page++) {
    const versionsSnap = await docRef.collection(RESEARCH_COLLECTIONS.VERSIONS_SUB).limit(200).get();
    if (versionsSnap.empty) break;
    const verBatch = deps.db.batch();
    versionsSnap.forEach((v: any) => verBatch.delete(v.ref));
    await verBatch.commit();
    if (versionsSnap.size < 200) break;
  }

  const auditDoc = buildAuditDoc(deps, {
    action: "DOCUMENT_HARD_PURGED",
    documentId,
    version: null,
    sessionId: null,
    actor,
    previousState: { purgeState: "PURGING", deletedR2Count: deletedR2Keys.length },
    nextState: { purgeState: "PURGED", remainingR2Count: 0 },
    reason,
  });

  const finalBatch = deps.db.batch();
  finalBatch.delete(docRef);
  finalBatch.set(deps.db.collection(RESEARCH_COLLECTIONS.AUDIT_LOGS).doc(auditDoc.auditId), auditDoc);
  await finalBatch.commit();

  return {
    documentId,
    purged: true,
    deletedR2Keys,
    remainingR2Keys: [],
    checksumSyncState: "SYNCED",
  };
}

// ─── 10. Expired Upload-Session Cleanup (Respects Lease & 15-min Grace) ─────

export async function cleanupExpiredUploadSessions(
  authUser: any,
  deps: ResearchVaultDeps
): Promise<{
  scanned: number;
  cleanedSessions: string[];
  skippedActiveLease: string[];
  skippedWithinGraceWindow: string[];
  failedSessions: Array<{ sessionId: string; error: string }>;
}> {
  deriveActorFromAuthUser(authUser);

  const nowMs = getNowMs(deps);
  const graceMs = RESEARCH_VAULT_LIMITS.LATE_WRITE_GRACE_SECONDS * 1000;
  const leaseSafetyBufferMs = 60_000;

  const snap = await deps.db
    .collection(RESEARCH_COLLECTIONS.UPLOAD_SESSIONS)
    .where("cleanupState", "==", "PENDING_CLEANUP")
    .limit(50)
    .get();

  const cleanedSessions: string[] = [];
  const skippedActiveLease: string[] = [];
  const skippedWithinGraceWindow: string[] = [];
  const failedSessions: Array<{ sessionId: string; error: string }> = [];

  for (const docSnap of snap.docs) {
    const s = docSnap.data();
    const sessionId = s.sessionId;

    // Never touch active verification leases
    if (s.status === "VERIFYING" && s.verifyLeaseExpiresAt) {
      const leaseExpMs = Date.parse(s.verifyLeaseExpiresAt);
      if (Number.isFinite(leaseExpMs) && nowMs < leaseExpMs + leaseSafetyBufferMs) {
        skippedActiveLease.push(sessionId);
        continue;
      }
    }

    // Respect 15-minute late-write grace window past presigned URL / session expiry
    const refExpiryMs = Math.max(
      Date.parse(s.presignedUrlExpiresAt || "") || 0,
      Date.parse(s.sessionCompletionExpiresAt || "") || 0
    );
    if (s.status !== "COMPLETED" && nowMs < refExpiryMs + graceMs) {
      skippedWithinGraceWindow.push(sessionId);
      continue;
    }

    try {
      // Only remove staging & sealed temporary keys; NEVER remove a committed version's permanent key
      const candidateTempKeys = [s.stagingKey, s.sealedKey].filter(
        (k): k is string => typeof k === "string" && k.length > 0
      );
      for (const k of candidateTempKeys) {
        if (k.startsWith(`${RESEARCH_R2_PREFIX}/_staging/`) || k.startsWith(`${RESEARCH_R2_PREFIX}/_sealed/`)) {
          await deps.storage.deleteObject(k);
        }
      }

      // If non-completed session left a permanent key behind, check whether a committed version references it
      if (s.status !== "COMPLETED" && typeof s.permanentKey === "string" && s.permanentKey) {
        const verSnap = await deps.db
          .collection(RESEARCH_COLLECTIONS.DOCUMENTS)
          .doc(s.documentId)
          .collection(RESEARCH_COLLECTIONS.VERSIONS_SUB)
          .doc(String(s.reservedVersion))
          .get();
        const isReferenced = verSnap.exists && verSnap.data()?.storageKey === s.permanentKey;
        if (!isReferenced) {
          await deps.storage.deleteObject(s.permanentKey);
        }
      }

      const nextStatus =
        s.status === "PENDING_UPLOAD" || s.status === "VERIFYING" ? "EXPIRED" : s.status;

      await docSnap.ref.update({
        status: nextStatus,
        cleanupState: "CLEANED",
        verifyLeaseExpiresAt: null,
        updatedAt: new Date(getNowMs(deps)).toISOString(),
      });
      cleanedSessions.push(sessionId);
    } catch (err: any) {
      failedSessions.push({ sessionId, error: err?.message || String(err) });
    }
  }

  return {
    scanned: snap.size,
    cleanedSessions,
    skippedActiveLease,
    skippedWithinGraceWindow,
    failedSessions,
  };
}

// ─── Helper: Handle Vault Errors Cleanly in Express ─────────────────────────

function redactDiagnosticMessage(raw: unknown): string {
  const text = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : String(raw ?? "");
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|sig)=[^&\s]+/gi, "$1=[REDACTED]")
    .replace(/(secretAccessKey|accessKeyId|private_key|privateKey|client_email|clientEmail)["']?\s*[:=]\s*["']?[^"',\s}]+/gi, "$1=[REDACTED]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .slice(0, 400);
}

export function sendResearchVaultError(res: any, err: any) {
  if (err instanceof ResearchVaultError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  }
  if (err instanceof R2ConfigurationError) {
    return res.status(err.statusCode).json({
      success: false,
      code: err.code,
      error: err.message,
      missingEnvVars: err.missingEnvVars,
    });
  }
  const errorName = err instanceof Error ? err.name : typeof err;
  const errorCode = err?.code || err?.Code || undefined;
  const httpStatus = err?.$metadata?.httpStatusCode || err?.statusCode || undefined;
  console.error("[ResearchVault] Unexpected internal error:", {
    name: errorName,
    ...(errorCode ? { code: String(errorCode) } : {}),
    ...(httpStatus ? { httpStatus } : {}),
    message: redactDiagnosticMessage(err?.message || err),
  });
  return res.status(500).json({
    success: false,
    code: "RESEARCH_VAULT_ERROR",
    error: "An unexpected internal error occurred while processing the Historical Research Vault request.",
  });
}

export function getResearchVaultRegistry() {
  return {
    academicSessions: ACADEMIC_SESSIONS_REGISTRY,
    documentScopes: RESEARCH_DOCUMENT_SCOPES,
    documentCategories: RESEARCH_DOCUMENT_CATEGORIES,
    sourceTiers: RESEARCH_SOURCE_TIERS,
    verificationStatuses: RESEARCH_VERIFICATION_STATUSES,
  };
}
