import React, { useState } from 'react';
import { Check, Copy, Database, Loader2, Play, ShieldAlert, Trash2 } from 'lucide-react';
import { getAuthHeaders } from '../lib/authHeaders';
import { getApiUrl } from '../services/utils';

interface BrowserFetchOutcome {
  ok: boolean;
  status?: number;
  etag?: string | null;
  etagExposedToJs: boolean;
  contentType?: string | null;
  contentDisposition?: string | null;
  sha256MatchedSample?: boolean;
  errorName?: string;
  errorMessage?: string;
  opaqueOrNetworkOrCorsError?: boolean;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function sha256HexBrowser(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function browserPut(url: string, body: Uint8Array, contentType: string): Promise<BrowserFetchOutcome> {
  try {
    const payload = new Uint8Array(body.byteLength);
    payload.set(body);
    const res = await fetch(url, {
      method: 'PUT',
      // Deliberately omit Content-Length (forbidden browser Fetch header)
      headers: { 'Content-Type': contentType },
      body: payload,
    });
    const etag = res.headers.get('etag');
    const errorExcerpt = res.ok ? undefined : (await res.text()).slice(0, 240);
    return {
      ok: res.ok,
      status: res.status,
      etag,
      etagExposedToJs: etag !== null,
      contentType: res.headers.get('content-type'),
      errorMessage: errorExcerpt,
    };
  } catch (err: any) {
    return {
      ok: false,
      etagExposedToJs: false,
      errorName: err?.name || 'FetchError',
      errorMessage: err?.message || String(err),
      opaqueOrNetworkOrCorsError: err?.name === 'TypeError',
    };
  }
}

async function browserGet(url: string, expectedSha?: string): Promise<BrowserFetchOutcome> {
  try {
    const res = await fetch(url, { method: 'GET' });
    const etag = res.headers.get('etag');
    const contentType = res.headers.get('content-type');
    const contentDisposition = res.headers.get('content-disposition');
    if (!res.ok) {
      const errorExcerpt = (await res.text()).slice(0, 240);
      return {
        ok: false,
        status: res.status,
        etag,
        etagExposedToJs: etag !== null,
        contentType,
        contentDisposition,
        errorMessage: errorExcerpt,
      };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    const sha = await sha256HexBrowser(buf);
    return {
      ok: true,
      status: res.status,
      etag,
      etagExposedToJs: etag !== null,
      contentType,
      contentDisposition,
      sha256MatchedSample: expectedSha ? sha === expectedSha : undefined,
    };
  } catch (err: any) {
    return {
      ok: false,
      etagExposedToJs: false,
      errorName: err?.name || 'FetchError',
      errorMessage: err?.message || String(err),
      opaqueOrNetworkOrCorsError: err?.name === 'TypeError',
    };
  }
}

async function browserHead(url: string): Promise<BrowserFetchOutcome> {
  try {
    const res = await fetch(url, { method: 'HEAD' });
    const etag = res.headers.get('etag');
    return {
      ok: res.ok,
      status: res.status,
      etag,
      etagExposedToJs: etag !== null,
      contentType: res.headers.get('content-type'),
      contentDisposition: res.headers.get('content-disposition'),
    };
  } catch (err: any) {
    return {
      ok: false,
      etagExposedToJs: false,
      errorName: err?.name || 'FetchError',
      errorMessage: err?.message || String(err),
      opaqueOrNetworkOrCorsError: err?.name === 'TypeError',
    };
  }
}

export const TempR2PresignVerifyPanel: React.FC = () => {
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<string>('');
  const [report, setReport] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [lastRunId, setLastRunId] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);

  const runVerification = async () => {
    setRunning(true);
    setError(null);
    setReport(null);
    setCopied(false);
    let activeRunId: string | null = null;

    try {
      setPhase('1/5 Initializing isolated Phase 2A R2 prefix & presigned URLs...');
      const initHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const initRes = await fetch(getApiUrl('/api/admin/r2/presign-verify/init'), {
        method: 'POST',
        headers: initHeaders,
      });
      const initData = await initRes.json();
      if (!initRes.ok) {
        throw new Error(`Init failed (HTTP ${initRes.status}): ${initData?.error || 'Unknown error'}`);
      }
      activeRunId = initData.runId;
      setLastRunId(activeRunId);

      const sampleBytes = base64ToUint8Array(initData.payloads.samplePdfBase64);
      const oversizedBytes = base64ToUint8Array(initData.payloads.oversizedPdfBase64);
      const undersizedBytes = base64ToUint8Array(initData.payloads.undersizedPdfBase64);
      const expectedSha = initData.payloads.samplePdfSha256;

      setPhase('2/5 Running real browser presigned PUT tests (A, B, C staging) from this origin...');
      const testA = await browserPut(initData.uploadUrls.testA_validPut, sampleBytes, 'application/pdf');
      const testB = {
        wrongContentTypeUnsigned: await browserPut(
          initData.uploadUrls.testB_wrongContentTypePut,
          sampleBytes,
          'text/plain'
        ),
        wrongContentTypeSigned: await browserPut(
          initData.uploadUrls.testB_wrongContentTypeSignedPut,
          sampleBytes,
          'text/plain'
        ),
        oversized: await browserPut(
          initData.uploadUrls.testB_oversizedPut,
          oversizedBytes,
          'application/pdf'
        ),
        undersized: await browserPut(
          initData.uploadUrls.testB_undersizedPut,
          undersizedBytes,
          'application/pdf'
        ),
        unsignedLengthOversized: await browserPut(
          initData.uploadUrls.testB_unsignedLengthPut,
          oversizedBytes,
          'application/pdf'
        ),
      };
      const testCStaging = await browserPut(initData.uploadUrls.testC_stagingPut, sampleBytes, 'application/pdf');

      setPhase('3/5 Running real browser presigned GET/HEAD & expired URL tests (F, G)...');
      const testFAttachment = await browserGet(initData.downloadUrls.testF_attachmentGet, expectedSha);
      const testFInline = await browserGet(initData.downloadUrls.testF_inlineGet, expectedSha);
      const testFHead = await browserHead(initData.downloadUrls.testF_head);

      // Wait briefly so 1-second TTL URL is genuinely expired in the browser too
      await new Promise((r) => setTimeout(r, 2500));
      const testFExpired = await browserGet(initData.downloadUrls.testF_expiredGet);

      setPhase('4/5 Running server-side copy, conditional creation, duplicate & cleanup checks (C, D, E, F, H)...');
      const serverHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const serverRes = await fetch(getApiUrl('/api/admin/r2/presign-verify/run-server'), {
        method: 'POST',
        headers: serverHeaders,
        body: JSON.stringify({
          runId: activeRunId,
          expectedSamplePdfBase64: initData.payloads.samplePdfBase64,
          performCleanup: true,
        }),
      });
      const serverData = await serverRes.json();
      if (!serverRes.ok) {
        throw new Error(`Server check failed (HTTP ${serverRes.status}): ${serverData?.error || 'Unknown error'}`);
      }

      setPhase('5/5 Complete — redacted report ready.');
      setReport({
        phase: '2A-final-targeted',
        browserOrigin: window.location.origin,
        userAgent: navigator.userAgent,
        executedAt: new Date().toISOString(),
        bucket: initData.bucket,
        endpointOrigin: initData.endpointOrigin,
        prefix: initData.prefix,
        clientConfig: initData.clientConfig,
        signedUrlDiagnostics: initData.signedUrlDiagnostics,
        payloadSizes: {
          samplePdfSizeBytes: initData.payloads.samplePdfSizeBytes,
          oversizedPdfSizeBytes: initData.payloads.oversizedPdfSizeBytes,
          undersizedPdfSizeBytes: initData.payloads.undersizedPdfSizeBytes,
        },
        browserTests: {
          testA_presignedPut: testA,
          testB_constraints: testB,
          testC_stagingPut: testCStaging,
          testF_attachmentGet: testFAttachment,
          testF_inlineGet: testFInline,
          testF_headDedicated: testFHead,
          testF_expiredGet: testFExpired,
        },
        nodeFetchTests: serverData.nodeFetchTests,
        serverTests: {
          testA_serverVerification: serverData.testA_serverVerification,
          testB_serverVerification: serverData.testB_serverVerification,
          testC_stagingToSealed: serverData.testC_stagingToSealed,
          testF_expiredGetServerCheck: serverData.testF_expiredGetServerCheck,
        },
        conditionalCreationTests: {
          ...serverData.testD_conditionalCreation,
          duplicateRejection: serverData.testE_duplicateRejection,
        },
        cleanup: serverData.testH_cleanup,
      });
    } catch (err: any) {
      setError(err?.message || String(err));
      if (activeRunId) {
        try {
          const cleanupHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
          await fetch(getApiUrl('/api/admin/r2/presign-verify/cleanup'), {
            method: 'POST',
            headers: cleanupHeaders,
            body: JSON.stringify({ runId: activeRunId }),
          });
        } catch {
          // Reported separately if user triggers manual cleanup
        }
      }
    } finally {
      setRunning(false);
    }
  };

  const runManualCleanup = async () => {
    if (!lastRunId) return;
    setCleaning(true);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(getApiUrl('/api/admin/r2/presign-verify/cleanup'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ runId: lastRunId }),
      });
      const data = await res.json();
      setReport((prev: any) => (prev ? { ...prev, manualCleanup: data } : data));
    } catch (err: any) {
      setError(`Cleanup error: ${err?.message || String(err)}`);
    } finally {
      setCleaning(false);
    }
  };

  const copyReport = async () => {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('Clipboard copy blocked — select and copy from the text box below.');
    }
  };

  return (
    <div className="p-5 bg-slate-900 border border-amber-500/40 rounded-3xl text-slate-100 space-y-4 shadow-xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-black uppercase tracking-wider text-amber-400 flex items-center gap-2">
            <Database size={16} />
            Temporary Phase 2A — R2 Presign &amp; CORS Verification
          </h3>
          <p className="text-[11px] text-slate-300 mt-1">
            Isolated test under <code>smoke-tests/presign-verify-&#123;uuid&#125;/</code> with automatic cleanup. No Vault code or Firestore writes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={runVerification}
            disabled={running}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-black text-xs uppercase tracking-wider transition"
          >
            {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            {running ? 'Running...' : 'Run Phase 2A Verification'}
          </button>
          {lastRunId && (
            <button
              type="button"
              onClick={runManualCleanup}
              disabled={cleaning || running}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-bold text-slate-200"
            >
              <Trash2 size={13} />
              {cleaning ? 'Cleaning...' : 'Cleanup'}
            </button>
          )}
        </div>
      </div>

      {phase && (
        <div className="text-[11px] text-cyan-300 font-mono bg-slate-950/70 px-3 py-2 rounded-xl border border-slate-800">
          {phase}
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 text-xs text-rose-200 bg-rose-950/50 border border-rose-500/40 rounded-xl p-3">
          <ShieldAlert size={16} className="shrink-0 mt-0.5 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {report && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-emerald-300">
              Redacted Report (Origin: {report.browserOrigin}) — credentials &amp; signatures removed
            </span>
            <button
              type="button"
              onClick={copyReport}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold"
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? 'Copied JSON' : 'Copy Full JSON Report'}
            </button>
          </div>
          <textarea
            readOnly
            value={JSON.stringify(report, null, 2)}
            rows={18}
            className="w-full font-mono text-[11px] bg-slate-950 text-slate-200 border border-slate-700 rounded-xl p-3 focus:outline-none focus:ring-2 focus:ring-amber-400"
          />
        </div>
      )}
    </div>
  );
};
