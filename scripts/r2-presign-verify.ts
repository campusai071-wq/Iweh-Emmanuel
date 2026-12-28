import dotenv from "dotenv";
import { R2ConfigurationError } from "../api/r2.js";
import {
  cleanupVerifyPrefix,
  initPresignVerifySession,
  runServerSidePresignVerify,
  sha256Hex,
} from "../api/r2PresignVerify.js";

dotenv.config();

async function main() {
  let runId: string | null = null;
  try {
    const init = await initPresignVerifySession();
    runId = init.runId;

    const sampleBytes = Buffer.from(init.payloads.samplePdfBase64, "base64");
    const oversizedBytes = Buffer.from(init.payloads.oversizedPdfBase64, "base64");
    const undersizedBytes = Buffer.from(init.payloads.undersizedPdfBase64, "base64");

    // Note: Node fetch() is NOT a real browser CORS test. Browser CORS / real Origin
    // enforcement must be checked from a browser environment.
    const nodeFetchPut = async (url: string, body: Buffer, contentType: string) => {
      const res = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: new Uint8Array(body),
      });
      const text = res.ok ? "" : (await res.text()).slice(0, 240);
      return {
        ok: res.ok,
        status: res.status,
        etag: res.headers.get("etag"),
        errorExcerpt: text || undefined,
      };
    };

    const nodeTestA = await nodeFetchPut(init.uploadUrls.testA_validPut, sampleBytes, "application/pdf");
    const nodeTestB = {
      wrongContentTypeUnsigned: await nodeFetchPut(
        init.uploadUrls.testB_wrongContentTypePut,
        sampleBytes,
        "text/plain"
      ),
      wrongContentTypeSigned: await nodeFetchPut(
        init.uploadUrls.testB_wrongContentTypeSignedPut,
        sampleBytes,
        "text/plain"
      ),
      oversized: await nodeFetchPut(init.uploadUrls.testB_oversizedPut, oversizedBytes, "application/pdf"),
      undersized: await nodeFetchPut(init.uploadUrls.testB_undersizedPut, undersizedBytes, "application/pdf"),
      unsignedLength: await nodeFetchPut(init.uploadUrls.testB_unsignedLengthPut, oversizedBytes, "application/pdf"),
    };
    const nodeTestC = await nodeFetchPut(init.uploadUrls.testC_stagingPut, sampleBytes, "application/pdf");

    const getRes = await fetch(init.downloadUrls.testF_attachmentGet);
    const getBytes = Buffer.from(await getRes.arrayBuffer());
    const nodeTestF = {
      ok: getRes.ok,
      status: getRes.status,
      contentType: getRes.headers.get("content-type"),
      contentDisposition: getRes.headers.get("content-disposition"),
      etag: getRes.headers.get("etag"),
      sha256MatchesSample: sha256Hex(getBytes) === init.payloads.samplePdfSha256,
    };

    const headRes = await fetch(init.downloadUrls.testF_head, { method: "HEAD" });
    const nodeTestFHead = {
      ok: headRes.ok,
      status: headRes.status,
      contentType: headRes.headers.get("content-type"),
      etag: headRes.headers.get("etag"),
    };

    const serverReport = await runServerSidePresignVerify({
      runId: init.runId,
      expectedSamplePdfBase64: init.payloads.samplePdfBase64,
      performCleanup: true,
    });

    console.log(
      JSON.stringify(
        {
          mode: "node-cli (NOT real browser CORS)",
          bucket: init.bucket,
          endpointOrigin: init.endpointOrigin,
          prefix: init.prefix,
          clientConfig: init.clientConfig,
          signedUrlDiagnostics: init.signedUrlDiagnostics,
          nodeFetchChecks: {
            testA: nodeTestA,
            testB: nodeTestB,
            testC_stagingUpload: nodeTestC,
            testF_attachmentGet: nodeTestF,
            testF_headDedicated: nodeTestFHead,
          },
          nodeFetchTests: serverReport.nodeFetchTests,
          serverReport,
        },
        null,
        2
      )
    );

    if (!serverReport.testH_cleanup?.ok) {
      process.exitCode = 1;
    }
  } catch (err: any) {
    if (runId) {
      try {
        await cleanupVerifyPrefix(runId);
      } catch (cleanupErr: any) {
        console.error("[Phase 2A CLI] Cleanup failed:", cleanupErr?.message || cleanupErr);
      }
    }
    if (err instanceof R2ConfigurationError) {
      console.error(
        JSON.stringify(
          {
            success: false,
            code: err.code,
            error: err.message,
            missingEnvVars: err.missingEnvVars,
          },
          null,
          2
        )
      );
      process.exitCode = 2;
      return;
    }
    console.error("[Phase 2A CLI Error]:", err?.message || err);
    process.exitCode = 1;
  }
}

main();
