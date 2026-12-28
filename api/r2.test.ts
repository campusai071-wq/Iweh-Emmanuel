// @vitest-environment node
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  R2ConfigurationError,
  R2InvalidKeyError,
  deleteR2Object,
  getR2Client,
  getR2ConfigStatus,
  getR2Object,
  headR2Object,
  isR2Configured,
  listR2Objects,
  normalizeR2ObjectKey,
  resetR2ClientForTesting,
  runR2SmokeTest,
  uploadR2Object,
} from "./r2";

const R2_ENV_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ENDPOINT",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "VITE_R2_ACCOUNT_ID",
  "VITE_R2_ENDPOINT",
  "VITE_R2_BUCKET",
  "VITE_R2_ACCESS_KEY_ID",
  "VITE_R2_SECRET_ACCESS_KEY",
];

describe("Cloudflare R2 Storage Module (api/r2.ts)", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const bucketObjects = new Map<
    string,
    { body: Buffer; contentType?: string; metadata?: Record<string, string>; etag: string; lastModified: Date }
  >();
  let sendSpy: any;

  function clearR2Env() {
    for (const k of R2_ENV_KEYS) {
      delete process.env[k];
    }
    resetR2ClientForTesting();
  }

  function setValidR2Env() {
    process.env.R2_ACCOUNT_ID = "b9be6fd3d9d0156a484b04248f06acfd";
    process.env.R2_ENDPOINT = "https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com";
    process.env.R2_BUCKET = "campusai-historical-research";
    process.env.R2_ACCESS_KEY_ID = "r2_test_access_key_id";
    process.env.R2_SECRET_ACCESS_KEY = "r2_test_secret_access_key";
    resetR2ClientForTesting();
  }

  beforeEach(() => {
    for (const k of R2_ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }
    clearR2Env();
    bucketObjects.clear();

    sendSpy = vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command: any) => {
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key!;
        const rawBody = command.input.Body;
        const buffer = Buffer.isBuffer(rawBody)
          ? rawBody
          : rawBody instanceof Uint8Array
            ? Buffer.from(rawBody)
            : Buffer.from(String(rawBody ?? ""), "utf8");
        const etag = `"${crypto.createHash("md5").update(buffer).digest("hex")}"`;
        bucketObjects.set(key, {
          body: buffer,
          contentType: command.input.ContentType,
          metadata: command.input.Metadata,
          etag,
          lastModified: new Date(),
        });
        return { ETag: etag };
      }

      if (command instanceof GetObjectCommand) {
        const found = bucketObjects.get(command.input.Key!);
        if (!found) {
          const err: any = new Error("The specified key does not exist.");
          err.name = "NoSuchKey";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          Body: {
            transformToByteArray: async () => new Uint8Array(found.body),
          },
          ContentType: found.contentType,
          ContentLength: found.body.byteLength,
          ETag: found.etag,
          LastModified: found.lastModified,
          Metadata: found.metadata,
        };
      }

      if (command instanceof HeadObjectCommand) {
        const found = bucketObjects.get(command.input.Key!);
        if (!found) {
          const err: any = new Error("Not Found");
          err.name = "NotFound";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          ContentType: found.contentType,
          ContentLength: found.body.byteLength,
          ETag: found.etag,
          LastModified: found.lastModified,
        };
      }

      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix || "";
        const matching = Array.from(bucketObjects.entries())
          .filter(([k]) => k.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b));
        const maxKeys = command.input.MaxKeys ?? 1000;
        const offset = command.input.ContinuationToken ? Number(command.input.ContinuationToken) : 0;
        const page = matching.slice(offset, offset + maxKeys);
        const nextOffset = offset + page.length;
        const isTruncated = nextOffset < matching.length;
        return {
          Contents: page.map(([Key, val]) => ({
            Key,
            Size: val.body.byteLength,
            LastModified: val.lastModified,
            ETag: val.etag,
          })),
          IsTruncated: isTruncated,
          NextContinuationToken: isTruncated ? String(nextOffset) : undefined,
        };
      }

      if (command instanceof DeleteObjectCommand) {
        bucketObjects.delete(command.input.Key!);
        return {};
      }

      throw new Error(`Unexpected S3 command: ${command?.constructor?.name}`);
    });
  });

  afterEach(() => {
    sendSpy?.mockRestore();
    for (const k of R2_ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    resetR2ClientForTesting();
  });

  it("fails closed with R2ConfigurationError when credentials are missing and ignores VITE_R2_* vars", async () => {
    process.env.VITE_R2_ACCOUNT_ID = "b9be6fd3d9d0156a484b04248f06acfd";
    process.env.VITE_R2_ENDPOINT = "https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com";
    process.env.VITE_R2_BUCKET = "campusai-historical-research";
    process.env.VITE_R2_ACCESS_KEY_ID = "vite_should_be_ignored";
    process.env.VITE_R2_SECRET_ACCESS_KEY = "vite_secret_should_be_ignored";

    expect(isR2Configured()).toBe(false);
    const status = getR2ConfigStatus();
    expect(status.configured).toBe(false);
    expect(status.missingEnvVars).toEqual([
      "R2_ACCOUNT_ID",
      "R2_ENDPOINT",
      "R2_BUCKET",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
    ]);

    await expect(runR2SmokeTest()).rejects.toThrow(R2ConfigurationError);
    await expect(uploadR2Object("test/sample.txt", "hello")).rejects.toMatchObject({
      statusCode: 503,
      code: "R2_UNCONFIGURED",
    });
  });

  it("configures S3Client with region auto, forcePathStyle true, and normalized origin endpoint", async () => {
    setValidR2Env();
    process.env.R2_ENDPOINT = "https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com/campusai-historical-research";

    const { client, config } = getR2Client();
    expect(config.endpoint).toBe("https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com");
    expect(config.bucket).toBe("campusai-historical-research");
    expect(await client.config.region()).toBe("auto");
    expect(client.config.forcePathStyle).toBe(true);
    expect((await client.config.endpoint!()).hostname).toBe("b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com");
  });

  it("rejects non-R2 endpoints and traversal keys", async () => {
    setValidR2Env();
    process.env.R2_ENDPOINT = "https://evil.example.com";
    resetR2ClientForTesting();
    expect(() => getR2Client()).toThrow(R2ConfigurationError);

    setValidR2Env();
    expect(() => normalizeR2ObjectKey("../secret.pdf")).toThrow(R2InvalidKeyError);
    expect(() => normalizeR2ObjectKey("folder\\file.pdf")).toThrow(R2InvalidKeyError);
    expect(() => normalizeR2ObjectKey("")).toThrow(R2InvalidKeyError);
  });

  it("performs upload, retrieve, head, list, delete, and complete smoke test", async () => {
    setValidR2Env();

    const putRes = await uploadR2Object("smoke-tests/manual.txt", "verify content", "text/plain");
    expect(putRes.bucket).toBe("campusai-historical-research");
    expect(putRes.key).toBe("smoke-tests/manual.txt");

    const headExists = await headR2Object("smoke-tests/manual.txt");
    expect(headExists.exists).toBe(true);

    const fetched = await getR2Object("smoke-tests/manual.txt");
    expect(fetched?.body.toString("utf8")).toBe("verify content");

    const listed = await listR2Objects("smoke-tests/");
    expect(listed.objects.map((o) => o.key)).toContain("smoke-tests/manual.txt");

    await deleteR2Object("smoke-tests/manual.txt");
    expect(await getR2Object("smoke-tests/manual.txt")).toBeNull();
    expect((await headR2Object("smoke-tests/manual.txt")).exists).toBe(false);

    const smokeReport = await runR2SmokeTest();
    expect(smokeReport.success).toBe(true);
    expect(smokeReport.steps.upload.ok).toBe(true);
    expect(smokeReport.steps.retrieveAndVerify.contentMatched).toBe(true);
    expect(smokeReport.steps.list.foundInListing).toBe(true);
    expect(smokeReport.steps.delete.ok).toBe(true);
    expect(smokeReport.steps.cleanupVerified.ok).toBe(true);
    expect(bucketObjects.size).toBe(0);
  });
});
