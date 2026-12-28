import crypto from "node:crypto";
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
import { normalizeR2ObjectKey, resolveR2Config, type R2ResolvedConfig } from "./r2.js";

export const PRESIGN_VERIFY_PREFIX_ROOT = "smoke-tests/presign-verify-";
export const PRESIGN_VERIFY_TTL_SECONDS = 120;
export const MAX_SYNTHETIC_PAYLOAD_BYTES = 64 * 1024;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface S3ErrorDetails {
  httpStatusCode?: number;
  name?: string;
  code?: string;
  message: string;
}

export interface RedactedPresignedUrlInfo {
  key: string;
  method: "PUT" | "GET" | "HEAD";
  expiresInSeconds: number;
  signedHeaders: string[];
  hasChecksumQueryParam: boolean;
  checksumQueryParams: string[];
  redactedUrl: string;
}

export interface PresignVerifyInitResult {
  runId: string;
  prefix: string;
  bucket: string;
  endpointOrigin: string;
  clientConfig: {
    region: string;
    forcePathStyle: boolean;
    requestChecksumCalculation: "WHEN_REQUIRED";
    responseChecksumValidation: "WHEN_REQUIRED";
  };
  payloads: {
    samplePdfBase64: string;
    samplePdfSizeBytes: number;
    samplePdfSha256: string;
    oversizedPdfBase64: string;
    oversizedPdfSizeBytes: number;
    undersizedPdfBase64: string;
    undersizedPdfSizeBytes: number;
  };
  uploadUrls: {
    testA_validPut: string;
    testB_wrongContentTypePut: string;
    testB_wrongContentTypeSignedPut: string;
    testB_oversizedPut: string;
    testB_undersizedPut: string;
    testB_unsignedLengthPut: string;
    testC_stagingPut: string;
  };
  downloadUrls: {
    testF_attachmentGet: string;
    testF_inlineGet: string;
    testF_head: string;
    testF_expiredGet: string;
  };
  keys: {
    testA: string;
    testB_wrongContentType: string;
    testB_wrongContentTypeSigned: string;
    testB_oversized: string;
    testB_undersized: string;
    testB_unsignedLength: string;
    testC_staging: string;
    testF_get: string;
  };
  signedUrlDiagnostics: Record<string, RedactedPresignedUrlInfo>;
  createdAt: string;
}

export interface ConditionalMechanismResult {
  mechanism: string;
  sdkTypedPropertyAvailable: boolean;
  firstCreate: {
    ok: boolean;
    httpStatusCode?: number;
    etag?: string;
    error?: S3ErrorDetails;
  };
  secondCreate: {
    rejected: boolean;
    httpStatusCode?: number;
    error?: S3ErrorDetails;
  };
  originalObjectUnchanged: boolean;
  originalSha256?: string;
  afterDuplicateSha256?: string;
  verdict: "PASS" | "FAIL";
}

export interface ServerVerifyOptions {
  runId: string;
  expectedSamplePdfBase64?: string;
  performCleanup?: boolean;
}

export interface CleanupResult {
  prefix: string;
  deletedKeys: string[];
  failedDeletes: Array<{ key: string; error: S3ErrorDetails }>;
  remainingObjectCount: number;
  remainingKeys: string[];
  ok: boolean;
}

export interface NodeFetchReplayResult {
  key: string;
  signedHeaders: string[];
  declaredContentType: string;
  sentContentType: string;
  declaredContentLength: number;
  sentContentLength: number;
  httpStatus?: number;
  xmlErrorCode?: string;
  xmlErrorMessage?: string;
  responseExcerpt?: string;
  created: boolean;
  existsAfterRequest: boolean;
  storedContentType?: string;
  storedSizeBytes?: number;
  rejectedAsExpected: boolean;
  verdict: "PASS" | "FAIL";
}

export interface ServerVerifyReport {
  runId: string;
  prefix: string;
  bucket: string;
  executedAt: string;
  nodeFetchTests: {
    signedWrongContentType: NodeFetchReplayResult;
    signedOversized: NodeFetchReplayResult;
    signedUndersized: NodeFetchReplayResult;
  };
  testA_serverVerification: {
    key: string;
    exists: boolean;
    contentType?: string;
    contentLength?: number;
    etag?: string;
    sha256?: string;
    bytesMatchExpected: boolean;
  };
  testB_serverVerification: {
    wrongContentType: {
      key: string;
      exists: boolean;
      storedContentType?: string;
      contentLength?: number;
      sha256Matches?: boolean;
    };
    wrongContentTypeSigned: {
      key: string;
      exists: boolean;
      storedContentType?: string;
      contentLength?: number;
      sha256Matches?: boolean;
    };
    oversized: {
      key: string;
      exists: boolean;
      storedContentType?: string;
      contentLength?: number;
      sha256MatchesExpectedSample?: boolean;
    };
    undersized: {
      key: string;
      exists: boolean;
      storedContentType?: string;
      contentLength?: number;
      sha256MatchesExpectedSample?: boolean;
    };
    unsignedLength: {
      key: string;
      exists: boolean;
      storedContentType?: string;
      contentLength?: number;
    };
  };
  testC_stagingToSealed: {
    sourceKey: string;
    sealedKey: string;
    sourceOrigin: "browser_upload" | "server_fallback";
    sourceEtag?: string;
    copySucceeded: boolean;
    copyError?: S3ErrorDetails;
    sealedContentMatchesOriginal: boolean;
    sealedSha256?: string;
    modifiedStagingEtag?: string;
    staleEtagCopyRejected: boolean;
    staleEtagCopyError?: S3ErrorDetails;
    oldStagingUrlRejectedForSealedKey: boolean;
    oldStagingUrlStatus?: number;
    oldStagingUrlResponseExcerpt?: string;
    sealedObjectStillUnchangedAfterAttacks: boolean;
    verdict: "PASS" | "FAIL";
  };
  testD_conditionalCreation: {
    putIfNoneMatch: ConditionalMechanismResult;
    copyIfNoneMatch: ConditionalMechanismResult;
    copyCfDestinationHeader: ConditionalMechanismResult;
    recommendedMechanism: string;
  };
  testE_duplicateRejection: {
    mechanismUsed: string;
    key: string;
    firstWriteOk: boolean;
    secondWriteRejected: boolean;
    secondWriteHttpStatus?: number;
    secondWriteError?: S3ErrorDetails;
    originalUnchanged: boolean;
    verdict: "PASS" | "FAIL" | "BLOCKED";
  };
  testF_expiredGetServerCheck: {
    key: string;
    expiredWaitMs: number;
    rejected: boolean;
    httpStatus?: number;
    errorExcerpt?: string;
    verdict: "PASS" | "FAIL";
  };
  testH_cleanup?: CleanupResult;
}

export function sha256Hex(buf: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function buildVerifyPrefix(runId: string): string {
  if (!UUID_REGEX.test(runId)) {
    throw new Error("Invalid Phase 2A runId: must be a UUID.");
  }
  return `${PRESIGN_VERIFY_PREFIX_ROOT}${runId.toLowerCase()}/`;
}

export function assertKeyWithinVerifyPrefix(prefix: string, rawKey: string): string {
  if (!prefix.startsWith(PRESIGN_VERIFY_PREFIX_ROOT) || !prefix.endsWith("/")) {
    throw new Error("Invalid verification prefix.");
  }
  const runIdCandidate = prefix.slice(PRESIGN_VERIFY_PREFIX_ROOT.length, -1);
  if (!UUID_REGEX.test(runIdCandidate)) {
    throw new Error("Verification prefix must contain a valid UUID.");
  }
  const normalized = normalizeR2ObjectKey(rawKey);
  if (!normalized.startsWith(prefix)) {
    throw new Error(`Refusing to operate outside isolated prefix ${prefix}: ${normalized}`);
  }
  return normalized;
}

export function buildSyntheticPdf(label: string, padBytes = 0): Buffer {
  const safeLabel = label.replace(/[^a-zA-Z0-9 _.:-]/g, "").slice(0, 80);
  const padding = padBytes > 0 ? `%${"P".repeat(padBytes)}\n` : "";
  const body =
    `%PDF-1.4\n` +
    `% CampusAI Phase 2A synthetic verification document (${safeLabel})\n` +
    padding +
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n` +
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n` +
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] >>\nendobj\n` +
    `xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n` +
    `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n`;
  return Buffer.from(body, "utf8");
}

export function extractS3Error(err: any): S3ErrorDetails {
  const httpStatusCode =
    typeof err?.$metadata?.httpStatusCode === "number" ? err.$metadata.httpStatusCode : undefined;
  const code = typeof err?.Code === "string" ? err.Code : typeof err?.code === "string" ? err.code : undefined;
  const name = typeof err?.name === "string" ? err.name : undefined;
  const rawMessage = typeof err?.message === "string" ? err.message : String(err);
  // Strip any accidental credential-like query tokens from error text
  const message = rawMessage
    .replace(/(X-Amz-Credential=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(X-Amz-Signature=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(X-Amz-Security-Token=)[^&\s"']+/gi, "$1[REDACTED]")
    .slice(0, 400);
  return { httpStatusCode, name, code, message };
}

export function redactPresignedUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const param of ["X-Amz-Credential", "X-Amz-Signature", "X-Amz-Security-Token"]) {
      if (u.searchParams.has(param)) {
        u.searchParams.set(param, "[REDACTED]");
      }
    }
    return u.toString();
  } catch {
    return "[INVALID_URL]";
  }
}

export function parseS3XmlError(body: string): { code?: string; message?: string } {
  if (!body) return {};
  const sanitized = body
    .replace(/(X-Amz-Credential=)[^&\s"'<]+/gi, "$1[REDACTED]")
    .replace(/(X-Amz-Signature=)[^&\s"'<]+/gi, "$1[REDACTED]")
    .replace(/(X-Amz-Security-Token=)[^&\s"'<]+/gi, "$1[REDACTED]");
  const codeMatch = sanitized.match(/<Code>([^<]+)<\/Code>/i);
  const messageMatch = sanitized.match(/<Message>([^<]+)<\/Message>/i);
  return {
    code: codeMatch?.[1]?.trim(),
    message: messageMatch?.[1]?.trim().slice(0, 300),
  };
}

export function inspectPresignedUrl(
  rawUrl: string,
  key: string,
  method: "PUT" | "GET" | "HEAD",
  expiresInSeconds: number
): RedactedPresignedUrlInfo {
  const u = new URL(rawUrl);
  const signedHeadersRaw = u.searchParams.get("X-Amz-SignedHeaders") || "";
  const signedHeaders = signedHeadersRaw
    .split(";")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const checksumQueryParams: string[] = [];
  for (const [k] of u.searchParams.entries()) {
    if (k.toLowerCase().includes("checksum")) {
      checksumQueryParams.push(k);
    }
  }
  return {
    key,
    method,
    expiresInSeconds,
    signedHeaders,
    hasChecksumQueryParam: checksumQueryParams.length > 0,
    checksumQueryParams,
    redactedUrl: redactPresignedUrl(rawUrl),
  };
}

export function createR2PresignClient(config?: R2ResolvedConfig): { client: S3Client; config: R2ResolvedConfig } {
  const resolved = config ?? resolveR2Config();
  const client = new S3Client({
    region: "auto",
    endpoint: resolved.endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: resolved.accessKeyId,
      secretAccessKey: resolved.secretAccessKey,
    },
  });
  return { client, config: resolved };
}

function encodeCopySource(bucket: string, key: string): string {
  const encodedKey = key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${bucket}/${encodedKey}`;
}

export function buildCopyWithCfDestinationIfNoneMatch(
  bucket: string,
  sourceKey: string,
  destinationKey: string,
  sourceIfMatch?: string
): CopyObjectCommand {
  const cmd = new CopyObjectCommand({
    Bucket: bucket,
    CopySource: encodeCopySource(bucket, sourceKey),
    Key: destinationKey,
    ...(sourceIfMatch ? { CopySourceIfMatch: sourceIfMatch } : {}),
  });

  cmd.middlewareStack.add(
    (next) => async (args: any) => {
      if (args?.request?.headers && typeof args.request.headers === "object") {
        args.request.headers["cf-copy-destination-if-none-match"] = "*";
      }
      return next(args);
    },
    {
      step: "build",
      name: "addCfCopyDestinationIfNoneMatchHeader",
      override: true,
    }
  );

  return cmd;
}

async function readObjectBytes(
  client: S3Client,
  bucket: string,
  key: string
): Promise<{
  exists: boolean;
  bytes?: Buffer;
  contentType?: string;
  contentLength?: number;
  etag?: string;
}> {
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!res.Body) {
      return { exists: true, contentType: res.ContentType, contentLength: res.ContentLength, etag: res.ETag };
    }
    const arr = await res.Body.transformToByteArray();
    return {
      exists: true,
      bytes: Buffer.from(arr),
      contentType: res.ContentType,
      contentLength: res.ContentLength,
      etag: res.ETag,
    };
  } catch (err: any) {
    if (err?.name === "NoSuchKey" || err?.Code === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
      return { exists: false };
    }
    throw err;
  }
}

export async function initPresignVerifySession(
  customRunId?: string,
  injected?: { client: S3Client; config: R2ResolvedConfig }
): Promise<PresignVerifyInitResult> {
  const runId = customRunId && UUID_REGEX.test(customRunId) ? customRunId.toLowerCase() : crypto.randomUUID();
  const prefix = buildVerifyPrefix(runId);
  const { client, config } = injected ?? createR2PresignClient();

  const samplePdf = buildSyntheticPdf(`phase2a-${runId}`, 0);
  const oversizedPdf = buildSyntheticPdf(`phase2a-${runId}-oversized`, 320);
  // Build an intentionally shorter PDF (keep valid header/EOF markers)
  const undersizedPdf = Buffer.from(
    `%PDF-1.4\n% short ${runId.slice(0, 8)}\n1 0 obj<<>>endobj\n%%EOF\n`,
    "utf8"
  );

  const keys = {
    testA: assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-a.pdf`),
    testB_wrongContentType: assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-wrong-ct.pdf`),
    testB_wrongContentTypeSigned: assertKeyWithinVerifyPrefix(
      prefix,
      `${prefix}staging/test-b-wrong-ct-signed.pdf`
    ),
    testB_oversized: assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-oversize.pdf`),
    testB_undersized: assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-undersize.pdf`),
    testB_unsignedLength: assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-no-length.pdf`),
    testC_staging: assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-c.pdf`),
    testF_get: assertKeyWithinVerifyPrefix(prefix, `${prefix}get/test-f.pdf`),
  };

  // Seed Test F object server-side so browser GET/download/CORS/direct-nav tests work deterministically
  await client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: keys.testF_get,
      Body: samplePdf,
      ContentType: "application/pdf",
      Metadata: { purpose: "phase2a-presign-verify" },
    })
  );

  const signPut = async (
    key: string,
    contentType: string,
    contentLength?: number,
    signContentType = false
  ) => {
    const cmd = new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ContentType: contentType,
      ...(typeof contentLength === "number" ? { ContentLength: contentLength } : {}),
    });
    return getSignedUrl(client, cmd, {
      expiresIn: PRESIGN_VERIFY_TTL_SECONDS,
      ...(signContentType ? { signableHeaders: new Set(["content-type"]) } : {}),
    });
  };

  const [
    testA_validPut,
    testB_wrongContentTypePut,
    testB_wrongContentTypeSignedPut,
    testB_oversizedPut,
    testB_undersizedPut,
    testB_unsignedLengthPut,
    testC_stagingPut,
    testF_attachmentGet,
    testF_inlineGet,
    testF_head,
    testF_expiredGet,
  ] = await Promise.all([
    signPut(keys.testA, "application/pdf", samplePdf.byteLength, true),
    signPut(keys.testB_wrongContentType, "application/pdf", samplePdf.byteLength, false),
    signPut(keys.testB_wrongContentTypeSigned, "application/pdf", samplePdf.byteLength, true),
    signPut(keys.testB_oversized, "application/pdf", samplePdf.byteLength, true),
    signPut(keys.testB_undersized, "application/pdf", samplePdf.byteLength, true),
    signPut(keys.testB_unsignedLength, "application/pdf", undefined, true),
    signPut(keys.testC_staging, "application/pdf", samplePdf.byteLength, true),
    getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: keys.testF_get,
        ResponseContentType: "application/pdf",
        ResponseContentDisposition: 'attachment; filename="phase2a-verify.pdf"',
      }),
      { expiresIn: PRESIGN_VERIFY_TTL_SECONDS }
    ),
    getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: keys.testF_get,
        ResponseContentType: "application/pdf",
        ResponseContentDisposition: 'inline; filename="phase2a-verify.pdf"',
      }),
      { expiresIn: PRESIGN_VERIFY_TTL_SECONDS }
    ),
    getSignedUrl(
      client,
      new HeadObjectCommand({
        Bucket: config.bucket,
        Key: keys.testF_get,
      }),
      { expiresIn: PRESIGN_VERIFY_TTL_SECONDS }
    ),
    getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: keys.testF_get,
        ResponseContentType: "application/pdf",
        ResponseContentDisposition: 'attachment; filename="phase2a-expired.pdf"',
      }),
      { expiresIn: 1 }
    ),
  ]);

  const signedUrlDiagnostics: Record<string, RedactedPresignedUrlInfo> = {
    testA_validPut: inspectPresignedUrl(testA_validPut, keys.testA, "PUT", PRESIGN_VERIFY_TTL_SECONDS),
    testB_wrongContentTypePut: inspectPresignedUrl(
      testB_wrongContentTypePut,
      keys.testB_wrongContentType,
      "PUT",
      PRESIGN_VERIFY_TTL_SECONDS
    ),
    testB_wrongContentTypeSignedPut: inspectPresignedUrl(
      testB_wrongContentTypeSignedPut,
      keys.testB_wrongContentTypeSigned,
      "PUT",
      PRESIGN_VERIFY_TTL_SECONDS
    ),
    testB_oversizedPut: inspectPresignedUrl(
      testB_oversizedPut,
      keys.testB_oversized,
      "PUT",
      PRESIGN_VERIFY_TTL_SECONDS
    ),
    testB_undersizedPut: inspectPresignedUrl(
      testB_undersizedPut,
      keys.testB_undersized,
      "PUT",
      PRESIGN_VERIFY_TTL_SECONDS
    ),
    testB_unsignedLengthPut: inspectPresignedUrl(
      testB_unsignedLengthPut,
      keys.testB_unsignedLength,
      "PUT",
      PRESIGN_VERIFY_TTL_SECONDS
    ),
    testC_stagingPut: inspectPresignedUrl(testC_stagingPut, keys.testC_staging, "PUT", PRESIGN_VERIFY_TTL_SECONDS),
    testF_attachmentGet: inspectPresignedUrl(
      testF_attachmentGet,
      keys.testF_get,
      "GET",
      PRESIGN_VERIFY_TTL_SECONDS
    ),
    testF_inlineGet: inspectPresignedUrl(testF_inlineGet, keys.testF_get, "GET", PRESIGN_VERIFY_TTL_SECONDS),
    testF_head: inspectPresignedUrl(testF_head, keys.testF_get, "HEAD", PRESIGN_VERIFY_TTL_SECONDS),
    testF_expiredGet: inspectPresignedUrl(testF_expiredGet, keys.testF_get, "GET", 1),
  };

  return {
    runId,
    prefix,
    bucket: config.bucket,
    endpointOrigin: config.endpoint,
    clientConfig: {
      region: "auto",
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    },
    payloads: {
      samplePdfBase64: samplePdf.toString("base64"),
      samplePdfSizeBytes: samplePdf.byteLength,
      samplePdfSha256: sha256Hex(samplePdf),
      oversizedPdfBase64: oversizedPdf.toString("base64"),
      oversizedPdfSizeBytes: oversizedPdf.byteLength,
      undersizedPdfBase64: undersizedPdf.toString("base64"),
      undersizedPdfSizeBytes: undersizedPdf.byteLength,
    },
    uploadUrls: {
      testA_validPut,
      testB_wrongContentTypePut,
      testB_wrongContentTypeSignedPut,
      testB_oversizedPut,
      testB_undersizedPut,
      testB_unsignedLengthPut,
      testC_stagingPut,
    },
    downloadUrls: {
      testF_attachmentGet,
      testF_inlineGet,
      testF_head,
      testF_expiredGet,
    },
    keys,
    signedUrlDiagnostics,
    createdAt: new Date().toISOString(),
  };
}

export async function cleanupVerifyPrefix(
  runId: string,
  injected?: { client: S3Client; config: R2ResolvedConfig }
): Promise<CleanupResult> {
  const prefix = buildVerifyPrefix(runId);
  const { client, config } = injected ?? createR2PresignClient();

  const keysToDelete: string[] = [];
  let continuationToken: string | undefined;
  do {
    const listed: { Contents?: Array<{ Key?: string }>; IsTruncated?: boolean; NextContinuationToken?: string } =
      await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: prefix,
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        })
      );
    for (const item of listed.Contents ?? []) {
      if (item.Key) {
        keysToDelete.push(assertKeyWithinVerifyPrefix(prefix, item.Key));
      }
    }
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (continuationToken);

  const deletedKeys: string[] = [];
  const failedDeletes: Array<{ key: string; error: S3ErrorDetails }> = [];

  for (const key of keysToDelete) {
    try {
      assertKeyWithinVerifyPrefix(prefix, key);
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
      deletedKeys.push(key);
    } catch (err) {
      failedDeletes.push({ key, error: extractS3Error(err) });
    }
  }

  // Re-list to confirm zero objects remain under prefix
  const remainingKeys: string[] = [];
  continuationToken = undefined;
  do {
    const listed: { Contents?: Array<{ Key?: string }>; IsTruncated?: boolean; NextContinuationToken?: string } =
      await client.send(
        new ListObjectsV2Command({
          Bucket: config.bucket,
          Prefix: prefix,
          MaxKeys: 1000,
          ContinuationToken: continuationToken,
        })
      );
    for (const item of listed.Contents ?? []) {
      if (item.Key) {
        remainingKeys.push(item.Key);
      }
    }
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (continuationToken);

  return {
    prefix,
    deletedKeys,
    failedDeletes,
    remainingObjectCount: remainingKeys.length,
    remainingKeys,
    ok: failedDeletes.length === 0 && remainingKeys.length === 0,
  };
}

export async function runServerSidePresignVerify(
  options: ServerVerifyOptions,
  injected?: { client: S3Client; config: R2ResolvedConfig }
): Promise<ServerVerifyReport> {
  const prefix = buildVerifyPrefix(options.runId);
  const { client, config } = injected ?? createR2PresignClient();

  const expectedSamplePdf = options.expectedSamplePdfBase64
    ? Buffer.from(options.expectedSamplePdfBase64, "base64")
    : buildSyntheticPdf(`phase2a-${options.runId.toLowerCase()}`, 0);

  if (expectedSamplePdf.byteLength > MAX_SYNTHETIC_PAYLOAD_BYTES) {
    throw new Error("Synthetic payload exceeds maximum allowed verification size (64 KB).");
  }
  const expectedSha256 = sha256Hex(expectedSamplePdf);

  const testAKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-a.pdf`);
  const testBWrongCtKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-wrong-ct.pdf`);
  const testBWrongCtSignedKey = assertKeyWithinVerifyPrefix(
    prefix,
    `${prefix}staging/test-b-wrong-ct-signed.pdf`
  );
  const testBOversizeKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-oversize.pdf`);
  const testBUndersizeKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-undersize.pdf`);
  const testBUnsignedKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-b-no-length.pdf`);
  const testCStagingKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test-c.pdf`);
  const attemptId = crypto.randomUUID();
  const testCSealedKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}sealed/${attemptId}/test.pdf`);
  const testCStaleSealedKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}sealed/${attemptId}-stale/test.pdf`);
  const testFKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}get/test-f.pdf`);

  let cleanupResult: CleanupResult | undefined;

  try {
    // ── Test A server-side verification ──
    const testAObj = await readObjectBytes(client, config.bucket, testAKey);
    const testASha = testAObj.bytes ? sha256Hex(testAObj.bytes) : undefined;
    const testAReport = {
      key: testAKey,
      exists: testAObj.exists,
      contentType: testAObj.contentType,
      contentLength: testAObj.contentLength,
      etag: testAObj.etag,
      sha256: testASha,
      bytesMatchExpected: testASha === expectedSha256,
    };

    // ── Test B server-side verification ──
    const [wrongCtObj, wrongCtSignedObj, oversizeObj, undersizeObj, unsignedObj] = await Promise.all([
      readObjectBytes(client, config.bucket, testBWrongCtKey),
      readObjectBytes(client, config.bucket, testBWrongCtSignedKey),
      readObjectBytes(client, config.bucket, testBOversizeKey),
      readObjectBytes(client, config.bucket, testBUndersizeKey),
      readObjectBytes(client, config.bucket, testBUnsignedKey),
    ]);

    const testBReport = {
      wrongContentType: {
        key: testBWrongCtKey,
        exists: wrongCtObj.exists,
        storedContentType: wrongCtObj.contentType,
        contentLength: wrongCtObj.contentLength,
        sha256Matches: wrongCtObj.bytes ? sha256Hex(wrongCtObj.bytes) === expectedSha256 : undefined,
      },
      wrongContentTypeSigned: {
        key: testBWrongCtSignedKey,
        exists: wrongCtSignedObj.exists,
        storedContentType: wrongCtSignedObj.contentType,
        contentLength: wrongCtSignedObj.contentLength,
        sha256Matches: wrongCtSignedObj.bytes
          ? sha256Hex(wrongCtSignedObj.bytes) === expectedSha256
          : undefined,
      },
      oversized: {
        key: testBOversizeKey,
        exists: oversizeObj.exists,
        storedContentType: oversizeObj.contentType,
        contentLength: oversizeObj.contentLength,
        sha256MatchesExpectedSample: oversizeObj.bytes
          ? sha256Hex(oversizeObj.bytes) === expectedSha256
          : undefined,
      },
      undersized: {
        key: testBUndersizeKey,
        exists: undersizeObj.exists,
        storedContentType: undersizeObj.contentType,
        contentLength: undersizeObj.contentLength,
        sha256MatchesExpectedSample: undersizeObj.bytes
          ? sha256Hex(undersizeObj.bytes) === expectedSha256
          : undefined,
      },
      unsignedLength: {
        key: testBUnsignedKey,
        exists: unsignedObj.exists,
        storedContentType: unsignedObj.contentType,
        contentLength: unsignedObj.contentLength,
      },
    };

    // ── Test C: Staging-to-sealed copy with CopySourceIfMatch ──
    let sourceOrigin: "browser_upload" | "server_fallback" = "browser_upload";
    let stagingHead = await client
      .send(new HeadObjectCommand({ Bucket: config.bucket, Key: testCStagingKey }))
      .catch(() => null);

    if (!stagingHead?.ETag) {
      sourceOrigin = "server_fallback";
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: testCStagingKey,
          Body: expectedSamplePdf,
          ContentType: "application/pdf",
        })
      );
      stagingHead = await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: testCStagingKey }));
    }

    const stagingOriginalObj = await readObjectBytes(client, config.bucket, testCStagingKey);
    const stagingOriginalSha = stagingOriginalObj.bytes ? sha256Hex(stagingOriginalObj.bytes) : undefined;
    const sourceEtag = stagingHead?.ETag;

    let copySucceeded = false;
    let copyError: S3ErrorDetails | undefined;
    try {
      await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodeCopySource(config.bucket, testCStagingKey),
          Key: testCSealedKey,
          CopySourceIfMatch: sourceEtag,
        })
      );
      copySucceeded = true;
    } catch (err) {
      copyError = extractS3Error(err);
    }

    const sealedAfterCopy = await readObjectBytes(client, config.bucket, testCSealedKey);
    const sealedSha = sealedAfterCopy.bytes ? sha256Hex(sealedAfterCopy.bytes) : undefined;
    const sealedContentMatchesOriginal = Boolean(
      copySucceeded && sealedSha && stagingOriginalSha && sealedSha === stagingOriginalSha
    );

    // Modify staging object to prove stale CopySourceIfMatch is rejected
    const modifiedPdf = buildSyntheticPdf(`phase2a-${options.runId}-modified`, 48);
    const modifiedPutRes = await client.send(
      new PutObjectCommand({
        Bucket: config.bucket,
        Key: testCStagingKey,
        Body: modifiedPdf,
        ContentType: "application/pdf",
      })
    );

    let staleEtagCopyRejected = false;
    let staleEtagCopyError: S3ErrorDetails | undefined;
    try {
      await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodeCopySource(config.bucket, testCStagingKey),
          Key: testCStaleSealedKey,
          CopySourceIfMatch: sourceEtag,
        })
      );
    } catch (err) {
      staleEtagCopyRejected = true;
      staleEtagCopyError = extractS3Error(err);
    }

    // Attempt using a staging-scoped presigned PUT URL against the sealed key path
    let oldStagingUrlRejectedForSealedKey = false;
    let oldStagingUrlStatus: number | undefined;
    let oldStagingUrlResponseExcerpt: string | undefined;
    try {
      const stagingScopedPutUrl = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: testCStagingKey,
          ContentType: "application/pdf",
        }),
        { expiresIn: 60 }
      );
      const forgedUrl = new URL(stagingScopedPutUrl);
      forgedUrl.pathname = `/${config.bucket}/${testCSealedKey}`;
      const forgedRes = await fetch(forgedUrl.toString(), {
        method: "PUT",
        headers: { "Content-Type": "application/pdf" },
        body: new Uint8Array(modifiedPdf),
      });
      oldStagingUrlStatus = forgedRes.status;
      oldStagingUrlRejectedForSealedKey = !forgedRes.ok;
      oldStagingUrlResponseExcerpt = (await forgedRes.text()).slice(0, 240);
    } catch (err) {
      oldStagingUrlRejectedForSealedKey = true;
      oldStagingUrlResponseExcerpt = extractS3Error(err).message;
    }

    const sealedFinalObj = await readObjectBytes(client, config.bucket, testCSealedKey);
    const sealedObjectStillUnchangedAfterAttacks = Boolean(
      sealedFinalObj.bytes && stagingOriginalSha && sha256Hex(sealedFinalObj.bytes) === stagingOriginalSha
    );

    const testCReport = {
      sourceKey: testCStagingKey,
      sealedKey: testCSealedKey,
      sourceOrigin,
      sourceEtag,
      copySucceeded,
      copyError,
      sealedContentMatchesOriginal,
      sealedSha256: sealedSha,
      modifiedStagingEtag: modifiedPutRes.ETag,
      staleEtagCopyRejected,
      staleEtagCopyError,
      oldStagingUrlRejectedForSealedKey,
      oldStagingUrlStatus,
      oldStagingUrlResponseExcerpt,
      sealedObjectStillUnchangedAfterAttacks,
      verdict: (copySucceeded &&
        sealedContentMatchesOriginal &&
        staleEtagCopyRejected &&
        oldStagingUrlRejectedForSealedKey &&
        sealedObjectStillUnchangedAfterAttacks
        ? "PASS"
        : "FAIL") as "PASS" | "FAIL",
    };

    // ── Test D: Conditional permanent creation (3 independent mechanisms) ──
    const v1 = buildSyntheticPdf(`phase2a-${options.runId}-v1`, 10);
    const v2 = buildSyntheticPdf(`phase2a-${options.runId}-v2`, 96);
    const v1Sha = sha256Hex(v1);

    const srcV1Key = assertKeyWithinVerifyPrefix(prefix, `${prefix}cond/src-v1.pdf`);
    const srcV2Key = assertKeyWithinVerifyPrefix(prefix, `${prefix}cond/src-v2.pdf`);
    await client.send(
      new PutObjectCommand({ Bucket: config.bucket, Key: srcV1Key, Body: v1, ContentType: "application/pdf" })
    );
    await client.send(
      new PutObjectCommand({ Bucket: config.bucket, Key: srcV2Key, Body: v2, ContentType: "application/pdf" })
    );

    // D1: PutObjectCommand with IfNoneMatch: "*"
    const putCondKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}cond/put-if-none-match.pdf`);
    const d1: ConditionalMechanismResult = {
      mechanism: 'PutObjectCommand({ IfNoneMatch: "*" })',
      sdkTypedPropertyAvailable: true,
      firstCreate: { ok: false },
      secondCreate: { rejected: false },
      originalObjectUnchanged: false,
      originalSha256: v1Sha,
      verdict: "FAIL",
    };
    try {
      const r1 = await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: putCondKey,
          Body: v1,
          ContentType: "application/pdf",
          IfNoneMatch: "*",
        })
      );
      d1.firstCreate = { ok: true, httpStatusCode: r1.$metadata?.httpStatusCode, etag: r1.ETag };
    } catch (err) {
      const e = extractS3Error(err);
      d1.firstCreate = { ok: false, httpStatusCode: e.httpStatusCode, error: e };
    }
    try {
      const r2 = await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: putCondKey,
          Body: v2,
          ContentType: "application/pdf",
          IfNoneMatch: "*",
        })
      );
      d1.secondCreate = { rejected: false, httpStatusCode: r2.$metadata?.httpStatusCode };
    } catch (err) {
      const e = extractS3Error(err);
      d1.secondCreate = { rejected: true, httpStatusCode: e.httpStatusCode, error: e };
    }
    const d1After = await readObjectBytes(client, config.bucket, putCondKey);
    d1.afterDuplicateSha256 = d1After.bytes ? sha256Hex(d1After.bytes) : undefined;
    d1.originalObjectUnchanged = d1.afterDuplicateSha256 === v1Sha;
    d1.verdict =
      d1.firstCreate.ok && d1.secondCreate.rejected && d1.originalObjectUnchanged ? "PASS" : "FAIL";

    // D2: CopyObjectCommand with IfNoneMatch: "*"
    const copyCondKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}cond/copy-if-none-match.pdf`);
    const d2: ConditionalMechanismResult = {
      mechanism: 'CopyObjectCommand({ IfNoneMatch: "*" })',
      sdkTypedPropertyAvailable: true,
      firstCreate: { ok: false },
      secondCreate: { rejected: false },
      originalObjectUnchanged: false,
      originalSha256: v1Sha,
      verdict: "FAIL",
    };
    try {
      const r1 = await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodeCopySource(config.bucket, srcV1Key),
          Key: copyCondKey,
          IfNoneMatch: "*",
        })
      );
      d2.firstCreate = {
        ok: true,
        httpStatusCode: r1.$metadata?.httpStatusCode,
        etag: r1.CopyObjectResult?.ETag,
      };
    } catch (err) {
      const e = extractS3Error(err);
      d2.firstCreate = { ok: false, httpStatusCode: e.httpStatusCode, error: e };
    }
    try {
      const r2 = await client.send(
        new CopyObjectCommand({
          Bucket: config.bucket,
          CopySource: encodeCopySource(config.bucket, srcV2Key),
          Key: copyCondKey,
          IfNoneMatch: "*",
        })
      );
      d2.secondCreate = { rejected: false, httpStatusCode: r2.$metadata?.httpStatusCode };
    } catch (err) {
      const e = extractS3Error(err);
      d2.secondCreate = { rejected: true, httpStatusCode: e.httpStatusCode, error: e };
    }
    const d2After = await readObjectBytes(client, config.bucket, copyCondKey);
    d2.afterDuplicateSha256 = d2After.bytes ? sha256Hex(d2After.bytes) : undefined;
    d2.originalObjectUnchanged = d2.afterDuplicateSha256 === v1Sha;
    d2.verdict =
      d2.firstCreate.ok && d2.secondCreate.rejected && d2.originalObjectUnchanged ? "PASS" : "FAIL";

    // D3: CopyObjectCommand with custom middleware header cf-copy-destination-if-none-match: *
    const cfCondKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}cond/copy-cf-header.pdf`);
    const d3: ConditionalMechanismResult = {
      mechanism: "CopyObjectCommand + middleware header cf-copy-destination-if-none-match: *",
      sdkTypedPropertyAvailable: false,
      firstCreate: { ok: false },
      secondCreate: { rejected: false },
      originalObjectUnchanged: false,
      originalSha256: v1Sha,
      verdict: "FAIL",
    };
    try {
      const r1 = await client.send(buildCopyWithCfDestinationIfNoneMatch(config.bucket, srcV1Key, cfCondKey));
      d3.firstCreate = {
        ok: true,
        httpStatusCode: r1.$metadata?.httpStatusCode,
        etag: r1.CopyObjectResult?.ETag,
      };
    } catch (err) {
      const e = extractS3Error(err);
      d3.firstCreate = { ok: false, httpStatusCode: e.httpStatusCode, error: e };
    }
    try {
      const r2 = await client.send(buildCopyWithCfDestinationIfNoneMatch(config.bucket, srcV2Key, cfCondKey));
      d3.secondCreate = { rejected: false, httpStatusCode: r2.$metadata?.httpStatusCode };
    } catch (err) {
      const e = extractS3Error(err);
      d3.secondCreate = { rejected: true, httpStatusCode: e.httpStatusCode, error: e };
    }
    const d3After = await readObjectBytes(client, config.bucket, cfCondKey);
    d3.afterDuplicateSha256 = d3After.bytes ? sha256Hex(d3After.bytes) : undefined;
    d3.originalObjectUnchanged = d3.afterDuplicateSha256 === v1Sha;
    d3.verdict =
      d3.firstCreate.ok && d3.secondCreate.rejected && d3.originalObjectUnchanged ? "PASS" : "FAIL";

    const recommendedMechanism =
      d1.verdict === "PASS"
        ? d1.mechanism
        : d2.verdict === "PASS"
          ? d2.mechanism
          : d3.verdict === "PASS"
            ? d3.mechanism
            : "NONE_VERIFIED";

    // ── Test E: Duplicate-key rejection using recommended mechanism ──
    const dupKey = assertKeyWithinVerifyPrefix(prefix, `${prefix}dup/permanent-v1.pdf`);
    const testEReport: ServerVerifyReport["testE_duplicateRejection"] = {
      mechanismUsed: recommendedMechanism,
      key: dupKey,
      firstWriteOk: false,
      secondWriteRejected: false,
      originalUnchanged: false,
      verdict: "BLOCKED",
    };

    if (recommendedMechanism === d1.mechanism) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: dupKey,
            Body: v1,
            ContentType: "application/pdf",
            IfNoneMatch: "*",
          })
        );
        testEReport.firstWriteOk = true;
      } catch (err) {
        testEReport.secondWriteError = extractS3Error(err);
      }
      if (testEReport.firstWriteOk) {
        try {
          await client.send(
            new PutObjectCommand({
              Bucket: config.bucket,
              Key: dupKey,
              Body: v2,
              ContentType: "application/pdf",
              IfNoneMatch: "*",
            })
          );
        } catch (err) {
          const e = extractS3Error(err);
          testEReport.secondWriteRejected = true;
          testEReport.secondWriteHttpStatus = e.httpStatusCode;
          testEReport.secondWriteError = e;
        }
        const dupAfter = await readObjectBytes(client, config.bucket, dupKey);
        testEReport.originalUnchanged = Boolean(dupAfter.bytes && sha256Hex(dupAfter.bytes) === v1Sha);
        testEReport.verdict =
          testEReport.firstWriteOk && testEReport.secondWriteRejected && testEReport.originalUnchanged
            ? "PASS"
            : "FAIL";
      } else {
        testEReport.verdict = "FAIL";
      }
    } else if (recommendedMechanism === d2.mechanism) {
      try {
        await client.send(
          new CopyObjectCommand({
            Bucket: config.bucket,
            CopySource: encodeCopySource(config.bucket, srcV1Key),
            Key: dupKey,
            IfNoneMatch: "*",
          })
        );
        testEReport.firstWriteOk = true;
      } catch (err) {
        testEReport.secondWriteError = extractS3Error(err);
      }
      if (testEReport.firstWriteOk) {
        try {
          await client.send(
            new CopyObjectCommand({
              Bucket: config.bucket,
              CopySource: encodeCopySource(config.bucket, srcV2Key),
              Key: dupKey,
              IfNoneMatch: "*",
            })
          );
        } catch (err) {
          const e = extractS3Error(err);
          testEReport.secondWriteRejected = true;
          testEReport.secondWriteHttpStatus = e.httpStatusCode;
          testEReport.secondWriteError = e;
        }
        const dupAfter = await readObjectBytes(client, config.bucket, dupKey);
        testEReport.originalUnchanged = Boolean(dupAfter.bytes && sha256Hex(dupAfter.bytes) === v1Sha);
        testEReport.verdict =
          testEReport.firstWriteOk && testEReport.secondWriteRejected && testEReport.originalUnchanged
            ? "PASS"
            : "FAIL";
      } else {
        testEReport.verdict = "FAIL";
      }
    } else if (recommendedMechanism === d3.mechanism) {
      try {
        await client.send(buildCopyWithCfDestinationIfNoneMatch(config.bucket, srcV1Key, dupKey));
        testEReport.firstWriteOk = true;
      } catch (err) {
        testEReport.secondWriteError = extractS3Error(err);
      }
      if (testEReport.firstWriteOk) {
        try {
          await client.send(buildCopyWithCfDestinationIfNoneMatch(config.bucket, srcV2Key, dupKey));
        } catch (err) {
          const e = extractS3Error(err);
          testEReport.secondWriteRejected = true;
          testEReport.secondWriteHttpStatus = e.httpStatusCode;
          testEReport.secondWriteError = e;
        }
        const dupAfter = await readObjectBytes(client, config.bucket, dupKey);
        testEReport.originalUnchanged = Boolean(dupAfter.bytes && sha256Hex(dupAfter.bytes) === v1Sha);
        testEReport.verdict =
          testEReport.firstWriteOk && testEReport.secondWriteRejected && testEReport.originalUnchanged
            ? "PASS"
            : "FAIL";
      } else {
        testEReport.verdict = "FAIL";
      }
    }

    // ── Test F server-side expired presigned GET check ──
    const fExists = await readObjectBytes(client, config.bucket, testFKey);
    if (!fExists.exists) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: testFKey,
          Body: expectedSamplePdf,
          ContentType: "application/pdf",
        })
      );
    }
    const shortLivedUrl = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: config.bucket, Key: testFKey }),
      { expiresIn: 1 }
    );
    const expiredWaitMs = 2500;
    await new Promise((r) => setTimeout(r, expiredWaitMs));
    const expiredRes = await fetch(shortLivedUrl, { method: "GET" });
    const expiredText = (await expiredRes.text()).slice(0, 240);
    const testFReport = {
      key: testFKey,
      expiredWaitMs,
      rejected: !expiredRes.ok,
      httpStatus: expiredRes.status,
      errorExcerpt: expiredText,
      verdict: (!expiredRes.ok ? "PASS" : "FAIL") as "PASS" | "FAIL",
    };

    // ── Paired server-side Node fetch() replays (no browser CORS filtering) ──
    const runNodeSignedReplay = async (
      key: string,
      declaredContentType: string,
      sentContentType: string,
      declaredBody: Buffer,
      sentBody: Buffer
    ): Promise<NodeFetchReplayResult> => {
      const signedUrl = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          ContentType: declaredContentType,
          ContentLength: declaredBody.byteLength,
        }),
        {
          expiresIn: 60,
          signableHeaders: new Set(["content-type"]),
        }
      );
      const signedInfo = inspectPresignedUrl(signedUrl, key, "PUT", 60);
      const res = await fetch(signedUrl, {
        method: "PUT",
        headers: { "Content-Type": sentContentType },
        body: new Uint8Array(sentBody),
      });
      const rawText = res.ok ? "" : (await res.text()).slice(0, 1200);
      const xmlErr = res.ok ? {} : parseS3XmlError(rawText);
      const afterObj = await readObjectBytes(client, config.bucket, key);
      const rejectedAsExpected = !res.ok && !afterObj.exists;
      return {
        key,
        signedHeaders: signedInfo.signedHeaders,
        declaredContentType,
        sentContentType,
        declaredContentLength: declaredBody.byteLength,
        sentContentLength: sentBody.byteLength,
        httpStatus: res.status,
        xmlErrorCode: xmlErr.code,
        xmlErrorMessage: xmlErr.message,
        responseExcerpt: rawText
          ? rawText
              .replace(/(X-Amz-Credential=)[^&\s"'<]+/gi, "$1[REDACTED]")
              .replace(/(X-Amz-Signature=)[^&\s"'<]+/gi, "$1[REDACTED]")
              .slice(0, 320)
          : undefined,
        created: res.ok,
        existsAfterRequest: afterObj.exists,
        storedContentType: afterObj.contentType,
        storedSizeBytes: afterObj.contentLength ?? afterObj.bytes?.byteLength,
        rejectedAsExpected,
        verdict: rejectedAsExpected ? "PASS" : "FAIL",
      };
    };

    const replayOversizedPdf = buildSyntheticPdf(`phase2a-${options.runId}-node-oversized`, 320);
    const replayUndersizedPdf = Buffer.from(
      `%PDF-1.4\n% short ${options.runId.slice(0, 8)}\n1 0 obj<<>>endobj\n%%EOF\n`,
      "utf8"
    );
    const nodeFetchTests = {
      signedWrongContentType: await runNodeSignedReplay(
        assertKeyWithinVerifyPrefix(prefix, `${prefix}node/signed-wrong-ct.pdf`),
        "application/pdf",
        "text/plain",
        expectedSamplePdf,
        expectedSamplePdf
      ),
      signedOversized: await runNodeSignedReplay(
        assertKeyWithinVerifyPrefix(prefix, `${prefix}node/signed-oversize.pdf`),
        "application/pdf",
        "application/pdf",
        expectedSamplePdf,
        replayOversizedPdf
      ),
      signedUndersized: await runNodeSignedReplay(
        assertKeyWithinVerifyPrefix(prefix, `${prefix}node/signed-undersize.pdf`),
        "application/pdf",
        "application/pdf",
        expectedSamplePdf,
        replayUndersizedPdf
      ),
    };

    if (options.performCleanup) {
      cleanupResult = await cleanupVerifyPrefix(options.runId, { client, config });
    }

    return {
      runId: options.runId.toLowerCase(),
      prefix,
      bucket: config.bucket,
      executedAt: new Date().toISOString(),
      nodeFetchTests,
      testA_serverVerification: testAReport,
      testB_serverVerification: testBReport,
      testC_stagingToSealed: testCReport,
      testD_conditionalCreation: {
        putIfNoneMatch: d1,
        copyIfNoneMatch: d2,
        copyCfDestinationHeader: d3,
        recommendedMechanism,
      },
      testE_duplicateRejection: testEReport,
      testF_expiredGetServerCheck: testFReport,
      testH_cleanup: cleanupResult,
    };
  } finally {
    if (options.performCleanup && !cleanupResult) {
      try {
        await cleanupVerifyPrefix(options.runId, { client, config });
      } catch (err) {
        console.warn("[Phase 2A] Cleanup failed in finally:", extractS3Error(err).message);
      }
    }
  }
}
