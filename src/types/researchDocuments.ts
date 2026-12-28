/**
 * Shared types, enums, constants, and pure validation helpers for the
 * CampusAI Historical Admission Research Document Vault (Phase 2B).
 *
 * Strictly isolated from the live admission calculator, public PDF vault,
 * news system, and Firebase Storage uploads.
 */

export const RESEARCH_DOCUMENT_SCOPES = [
  'INSTITUTIONAL',
  'NATIONAL',
  'MULTI_INSTITUTION',
] as const;
export type ResearchDocumentScope = (typeof RESEARCH_DOCUMENT_SCOPES)[number];

export const RESEARCH_SOURCE_TIERS = [
  'OFFICIAL_INSTITUTIONAL',
  'OFFICIAL_NATIONAL',
  'CREDIBLE_SECONDARY',
  'RECONSTRUCTED_ESTIMATE',
  'PERSONAL_RECOLLECTION',
] as const;
export type ResearchSourceTier = (typeof RESEARCH_SOURCE_TIERS)[number];

export const RESEARCH_VERIFICATION_STATUSES = [
  'VERIFIED',
  'PENDING',
  'DISPUTED',
] as const;
export type ResearchVerificationStatus = (typeof RESEARCH_VERIFICATION_STATUSES)[number];

export const RESEARCH_DOCUMENT_CATEGORIES = [
  'CUTOFF_LIST',
  'ADMISSION_BROCHURE',
  'POLICY_MEMO',
  'SCREENING_GUIDELINE',
  'STATISTICAL_REPORT',
  'NEWS_CLIPPING',
  'PORTAL_SCREENSHOT',
  'OTHER_PRIMARY_SOURCE',
] as const;
export type ResearchDocumentCategory = (typeof RESEARCH_DOCUMENT_CATEGORIES)[number];

export const RESEARCH_EXTRACTION_STATUSES = [
  'NOT_STARTED',
  'NOT_APPLICABLE',
] as const;
export type ResearchExtractionStatus = (typeof RESEARCH_EXTRACTION_STATUSES)[number];

export const RESEARCH_UPLOAD_SESSION_STATUSES = [
  'PENDING_UPLOAD',
  'VERIFYING',
  'COMPLETED',
  'EXPIRED',
  'FAILED',
] as const;
export type ResearchUploadSessionStatus = (typeof RESEARCH_UPLOAD_SESSION_STATUSES)[number];

export const RESEARCH_PROMOTION_STATES = [
  'NONE',
  'SEALING',
  'SEALED_VERIFIED',
  'PROMOTING',
  'PERMANENT_VERIFIED',
] as const;
export type ResearchPromotionState = (typeof RESEARCH_PROMOTION_STATES)[number];

export const RESEARCH_CLEANUP_STATES = [
  'PENDING_CLEANUP',
  'CLEANED',
] as const;
export type ResearchCleanupState = (typeof RESEARCH_CLEANUP_STATES)[number];

export const RESEARCH_PURGE_STATES = [
  'NONE',
  'PURGING',
  'PURGED',
] as const;
export type ResearchPurgeState = (typeof RESEARCH_PURGE_STATES)[number];

export const RESEARCH_CHECKSUM_SYNC_STATES = [
  'SYNCED',
  'PENDING_DEACTIVATE',
  'PENDING_RESTORE',
  'PENDING_PURGE',
] as const;
export type ResearchChecksumSyncState = (typeof RESEARCH_CHECKSUM_SYNC_STATES)[number];

export const RESEARCH_ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/tiff',
] as const;
export type ResearchAllowedMimeType = (typeof RESEARCH_ALLOWED_MIME_TYPES)[number];

export const RESEARCH_VAULT_LIMITS = {
  PRESIGNED_PUT_TTL_SECONDS: 120,
  PRESIGNED_GET_TTL_SECONDS: 60,
  SESSION_COMPLETION_TTL_SECONDS: 600,
  VERIFY_LEASE_TTL_SECONDS: 90,
  LATE_WRITE_GRACE_SECONDS: 900, // 15 minutes
  STREAM_ACCESS_MAX_BYTES: 4 * 1024 * 1024, // 4 MiB buffered proxy cap
  DEFAULT_MAX_PDF_BYTES: 25 * 1024 * 1024, // 25 MB
  DEFAULT_MAX_SCAN_IMAGE_BYTES: 15 * 1024 * 1024, // 15 MB
  DEFAULT_MAX_SCREENSHOT_BYTES: 10 * 1024 * 1024, // 10 MB
  MAX_SOURCE_URL_LENGTH: 2048,
  MAX_LIST_SCAN_DOCS: 300,
  MAX_PURGE_PAGE_SIZE: 50,
  MAX_TITLE_LENGTH: 240,
  MAX_TEXT_FIELD_LENGTH: 4000,
  MAX_SHORT_TEXT_LENGTH: 300,
  MAX_ACADEMIC_SESSIONS_COUNT: 20,
  MAX_COVERED_INSTITUTIONS_COUNT: 50,
  MAX_SEARCH_TOKENS: 40,
} as const;

/**
 * Explicit document category -> allowed MIME types matrix.
 * Never allows SVG, HTML, scripts, or arbitrary executables.
 */
export const CATEGORY_ALLOWED_MIMES: Record<ResearchDocumentCategory, readonly ResearchAllowedMimeType[]> = {
  CUTOFF_LIST: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/tiff'],
  ADMISSION_BROCHURE: ['application/pdf'],
  POLICY_MEMO: ['application/pdf', 'image/png', 'image/jpeg', 'image/tiff'],
  SCREENING_GUIDELINE: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'],
  STATISTICAL_REPORT: ['application/pdf', 'image/png', 'image/jpeg', 'image/tiff'],
  NEWS_CLIPPING: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'],
  PORTAL_SCREENSHOT: ['image/png', 'image/jpeg', 'image/webp'],
  OTHER_PRIMARY_SOURCE: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/tiff'],
};

export const ACADEMIC_SESSIONS_REGISTRY: readonly string[] = [
  '2015/2016',
  '2016/2017',
  '2017/2018',
  '2018/2019',
  '2019/2020',
  '2020/2021',
  '2021/2022',
  '2022/2023',
  '2023/2024',
  '2024/2025',
  '2025/2026',
  '2026/2027',
  '2027/2028',
];

export const OFFICIAL_SOURCE_TIERS: readonly ResearchSourceTier[] = [
  'OFFICIAL_INSTITUTIONAL',
  'OFFICIAL_NATIONAL',
];

export const NON_VERIFIABLE_SOURCE_TIERS: readonly ResearchSourceTier[] = [
  'RECONSTRUCTED_ESTIMATE',
  'PERSONAL_RECOLLECTION',
];

export interface ResearchActorInfo {
  actorType: 'firebase_user' | 'machine_admin_token';
  uid: string;
  email: string | null;
}

export interface ResearchDocumentRecord {
  documentId: string;
  institutionId: string;
  institutionName: string;
  documentScope: ResearchDocumentScope;
  coveredInstitutionIds: string[];
  academicSession: string;
  coveredAcademicSessions: string[];
  documentCategory: ResearchDocumentCategory;
  title: string;
  originalFilename: string;
  contentType: ResearchAllowedMimeType;
  fileSize: number;
  sha256: string;
  storageKey: string;
  sourceTier: ResearchSourceTier;
  verificationStatus: ResearchVerificationStatus;
  verificationReason: string | null;
  verifiedBy: ResearchActorInfo | null;
  verifiedAt: string | null;
  publicationDate: string | null;
  statisticalReportingPeriod: string | null;
  sourceUrl: string | null;
  offlineProvenance: string | null;
  publisher: string | null;
  uploadedBy: ResearchActorInfo;
  uploadedAt: string;
  updatedAt: string;
  version: number;
  extractionStatus: ResearchExtractionStatus;
  extractedTextReference: string | null;
  notes: string | null;
  limitations: string | null;
  isDeleted: boolean;
  deletedAt: string | null;
  deletedBy: ResearchActorInfo | null;
  purgeState: ResearchPurgeState;
  checksumSyncState: ResearchChecksumSyncState;
  evidenceLinkCount: number;
  downloadOnly: boolean;
  pendingVersionUpload?: {
    sessionId: string;
    reservedVersion: number;
    expiresAt: string;
  } | null;
  searchTokens?: string[];
}

export interface ResearchDocumentVersionRecord {
  documentId: string;
  version: number;
  storageKey: string;
  sha256: string;
  originalFilename: string;
  contentType: ResearchAllowedMimeType;
  fileSize: number;
  uploadedAt: string;
  uploadedBy: ResearchActorInfo;
  sessionId: string;
  attemptId: string;
  extractionStatus: ResearchExtractionStatus;
  extractedTextReference: string | null;
  sourceTier: ResearchSourceTier;
  verificationStatus: ResearchVerificationStatus;
  verificationReason: string | null;
  verifiedBy: ResearchActorInfo | null;
  verifiedAt: string | null;
  downloadOnly: boolean;
  duplicateAcknowledged?: boolean;
  duplicateReason?: string | null;
  isPurged?: boolean;
  purgedAt?: string | null;
}

export interface ResearchChecksumRecord {
  sha256: string;
  activeCount: number;
  totalCount: number;
  purgedCount: number;
  canonicalDocumentId: string | null;
  canonicalVersion: number | null;
  firstSeenAt: string;
  updatedAt: string;
}

export interface ResearchChecksumReferenceRecord {
  refId: string;
  sha256: string;
  documentId: string;
  version: number;
  institutionId: string;
  academicSession: string;
  active: boolean;
  opStatus: 'ACTIVE' | 'DEACTIVATED' | 'PURGED';
  duplicateAcknowledged: boolean;
  duplicateReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchAuditLogRecord {
  auditId: string;
  action: string;
  documentId: string | null;
  version: number | null;
  sessionId: string | null;
  actor: ResearchActorInfo;
  previousState?: Record<string, unknown> | null;
  nextState?: Record<string, unknown> | null;
  reason?: string | null;
  timestamp: string;
}

export interface ResearchUploadSessionPublic {
  sessionId: string;
  documentId: string;
  mode: 'NEW_DOCUMENT' | 'NEW_VERSION';
  reservedVersion: number;
  status: ResearchUploadSessionStatus;
  promotionState: ResearchPromotionState;
  cleanupState: ResearchCleanupState;
  stagingKey: string;
  presignedUrlExpiresAt: string;
  sessionCompletionExpiresAt: string;
  declaredFilename: string;
  declaredContentType: ResearchAllowedMimeType;
  declaredFileSize: number;
  declaredSha256: string;
  createdAt: string;
  updatedAt: string;
  lastError?: string | null;
}

export interface ResearchDocumentAccessResponse {
  documentId: string;
  version: number;
  mode: 'stream' | 'presigned_get';
  contentType: ResearchAllowedMimeType;
  originalFilename: string;
  fileSize: number;
  downloadOnly: boolean;
  url: string;
  expiresInSeconds?: number;
  note?: string;
}

export interface ResearchInstitutionOption {
  id: string;
  name: string;
  category?: string;
}

export interface ResearchListResponse {
  items: ResearchDocumentRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  scannedCount: number;
  scanLimitReached: boolean;
}

// ─── Pure Validation Helpers (Shared across backend & frontend) ─────────────

export function sanitizeVaultFilename(raw: string): string {
  if (typeof raw !== 'string') return 'document.bin';
  const base = raw.split(/[\\/]/).pop() || 'document.bin';
  const cleaned = base
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 120);
  return cleaned || 'document.bin';
}

export function sanitizeContentDispositionFilename(raw: string): string {
  return sanitizeVaultFilename(raw).replace(/["\r\n]/g, '');
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value.trim());
}

/**
 * Validates an academic session string strictly against YYYY/YYYY where end = start + 1
 * AND requires membership in the registered academic session list.
 */
export function validateAcademicSession(raw: unknown): { valid: boolean; normalized?: string; error?: string } {
  if (typeof raw !== 'string') {
    return { valid: false, error: 'Academic session must be a string (e.g., 2024/2025).' };
  }
  const trimmed = raw.trim();
  const match = /^(\d{4})\/(\d{4})$/.exec(trimmed);
  if (!match) {
    return { valid: false, error: 'Academic session must match YYYY/YYYY format (e.g., 2024/2025).' };
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end !== start + 1) {
    return { valid: false, error: `Invalid academic session span "${trimmed}": ending year must be ${start + 1}.` };
  }
  if (!ACADEMIC_SESSIONS_REGISTRY.includes(trimmed)) {
    return {
      valid: false,
      error: `Academic session "${trimmed}" is not in the registered CampusAI historical session registry (${ACADEMIC_SESSIONS_REGISTRY[0]}–${ACADEMIC_SESSIONS_REGISTRY[ACADEMIC_SESSIONS_REGISTRY.length - 1]}).`,
    };
  }
  return { valid: true, normalized: trimmed };
}

/**
 * Strictly validates source URLs: HTTP/HTTPS only, max 2048 chars, no embedded credentials.
 */
export function validateSourceUrl(raw: unknown): { valid: boolean; normalized?: string | null; error?: string } {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) {
    return { valid: true, normalized: null };
  }
  if (typeof raw !== 'string') {
    return { valid: false, error: 'Source URL must be a string.' };
  }
  const trimmed = raw.trim();
  if (trimmed.length > RESEARCH_VAULT_LIMITS.MAX_SOURCE_URL_LENGTH) {
    return {
      valid: false,
      error: `Source URL exceeds maximum length of ${RESEARCH_VAULT_LIMITS.MAX_SOURCE_URL_LENGTH} characters.`,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Source URL must be a valid absolute http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Source URL must use http:// or https:// protocol.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Source URL must not contain embedded username or password credentials.' };
  }
  return { valid: true, normalized: parsed.toString() };
}

export function getMaxAllowedBytesForUpload(
  category: ResearchDocumentCategory,
  contentType: ResearchAllowedMimeType,
  envOverrides?: { pdf?: number; scan?: number; screenshot?: number }
): number {
  if (contentType === 'application/pdf') {
    return envOverrides?.pdf ?? RESEARCH_VAULT_LIMITS.DEFAULT_MAX_PDF_BYTES;
  }
  if (category === 'PORTAL_SCREENSHOT') {
    return envOverrides?.screenshot ?? RESEARCH_VAULT_LIMITS.DEFAULT_MAX_SCREENSHOT_BYTES;
  }
  return envOverrides?.scan ?? RESEARCH_VAULT_LIMITS.DEFAULT_MAX_SCAN_IMAGE_BYTES;
}

export function isMimeAllowedForCategory(
  category: ResearchDocumentCategory,
  mime: string
): mime is ResearchAllowedMimeType {
  const allowed = CATEGORY_ALLOWED_MIMES[category];
  return Array.isArray(allowed) && allowed.includes(mime as ResearchAllowedMimeType);
}

/**
 * Enforces CampusAI source-tier and verification status business rules.
 */
export function validateClassificationTransition(input: {
  sourceTier: ResearchSourceTier;
  verificationStatus: ResearchVerificationStatus;
  sourceUrl: string | null;
  offlineProvenance: string | null;
  publisher: string | null;
  publicationDate: string | null;
  verificationReason: string | null;
}): { valid: boolean; error?: string } {
  const {
    sourceTier,
    verificationStatus,
    sourceUrl,
    offlineProvenance,
    publisher,
    publicationDate,
    verificationReason,
  } = input;

  if (verificationStatus === 'VERIFIED' && NON_VERIFIABLE_SOURCE_TIERS.includes(sourceTier)) {
    return {
      valid: false,
      error: `Documents classified as ${sourceTier} cannot be marked VERIFIED.`,
    };
  }

  if (OFFICIAL_SOURCE_TIERS.includes(sourceTier)) {
    const hasUrl = Boolean(sourceUrl && sourceUrl.trim().length > 0);
    const hasOffline = Boolean(offlineProvenance && offlineProvenance.trim().length > 0);
    if (!hasUrl && !hasOffline) {
      return {
        valid: false,
        error: `${sourceTier} requires either a valid HTTP/HTTPS source URL or explicit offline provenance.`,
      };
    }
    if (!publisher || !publisher.trim()) {
      return { valid: false, error: `${sourceTier} requires a publisher.` };
    }
    if (!publicationDate || !publicationDate.trim()) {
      return { valid: false, error: `${sourceTier} requires a publication date.` };
    }
    if (verificationStatus === 'VERIFIED' && (!verificationReason || !verificationReason.trim())) {
      return { valid: false, error: `Marking ${sourceTier} as VERIFIED requires a verification reason.` };
    }
  }

  if (verificationStatus === 'DISPUTED' && (!verificationReason || !verificationReason.trim())) {
    return { valid: false, error: 'Marking a document as DISPUTED requires a reason.' };
  }

  return { valid: true };
}

export function buildSearchTokens(fields: Array<string | null | undefined>): string[] {
  const tokenSet = new Set<string>();
  for (const field of fields) {
    if (!field || typeof field !== 'string') continue;
    const words = field
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && w.length <= 40);
    for (const w of words) {
      tokenSet.add(w);
      if (tokenSet.size >= RESEARCH_VAULT_LIMITS.MAX_SEARCH_TOKENS) {
        return Array.from(tokenSet);
      }
    }
  }
  return Array.from(tokenSet);
}

export function isValidIsoDateString(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(trimmed)) return false;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed);
}
