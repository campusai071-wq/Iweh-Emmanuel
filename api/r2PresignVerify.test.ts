// @vitest-environment node
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  PRESIGN_VERIFY_PREFIX_ROOT,
  assertKeyWithinVerifyPrefix,
  buildCopyWithCfDestinationIfNoneMatch,
  buildSyntheticPdf,
  buildVerifyPrefix,
  cleanupVerifyPrefix,
  createR2PresignClient,
  extractS3Error,
  initPresignVerifySession,
  inspectPresignedUrl,
  parseS3XmlError,
  redactPresignedUrl,
  runServerSidePresignVerify,
  sha256Hex,
} from "./r2PresignVerify";

describe("Phase 2A R2 Presign Verification Helpers (api/r2PresignVerify.ts)", () => {
  const testConfig = {
    accountId: "b9be6fd3d9d0156a484b04248f06acfd",
    endpoint: "https://b9be6fd3d9d0156a484b04248f06acfd.r2.cloudflarestorage.com",
    bucket: "campusai-historical-research",
    accessKeyId: "test_access_key_should_not_leak",
    secretAccessKey: "test_secret_key_should_not_leak",
  };

  const store = new Map<string, { body: Buffer; contentType?: string; etag: string }>();
  let sendSpy: any;
  let fetchSpy: any;

  beforeEach(() => {
    store.clear();

    sendSpy = vi.spyOn(S3Client.prototype, "send").mockImplementation(async (command: any) => {
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key!;
        if (command.input.IfNoneMatch === "*" && store.has(key)) {
          const err: any = new Error("At least one of the pre-conditions you specified did not hold.");
          err.name = "PreconditionFailed";
          err.Code = "PreconditionFailed";
          err.$metadata = { httpStatusCode: 412 };
          throw err;
        }
        const buf = Buffer.isBuffer(command.input.Body)
          ? command.input.Body
          : Buffer.from(String(command.input.Body ?? ""), "utf8");
        const etag = `"${crypto.createHash("md5").update(buf).digest("hex")}"`;
        store.set(key, { body: buf, contentType: command.input.ContentType, etag });
        return { ETag: etag, $metadata: { httpStatusCode: 200 } };
      }

      if (command instanceof CopyObjectCommand) {
        const dstKey = command.input.Key!;
        const rawSrc = command.input.CopySource || "";
        const srcKey = decodeURIComponent(rawSrc.replace(`${testConfig.bucket}/`, ""));
        const src = store.get(srcKey);
        if (!src) {
          const err: any = new Error("The specified key does not exist.");
          err.name = "NoSuchKey";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        if (command.input.CopySourceIfMatch && command.input.CopySourceIfMatch !== src.etag) {
          const err: any = new Error("At least one of the pre-conditions you specified did not hold.");
          err.name = "PreconditionFailed";
          err.Code = "PreconditionFailed";
          err.$metadata = { httpStatusCode: 412 };
          throw err;
        }
        const hasCfHeader = command.middlewareStack
          .identify()
          .some((id) => id.includes("addCfCopyDestinationIfNoneMatchHeader"));
        if ((command.input.IfNoneMatch === "*" || hasCfHeader) && store.has(dstKey)) {
          const err: any = new Error("Precondition Failed");
          err.name = "PreconditionFailed";
          err.Code = "PreconditionFailed";
          err.$metadata = { httpStatusCode: 412 };
          throw err;
        }
        store.set(dstKey, { ...src });
        return { CopyObjectResult: { ETag: src.etag }, $metadata: { httpStatusCode: 200 } };
      }

      if (command instanceof HeadObjectCommand) {
        const found = store.get(command.input.Key!);
        if (!found) {
          const err: any = new Error("Not Found");
          err.name = "NotFound";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return { ContentType: found.contentType, ContentLength: found.body.byteLength, ETag: found.etag };
      }

      if (command instanceof GetObjectCommand) {
        const found = store.get(command.input.Key!);
        if (!found) {
          const err: any = new Error("NoSuchKey");
          err.name = "NoSuchKey";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          Body: { transformToByteArray: async () => new Uint8Array(found.body) },
          ContentType: found.contentType,
          ContentLength: found.body.byteLength,
          ETag: found.etag,
        };
      }

      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix || "";
        const contents = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix))
          .map(([Key, val]) => ({ Key, Size: val.body.byteLength, ETag: val.etag }));
        return { Contents: contents, IsTruncated: false };
      }

      if (command instanceof DeleteObjectCommand) {
        store.delete(command.input.Key!);
        return { $metadata: { httpStatusCode: 204 } };
      }

      throw new Error(`Unexpected command: ${command?.constructor?.name}`);
    });

    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes("X-Amz-Expires=1")) {
        return new Response("<Error><Code>ExpiredRequest</Code><Message>Request has expired</Message></Error>", {
          status: 403,
        });
      }
      return new Response(
        "<Error><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match the signature you provided.</Message></Error>",
        { status: 403 }
      );
    });
  });

  afterEach(() => {
    sendSpy?.mockRestore();
    fetchSpy?.mockRestore();
  });

  it("configures presign S3Client with WHEN_REQUIRED checksum options and forcePathStyle", async () => {
    const { client } = createR2PresignClient(testConfig);
    expect(await client.config.region()).toBe("auto");
    expect(client.config.forcePathStyle).toBe(true);
    expect(await client.config.requestChecksumCalculation()).toBe("WHEN_REQUIRED");
    expect(await client.config.responseChecksumValidation()).toBe("WHEN_REQUIRED");
  });

  it("strictly confines object keys to the isolated UUID test prefix", () => {
    const runId = crypto.randomUUID();
    const prefix = buildVerifyPrefix(runId);
    expect(prefix).toBe(`${PRESIGN_VERIFY_PREFIX_ROOT}${runId}/`);
    expect(assertKeyWithinVerifyPrefix(prefix, `${prefix}staging/test.pdf`)).toBe(`${prefix}staging/test.pdf`);
    expect(() => assertKeyWithinVerifyPrefix(prefix, "historical-research/prod.pdf")).toThrow();
    expect(() => assertKeyWithinVerifyPrefix(prefix, `${prefix}../escape.pdf`)).toThrow();
    expect(() => buildVerifyPrefix("not-a-uuid")).toThrow();
  });

  it("redacts SigV4 credentials/signatures and reports exact signed headers", async () => {
    const { client, config } = createR2PresignClient(testConfig);
    const runId = crypto.randomUUID();
    const init = await initPresignVerifySession(runId, { client, config });

    const serializedDiagnostics = JSON.stringify(init.signedUrlDiagnostics);
    expect(serializedDiagnostics).not.toContain(testConfig.accessKeyId);
    expect(serializedDiagnostics).not.toContain(testConfig.secretAccessKey);

    const diagA = init.signedUrlDiagnostics.testA_validPut;
    expect(diagA.redactedUrl).toContain("X-Amz-Credential=%5BREDACTED%5D");
    expect(diagA.redactedUrl).toContain("X-Amz-Signature=%5BREDACTED%5D");
    expect(diagA.signedHeaders).toContain("host");
    expect(diagA.signedHeaders).toContain("content-length");
    expect(diagA.signedHeaders).toContain("content-type");

    // Verify AWS SDK v3.1197.0 default presigner behavior (omits content-type unless signableHeaders is passed)
    const diagDefault = init.signedUrlDiagnostics.testB_wrongContentTypePut;
    expect(diagDefault.signedHeaders).toContain("content-length");
    expect(diagDefault.signedHeaders).not.toContain("content-type");

    const parsed = inspectPresignedUrl(init.uploadUrls.testA_validPut, init.keys.testA, "PUT", 120);
    expect(redactPresignedUrl(init.uploadUrls.testA_validPut)).toBe(parsed.redactedUrl);

    // Verify dedicated HeadObjectCommand presigned URL (never reuses GET URL)
    // AWS SDK v3.1197.0 omits x-id query param on HeadObjectCommand (method HEAD is signed directly)
    const diagHead = init.signedUrlDiagnostics.testF_head;
    expect(diagHead.method).toBe("HEAD");
    expect(diagHead.redactedUrl).not.toContain("x-id=GetObject");
    expect(diagHead.redactedUrl).not.toContain("response-content-type");
    expect(diagHead.redactedUrl).not.toContain(testConfig.accessKeyId);
    expect(diagHead.redactedUrl).not.toContain(testConfig.secretAccessKey);
  });

  it("parses XML S3 error responses and redacts credentials", () => {
    const parsed = parseS3XmlError(
      '<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code><Message>Bad sig X-Amz-Signature=deadbeef</Message></Error>'
    );
    expect(parsed.code).toBe("SignatureDoesNotMatch");
    expect(parsed.message).not.toContain("deadbeef");
    expect(parsed.message).toContain("[REDACTED]");
  });

  it("attaches cf-copy-destination-if-none-match middleware to CopyObjectCommand", async () => {
    const cmd = buildCopyWithCfDestinationIfNoneMatch(
      testConfig.bucket,
      "smoke-tests/presign-verify-a/src.pdf",
      "smoke-tests/presign-verify-a/dst.pdf"
    );
    expect(cmd.middlewareStack.identify().some((id) => id.includes("addCfCopyDestinationIfNoneMatchHeader"))).toBe(
      true
    );
  });

  it("executes server verification matrix and guarantees zero leftover objects under prefix", async () => {
    const { client, config } = createR2PresignClient(testConfig);
    const runId = crypto.randomUUID();
    const prefix = buildVerifyPrefix(runId);

    // Place one sentinel object outside the test prefix to verify cleanup NEVER touches it
    store.set("unrelated/keep-me.pdf", {
      body: buildSyntheticPdf("keep"),
      contentType: "application/pdf",
      etag: '"keep"',
    });

    const init = await initPresignVerifySession(runId, { client, config });
    const sample = Buffer.from(init.payloads.samplePdfBase64, "base64");
    store.set(init.keys.testA, {
      body: sample,
      contentType: "application/pdf",
      etag: `"${crypto.createHash("md5").update(sample).digest("hex")}"`,
    });

    const report = await runServerSidePresignVerify(
      { runId, expectedSamplePdfBase64: init.payloads.samplePdfBase64, performCleanup: true },
      { client, config }
    );

    expect(report.nodeFetchTests.signedWrongContentType.httpStatus).toBe(403);
    expect(report.nodeFetchTests.signedWrongContentType.xmlErrorCode).toBe("SignatureDoesNotMatch");
    expect(report.nodeFetchTests.signedWrongContentType.existsAfterRequest).toBe(false);
    expect(report.nodeFetchTests.signedWrongContentType.verdict).toBe("PASS");
    expect(report.nodeFetchTests.signedOversized.verdict).toBe("PASS");
    expect(report.nodeFetchTests.signedUndersized.verdict).toBe("PASS");
    expect(report.testA_serverVerification.bytesMatchExpected).toBe(true);
    expect(report.testA_serverVerification.sha256).toBe(sha256Hex(sample));
    expect(report.testC_stagingToSealed.verdict).toBe("PASS");
    expect(report.testD_conditionalCreation.putIfNoneMatch.verdict).toBe("PASS");
    expect(report.testD_conditionalCreation.copyIfNoneMatch.verdict).toBe("PASS");
    expect(report.testD_conditionalCreation.copyCfDestinationHeader.verdict).toBe("PASS");
    expect(report.testE_duplicateRejection.verdict).toBe("PASS");
    expect(report.testF_expiredGetServerCheck.verdict).toBe("PASS");
    expect(report.testH_cleanup?.ok).toBe(true);
    expect(report.testH_cleanup?.remainingObjectCount).toBe(0);

    // Sentinel outside prefix must remain untouched
    expect(store.has("unrelated/keep-me.pdf")).toBe(true);
    // Nothing left inside test prefix
    expect(Array.from(store.keys()).filter((k) => k.startsWith(prefix))).toEqual([]);

    const manualCleanup = await cleanupVerifyPrefix(runId, { client, config });
    expect(manualCleanup.ok).toBe(true);
    expect(manualCleanup.remainingObjectCount).toBe(0);
  });

  it("redacts credential query params from extracted S3 errors", () => {
    const err = extractS3Error(
      new Error("Failed X-Amz-Credential=SECRET_KEY/20261227/auto/s3/aws4_request&X-Amz-Signature=deadbeef")
    );
    expect(err.message).not.toContain("SECRET_KEY");
    expect(err.message).not.toContain("deadbeef");
    expect(err.message).toContain("[REDACTED]");
  });
});
