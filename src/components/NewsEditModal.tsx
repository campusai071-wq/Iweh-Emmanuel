import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Save, AlertCircle, Type, FileText, Image as ImageIcon, Link as LinkIcon, Tag, Sparkles, Youtube } from 'lucide-react';
import { NewsItem, UniversityCategory } from '../types';
import { ArticleImagesUploader } from './ArticleImagesUploader';
import { compressImage } from '../services/utils';
import {
  classifyNewsWorkflowBucket,
  computeNewsSlug,
  getNewsEditorCategories,
  getNewsWorkflowLabel,
  normalizeNewsCategory,
  normalizeNewsRecord,
  validateNewsArticleDraft,
} from '../utils/newsNormalization';

interface NewsEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  news: NewsItem | null;
  onSave: (updatedNews: Partial<NewsItem>) => Promise<void>;
}

const NewsEditModal: React.FC<NewsEditModalProps> = ({ isOpen, onClose, news, onSave }) => {
  const [formData, setFormData] = useState<Partial<NewsItem>>({
    title: '',
    slug: '',
    excerpt: '',
    fullContent: '',
    category: 'National',
    image: '',
    images: [],
    source: '',
    sourceUrl: '',
    seoTitle: '',
    seoDescription: '',
    tags: [],
    isImportant: false,
    isBreaking: false,
    isPinned: false,
    isTicker: false
  });
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (news) {
      const normalized = normalizeNewsRecord(news, { inferCategoryFromTitle: false });
      const existingImages = normalized.images && Array.isArray(normalized.images) && normalized.images.length > 0
        ? normalized.images
        : (normalized.image ? [normalized.image] : []);
      setFormData({
        title: normalized.title || '',
        slug: normalized.slug || '',
        excerpt: normalized.excerpt || '',
        fullContent: normalized.fullContent || '',
        category: normalized.category || 'National',
        image: normalized.image || (existingImages[0] || ''),
        images: existingImages,
        source: normalized.source || '',
        sourceUrl: normalized.sourceUrl || '',
        seoTitle: normalized.seoTitle || '',
        seoDescription: normalized.seoDescription || '',
        tags: normalized.tags || [],
        isImportant: Boolean(normalized.isImportant),
        isBreaking: Boolean((normalized as any).isBreaking),
        isPinned: Boolean(normalized.isPinned),
        isTicker: Boolean(normalized.isTicker)
      });
      setError(null);
    }
  }, [news]);

  const workflowBucket = news ? classifyNewsWorkflowBucket(news) : 'draft';
  const workflowLabel = getNewsWorkflowLabel(workflowBucket);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!news || isSaving) return;

    const finalImages = formData.images && formData.images.length > 0
      ? formData.images
      : (formData.image ? [formData.image] : []);
    const finalImage = formData.image || finalImages[0] || '';
    const cleanedSlug = formData.slug?.trim()
      ? computeNewsSlug(formData.slug, formData.title || '')
      : (news.slug || '');

    // Explicitly omit `isLive`, `status`, and `publishAt` so editing never
    // accidentally publishes a draft or alters a published/scheduled article.
    const payload: Partial<NewsItem> = {
      title: formData.title?.trim() || '',
      slug: cleanedSlug,
      excerpt: formData.excerpt || '',
      fullContent: formData.fullContent || '',
      category: normalizeNewsCategory(formData.category, { inferFromTitle: false }) as UniversityCategory,
      image: finalImage,
      images: finalImages,
      source: formData.source?.trim() || '',
      sourceUrl: formData.sourceUrl?.trim() || '',
      seoTitle: formData.seoTitle?.trim() || '',
      seoDescription: formData.seoDescription?.trim() || '',
      tags: formData.tags || [],
      isImportant: Boolean(formData.isImportant),
      isBreaking: Boolean(formData.isBreaking),
      isPinned: Boolean(formData.isPinned),
      isTicker: Boolean(formData.isTicker),
    };

    const validation = validateNewsArticleDraft(payload);
    if (!validation.valid) {
      setError(validation.errors.join(' '));
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      await onSave(payload);
      onClose();
    } catch (err: any) {
      console.error("NewsEditModal save error:", err);
      setError(err.message || 'Failed to save news article');
    } finally {
      setIsSaving(false);
    }
  };

  const categories: UniversityCategory[] = getNewsEditorCategories(formData.category);

  if (!isOpen) return null;

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        />
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 20 }}
          className="relative w-full max-w-4xl max-h-[90vh] bg-white dark:bg-gray-900 rounded-[32px] shadow-2xl overflow-hidden flex flex-col"
        >
          {/* Header */}
          <div className="p-6 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between bg-gray-50/50 dark:bg-gray-800/50">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-blue-600 rounded-2xl flex items-center justify-center text-white">
                <FileText size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-xl font-black text-gray-900 dark:text-white uppercase tracking-tight">Edit News Article</h2>
                  <span
                    data-testid="edit-modal-status-badge"
                    className={`px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest ${
                      workflowBucket === 'published' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' :
                      workflowBucket === 'conflict' ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300' :
                      workflowBucket === 'scheduled' ? 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300' :
                      workflowBucket === 'pending_review' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' :
                      workflowBucket === 'archived' ? 'bg-slate-500/15 text-slate-600 dark:text-slate-300' :
                      'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                    }`}
                  >
                    {workflowLabel}
                  </span>
                </div>
                <p className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">
                  Article ID: {news?.id} • Saving preserves current publication status
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-xl transition-colors text-gray-400 hover:text-gray-900 dark:hover:text-white"
            >
              <X size={24} />
            </button>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-8 space-y-8 no-scrollbar">
            {error && (
              <div className="p-4 bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800 rounded-2xl flex items-center gap-3 text-rose-600 dark:text-rose-400 text-sm font-bold animate-shake">
                <AlertCircle size={20} /> {error}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              {/* Left Column: Metadata */}
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                    <Type size={12} /> Article Title
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.title || ''}
                    onChange={e => setFormData({ ...formData, title: e.target.value })}
                    className="w-full px-5 py-4 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-sm font-bold outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 transition-all dark:text-white"
                    placeholder="Enter article title"
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                    <Tag size={12} /> Category
                  </label>
                  <select
                    value={formData.category || 'National'}
                    onChange={e => setFormData({ ...formData, category: e.target.value as UniversityCategory })}
                    className="w-full px-5 py-4 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-sm font-bold outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 transition-all dark:text-white appearance-none"
                  >
                    {categories.map(cat => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-3 pt-4">
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Front Page Placement Controls</p>
                  <label className="flex items-center gap-3 cursor-pointer p-3.5 bg-gray-50 dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 hover:border-red-500/50 transition-colors">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.isPinned)}
                      onChange={e => setFormData({ ...formData, isPinned: e.target.checked })}
                      className="w-4 h-4 rounded text-red-600 focus:ring-red-500 border-gray-300"
                    />
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                      📌 Pin as Front Page Lead Story
                    </span>
                  </label>

                  <label className="flex items-center gap-3 cursor-pointer p-3.5 bg-gray-50 dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 hover:border-red-500/50 transition-colors">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.isBreaking)}
                      onChange={e => setFormData({ ...formData, isBreaking: e.target.checked })}
                      className="w-4 h-4 rounded text-red-600 focus:ring-red-500 border-gray-300"
                    />
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                      ⚡ Feature in Breaking News Strip
                    </span>
                  </label>

                  <label className="flex items-center gap-3 cursor-pointer p-3.5 bg-gray-50 dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 hover:border-blue-500/50 transition-colors">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.isTicker)}
                      onChange={e => setFormData({ ...formData, isTicker: e.target.checked })}
                      className="w-4 h-4 rounded text-cyan-600 focus:ring-cyan-500 border-gray-300"
                    />
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                      🚨 Show in Top Breaking News Ticker
                    </span>
                  </label>

                  <label className="flex items-center gap-3 cursor-pointer p-3.5 bg-gray-50 dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 hover:border-blue-500/50 transition-colors">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.isImportant)}
                      onChange={e => setFormData({ ...formData, isImportant: e.target.checked })}
                      className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-gray-300"
                    />
                    <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                      ⭐ Feature in Top Headlines / Important
                    </span>
                  </label>
                </div>

                <ArticleImagesUploader
                  images={formData.images || []}
                  featuredImage={formData.image || ''}
                  onChangeImages={(imgs, feat) => setFormData({ ...formData, images: imgs, image: feat })}
                  onInsertMarkdown={(imgUrl) => {
                    setFormData({
                      ...formData,
                      fullContent: (formData.fullContent || '') + `\n\n![Image](${imgUrl})\n\n`
                    });
                  }}
                />

                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                    <LinkIcon size={12} /> URL Slug (preserved unless edited)
                  </label>
                  <input
                    type="text"
                    value={formData.slug || ''}
                    onChange={e => setFormData({ ...formData, slug: e.target.value })}
                    className="w-full px-5 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-xs font-mono font-bold outline-none focus:border-blue-500 transition-all dark:text-white"
                    placeholder="auto-generated-from-headline"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                      <FileText size={12} /> Source Name
                    </label>
                    <input
                      type="text"
                      value={formData.source || ''}
                      onChange={e => setFormData({ ...formData, source: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-xs font-bold outline-none focus:border-blue-500 transition-all dark:text-white"
                      placeholder="e.g. Official JAMB Portal"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                      <LinkIcon size={12} /> Source URL
                    </label>
                    <input
                      type="url"
                      value={formData.sourceUrl || ''}
                      onChange={e => setFormData({ ...formData, sourceUrl: e.target.value })}
                      className="w-full px-4 py-3 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-xs font-bold outline-none focus:border-blue-500 transition-all dark:text-white"
                      placeholder="https://jamb.gov.ng/..."
                    />
                  </div>
                </div>

                <div className="space-y-3 p-4 bg-gray-50/70 dark:bg-gray-800/50 rounded-2xl border border-gray-100 dark:border-gray-700">
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest">SEO Metadata (Optional)</p>
                  <input
                    type="text"
                    value={formData.seoTitle || ''}
                    onChange={e => setFormData({ ...formData, seoTitle: e.target.value })}
                    className="w-full px-4 py-2.5 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl text-xs font-bold outline-none focus:border-blue-500 dark:text-white"
                    placeholder="SEO Title (max 160 chars)"
                    maxLength={160}
                  />
                  <textarea
                    rows={2}
                    value={formData.seoDescription || ''}
                    onChange={e => setFormData({ ...formData, seoDescription: e.target.value })}
                    className="w-full px-4 py-2.5 bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-700 rounded-xl text-xs font-medium outline-none focus:border-blue-500 dark:text-white resize-none"
                    placeholder="SEO Description (max 320 chars)"
                    maxLength={320}
                  />
                </div>
              </div>

              {/* Right Column: Content */}
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                    <FileText size={12} /> Short Excerpt
                  </label>
                  <textarea
                    rows={4}
                    required
                    value={formData.excerpt || ''}
                    onChange={e => setFormData({ ...formData, excerpt: e.target.value })}
                    className="w-full px-5 py-4 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-sm font-medium outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 transition-all dark:text-white resize-none"
                    placeholder="Brief summary of the news..."
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                        <FileText size={12} /> Full Content
                      </label>
                      <label className="text-[9px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-1">
                        <Youtube size={10} className="text-red-500" /> Auto-embeds Youtube Links
                      </label>
                      <label className="cursor-pointer text-[9px] font-black text-blue-600 uppercase tracking-widest hover:text-blue-700 transition-colors flex items-center gap-1">
                        <ImageIcon size={10} /> Insert Image
                        <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            const base64 = await compressImage(file, 800);
                            setFormData({ ...formData, fullContent: (formData.fullContent || '') + `\n\n![Image](${base64})\n\n` });
                          }
                        }} />
                      </label>
                    </div>
                    <button 
                      type="button"
                      onClick={() => {
                        const clean = (formData.fullContent || '')
                          .replace(/As a result of Admission into our institution, determined Additional Evidence of requirements following Eastern higher completion milestones.*/gi, '')
                          .replace(/Minimum 135 year incorporating.*/gi, '')
                          .replace(/Candidate unconditional Pl age gorgeous.*/gi, '')
                          .replace(/Timroduce web र DO not written hmm.*/gi, '')
                          .replace(/html At trader injected trades Lil seats.*/gi, '')
                          .replace(/Quick Action Checklist for 2026\/2026 Post-UTME Candidates.*/gi, 'Quick Action Checklist for 2025/2026 Post-UTME Candidates')
                          .replace(/ClassName|className|#html|lmore|Timroduce|hmm|il thereby|dan,K detox|\/|\\|:|\$|र| 준비|準備/gi, ' ')
                          .replace(/[\u0370-\u03FF\u1F00-\u1FFF]/g, '')
                          .replace(/\s\s+/g, ' ')
                          .trim();
                        setFormData({ ...formData, fullContent: clean });
                      }}
                      className="text-[9px] font-black text-blue-600 uppercase tracking-widest hover:text-blue-700 transition-colors flex items-center gap-1"
                    >
                      <Sparkles size={10} /> Sanitize AI Content
                    </button>
                  </div>
                  <textarea
                    rows={10}
                    required
                    value={formData.fullContent || ''}
                    onChange={e => setFormData({ ...formData, fullContent: e.target.value })}
                    className="w-full px-5 py-4 bg-gray-50 dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-2xl text-sm font-medium outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 transition-all dark:text-white resize-none font-mono"
                    placeholder="## Introduction\n\nDetailed content goes here..."
                  />
                </div>

                <div className="flex flex-wrap items-center gap-6 pt-2">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.isTicker)}
                      onChange={e => setFormData({ ...formData, isTicker: e.target.checked })}
                      className="w-4 h-4 rounded text-red-600 focus:ring-red-500 border-gray-300"
                    />
                    <span className="text-xs font-bold text-gray-800 dark:text-gray-200">
                      🚨 Show in Top Breaking News Ticker
                    </span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(formData.isImportant)}
                      onChange={e => setFormData({ ...formData, isImportant: e.target.checked })}
                      className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500 border-gray-300"
                    />
                    <span className="text-xs font-bold text-gray-800 dark:text-gray-200">
                      ⭐ Mark as Important Bulletin
                    </span>
                  </label>
                </div>
              </div>
            </div>
          </form>

          {/* Footer */}
          <div className="p-6 border-t border-gray-100 dark:border-gray-800 flex items-center justify-end gap-3 bg-gray-50/50 dark:bg-gray-800/50">
            <button
              type="button"
              onClick={onClose}
              className="px-6 py-3 text-gray-500 dark:text-slate-300 text-[10px] font-black uppercase tracking-widest hover:text-gray-900 dark:hover:text-white transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              onClick={handleSubmit}
              className="px-8 py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 text-white rounded-2xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-xl shadow-blue-500/20 transition-all active:scale-95"
            >
              {isSaving ? (
                <>Saving Changes...</>
              ) : (
                <>
                  <Save size={14} /> Update Article
                </>
              )}
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};

export default NewsEditModal;
