// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import HistoricalResearchVaultTab from '../HistoricalResearchVaultTab';

vi.mock('../../lib/authHeaders', () => ({
  getAuthHeaders: vi.fn(async (extra: Record<string, string> = {}) => ({
    Authorization: 'Bearer test-admin-token',
    ...extra,
  })),
}));

vi.mock('../../services/utils', () => ({
  getApiUrl: (p: string) => p,
}));

const MOCK_REGISTRY = {
  success: true,
  academicSessions: ['2023/2024', '2024/2025', '2025/2026'],
  documentScopes: ['INSTITUTIONAL', 'NATIONAL', 'MULTI_INSTITUTION'],
  documentCategories: ['CUTOFF_LIST', 'ADMISSION_BROCHURE', 'PORTAL_SCREENSHOT'],
  sourceTiers: [
    'OFFICIAL_INSTITUTIONAL',
    'OFFICIAL_NATIONAL',
    'CREDIBLE_SECONDARY',
    'RECONSTRUCTED_ESTIMATE',
    'PERSONAL_RECOLLECTION',
  ],
  verificationStatuses: ['VERIFIED', 'PENDING', 'DISPUTED'],
  institutions: [
    { id: 'unilag', name: 'University of Lagos' },
    { id: 'ui', name: 'University of Ibadan' },
  ],
};

const SAMPLE_TIFF_DOC = {
  documentId: 'doc_tiff_1',
  institutionId: 'unilag',
  institutionName: 'University of Lagos',
  documentScope: 'INSTITUTIONAL',
  coveredInstitutionIds: ['unilag'],
  academicSession: '2024/2025',
  coveredAcademicSessions: ['2024/2025'],
  documentCategory: 'CUTOFF_LIST',
  title: 'Archival TIFF Cutoff Scan',
  originalFilename: 'scan_2024.tif',
  contentType: 'image/tiff',
  fileSize: 204800,
  sha256: 'a'.repeat(64),
  storageKey: 'historical-research/doc_tiff_1/v1.tif',
  sourceTier: 'OFFICIAL_INSTITUTIONAL',
  verificationStatus: 'PENDING',
  verificationReason: null,
  verifiedBy: null,
  verifiedAt: null,
  publicationDate: '2024-09-01',
  statisticalReportingPeriod: null,
  sourceUrl: 'https://unilag.edu.ng/scan.tif',
  offlineProvenance: null,
  publisher: 'UNILAG',
  uploadedBy: { actorType: 'firebase_user', uid: 'admin', email: 'eiweh123@gmail.com' },
  uploadedAt: '2026-12-27T10:00:00.000Z',
  updatedAt: '2026-12-27T10:00:00.000Z',
  version: 1,
  extractionStatus: 'NOT_STARTED',
  extractedTextReference: null,
  notes: null,
  limitations: null,
  isDeleted: false,
  deletedAt: null,
  deletedBy: null,
  purgeState: 'NONE',
  checksumSyncState: 'SYNCED',
  evidenceLinkCount: 0,
  downloadOnly: true,
};

const SAMPLE_DELETED_DOC = {
  ...SAMPLE_TIFF_DOC,
  documentId: 'doc_deleted_1',
  title: 'Deleted Referenced Doc',
  isDeleted: true,
  downloadOnly: false,
  contentType: 'application/pdf',
  evidenceLinkCount: 2,
};

function makeJsonResponse(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('HistoricalResearchVaultTab', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/meta/registry')) return makeJsonResponse(MOCK_REGISTRY);
      if (url.includes('/api/admin/research/documents?')) {
        if (url.includes('onlyDeleted=true')) {
          return makeJsonResponse({
            success: true,
            items: [SAMPLE_DELETED_DOC],
            nextCursor: null,
            hasMore: false,
            scannedCount: 1,
            scanLimitReached: false,
          });
        }
        return makeJsonResponse({
          success: true,
          items: [SAMPLE_TIFF_DOC],
          nextCursor: 'cursor_next_1',
          hasMore: true,
          scannedCount: 5,
          scanLimitReached: false,
        });
      }
      if (url.includes('/api/admin/research/documents/doc_tiff_1')) {
        return makeJsonResponse({
          success: true,
          document: SAMPLE_TIFF_DOC,
          versions: [
            {
              documentId: SAMPLE_TIFF_DOC.documentId,
              version: 1,
              storageKey: SAMPLE_TIFF_DOC.storageKey,
              sha256: SAMPLE_TIFF_DOC.sha256,
              originalFilename: SAMPLE_TIFF_DOC.originalFilename,
              contentType: 'image/tiff',
              fileSize: SAMPLE_TIFF_DOC.fileSize,
              uploadedAt: SAMPLE_TIFF_DOC.uploadedAt,
              uploadedBy: SAMPLE_TIFF_DOC.uploadedBy,
              sessionId: 's1',
              attemptId: 'a1',
              extractionStatus: 'NOT_STARTED',
              extractedTextReference: null,
              sourceTier: SAMPLE_TIFF_DOC.sourceTier,
              verificationStatus: 'PENDING',
              verificationReason: null,
              verifiedBy: null,
              verifiedAt: null,
              downloadOnly: true,
            },
          ],
          auditLogs: [],
        });
      }
      if (url.includes('/api/admin/research/documents/doc_deleted_1')) {
        return makeJsonResponse({
          success: true,
          document: SAMPLE_DELETED_DOC,
          versions: [],
          auditLogs: [],
        });
      }
      return makeJsonResponse({ success: false, error: 'Unhandled URL' }, 404);
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders documents, cursor pagination without fabricated total, and archival TIFF fallback', async () => {
    render(<HistoricalResearchVaultTab />);

    expect(await screen.findByText('Archival TIFF Cutoff Scan')).toBeTruthy();
    expect(screen.getByText(/Showing 1 loaded document/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load More' })).toBeTruthy();

    fireEvent.click(screen.getByText('Archival TIFF Cutoff Scan'));
    expect(
      await screen.findByRole('button', { name: /Archival TIFF — Download Original to View/i })
    ).toBeTruthy();
    expect(screen.getAllByText(/Archival TIFF — Download Original to View/i).length).toBeGreaterThanOrEqual(2);
  });

  it('debounces search input before querying the list endpoint', async () => {
    render(<HistoricalResearchVaultTab />);
    await screen.findByText('Archival TIFF Cutoff Scan');

    const initialListCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/documents?')).length;
    const searchBox = screen.getByLabelText('Search research documents');
    fireEvent.change(searchBox, { target: { value: 'unilag' } });

    // Immediately after typing, no new query should have fired
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/documents?')).length).toBe(initialListCalls);

    await waitFor(
      () => {
        const calls = fetchMock.mock.calls.filter(
          ([u]) => String(u).includes('/documents?') && String(u).includes('q=unilag')
        );
        expect(calls.length).toBe(1);
      },
      { timeout: 1500 }
    );
  });

  it('switches to deleted archive and blocks hard purge when evidenceLinkCount > 0', async () => {
    render(<HistoricalResearchVaultTab />);
    await screen.findByText('Archival TIFF Cutoff Scan');

    fireEvent.click(screen.getByRole('button', { name: /Deleted Archive/i }));
    expect(await screen.findByText('Deleted Referenced Doc')).toBeTruthy();

    fireEvent.click(screen.getByText('Deleted Referenced Doc'));
    expect(await screen.findByText(/Disabled: document has 2 active evidence link/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Restore Document/i })).toBeTruthy();
  });

  it('opens upload drawer and validates MIME/category compatibility before initiating upload', async () => {
    render(<HistoricalResearchVaultTab />);
    await screen.findByText('Archival TIFF Cutoff Scan');

    fireEvent.click(screen.getByRole('button', { name: /Upload Document/i }));
    expect(screen.getByText('Upload Historical Research Document')).toBeTruthy();

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const badFile = new File(['<svg></svg>'], 'evil.svg', { type: 'image/svg+xml' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    fireEvent.click(screen.getByRole('button', { name: /Upload & Verify/i }));

    expect(await screen.findByText(/MIME_CATEGORY_MISMATCH/i)).toBeTruthy();
  });
});
