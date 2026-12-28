import crypto from "node:crypto";
import type { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export const REQUIRED_R2_ENV_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ENDPOINT",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
] as const;

export class R2ConfigurationError extends Error {
  public readonly statusCode = 503;
  public readonly code: string;
  public readonly missingEnvVars: string[];

  constructor(message: string, code = "R2_UNCONFIGURED", missingEnvVars: string[] = []) {
    super(message);
    this.name = "R2ConfigurationError";
    this.code = code;
    this.missingEnvVars = missingEnvVars;
  }
}

export class R2InvalidKeyError extends Error {
  public readonly statusCode = 400;
  public readonly code = "R2_INVALID_KEY";

  constructor(message: string) {
    super(message);
    this.name = "R2InvalidKeyError";
  }
}

export interface R2ResolvedConfig {
  accountId: string;
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface R2ConfigStatus {
  configured: boolean;
  missingEnvVars: string[];
  bucket?: string;
  endpoint?: string;
  error?: string;
}

export interface R2UploadResult {
  bucket: string;
  key: string;
  etag?: string;
  sizeBytes?: number;
}

export interface R2RetrievedObject {
  bucket: string;
  key: string;
  body: Buffer;
  contentType?: string;
  contentLength?: number;
  etag?: string;
  lastModified?: Date;
  metadata?: Record<string, string>;
}

export interface R2HeadResult {
  bucket: string;
  key: string;
  exists: boolean;
  contentType?: string;
  contentLength?: number;
  etag?: string;
  lastModified?: Date;
}

export interface R2ListedObject {
  key: string;
  size: number;
  lastModified?: Date;
  etag?: string;
}

export interface R2SmokeTestReport {
  success: boolean;
  bucket: string;
  endpoint: string;
  key: string;
  steps: {
    upload: { ok: boolean; etag?: string; sizeBytes?: number };
    retrieveAndVerify: { ok: boolean; contentMatched: boolean; byteLength: number };
    list: { ok: boolean; foundInListing: boolean; matchedCount: number };
    delete: { ok: boolean };
    cleanupVerified: { ok: boolean };
  };
  executedAt: string;
}

let cachedSignature = "";
let cachedClient: S3Client | null = null;

function readTrimmedEnv(name: string): string {
  const value = process.env[name];
  return typeof value === "string" ? value.trim() : "";
}

export function validateAndNormalizeR2Endpoint(rawEndpoint: string, accountId: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint);
  } catch {
    throw new R2ConfigurationError(
      "R2_ENDPOINT must be a valid https://*.r2.cloudflarestorage.com URL.",
      "R2_INVALID_ENDPOINT"
    );
  }

  if (parsed.protocol !== "https:") {
    throw new R2ConfigurationError(
      "R2_ENDPOINT must use HTTPS.",
      "R2_INVALID_ENDPOINT"
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.r2\.cloudflarestorage\.com$/.test(host)) {
    throw new R2ConfigurationError(
      "R2_ENDPOINT host must be a valid Cloudflare R2 S3 endpoint (*.r2.cloudflarestorage.com).",
      "R2_INVALID_ENDPOINT"
    );
  }

  if (accountId && !host.startsWith(`${accountId.toLowerCase()}.`)) {
    throw new R2ConfigurationError(
      "R2_ENDPOINT host does not match R2_ACCOUNT_ID.",
      "R2_INVALID_ENDPOINT"
    );
  }

  // Strip any bucket path suffix (e.g. /campusai-historical-research) so forcePathStyle resolves cleanly
  return parsed.origin;
}

export function resolveR2Config(): R2ResolvedConfig {
  const missingEnvVars: string[] = [];
  const accountId = readTrimmedEnv("R2_ACCOUNT_ID");
  const rawEndpoint = readTrimmedEnv("R2_ENDPOINT");
  const bucket = readTrimmedEnv("R2_BUCKET");
  const accessKeyId = readTrimmedEnv("R2_ACCESS_KEY_ID");
  const secretAccessKey = readTrimmedEnv("R2_SECRET_ACCESS_KEY");

  if (!accountId) missingEnvVars.push("R2_ACCOUNT_ID");
  if (!rawEndpoint) missingEnvVars.push("R2_ENDPOINT");
  if (!bucket) missingEnvVars.push("R2_BUCKET");
  if (!accessKeyId) missingEnvVars.push("R2_ACCESS_KEY_ID");
  if (!secretAccessKey) missingEnvVars.push("R2_SECRET_ACCESS_KEY");

  if (missingEnvVars.length > 0) {
    throw new R2ConfigurationError(
      `Cloudflare R2 storage is not configured. Missing server environment variables: ${missingEnvVars.join(", ")}.`,
      "R2_UNCONFIGURED",
      missingEnvVars
    );
  }

  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new R2ConfigurationError(
      "R2_BUCKET contains an invalid bucket name format.",
      "R2_INVALID_BUCKET"
    );
  }

  const endpoint = validateAndNormalizeR2Endpoint(rawEndpoint, accountId);

  return {
    accountId,
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
  };
}

export function getR2ConfigStatus(): R2ConfigStatus {
  try {
    const cfg = resolveR2Config();
    return {
      configured: true,
      missingEnvVars: [],
      bucket: cfg.bucket,
      endpoint: cfg.endpoint,
    };
  } catch (err: any) {
    if (err instanceof R2ConfigurationError) {
      return {
        configured: false,
        missingEnvVars: err.missingEnvVars,
        error: err.message,
      };
    }
    return {
      configured: false,
      missingEnvVars: [],
      error: err?.message || "Invalid R2 configuration.",
    };
  }
}

export function isR2Configured(): boolean {
  return getR2ConfigStatus().configured;
}

export function getR2Client(): { client: S3Client; config: R2ResolvedConfig } {
  const config = resolveR2Config();
  const signature = crypto
    .createHash("sha256")
    .update(`${config.endpoint}|${config.bucket}|${config.accessKeyId}|${config.secretAccessKey}`)
    .digest("hex");

  if (!cachedClient || cachedSignature !== signature) {
    cachedClient = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
    cachedSignature = signature;
  }

  return { client: cachedClient, config };
}

export function resetR2ClientForTesting(): void {
  cachedClient = null;
  cachedSignature = "";
}

export function normalizeR2ObjectKey(rawKey: string): string {
  if (typeof rawKey !== "string") {
    throw new R2InvalidKeyError("Object key must be a non-empty string.");
  }
  const trimmed = rawKey.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("\0") || trimmed.includes("\\")) {
    throw new R2InvalidKeyError("Object key is empty or contains invalid characters.");
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    throw new R2InvalidKeyError("Object key contains invalid or traversal path segments.");
  }
  return segments.join("/");
}

export async function uploadR2Object(
  key: string,
  body: Buffer | Uint8Array | string | Readable,
  contentType = "application/octet-stream",
  metadata?: Record<string, string>
): Promise<R2UploadResult> {
  const normalizedKey = normalizeR2ObjectKey(key);
  const { client, config } = getR2Client();

  const payload = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const sizeBytes = Buffer.isBuffer(payload) || payload instanceof Uint8Array ? payload.byteLength : undefined;

  const response = await client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: normalizedKey,
      Body: payload,
      ContentType: contentType,
      Metadata: metadata,
    })
  );

  return {
    bucket: config.bucket,
    key: normalizedKey,
    etag: response.ETag,
    sizeBytes,
  };
}

export async function getR2Object(key: string): Promise<R2RetrievedObject | null> {
  const normalizedKey = normalizeR2ObjectKey(key);
  const { client, config } = getR2Client();

  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: config.bucket,
        Key: normalizedKey,
      })
    );

    if (!response.Body) {
      return null;
    }

    const bytes = await response.Body.transformToByteArray();
    return {
      bucket: config.bucket,
      key: normalizedKey,
      body: Buffer.from(bytes),
      contentType: response.ContentType,
      contentLength: response.ContentLength,
      etag: response.ETag,
      lastModified: response.LastModified,
      metadata: response.Metadata,
    };
  } catch (err: any) {
    if (err?.name === "NoSuchKey" || err?.Code === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) {
      return null;
    }
    throw err;
  }
}

export async function headR2Object(key: string): Promise<R2HeadResult> {
  const normalizedKey = normalizeR2ObjectKey(key);
  const { client, config } = getR2Client();

  try {
    const response = await client.send(
      new HeadObjectCommand({
        Bucket: config.bucket,
        Key: normalizedKey,
      })
    );
    return {
      bucket: config.bucket,
      key: normalizedKey,
      exists: true,
      contentType: response.ContentType,
      contentLength: response.ContentLength,
      etag: response.ETag,
      lastModified: response.LastModified,
    };
  } catch (err: any) {
    if (
      err?.name === "NotFound" ||
      err?.name === "NoSuchKey" ||
      err?.$metadata?.httpStatusCode === 404
    ) {
      return {
        bucket: config.bucket,
        key: normalizedKey,
        exists: false,
      };
    }
    throw err;
  }
}

export async function listR2Objects(
  prefix = "",
  maxObjects = 1000
): Promise<{ bucket: string; prefix: string; objects: R2ListedObject[] }> {
  const { client, config } = getR2Client();
  const safePrefix = prefix ? prefix.trim().replace(/^\/+/, "") : "";
  const objects: R2ListedObject[] = [];
  let continuationToken: string | undefined;

  do {
    const remaining = Math.max(1, maxObjects - objects.length);
    const response = await client.send(
      new ListObjectsV2Command({
        Bucket: config.bucket,
        Prefix: safePrefix || undefined,
        MaxKeys: Math.min(1000, remaining),
        ContinuationToken: continuationToken,
      })
    );

    for (const item of response.Contents ?? []) {
      if (item.Key) {
        objects.push({
          key: item.Key,
          size: item.Size ?? 0,
          lastModified: item.LastModified,
          etag: item.ETag,
        });
      }
    }

    continuationToken =
      response.IsTruncated && objects.length < maxObjects ? response.NextContinuationToken : undefined;
  } while (continuationToken);

  return {
    bucket: config.bucket,
    prefix: safePrefix,
    objects,
  };
}

export async function deleteR2Object(key: string): Promise<{ bucket: string; key: string; deleted: boolean }> {
  const normalizedKey = normalizeR2ObjectKey(key);
  const { client, config } = getR2Client();

  await client.send(
    new DeleteObjectCommand({
      Bucket: config.bucket,
      Key: normalizedKey,
    })
  );

  return {
    bucket: config.bucket,
    key: normalizedKey,
    deleted: true,
  };
}

export async function runR2SmokeTest(prefix = "smoke-tests"): Promise<R2SmokeTestReport> {
  const { config } = getR2Client();
  const cleanPrefix = normalizeR2ObjectKey(prefix);
  const uniqueId = crypto.randomUUID();
  const key = `${cleanPrefix}/campusai-r2-smoke-${Date.now()}-${uniqueId}.txt`;
  const expectedPayload = `CampusAI R2 temporary verification payload (${uniqueId})`;

  let uploaded = false;
  let uploadResult: R2UploadResult | null = null;
  let retrieveOk = false;
  let contentMatched = false;
  let retrievedByteLength = 0;
  let listOk = false;
  let foundInListing = false;
  let matchedCount = 0;
  let deleteOk = false;
  let cleanupVerified = false;

  try {
    uploadResult = await uploadR2Object(key, expectedPayload, "text/plain; charset=utf-8", {
      purpose: "temporary-smoke-test",
    });
    uploaded = true;

    const fetched = await getR2Object(key);
    retrievedByteLength = fetched?.body.byteLength ?? 0;
    contentMatched = fetched !== null && fetched.body.toString("utf8") === expectedPayload;
    retrieveOk = contentMatched;

    const listed = await listR2Objects(`${cleanPrefix}/`);
    matchedCount = listed.objects.length;
    foundInListing = listed.objects.some((item) => item.key === key);
    listOk = foundInListing;

    await deleteR2Object(key);
    deleteOk = true;
    uploaded = false;

    const afterDelete = await getR2Object(key);
    cleanupVerified = afterDelete === null;
  } finally {
    if (uploaded) {
      try {
        await deleteR2Object(key);
      } catch (cleanupErr) {
        console.warn("[R2 Smoke Test] Cleanup delete failed:", cleanupErr);
      }
    }
  }

  return {
    success: Boolean(uploadResult && retrieveOk && listOk && deleteOk && cleanupVerified),
    bucket: config.bucket,
    endpoint: config.endpoint,
    key,
    steps: {
      upload: {
        ok: Boolean(uploadResult),
        etag: uploadResult?.etag,
        sizeBytes: uploadResult?.sizeBytes,
      },
      retrieveAndVerify: {
        ok: retrieveOk,
        contentMatched,
        byteLength: retrievedByteLength,
      },
      list: {
        ok: listOk,
        foundInListing,
        matchedCount,
      },
      delete: {
        ok: deleteOk,
      },
      cleanupVerified: {
        ok: cleanupVerified,
      },
    },
    executedAt: new Date().toISOString(),
  };
}
