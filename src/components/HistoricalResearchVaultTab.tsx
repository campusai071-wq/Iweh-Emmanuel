import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  History,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getAuthHeaders } from '../lib/authHeaders';
import { getApiUrl } from '../services/utils';
import {
  ACADEMIC_SESSIONS_REGISTRY,
  CATEGORY_ALLOWED_MIMES,
  NON_VERIFIABLE_SOURCE_TIERS,
  OFFICIAL_SOURCE_TIERS,
  RESEARCH_DOCUMENT_CATEGORIES,
  RESEARCH_DOCUMENT_SCOPES,
  RESEARCH_SOURCE_TIERS,
  RESEARCH_VERIFICATION_STATUSES,
  ResearchAllowedMimeType,
  ResearchAuditLogRecord,
  ResearchDocumentAccessResponse,
  ResearchDocumentCategory,
  ResearchDocumentRecord,
  ResearchDocumentScope,
  ResearchDocumentVersionRecord,
  ResearchInstitutionOption,
  ResearchListResponse,
  ResearchSourceTier,
  ResearchVerificationStatus,
  getMaxAllowedBytesForUpload,
} from '../types/researchDocuments';

interface VaultRegistryState {
  academicSessions: string[];
  documentScopes: ResearchDocumentScope[];
  documentCategories: ResearchDocumentCategory[];
  sourceTiers: ResearchSourceTier[];
  verificationStatuses: ResearchVerificationStatus[];
  institutions: ResearchInstitutionOption[];
}

interface UploadErrorState {
  code?: string;
  message: string;
  canonicalDocumentId?: string;
  canonicalVersion?: number;
}

type UploadStage = 'idle' | 'hashing' | 'initiating' | 'uploading' | 'verifying' | 'completed' | 'error';

const FORMAT_LABELS: Record<string, string> = {
  INSTITUTIONAL: 'Institutional',
  NATIONAL: 'National',
  MULTI_INSTITUTION: 'Multi-Institution',
  OFFICIAL_INSTITUTIONAL: 'Official Institutional',
  OFFICIAL_NATIONAL: 'Official National',
  CREDIBLE_SECONDARY: 'Credible Secondary',
  RECONSTRUCTED_ESTIMATE: 'Reconstructed Estimate',
  PERSONAL_RECOLLECTION: 'Personal Recollection',
  VERIFIED: 'Verified',
  PENDING: 'Pending',
  DISPUTED: 'Disputed',
  CUTOFF_LIST: 'Cutoff List',
  ADMISSION_BROCHURE: 'Admission Brochure',
  POLICY_MEMO: 'Policy Memo',
  SCREENING_GUIDELINE: 'Screening Guideline',
  STATISTICAL_REPORT: 'Statistical Report',
  NEWS_CLIPPING: 'News Clipping',
  PORTAL_SCREENSHOT: 'Portal Screenshot',
  OTHER_PRIMARY_SOURCE: 'Other Primary Source',
};

function labelFor(value: string): string {
  return FORMAT_LABELS[value] || value.replace(/_/g, ' ');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function computeFileSha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function verificationBadgeClass(status: ResearchVerificationStatus): string {
  switch (status) {
    case 'VERIFIED':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
    case 'DISPUTED':
      return 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800';
    default:
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
  }
}

function sourceTierBadgeClass(tier: ResearchSourceTier): string {
  if (OFFICIAL_SOURCE_TIERS.includes(tier)) {
    return 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800';
  }
  if (NON_VERIFIABLE_SOURCE_TIERS.includes(tier)) {
    return 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
  return 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800';
}

const DEFAULT_REGISTRY: VaultRegistryState = {
  academicSessions: [...ACADEMIC_SESSIONS_REGISTRY],
  documentScopes: [...RESEARCH_DOCUMENT_SCOPES],
  documentCategories: [...RESEARCH_DOCUMENT_CATEGORIES],
  sourceTiers: [...RESEARCH_SOURCE_TIERS],
  verificationStatuses: [...RESEARCH_VERIFICATION_STATUSES],
  institutions: [],
};

const HistoricalResearchVaultTab: React.FC = () => {
  // Registry & metadata
  const [registry, setRegistry] = useState<VaultRegistryState>(DEFAULT_REGISTRY);
  const [registryLoading, setRegistryLoading] = useState(true);
  const [registryError, setRegistryError] = useState<string | null>(null);

  // Filters & debounced search
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filterInstitution, setFilterInstitution] = useState('');
  const [filterSession, setFilterSession] = useState('');
  const [filterSourceTier, setFilterSourceTier] = useState('');
  const [filterVerification, setFilterVerification] = useState('');
  const [filterCategory, setFilterCategory] = useState('');
  const [showDeletedArchive, setShowDeletedArchive] = useState(false);

  // List state
  const [items, setItems] = useState<ResearchDocumentRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [scannedCount, setScannedCount] = useState(0);
  const [scanLimitReached, setScanLimitReached] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Cleanup expired sessions state
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<string | null>(null);

  // Upload drawer state
  const [showUploadDrawer, setShowUploadDrawer] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadScope, setUploadScope] = useState<ResearchDocumentScope>('INSTITUTIONAL');
  const [uploadInstitutionId, setUploadInstitutionId] = useState('');
  const [uploadCoveredInstIds, setUploadCoveredInstIds] = useState<string[]>([]);
  const [uploadSession, setUploadSession] = useState(
    ACADEMIC_SESSIONS_REGISTRY[ACADEMIC_SESSIONS_REGISTRY.length - 3] || '2024/2025'
  );
  const [uploadCategory, setUploadCategory] = useState<ResearchDocumentCategory>('CUTOFF_LIST');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadSourceTier, setUploadSourceTier] = useState<ResearchSourceTier>('CREDIBLE_SECONDARY');
  const [uploadPublisher, setUploadPublisher] = useState('');
  const [uploadPubDate, setUploadPubDate] = useState('');
  const [uploadSourceUrl, setUploadSourceUrl] = useState('');
  const [uploadOfflineProvenance, setUploadOfflineProvenance] = useState('');
  const [uploadReportingPeriod, setUploadReportingPeriod] = useState('');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadLimitations, setUploadLimitations] = useState('');
  const [duplicateAck, setDuplicateAck] = useState(false);
  const [duplicateReason, setDuplicateReason] = useState('');
  const [uploadStage, setUploadStage] = useState<UploadStage>('idle');
  const [uploadError, setUploadError] = useState<UploadErrorState | null>(null);
  const [uploadSessionExpiry, setUploadSessionExpiry] = useState<string | null>(null);
  const [uploadSuccessDoc, setUploadSuccessDoc] = useState<ResearchDocumentRecord | null>(null);

  // Inspector state
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<ResearchDocumentRecord | null>(null);
  const [versions, setVersions] = useState<ResearchDocumentVersionRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<ResearchAuditLogRecord[]>([]);
  const [inspectorSection, setInspectorSection] = useState<'overview' | 'versions' | 'audit'>('overview');

  // Metadata edit form inside inspector
  const [editOpen, setEditOpen] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editSourceTier, setEditSourceTier] = useState<ResearchSourceTier>('CREDIBLE_SECONDARY');
  const [editPublisher, setEditPublisher] = useState('');
  const [editPubDate, setEditPubDate] = useState('');
  const [editSourceUrl, setEditSourceUrl] = useState('');
  const [editOfflineProvenance, setEditOfflineProvenance] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editLimitations, setEditLimitations] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editFeedback, setEditFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Verification controls inside inspector
  const [verifyTarget, setVerifyTarget] = useState<ResearchVerificationStatus>('VERIFIED');
  const [verifyReason, setVerifyReason] = useState('');
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verifyFeedback, setVerifyFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // New version upload inside inspector
  const [newVerFile, setNewVerFile] = useState<File | null>(null);
  const [newVerNotes, setNewVerNotes] = useState('');
  const [newVerDupAck, setNewVerDupAck] = useState(false);
  const [newVerDupReason, setNewVerDupReason] = useState('');
  const [newVerStage, setNewVerStage] = useState<UploadStage>('idle');
  const [newVerError, setNewVerError] = useState<UploadErrorState | null>(null);

  // Preview / Download state
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessInfo, setAccessInfo] = useState<ResearchDocumentAccessResponse | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const previewBlobUrlRef = useRef<string | null>(null);

  // Soft delete / restore / purge state
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleReason, setLifecycleReason] = useState('');
  const [lifecycleFeedback, setLifecycleFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [purgeConfirmChecked, setPurgeConfirmChecked] = useState(false);
  const [purgeConfirmText, setPurgeConfirmText] = useState('');

  // Global status banner
  const [globalNotice, setGlobalNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const revokePreviewBlob = useCallback(() => {
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    }
    setPreviewBlobUrl(null);
  }, []);

  useEffect(() => {
    return () => {
      if (previewBlobUrlRef.current) {
        URL.revokeObjectURL(previewBlobUrlRef.current);
      }
    };
  }, []);

  // Debounce search input >= 350ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 380);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Fetch canonical registry on mount
  const loadRegistry = useCallback(async () => {
    setRegistryLoading(true);
    setRegistryError(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(getApiUrl('/api/admin/research/documents/meta/registry'), { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Failed to load registry (${res.status})`);
      }
      setRegistry({
        academicSessions: data.academicSessions || [...ACADEMIC_SESSIONS_REGISTRY],
        documentScopes: data.documentScopes || [...RESEARCH_DOCUMENT_SCOPES],
        documentCategories: data.documentCategories || [...RESEARCH_DOCUMENT_CATEGORIES],
        sourceTiers: data.sourceTiers || [...RESEARCH_SOURCE_TIERS],
        verificationStatuses: data.verificationStatuses || [...RESEARCH_VERIFICATION_STATUSES],
        institutions: Array.isArray(data.institutions) ? data.institutions : [],
      });
    } catch (err: any) {
      setRegistryError(err?.message || 'Unable to load vault registry.');
    } finally {
      setRegistryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRegistry();
  }, [loadRegistry]);

  // Load documents list
  const fetchDocuments = useCallback(
    async (cursor?: string | null) => {
      const isLoadMore = Boolean(cursor);
      if (isLoadMore) setLoadingMore(true);
      else setListLoading(true);
      setListError(null);

      try {
        const params = new URLSearchParams();
        params.set('limit', '20');
        if (showDeletedArchive) params.set('onlyDeleted', 'true');
        if (debouncedQuery) params.set('q', debouncedQuery);
        if (filterInstitution) params.set('institutionId', filterInstitution);
        if (filterSession) params.set('academicSession', filterSession);
        if (filterSourceTier) params.set('sourceTier', filterSourceTier);
        if (filterVerification) params.set('verificationStatus', filterVerification);
        if (filterCategory) params.set('documentCategory', filterCategory);
        if (cursor) params.set('cursor', cursor);

        const headers = await getAuthHeaders();
        const res = await fetch(getApiUrl(`/api/admin/research/documents?${params.toString()}`), { headers });
        const data = (await res.json().catch(() => ({}))) as Partial<ResearchListResponse> & {
          success?: boolean;
          error?: string;
        };
        if (!res.ok || !data.success) {
          throw new Error(data.error || `Failed to load documents (${res.status})`);
        }
        const pageItems = Array.isArray(data.items) ? data.items : [];
        setItems((prev) => (isLoadMore ? [...prev, ...pageItems] : pageItems));
        setNextCursor(data.nextCursor ?? null);
        setHasMore(Boolean(data.hasMore));
        setScannedCount((prev) => (isLoadMore ? prev + (data.scannedCount || 0) : data.scannedCount || 0));
        setScanLimitReached(Boolean(data.scanLimitReached));
      } catch (err: any) {
        setListError(err?.message || 'Unable to load historical research documents.');
      } finally {
        setListLoading(false);
        setLoadingMore(false);
      }
    },
    [
      debouncedQuery,
      filterCategory,
      filterInstitution,
      filterSession,
      filterSourceTier,
      filterVerification,
      showDeletedArchive,
    ]
  );

  useEffect(() => {
    fetchDocuments(null);
  }, [fetchDocuments]);

  // Hydrate edit form when selectedDoc changes
  const syncEditFormFromDoc = useCallback((doc: ResearchDocumentRecord) => {
    setEditTitle(doc.title);
    setEditSourceTier(doc.sourceTier);
    setEditPublisher(doc.publisher || '');
    setEditPubDate(doc.publicationDate || '');
    setEditSourceUrl(doc.sourceUrl || '');
    setEditOfflineProvenance(doc.offlineProvenance || '');
    setEditNotes(doc.notes || '');
    setEditLimitations(doc.limitations || '');
    setVerifyTarget(doc.verificationStatus === 'VERIFIED' ? 'DISPUTED' : 'VERIFIED');
  }, []);

  const openDocumentDetail = useCallback(
    async (documentId: string) => {
      setSelectedDocId(documentId);
      setDetailLoading(true);
      setDetailError(null);
      setEditFeedback(null);
      setVerifyFeedback(null);
      setLifecycleFeedback(null);
      setAccessError(null);
      setAccessInfo(null);
      setPurgeConfirmChecked(false);
      setPurgeConfirmText('');
      setNewVerFile(null);
      setNewVerStage('idle');
      setNewVerError(null);
      revokePreviewBlob();

      try {
        const headers = await getAuthHeaders();
        const res = await fetch(getApiUrl(`/api/admin/research/documents/${encodeURIComponent(documentId)}`), {
          headers,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error || `Failed to load document detail (${res.status})`);
        }
        setSelectedDoc(data.document);
        setVersions(Array.isArray(data.versions) ? data.versions : []);
        setAuditLogs(Array.isArray(data.auditLogs) ? data.auditLogs : []);
        syncEditFormFromDoc(data.document);
      } catch (err: any) {
        setDetailError(err?.message || 'Unable to load document details.');
      } finally {
        setDetailLoading(false);
      }
    },
    [revokePreviewBlob, syncEditFormFromDoc]
  );

  const closeInspector = useCallback(() => {
    setSelectedDocId(null);
    setSelectedDoc(null);
    setVersions([]);
    setAuditLogs([]);
    setEditOpen(false);
    setAccessInfo(null);
    setAccessError(null);
    revokePreviewBlob();
  }, [revokePreviewBlob]);

  const acceptedMimesForUpload = useMemo(
    () => CATEGORY_ALLOWED_MIMES[uploadCategory] || [],
    [uploadCategory]
  );

  const acceptedMimesForNewVersion = useMemo(
    () => (selectedDoc ? CATEGORY_ALLOWED_MIMES[selectedDoc.documentCategory] || [] : []),
    [selectedDoc]
  );

  const toggleCoveredInstitution = (id: string) => {
    setUploadCoveredInstIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const resetUploadForm = () => {
    setUploadFile(null);
    setUploadTitle('');
    setUploadPublisher('');
    setUploadPubDate('');
    setUploadSourceUrl('');
    setUploadOfflineProvenance('');
    setUploadReportingPeriod('');
    setUploadNotes('');
    setUploadLimitations('');
    setUploadCoveredInstIds([]);
    setDuplicateAck(false);
    setDuplicateReason('');
    setUploadStage('idle');
    setUploadError(null);
    setUploadSessionExpiry(null);
    setUploadSuccessDoc(null);
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploadError(null);
    setUploadSuccessDoc(null);

    if (!uploadFile) {
      setUploadError({ message: 'Please select a file to upload.' });
      return;
    }

    const mime = uploadFile.type.toLowerCase() as ResearchAllowedMimeType;
    if (!acceptedMimesForUpload.includes(mime)) {
      setUploadError({
        code: 'MIME_CATEGORY_MISMATCH',
        message: `File type "${uploadFile.type || 'unknown'}" is not allowed for ${labelFor(uploadCategory)}. Allowed: ${acceptedMimesForUpload.join(', ')}.`,
      });
      return;
    }

    const maxBytes = getMaxAllowedBytesForUpload(uploadCategory, mime);
    if (uploadFile.size > maxBytes) {
      setUploadError({
        code: 'FILE_TOO_LARGE',
        message: `File size (${formatBytes(uploadFile.size)}) exceeds the ${formatBytes(maxBytes)} limit for this category.`,
      });
      return;
    }

    if (uploadScope === 'INSTITUTIONAL' && !uploadInstitutionId) {
      setUploadError({ message: 'Please select an institution.' });
      return;
    }
    if (uploadScope === 'MULTI_INSTITUTION' && uploadCoveredInstIds.length < 2) {
      setUploadError({ message: 'Select at least 2 institutions for multi-institution scope.' });
      return;
    }
    if (uploadTitle.trim().length < 3) {
      setUploadError({ message: 'Document title must be at least 3 characters.' });
      return;
    }

    try {
      setUploadStage('hashing');
      const sha256 = await computeFileSha256Hex(uploadFile);

      setUploadStage('initiating');
      const authHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const initPayload: Record<string, unknown> = {
        documentScope: uploadScope,
        institutionId: uploadScope === 'INSTITUTIONAL' ? uploadInstitutionId : uploadScope.toLowerCase(),
        coveredInstitutionIds: uploadScope === 'INSTITUTIONAL' ? [uploadInstitutionId] : uploadCoveredInstIds,
        academicSession: uploadSession,
        coveredAcademicSessions: [uploadSession],
        documentCategory: uploadCategory,
        title: uploadTitle.trim(),
        originalFilename: uploadFile.name,
        contentType: mime,
        fileSize: uploadFile.size,
        sha256,
        sourceTier: uploadSourceTier,
        publisher: uploadPublisher.trim() || null,
        publicationDate: uploadPubDate.trim() || null,
        sourceUrl: uploadSourceUrl.trim() || null,
        offlineProvenance: uploadOfflineProvenance.trim() || null,
        statisticalReportingPeriod: uploadReportingPeriod.trim() || null,
        notes: uploadNotes.trim() || null,
        limitations: uploadLimitations.trim() || null,
        duplicateAcknowledged: duplicateAck,
        duplicateReason: duplicateReason.trim() || null,
      };

      const initRes = await fetch(getApiUrl('/api/admin/research/documents/uploads/initiate'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(initPayload),
      });
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData.success) {
        setUploadStage('error');
        setUploadError({
          code: initData.code,
          message: initData.error || `Upload initiation failed (${initRes.status}).`,
          canonicalDocumentId: initData.details?.canonicalDocumentId,
          canonicalVersion: initData.details?.canonicalVersion,
        });
        return;
      }

      const sessionId: string = initData.session?.sessionId;
      const presignedPutUrl: string = initData.presignedPutUrl;
      setUploadSessionExpiry(initData.session?.presignedUrlExpiresAt || null);

      setUploadStage('uploading');
      // Deliberately omit Content-Length (forbidden browser Fetch header)
      let putRes: Response;
      try {
        putRes = await fetch(presignedPutUrl, {
          method: 'PUT',
          headers: { 'Content-Type': mime },
          body: uploadFile,
        });
      } catch (putErr: any) {
        setUploadStage('error');
        setUploadError({
          code: 'R2_PUT_NETWORK_OR_CORS',
          message: `Direct R2 upload failed (${putErr?.message || 'network/CORS error'}). Confirm the presigned URL has not expired and bucket CORS permits PUT from this origin.`,
        });
        return;
      }

      if (!putRes.ok) {
        setUploadStage('error');
        setUploadError({
          code: `R2_PUT_${putRes.status}`,
          message:
            putRes.status === 403
              ? 'Presigned upload URL expired or rejected (HTTP 403). Please initiate a fresh upload.'
              : `Direct R2 staging upload returned HTTP ${putRes.status}.`,
        });
        return;
      }

      setUploadStage('verifying');
      const completeHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const completeRes = await fetch(
        getApiUrl(`/api/admin/research/documents/uploads/${encodeURIComponent(sessionId)}/complete`),
        {
          method: 'POST',
          headers: completeHeaders,
        }
      );
      const completeData = await completeRes.json().catch(() => ({}));
      if (!completeRes.ok || !completeData.success) {
        setUploadStage('error');
        setUploadError({
          code: completeData.code,
          message: completeData.error || `Server verification failed (${completeRes.status}).`,
        });
        return;
      }

      setUploadStage('completed');
      setUploadSuccessDoc(completeData.document);
      setGlobalNotice({ type: 'ok', text: `Uploaded "${completeData.document.title}" as v1 (Pending verification).` });
      fetchDocuments(null);
    } catch (err: any) {
      setUploadStage('error');
      setUploadError({ message: err?.message || 'Unexpected error during upload.' });
    }
  };

  const handleNewVersionUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoc || !newVerFile) return;
    setNewVerError(null);

    const mime = newVerFile.type.toLowerCase() as ResearchAllowedMimeType;
    if (!acceptedMimesForNewVersion.includes(mime)) {
      setNewVerError({
        code: 'MIME_CATEGORY_MISMATCH',
        message: `File type "${newVerFile.type || 'unknown'}" is not allowed for ${labelFor(selectedDoc.documentCategory)}.`,
      });
      return;
    }

    try {
      setNewVerStage('hashing');
      const sha256 = await computeFileSha256Hex(newVerFile);

      setNewVerStage('initiating');
      const authHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const initRes = await fetch(
        getApiUrl(`/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}/versions/initiate`),
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            originalFilename: newVerFile.name,
            contentType: mime,
            fileSize: newVerFile.size,
            sha256,
            notes: newVerNotes.trim() || null,
            duplicateAcknowledged: newVerDupAck,
            duplicateReason: newVerDupReason.trim() || null,
          }),
        }
      );
      const initData = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initData.success) {
        setNewVerStage('error');
        setNewVerError({
          code: initData.code,
          message: initData.error || `Version initiation failed (${initRes.status}).`,
          canonicalDocumentId: initData.details?.canonicalDocumentId,
          canonicalVersion: initData.details?.canonicalVersion,
        });
        return;
      }

      setNewVerStage('uploading');
      const putRes = await fetch(initData.presignedPutUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mime },
        body: newVerFile,
      });
      if (!putRes.ok) {
        setNewVerStage('error');
        setNewVerError({
          code: `R2_PUT_${putRes.status}`,
          message: putRes.status === 403 ? 'Presigned URL expired (HTTP 403).' : `R2 upload failed (${putRes.status}).`,
        });
        return;
      }

      setNewVerStage('verifying');
      const completeHeaders = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const completeRes = await fetch(
        getApiUrl(`/api/admin/research/documents/uploads/${encodeURIComponent(initData.session.sessionId)}/complete`),
        { method: 'POST', headers: completeHeaders }
      );
      const completeData = await completeRes.json().catch(() => ({}));
      if (!completeRes.ok || !completeData.success) {
        setNewVerStage('error');
        setNewVerError({
          code: completeData.code,
          message: completeData.error || `Version verification failed (${completeRes.status}).`,
        });
        return;
      }

      setNewVerStage('completed');
      setNewVerFile(null);
      setNewVerNotes('');
      setNewVerDupAck(false);
      setNewVerDupReason('');
      await openDocumentDetail(selectedDoc.documentId);
      fetchDocuments(null);
    } catch (err: any) {
      setNewVerStage('error');
      setNewVerError({ message: err?.message || 'Unexpected error uploading new version.' });
    }
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoc) return;
    setEditBusy(true);
    setEditFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        getApiUrl(`/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}`),
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            title: editTitle.trim(),
            sourceTier: editSourceTier,
            publisher: editPublisher.trim() || null,
            publicationDate: editPubDate.trim() || null,
            sourceUrl: editSourceUrl.trim() || null,
            offlineProvenance: editOfflineProvenance.trim() || null,
            notes: editNotes.trim() || null,
            limitations: editLimitations.trim() || null,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Failed to update metadata (${res.status}).`);
      }
      const tierChanged = editSourceTier !== selectedDoc.sourceTier;
      setEditFeedback({
        type: 'ok',
        text: tierChanged
          ? 'Metadata saved. Verification status reset to PENDING because the source tier changed.'
          : 'Metadata saved.',
      });
      setEditOpen(false);
      await openDocumentDetail(selectedDoc.documentId);
      fetchDocuments(null);
    } catch (err: any) {
      setEditFeedback({ type: 'err', text: err?.message || 'Failed to update metadata.' });
    } finally {
      setEditBusy(false);
    }
  };

  const handleVerificationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDoc) return;
    setVerifyBusy(true);
    setVerifyFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        getApiUrl(`/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}/verification`),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            verificationStatus: verifyTarget,
            verificationReason: verifyReason.trim() || null,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Verification update rejected (${res.status}).`);
      }
      setVerifyReason('');
      setVerifyFeedback({ type: 'ok', text: `Verification status updated to ${labelFor(verifyTarget)}.` });
      await openDocumentDetail(selectedDoc.documentId);
      fetchDocuments(null);
    } catch (err: any) {
      setVerifyFeedback({ type: 'err', text: err?.message || 'Unable to update verification.' });
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleAccessDocument = async (intent: 'preview' | 'download', version?: number) => {
    if (!selectedDoc) return;
    setAccessBusy(true);
    setAccessError(null);
    revokePreviewBlob();
    try {
      const params = new URLSearchParams({ intent });
      if (version) params.set('version', String(version));
      const headers = await getAuthHeaders();
      const res = await fetch(
        getApiUrl(
          `/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}/access?${params.toString()}`
        ),
        { headers }
      );
      const data = (await res.json().catch(() => ({}))) as Partial<ResearchDocumentAccessResponse> & {
        success?: boolean;
        error?: string;
      };
      if (!res.ok || !data.success || !data.url || !data.mode) {
        throw new Error(data.error || `Access negotiation failed (${res.status}).`);
      }
      const info = data as ResearchDocumentAccessResponse;
      setAccessInfo(info);

      if (info.mode === 'stream') {
        const fileHeaders = await getAuthHeaders();
        const fileRes = await fetch(getApiUrl(info.url), { headers: fileHeaders });
        if (!fileRes.ok) {
          throw new Error(`Unable to fetch document stream (HTTP ${fileRes.status}).`);
        }
        const blob = await fileRes.blob();
        const objectUrl = URL.createObjectURL(blob);
        previewBlobUrlRef.current = objectUrl;
        setPreviewBlobUrl(objectUrl);

        if (intent === 'download' || info.downloadOnly) {
          const anchor = document.createElement('a');
          anchor.href = objectUrl;
          anchor.download = info.originalFilename;
          document.body.appendChild(anchor);
          anchor.click();
          document.body.removeChild(anchor);
        }
      }
    } catch (err: any) {
      setAccessError(err?.message || 'Unable to access document.');
    } finally {
      setAccessBusy(false);
    }
  };

  const handleSoftDelete = async () => {
    if (!selectedDoc) return;
    setLifecycleBusy(true);
    setLifecycleFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        getApiUrl(`/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}/soft-delete`),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason: lifecycleReason.trim() || null }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Soft delete failed (${res.status}).`);
      }
      setLifecycleReason('');
      setLifecycleFeedback({ type: 'ok', text: 'Document moved to deleted archive.' });
      await openDocumentDetail(selectedDoc.documentId);
      fetchDocuments(null);
    } catch (err: any) {
      setLifecycleFeedback({ type: 'err', text: err?.message || 'Soft delete failed.' });
    } finally {
      setLifecycleBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!selectedDoc) return;
    setLifecycleBusy(true);
    setLifecycleFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        getApiUrl(`/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}/restore`),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ reason: lifecycleReason.trim() || null }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Restore failed (${res.status}).`);
      }
      setLifecycleReason('');
      setLifecycleFeedback({ type: 'ok', text: 'Document restored to active vault.' });
      await openDocumentDetail(selectedDoc.documentId);
      fetchDocuments(null);
    } catch (err: any) {
      setLifecycleFeedback({ type: 'err', text: err?.message || 'Restore failed.' });
    } finally {
      setLifecycleBusy(false);
    }
  };

  const handleHardPurge = async () => {
    if (!selectedDoc) return;
    if (!purgeConfirmChecked || purgeConfirmText !== 'PURGE') return;
    setLifecycleBusy(true);
    setLifecycleFeedback(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(
        getApiUrl(`/api/admin/research/documents/${encodeURIComponent(selectedDoc.documentId)}/purge`),
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            confirmPermanentDelete: true,
            reason: lifecycleReason.trim() || 'Admin permanent purge',
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Permanent purge halted (${res.status}).`);
      }
      setGlobalNotice({
        type: 'ok',
        text: `Permanently purged ${selectedDoc.documentId} (${(data.deletedR2Keys || []).length} R2 object(s) deleted; audit log retained).`,
      });
      closeInspector();
      fetchDocuments(null);
    } catch (err: any) {
      setLifecycleFeedback({ type: 'err', text: err?.message || 'Hard purge failed. Safe to retry.' });
    } finally {
      setLifecycleBusy(false);
    }
  };

  const handleCleanupSessions = async () => {
    setCleanupBusy(true);
    setCleanupResult(null);
    try {
      const headers = await getAuthHeaders({ 'Content-Type': 'application/json' });
      const res = await fetch(getApiUrl('/api/admin/research/documents/sessions/cleanup'), {
        method: 'POST',
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Session cleanup failed (${res.status}).`);
      }
      setCleanupResult(
        `Scanned ${data.scanned}: cleaned ${data.cleanedSessions?.length || 0}, skipped active lease ${data.skippedActiveLease?.length || 0}, within 15m grace ${data.skippedWithinGraceWindow?.length || 0}, failed ${data.failedSessions?.length || 0}.`
      );
    } catch (err: any) {
      setCleanupResult(`Cleanup error: ${err?.message || 'Failed to run session cleanup.'}`);
    } finally {
      setCleanupBusy(false);
    }
  };

  const isOfficialTierSelected = OFFICIAL_SOURCE_TIERS.includes(uploadSourceTier);
  const isEditTierChanged = selectedDoc ? editSourceTier !== selectedDoc.sourceTier : false;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-gray-200 dark:border-gray-800 pb-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-red-600 dark:text-red-400">
            <Lock size={14} /> Private Admin Research Vault
          </div>
          <h3 className="text-xl font-black text-gray-900 dark:text-white mt-1">
            Historical Admission Research Documents
          </h3>
          <p className="text-sm text-gray-600 dark:text-slate-300 mt-1 max-w-2xl">
            Immutable archival storage for original cutoff lists, admission brochures, policy memos, and verified historical evidence.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCleanupSessions}
            disabled={cleanupBusy}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-bold rounded-lg border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            {cleanupBusy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Cleanup Expired Sessions
          </button>

          <button
            type="button"
            onClick={() => {
              setShowDeletedArchive((v) => !v);
              closeInspector();
            }}
            className={`inline-flex items-center gap-2 px-3 py-2 text-xs font-bold rounded-lg border transition-colors ${
              showDeletedArchive
                ? 'bg-amber-600 text-white border-amber-600'
                : 'border-gray-200 dark:border-gray-700 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-gray-800'
            }`}
          >
            <Archive size={14} />
            {showDeletedArchive ? 'Viewing Deleted Archive' : 'Deleted Archive'}
          </button>

          <button
            type="button"
            onClick={() => {
              resetUploadForm();
              setShowUploadDrawer(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors"
          >
            <Plus size={14} />
            Upload Document
          </button>
        </div>
      </div>

      {/* Notices */}
      {globalNotice && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-sm ${
            globalNotice.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-200'
          }`}
        >
          <span>{globalNotice.text}</span>
          <button type="button" onClick={() => setGlobalNotice(null)} aria-label="Dismiss notice">
            <X size={16} />
          </button>
        </div>
      )}

      {cleanupResult && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl border border-blue-200 bg-blue-50 text-blue-800 dark:bg-blue-950/30 dark:border-blue-800 dark:text-blue-200 text-xs">
          <span>{cleanupResult}</span>
          <button type="button" onClick={() => setCleanupResult(null)} aria-label="Dismiss cleanup result">
            <X size={14} />
          </button>
        </div>
      )}

      {registryError && (
        <div className="px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-200 text-xs flex items-center justify-between gap-2">
          <span>Registry warning: {registryError}</span>
          <button type="button" onClick={loadRegistry} className="underline font-bold">
            Retry
          </button>
        </div>
      )}

      {/* Search & Filters */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-3 bg-gray-50 dark:bg-gray-900/60 p-4 rounded-xl border border-gray-200 dark:border-gray-800">
        <div className="xl:col-span-2 relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search title, institution, publisher, filename..."
            aria-label="Search research documents"
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-red-500/40"
          />
        </div>

        <select
          value={filterInstitution}
          onChange={(e) => setFilterInstitution(e.target.value)}
          aria-label="Filter by institution"
          className="px-3 py-2 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-white"
        >
          <option value="">All Institutions</option>
          <option value="national">National / Cross-Institution</option>
          <option value="multi">Multiple Institutions</option>
          {registry.institutions.map((inst) => (
            <option key={inst.id} value={inst.id}>
              {inst.name} ({inst.id})
            </option>
          ))}
        </select>

        <select
          value={filterSession}
          onChange={(e) => setFilterSession(e.target.value)}
          aria-label="Filter by academic session"
          className="px-3 py-2 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-white"
        >
          <option value="">All Sessions</option>
          {registry.academicSessions.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <select
          value={filterSourceTier}
          onChange={(e) => setFilterSourceTier(e.target.value)}
          aria-label="Filter by source tier"
          className="px-3 py-2 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-white"
        >
          <option value="">All Source Tiers</option>
          {registry.sourceTiers.map((t) => (
            <option key={t} value={t}>
              {labelFor(t)}
            </option>
          ))}
        </select>

        <div className="flex gap-2">
          <select
            value={filterVerification}
            onChange={(e) => setFilterVerification(e.target.value)}
            aria-label="Filter by verification status"
            className="flex-1 px-2 py-2 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-white"
          >
            <option value="">All Status</option>
            {registry.verificationStatuses.map((v) => (
              <option key={v} value={v}>
                {labelFor(v)}
              </option>
            ))}
          </select>
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            aria-label="Filter by document category"
            className="flex-1 px-2 py-2 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-950 text-gray-900 dark:text-white"
          >
            <option value="">All Categories</option>
            {registry.documentCategories.map((c) => (
              <option key={c} value={c}>
                {labelFor(c)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Split View: Table + Inspector */}
      <div className={`grid grid-cols-1 ${selectedDocId ? 'xl:grid-cols-12' : ''} gap-5`}>
        {/* Document Table */}
        <div className={`${selectedDocId ? 'xl:col-span-7' : ''} space-y-3`}>
          {listError && (
            <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-200 text-sm flex items-center justify-between gap-2">
              <span>{listError}</span>
              <button type="button" onClick={() => fetchDocuments(null)} className="text-xs font-bold underline">
                Retry
              </button>
            </div>
          )}

          <div className="overflow-x-auto border border-gray-200 dark:border-gray-800 rounded-xl bg-white dark:bg-gray-950">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 dark:bg-gray-900 border-b border-gray-200 dark:border-gray-800 text-[11px] uppercase tracking-wider text-gray-500 dark:text-slate-400">
                <tr>
                  <th className="py-3 px-4">Document</th>
                  <th className="py-3 px-3">Session / Category</th>
                  <th className="py-3 px-3">Source Tier</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Size / Ver</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {listLoading ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-gray-500 dark:text-slate-400">
                      <Loader2 size={20} className="animate-spin inline mr-2" />
                      Loading research documents...
                    </td>
                  </tr>
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-gray-500 dark:text-slate-400">
                      {showDeletedArchive
                        ? 'No soft-deleted documents match the current filters.'
                        : 'No historical research documents found. Upload your first document to begin.'}
                    </td>
                  </tr>
                ) : (
                  items.map((doc) => {
                    const isSelected = doc.documentId === selectedDocId;
                    return (
                      <tr
                        key={doc.documentId}
                        onClick={() => openDocumentDetail(doc.documentId)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-red-50/70 dark:bg-red-950/20'
                            : 'hover:bg-gray-50 dark:hover:bg-gray-900/60'
                        }`}
                      >
                        <td className="py-3 px-4 max-w-[260px]">
                          <div className="font-bold text-gray-900 dark:text-white truncate">{doc.title}</div>
                          <div className="text-[11px] text-gray-500 dark:text-slate-400 truncate mt-0.5">
                            {doc.institutionName}
                            {doc.isDeleted && ' • Deleted'}
                            {doc.downloadOnly && ' • TIFF (Download only)'}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-semibold text-gray-800 dark:text-slate-200">{doc.academicSession}</div>
                          <div className="text-[11px] text-gray-500 dark:text-slate-400">
                            {labelFor(doc.documentCategory)}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-block px-2 py-0.5 text-[10px] font-bold border rounded ${sourceTierBadgeClass(doc.sourceTier)}`}>
                            {labelFor(doc.sourceTier)}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className={`inline-block px-2 py-0.5 text-[10px] font-bold border rounded ${verificationBadgeClass(doc.verificationStatus)}`}>
                            {labelFor(doc.verificationStatus)}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap text-gray-600 dark:text-slate-300">
                          <div className="font-semibold">v{doc.version}</div>
                          <div className="text-[11px] text-gray-500 dark:text-slate-400">{formatBytes(doc.fileSize)}</div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Bounded Pagination Footer (no fabricated exact total) */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-gray-500 dark:text-slate-400 px-1">
            <span>
              Showing {items.length} loaded document{items.length === 1 ? '' : 's'}
              {scannedCount > items.length ? ` (scanned ${scannedCount} records)` : ''}
              {scanLimitReached ? ' — bounded scan cap reached; refine filters or load next page.' : ''}
            </span>
            {hasMore && nextCursor && (
              <button
                type="button"
                onClick={() => fetchDocuments(nextCursor)}
                disabled={loadingMore}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-bold rounded-lg border border-gray-300 dark:border-gray-700 text-gray-800 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
              >
                {loadingMore && <Loader2 size={12} className="animate-spin" />}
                Load More
              </button>
            )}
          </div>
        </div>

        {/* Document Detail Inspector */}
        {selectedDocId && (
          <div className="xl:col-span-5 border border-gray-200 dark:border-gray-800 rounded-xl bg-white dark:bg-gray-950 p-4 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-gray-200 dark:border-gray-800 pb-3">
              <div className="min-w-0">
                <div className="text-[10px] font-mono text-gray-500 dark:text-slate-400 truncate">{selectedDocId}</div>
                <h4 className="text-base font-black text-gray-900 dark:text-white mt-0.5 break-words">
                  {selectedDoc?.title || 'Loading...'}
                </h4>
              </div>
              <button
                type="button"
                onClick={closeInspector}
                className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
                aria-label="Close inspector"
              >
                <X size={16} />
              </button>
            </div>

            {detailLoading ? (
              <div className="py-10 text-center text-sm text-gray-500 dark:text-slate-400">
                <Loader2 size={18} className="animate-spin inline mr-2" />
                Loading document details...
              </div>
            ) : detailError ? (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs">
                {detailError}
              </div>
            ) : selectedDoc ? (
              <>
                {/* Inspector Tabs */}
                <div className="flex gap-1 border-b border-gray-200 dark:border-gray-800">
                  {([
                    { id: 'overview', label: 'Overview', icon: FileText },
                    { id: 'versions', label: `Versions (${versions.length})`, icon: History },
                    { id: 'audit', label: `Audit (${auditLogs.length})`, icon: Clock },
                  ] as const).map((tab) => {
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setInspectorSection(tab.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 transition-colors ${
                          inspectorSection === tab.id
                            ? 'border-red-600 text-red-600 dark:text-red-400'
                            : 'border-transparent text-gray-500 hover:text-gray-800 dark:text-slate-400 dark:hover:text-white'
                        }`}
                      >
                        <Icon size={13} />
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {inspectorSection === 'overview' && (
                  <div className="space-y-4">
                    {/* Badges */}
                    <div className="flex flex-wrap gap-2">
                      <span className={`px-2 py-0.5 text-[10px] font-bold border rounded ${sourceTierBadgeClass(selectedDoc.sourceTier)}`}>
                        {labelFor(selectedDoc.sourceTier)}
                      </span>
                      <span className={`px-2 py-0.5 text-[10px] font-bold border rounded ${verificationBadgeClass(selectedDoc.verificationStatus)}`}>
                        {labelFor(selectedDoc.verificationStatus)}
                      </span>
                      <span className="px-2 py-0.5 text-[10px] font-bold border rounded border-gray-200 dark:border-gray-700 text-gray-600 dark:text-slate-300">
                        v{selectedDoc.version} • {selectedDoc.contentType}
                      </span>
                      {selectedDoc.isDeleted && (
                        <span className="px-2 py-0.5 text-[10px] font-bold border rounded bg-red-100 text-red-800 border-red-300 dark:bg-red-950/50 dark:text-red-200">
                          Soft Deleted
                        </span>
                      )}
                    </div>

                    {/* Preview & Download Actions */}
                    <div className="flex flex-wrap gap-2">
                      {!selectedDoc.downloadOnly && (
                        <button
                          type="button"
                          onClick={() => handleAccessDocument('preview')}
                          disabled={accessBusy}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 hover:opacity-90 disabled:opacity-50"
                        >
                          {accessBusy ? <Loader2 size={13} className="animate-spin" /> : <Eye size={13} />}
                          Preview Original
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleAccessDocument('download')}
                        disabled={accessBusy}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg border border-gray-300 dark:border-gray-700 text-gray-800 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
                      >
                        <Download size={13} />
                        {selectedDoc.downloadOnly ? 'Archival TIFF — Download Original to View' : 'Download Original'}
                      </button>
                    </div>

                    {selectedDoc.downloadOnly && (
                      <div className="p-2.5 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 text-[11px] text-amber-800 dark:text-amber-200">
                        Archival TIFF — Download Original to View. Browsers do not safely render raw TIFF files inline.
                      </div>
                    )}

                    {accessError && (
                      <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 text-xs">
                        {accessError}
                      </div>
                    )}

                    {accessInfo && accessInfo.mode === 'presigned_get' && (
                      <div className="p-3 rounded-lg border border-blue-200 bg-blue-50 dark:bg-blue-950/30 dark:border-blue-800 text-xs space-y-1.5">
                        <div className="font-bold text-blue-800 dark:text-blue-200">
                          File exceeds 4 MiB proxy cap — short-lived download link ready ({accessInfo.expiresInSeconds || 60}s).
                        </div>
                        <a
                          href={accessInfo.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-bold text-blue-700 dark:text-blue-300 underline"
                        >
                          Open / Download {accessInfo.originalFilename}
                          <ExternalLink size={12} />
                        </a>
                      </div>
                    )}

                    {previewBlobUrl && accessInfo && !accessInfo.downloadOnly && accessInfo.mode === 'stream' && (
                      <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-900">
                        <div className="flex items-center justify-between px-3 py-1.5 bg-gray-200/70 dark:bg-gray-800 text-[11px] text-gray-700 dark:text-slate-300">
                          <span>Secure Stream Preview (v{accessInfo.version})</span>
                          <button type="button" onClick={revokePreviewBlob} className="font-bold underline">
                            Close Preview
                          </button>
                        </div>
                        {accessInfo.contentType === 'application/pdf' ? (
                          <iframe
                            title={`Preview of ${selectedDoc.title}`}
                            src={previewBlobUrl}
                            className="w-full h-72 bg-white"
                          />
                        ) : (
                          <img
                            src={previewBlobUrl}
                            alt={selectedDoc.title}
                            className="w-full max-h-80 object-contain bg-gray-950/5"
                          />
                        )}
                      </div>
                    )}

                    {/* Metadata Grid */}
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs bg-gray-50 dark:bg-gray-900/60 p-3 rounded-lg border border-gray-200 dark:border-gray-800">
                      <div>
                        <dt className="text-[10px] uppercase text-gray-500">Institution</dt>
                        <dd className="font-semibold text-gray-900 dark:text-white">{selectedDoc.institutionName}</dd>
                      </div>
                      <div>
                        <dt className="text-[10px] uppercase text-gray-500">Academic Session</dt>
                        <dd className="font-semibold text-gray-900 dark:text-white">{selectedDoc.academicSession}</dd>
                      </div>
                      <div>
                        <dt className="text-[10px] uppercase text-gray-500">Category</dt>
                        <dd className="font-semibold text-gray-900 dark:text-white">{labelFor(selectedDoc.documentCategory)}</dd>
                      </div>
                      <div>
                        <dt className="text-[10px] uppercase text-gray-500">Publisher</dt>
                        <dd className="font-semibold text-gray-900 dark:text-white">{selectedDoc.publisher || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[10px] uppercase text-gray-500">Publication Date</dt>
                        <dd className="text-gray-800 dark:text-slate-200">{selectedDoc.publicationDate || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[10px] uppercase text-gray-500">Evidence Links</dt>
                        <dd className="font-semibold text-gray-900 dark:text-white">{selectedDoc.evidenceLinkCount ?? 0}</dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-[10px] uppercase text-gray-500">SHA-256</dt>
                        <dd className="font-mono text-[10px] text-gray-700 dark:text-slate-300 break-all">{selectedDoc.sha256}</dd>
                      </div>
                      {selectedDoc.sourceUrl && (
                        <div className="col-span-2">
                          <dt className="text-[10px] uppercase text-gray-500">Source URL</dt>
                          <dd>
                            <a
                              href={selectedDoc.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-600 dark:text-blue-400 underline break-all"
                            >
                              {selectedDoc.sourceUrl}
                            </a>
                          </dd>
                        </div>
                      )}
                      {selectedDoc.offlineProvenance && (
                        <div className="col-span-2">
                          <dt className="text-[10px] uppercase text-gray-500">Offline Provenance</dt>
                          <dd className="text-gray-800 dark:text-slate-200">{selectedDoc.offlineProvenance}</dd>
                        </div>
                      )}
                      {selectedDoc.verificationReason && (
                        <div className="col-span-2">
                          <dt className="text-[10px] uppercase text-gray-500">Verification Note</dt>
                          <dd className="text-gray-800 dark:text-slate-200">{selectedDoc.verificationReason}</dd>
                        </div>
                      )}
                      {selectedDoc.notes && (
                        <div className="col-span-2">
                          <dt className="text-[10px] uppercase text-gray-500">Notes</dt>
                          <dd className="text-gray-800 dark:text-slate-200 whitespace-pre-wrap">{selectedDoc.notes}</dd>
                        </div>
                      )}
                      {selectedDoc.limitations && (
                        <div className="col-span-2">
                          <dt className="text-[10px] uppercase text-gray-500">Limitations</dt>
                          <dd className="text-gray-800 dark:text-slate-200 whitespace-pre-wrap">{selectedDoc.limitations}</dd>
                        </div>
                      )}
                    </dl>

                    {/* Edit Metadata Drawer Toggle */}
                    {!selectedDoc.isDeleted && (
                      <div className="border border-gray-200 dark:border-gray-800 rounded-lg p-3 space-y-3">
                        <div className="flex items-center justify-between">
                          <h5 className="text-xs font-bold text-gray-900 dark:text-white">Metadata & Classification</h5>
                          <button
                            type="button"
                            onClick={() => setEditOpen((o) => !o)}
                            className="text-xs font-bold text-red-600 dark:text-red-400 hover:underline"
                          >
                            {editOpen ? 'Cancel' : 'Edit'}
                          </button>
                        </div>

                        {editFeedback && (
                          <div
                            className={`text-xs p-2 rounded ${
                              editFeedback.type === 'ok'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                                : 'bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'
                            }`}
                          >
                            {editFeedback.text}
                          </div>
                        )}

                        {editOpen && (
                          <form onSubmit={handleSaveMetadata} className="space-y-2.5 text-xs">
                            <div>
                              <label className="block text-[11px] font-bold text-gray-600 dark:text-slate-300 mb-1">
                                Title
                              </label>
                              <input
                                type="text"
                                value={editTitle}
                                onChange={(e) => setEditTitle(e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-bold text-gray-600 dark:text-slate-300 mb-1">
                                Source Tier
                              </label>
                              <select
                                value={editSourceTier}
                                onChange={(e) => setEditSourceTier(e.target.value as ResearchSourceTier)}
                                className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                              >
                                {registry.sourceTiers.map((t) => (
                                  <option key={t} value={t}>
                                    {labelFor(t)}
                                  </option>
                                ))}
                              </select>
                              {isEditTierChanged && (
                                <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 flex items-center gap-1">
                                  <AlertTriangle size={12} />
                                  Changing source tier automatically resets verification to PENDING.
                                </p>
                              )}
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="text"
                                value={editPublisher}
                                onChange={(e) => setEditPublisher(e.target.value)}
                                placeholder="Publisher"
                                className="px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                              />
                              <input
                                type="date"
                                value={editPubDate}
                                onChange={(e) => setEditPubDate(e.target.value)}
                                className="px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                              />
                            </div>
                            <input
                              type="url"
                              value={editSourceUrl}
                              onChange={(e) => setEditSourceUrl(e.target.value)}
                              placeholder="https://... source URL"
                              className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                            />
                            <input
                              type="text"
                              value={editOfflineProvenance}
                              onChange={(e) => setEditOfflineProvenance(e.target.value)}
                              placeholder="Offline provenance (if no URL)"
                              className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                            />
                            <textarea
                              value={editNotes}
                              onChange={(e) => setEditNotes(e.target.value)}
                              rows={2}
                              placeholder="Notes"
                              className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                            />
                            <textarea
                              value={editLimitations}
                              onChange={(e) => setEditLimitations(e.target.value)}
                              rows={2}
                              placeholder="Limitations"
                              className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                            />
                            <button
                              type="submit"
                              disabled={editBusy}
                              className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold disabled:opacity-50"
                            >
                              {editBusy ? 'Saving...' : 'Save Changes'}
                            </button>
                          </form>
                        )}
                      </div>
                    )}

                    {/* Verification Controls */}
                    {!selectedDoc.isDeleted && (
                      <form
                        onSubmit={handleVerificationSubmit}
                        className="border border-gray-200 dark:border-gray-800 rounded-lg p-3 space-y-2.5 text-xs"
                      >
                        <h5 className="font-bold text-gray-900 dark:text-white flex items-center gap-1.5">
                          <ShieldCheck size={14} className="text-emerald-600" />
                          Update Verification Status
                        </h5>
                        {NON_VERIFIABLE_SOURCE_TIERS.includes(selectedDoc.sourceTier) && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300">
                            {labelFor(selectedDoc.sourceTier)} documents cannot be marked VERIFIED.
                          </p>
                        )}
                        <div className="flex gap-2">
                          <select
                            value={verifyTarget}
                            onChange={(e) => setVerifyTarget(e.target.value as ResearchVerificationStatus)}
                            className="px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                          >
                            {registry.verificationStatuses.map((v) => (
                              <option
                                key={v}
                                value={v}
                                disabled={v === 'VERIFIED' && NON_VERIFIABLE_SOURCE_TIERS.includes(selectedDoc.sourceTier)}
                              >
                                {labelFor(v)}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={verifyReason}
                            onChange={(e) => setVerifyReason(e.target.value)}
                            placeholder={
                              verifyTarget === 'DISPUTED' || (verifyTarget === 'VERIFIED' && OFFICIAL_SOURCE_TIERS.includes(selectedDoc.sourceTier))
                                ? 'Reason required'
                                : 'Optional note'
                            }
                            className="flex-1 px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                          />
                        </div>
                        {verifyFeedback && (
                          <div
                            className={`p-2 rounded ${
                              verifyFeedback.type === 'ok'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                                : 'bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'
                            }`}
                          >
                            {verifyFeedback.text}
                          </div>
                        )}
                        <button
                          type="submit"
                          disabled={verifyBusy}
                          className="px-3 py-1.5 rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 font-bold disabled:opacity-50"
                        >
                          {verifyBusy ? 'Updating...' : 'Apply Verification'}
                        </button>
                      </form>
                    )}

                    {/* Lifecycle: Soft Delete / Restore / Hard Purge */}
                    <div className="border border-gray-200 dark:border-gray-800 rounded-lg p-3 space-y-2.5 text-xs">
                      <h5 className="font-bold text-gray-900 dark:text-white flex items-center gap-1.5">
                        <ShieldAlert size={14} className="text-red-600" />
                        Lifecycle & Archival
                      </h5>

                      {lifecycleFeedback && (
                        <div
                          className={`p-2 rounded ${
                            lifecycleFeedback.type === 'ok'
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                              : 'bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'
                          }`}
                        >
                          {lifecycleFeedback.text}
                        </div>
                      )}

                      <input
                        type="text"
                        value={lifecycleReason}
                        onChange={(e) => setLifecycleReason(e.target.value)}
                        placeholder="Optional reason for audit log"
                        className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                      />

                      {!selectedDoc.isDeleted ? (
                        <button
                          type="button"
                          onClick={handleSoftDelete}
                          disabled={lifecycleBusy}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-400 text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30 font-bold disabled:opacity-50"
                        >
                          <Archive size={13} />
                          Soft-Delete to Archive
                        </button>
                      ) : (
                        <div className="space-y-3">
                          <button
                            type="button"
                            onClick={handleRestore}
                            disabled={lifecycleBusy || selectedDoc.purgeState !== 'NONE'}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-500 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-bold disabled:opacity-50"
                          >
                            <RotateCcw size={13} />
                            Restore Document
                          </button>

                          <div className="p-3 rounded-lg border border-red-300 dark:border-red-800 bg-red-50/70 dark:bg-red-950/30 space-y-2">
                            <div className="font-bold text-red-800 dark:text-red-200">
                              Permanent Hard Purge (Irreversible)
                            </div>
                            {(selectedDoc.evidenceLinkCount ?? 0) > 0 ? (
                              <p className="text-red-700 dark:text-red-300">
                                Disabled: document has {selectedDoc.evidenceLinkCount} active evidence link(s).
                              </p>
                            ) : (
                              <>
                                <label className="flex items-start gap-2 text-red-800 dark:text-red-200">
                                  <input
                                    type="checkbox"
                                    checked={purgeConfirmChecked}
                                    onChange={(e) => setPurgeConfirmChecked(e.target.checked)}
                                    className="mt-0.5"
                                  />
                                  <span>
                                    I understand this permanently deletes all R2 objects and version records for this document (audit logs are retained).
                                  </span>
                                </label>
                                <input
                                  type="text"
                                  value={purgeConfirmText}
                                  onChange={(e) => setPurgeConfirmText(e.target.value)}
                                  placeholder="Type PURGE to confirm"
                                  className="w-full px-2.5 py-1.5 rounded border border-red-300 dark:border-red-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                                />
                                <button
                                  type="button"
                                  onClick={handleHardPurge}
                                  disabled={lifecycleBusy || !purgeConfirmChecked || purgeConfirmText !== 'PURGE'}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white font-bold disabled:opacity-40"
                                >
                                  <Trash2 size={13} />
                                  Permanently Purge Document
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {inspectorSection === 'versions' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      {versions.length === 0 ? (
                        <p className="text-xs text-gray-500">No version records found.</p>
                      ) : (
                        versions.map((ver) => (
                          <div
                            key={ver.version}
                            className="p-3 rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900/50 text-xs space-y-1.5"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-black text-gray-900 dark:text-white">
                                v{ver.version} {ver.version === selectedDoc.version ? '(Current)' : ''}
                              </span>
                              <span className={`px-2 py-0.5 text-[10px] font-bold border rounded ${verificationBadgeClass(ver.verificationStatus)}`}>
                                {labelFor(ver.verificationStatus)}
                              </span>
                            </div>
                            <div className="text-[11px] text-gray-600 dark:text-slate-300 truncate">
                              {ver.originalFilename} • {formatBytes(ver.fileSize)} • {ver.contentType}
                            </div>
                            <div className="text-[10px] font-mono text-gray-500 break-all">{ver.sha256}</div>
                            <div className="flex items-center justify-between pt-1">
                              <span className="text-[10px] text-gray-500">{formatDate(ver.uploadedAt)}</span>
                              <div className="flex gap-2">
                                {!ver.downloadOnly && (
                                  <button
                                    type="button"
                                    onClick={() => handleAccessDocument('preview', ver.version)}
                                    className="text-[11px] font-bold text-gray-700 dark:text-slate-200 underline"
                                  >
                                    Preview
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleAccessDocument('download', ver.version)}
                                  className="text-[11px] font-bold text-red-600 dark:text-red-400 underline"
                                >
                                  Download
                                </button>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    {!selectedDoc.isDeleted && (
                      <form
                        onSubmit={handleNewVersionUpload}
                        className="border border-gray-200 dark:border-gray-800 rounded-lg p-3 space-y-2.5 text-xs"
                      >
                        <h5 className="font-bold text-gray-900 dark:text-white flex items-center gap-1.5">
                          <Upload size={13} /> Upload New Immutable Version
                        </h5>
                        <p className="text-[11px] text-gray-500 dark:text-slate-400">
                          Allowed MIME types: {acceptedMimesForNewVersion.join(', ')}. New versions start as PENDING.
                        </p>
                        <input
                          type="file"
                          accept={acceptedMimesForNewVersion.join(',')}
                          onChange={(e) => setNewVerFile(e.target.files?.[0] || null)}
                          className="w-full text-[11px]"
                        />
                        <input
                          type="text"
                          value={newVerNotes}
                          onChange={(e) => setNewVerNotes(e.target.value)}
                          placeholder="Version notes (optional)"
                          className="w-full px-2.5 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                        />

                        {newVerError?.code === 'DUPLICATE_CHECKSUM_ACK_REQUIRED' && (
                          <div className="p-2.5 rounded border border-amber-300 bg-amber-50 dark:bg-amber-950/30 space-y-1.5">
                            <p className="text-amber-800 dark:text-amber-200 font-semibold">
                              Identical bytes exist ({newVerError.canonicalDocumentId} v{newVerError.canonicalVersion}).
                            </p>
                            <label className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
                              <input
                                type="checkbox"
                                checked={newVerDupAck}
                                onChange={(e) => setNewVerDupAck(e.target.checked)}
                              />
                              Acknowledge duplicate checksum
                            </label>
                            <input
                              type="text"
                              value={newVerDupReason}
                              onChange={(e) => setNewVerDupReason(e.target.value)}
                              placeholder="Reason (min 5 characters)"
                              className="w-full px-2 py-1 rounded border border-amber-300 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                            />
                          </div>
                        )}

                        {newVerError && newVerError.code !== 'DUPLICATE_CHECKSUM_ACK_REQUIRED' && (
                          <div className="p-2 rounded bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300">
                            {newVerError.message}
                          </div>
                        )}

                        {newVerStage !== 'idle' && newVerStage !== 'error' && (
                          <div className="text-[11px] text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                            {newVerStage === 'completed' ? (
                              <CheckCircle2 size={13} className="text-emerald-600" />
                            ) : (
                              <Loader2 size={13} className="animate-spin" />
                            )}
                            Stage: {newVerStage}
                          </div>
                        )}

                        <button
                          type="submit"
                          disabled={!newVerFile || ['hashing', 'initiating', 'uploading', 'verifying'].includes(newVerStage)}
                          className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-bold disabled:opacity-50"
                        >
                          Upload v{(selectedDoc.version || 1) + 1}
                        </button>
                      </form>
                    )}
                  </div>
                )}

                {inspectorSection === 'audit' && (
                  <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                    {auditLogs.length === 0 ? (
                      <p className="text-xs text-gray-500">No audit entries recorded yet.</p>
                    ) : (
                      auditLogs.map((log) => (
                        <div
                          key={log.auditId}
                          className="p-2.5 rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-900/50 text-[11px] space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-gray-900 dark:text-white">{log.action}</span>
                            <span className="text-[10px] text-gray-500">{formatDate(log.timestamp)}</span>
                          </div>
                          <div className="text-gray-600 dark:text-slate-300">
                            Actor: {log.actor?.email || log.actor?.uid || 'system'}
                            {log.version ? ` • v${log.version}` : ''}
                          </div>
                          {log.reason && <div className="text-gray-700 dark:text-slate-200 italic">"{log.reason}"</div>}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}
      </div>

      {/* Upload Document Modal / Drawer */}
      {showUploadDrawer && (
        <div className="fixed inset-0 z-50 bg-black/50 flex justify-end">
          <div className="w-full max-w-xl bg-white dark:bg-gray-950 h-full overflow-y-auto shadow-2xl border-l border-gray-200 dark:border-gray-800 p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-gray-200 dark:border-gray-800 pb-4">
              <div>
                <h4 className="text-lg font-black text-gray-900 dark:text-white">Upload Historical Research Document</h4>
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                  Browser computes SHA-256 and uploads directly to private R2 staging before server verification.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowUploadDrawer(false)}
                className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
                aria-label="Close upload drawer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} className="space-y-4 text-xs">
              {/* File & Category */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-gray-700 dark:text-slate-200 mb-1">Category</label>
                  <select
                    value={uploadCategory}
                    onChange={(e) => setUploadCategory(e.target.value as ResearchDocumentCategory)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  >
                    {registry.documentCategories.map((c) => (
                      <option key={c} value={c}>
                        {labelFor(c)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-gray-700 dark:text-slate-200 mb-1">Academic Session</label>
                  <select
                    value={uploadSession}
                    onChange={(e) => setUploadSession(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  >
                    {registry.academicSessions.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-gray-700 dark:text-slate-200 mb-1">
                  Original Document File
                </label>
                <input
                  type="file"
                  accept={acceptedMimesForUpload.join(',')}
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setUploadFile(f);
                    setUploadError(null);
                    if (f && !uploadTitle) {
                      setUploadTitle(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
                    }
                  }}
                  className="w-full px-3 py-2 rounded-lg border border-dashed border-gray-300 dark:border-gray-700 bg-gray-50 dark:bg-gray-900"
                />
                <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-1">
                  Accepted: {acceptedMimesForUpload.join(', ')}
                  {uploadFile ? ` • Selected: ${uploadFile.name} (${formatBytes(uploadFile.size)})` : ''}
                </p>
              </div>

              <div>
                <label className="block font-bold text-gray-700 dark:text-slate-200 mb-1">Title</label>
                <input
                  type="text"
                  value={uploadTitle}
                  onChange={(e) => setUploadTitle(e.target.value)}
                  placeholder="e.g., UNILAG 2024/2025 Departmental Merit Cutoff List"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                />
              </div>

              {/* Scope & Institution */}
              <div className="space-y-2">
                <label className="block font-bold text-gray-700 dark:text-slate-200">Document Scope</label>
                <select
                  value={uploadScope}
                  onChange={(e) => setUploadScope(e.target.value as ResearchDocumentScope)}
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                >
                  {registry.documentScopes.map((sc) => (
                    <option key={sc} value={sc}>
                      {labelFor(sc)}
                    </option>
                  ))}
                </select>

                {uploadScope === 'INSTITUTIONAL' && (
                  <select
                    value={uploadInstitutionId}
                    onChange={(e) => setUploadInstitutionId(e.target.value)}
                    disabled={registryLoading}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  >
                    <option value="">Select Canonical Institution...</option>
                    {registry.institutions.map((inst) => (
                      <option key={inst.id} value={inst.id}>
                        {inst.name} ({inst.id})
                      </option>
                    ))}
                  </select>
                )}

                {uploadScope !== 'INSTITUTIONAL' && (
                  <div className="space-y-2">
                    <div className="text-[11px] text-gray-500 dark:text-slate-400">
                      {uploadScope === 'MULTI_INSTITUTION'
                        ? 'Select at least 2 covered institutions:'
                        : 'Optional: tag specific covered institutions:'}
                    </div>
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) toggleCoveredInstitution(e.target.value);
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                    >
                      <option value="">Add covered institution...</option>
                      {registry.institutions
                        .filter((inst) => !uploadCoveredInstIds.includes(inst.id))
                        .map((inst) => (
                          <option key={inst.id} value={inst.id}>
                            {inst.name} ({inst.id})
                          </option>
                        ))}
                    </select>
                    {uploadCoveredInstIds.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {uploadCoveredInstIds.map((id) => (
                          <button
                            key={id}
                            type="button"
                            onClick={() => toggleCoveredInstitution(id)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-slate-200 text-[11px]"
                          >
                            {id} <X size={11} />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Source Tier & Provenance */}
              <div className="space-y-3 border-t border-gray-200 dark:border-gray-800 pt-3">
                <div>
                  <label className="block font-bold text-gray-700 dark:text-slate-200 mb-1">Source Tier</label>
                  <select
                    value={uploadSourceTier}
                    onChange={(e) => setUploadSourceTier(e.target.value as ResearchSourceTier)}
                    className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  >
                    {registry.sourceTiers.map((t) => (
                      <option key={t} value={t}>
                        {labelFor(t)}
                      </option>
                    ))}
                  </select>
                  {isOfficialTierSelected && (
                    <p className="text-[11px] text-blue-700 dark:text-blue-300 mt-1">
                      Official tiers require publisher, publication date, and either a source URL or offline provenance. All new uploads start as PENDING.
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={uploadPublisher}
                    onChange={(e) => setUploadPublisher(e.target.value)}
                    placeholder={isOfficialTierSelected ? 'Publisher (required)' : 'Publisher (optional)'}
                    className="px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  />
                  <input
                    type="date"
                    value={uploadPubDate}
                    onChange={(e) => setUploadPubDate(e.target.value)}
                    aria-label="Publication date"
                    className="px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  />
                </div>

                <input
                  type="url"
                  value={uploadSourceUrl}
                  onChange={(e) => setUploadSourceUrl(e.target.value)}
                  placeholder="Source URL (https://...)"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                />
                <input
                  type="text"
                  value={uploadOfflineProvenance}
                  onChange={(e) => setUploadOfflineProvenance(e.target.value)}
                  placeholder="Offline provenance (e.g., Printed brochure obtained from Registry)"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                />
                <input
                  type="text"
                  value={uploadReportingPeriod}
                  onChange={(e) => setUploadReportingPeriod(e.target.value)}
                  placeholder="Statistical reporting period (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                />
                <textarea
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  rows={2}
                  placeholder="Notes (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                />
                <textarea
                  value={uploadLimitations}
                  onChange={(e) => setUploadLimitations(e.target.value)}
                  rows={2}
                  placeholder="Known limitations / caveats (optional)"
                  className="w-full px-3 py-2 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                />
              </div>

              {/* Duplicate Checksum Ack */}
              {uploadError?.code === 'DUPLICATE_CHECKSUM_ACK_REQUIRED' && (
                <div className="p-3 rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950/30 space-y-2">
                  <div className="font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                    <AlertTriangle size={14} /> Duplicate Document Detected
                  </div>
                  <p className="text-amber-800 dark:text-amber-300">
                    Identical bytes already exist in{' '}
                    <strong>
                      {uploadError.canonicalDocumentId} v{uploadError.canonicalVersion}
                    </strong>
                    . Confirm acknowledgement and provide a reason to archive another record.
                  </p>
                  <label className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                    <input
                      type="checkbox"
                      checked={duplicateAck}
                      onChange={(e) => setDuplicateAck(e.target.checked)}
                    />
                    Acknowledge duplicate checksum
                  </label>
                  <input
                    type="text"
                    value={duplicateReason}
                    onChange={(e) => setDuplicateReason(e.target.value)}
                    placeholder="Reason for storing duplicate (min 5 chars)"
                    className="w-full px-2.5 py-1.5 rounded border border-amber-300 bg-white dark:bg-gray-900 text-gray-900 dark:text-white"
                  />
                </div>
              )}

              {uploadError && uploadError.code !== 'DUPLICATE_CHECKSUM_ACK_REQUIRED' && (
                <div className="p-3 rounded-xl border border-red-200 bg-red-50 dark:bg-red-950/30 dark:border-red-800 text-red-700 dark:text-red-300">
                  <div className="font-bold">{uploadError.code || 'Upload Error'}</div>
                  <div className="mt-0.5">{uploadError.message}</div>
                </div>
              )}

              {uploadStage !== 'idle' && uploadStage !== 'error' && (
                <div className="p-3 rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-950/30 dark:border-blue-800 text-blue-800 dark:text-blue-200 flex items-center gap-2">
                  {uploadStage === 'completed' ? (
                    <CheckCircle2 size={16} className="text-emerald-600" />
                  ) : (
                    <Loader2 size={16} className="animate-spin" />
                  )}
                  <div>
                    <div className="font-bold capitalize">{uploadStage}...</div>
                    {uploadSessionExpiry && uploadStage === 'uploading' && (
                      <div className="text-[11px] opacity-80">
                        Staging URL expires at {formatDate(uploadSessionExpiry)}
                      </div>
                    )}
                    {uploadSuccessDoc && (
                      <div className="text-[11px] mt-0.5">
                        Saved as <strong>{uploadSuccessDoc.documentId}</strong> (v1, Pending).
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUploadDrawer(false)}
                  className="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 font-bold text-gray-700 dark:text-slate-200"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={['hashing', 'initiating', 'uploading', 'verifying'].includes(uploadStage)}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold disabled:opacity-50"
                >
                  <Upload size={14} />
                  {['hashing', 'initiating', 'uploading', 'verifying'].includes(uploadStage)
                    ? `${uploadStage}...`
                    : 'Upload & Verify'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default HistoricalResearchVaultTab;
