import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import {
  classifyNewsWorkflowBucket,
  computeNewsSlug,
  hasNewsStatusConflict,
  isNewsArticlePubliclyVisible,
  isSafeCmsUrl,
  validateNewsArticleDraft,
  validateNewsArticleForPublish,
  validateScheduledPublishAt,
} from '../utils/newsNormalization';
import NewsEditModal from '../components/NewsEditModal';
import NewsDetailView from '../components/NewsDetailView';
import type { NewsItem } from '../types';

const mockIncrementViews = vi.fn().mockResolvedValue(1);
vi.mock('../services/dbService', async () => {
  const actual = await vi.importActual<any>('../services/dbService');
  return {
    ...actual,
    incrementAndGetArticleViews: (...args: any[]) => mockIncrementViews(...args),
    getCloudNews: vi.fn().mockResolvedValue([]),
    fetchNewsComments: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('../components/AdUnit', () => ({ default: () => null }));
vi.mock('../components/ArticleImagesUploader', () => ({ ArticleImagesUploader: () => null }));
vi.mock('../components/OfficialPdfDownloadCard', () => ({ OfficialPdfDownloadCard: () => null }));
vi.mock('../components/InlineNewsFeedbackWidget', () => ({ default: () => null }));

describe('Phase 3B Client CMS Helpers, Edit Protection & Preview Mode', () => {
  beforeEach(() => {
    mockIncrementViews.mockClear();
  });

  it('classifies all 6 CMS workflow buckets consistently (conflicts never count as published)', () => {
    const now = Date.now();
    const futureIso = new Date(now + 86400_000).toISOString();
    expect(classifyNewsWorkflowBucket({ title: 'Draft', isLive: false, status: 'draft' }, now)).toBe('draft');
    expect(classifyNewsWorkflowBucket({ title: 'Pending', isLive: false, status: 'pending_review' }, now)).toBe('pending_review');
    expect(classifyNewsWorkflowBucket({ title: 'Scheduled', isLive: true, status: 'scheduled', publishAt: futureIso }, now)).toBe('scheduled');
    expect(classifyNewsWorkflowBucket({ title: 'Published', isLive: true, status: 'published', date: new Date(now - 60_000).toISOString() }, now)).toBe('published');
    expect(classifyNewsWorkflowBucket({ title: 'Archived', isLive: false, status: 'archived' }, now)).toBe('archived');
    expect(classifyNewsWorkflowBucket({ title: 'Conflict', isLive: true, status: 'draft' }, now)).toBe('conflict');
  });

  it('validates draft vs publish requirements and safe URLs', () => {
    expect(validateNewsArticleDraft({ title: '' }).valid).toBe(false);
    expect(validateNewsArticleDraft({ title: 'Valid Draft Title' }).valid).toBe(true);
    expect(validateNewsArticleForPublish({ title: 'Missing Body' }).valid).toBe(false);
    expect(
      validateNewsArticleForPublish({
        title: 'Ready Article',
        category: 'JAMB',
        excerpt: 'Summary',
        fullContent: 'Verified content body',
      }).valid
    ).toBe(true);

    expect(isSafeCmsUrl('https://jamb.gov.ng/news')).toBe(true);
    expect(isSafeCmsUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeCmsUrl('http://localhost:3000/internal')).toBe(false);
    expect(isSafeCmsUrl('http://127.0.0.1/admin')).toBe(false);
  });

  it('validates future scheduled timestamps and generates clean slugs', () => {
    const now = Date.now();
    expect(validateScheduledPublishAt(new Date(now - 10_000).toISOString(), now).valid).toBe(false);
    expect(validateScheduledPublishAt(new Date(now + 60_000).toISOString(), now).valid).toBe(true);
    expect(computeNewsSlug('', "UNILAG's 2026 Post-UTME Update!")).toBe('unilags-2026-post-utme-update');
  });

  it('NewsEditModal omits publication status fields so saving edits preserves draft/published status', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const draftArticle: NewsItem = {
      id: 'draft-edit-1',
      slug: 'original-draft-slug',
      title: 'Original Draft Title',
      category: 'JAMB',
      date: '2026-12-30',
      image: '',
      excerpt: 'Original excerpt',
      fullContent: 'Original draft body',
      isLive: false,
      status: 'draft',
    };

    render(<NewsEditModal isOpen={true} onClose={vi.fn()} news={draftArticle} onSave={onSave} />);
    expect(screen.getByTestId('edit-modal-status-badge')).toHaveTextContent('Draft');

    fireEvent.click(screen.getByRole('button', { name: /Update Article/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

    const payload = onSave.mock.calls[0][0];
    expect(payload.slug).toBe('original-draft-slug');
    expect('isLive' in payload).toBe(false);
    expect('status' in payload).toBe(false);
    expect('publishAt' in payload).toBe(false);
  });

  it('NewsDetailView preview mode shows banner for drafts and does not increment views or expose publicly', () => {
    const draft: NewsItem = {
      id: 'preview-draft-1',
      slug: 'preview-draft-one',
      title: 'Confidential Draft Preview',
      category: 'JAMB',
      date: '2026-12-30',
      image: '',
      excerpt: 'Draft summary',
      fullContent: 'Draft body text',
      isLive: false,
      status: 'draft',
    };

    expect(isNewsArticlePubliclyVisible(draft)).toBe(false);
    expect(hasNewsStatusConflict({ isLive: true, status: 'draft' })).toBe(true);

    render(
      <HelmetProvider>
        <MemoryRouter>
          <NewsDetailView
            news={draft}
            user={null}
            onClose={vi.fn()}
            relatedNews={[]}
            onSelectRelated={vi.fn()}
            onLoginRequest={vi.fn()}
            isAdmin={true}
            isPreview={true}
          />
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(screen.getByTestId('admin-article-status-banner')).toHaveTextContent(/Preview Mode/i);
    expect(screen.getByText('Confidential Draft Preview')).toBeInTheDocument();
    expect(mockIncrementViews).not.toHaveBeenCalled();
  });
});
