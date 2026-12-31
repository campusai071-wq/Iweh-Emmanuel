import * as React from 'react';
import { useState, useEffect, useCallback, useRef, Suspense, lazy } from 'react';
import { AdminProvider, useAdminRole } from '../contexts/AdminContext';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import Navbar from './Navbar';
import HeroSection from './HeroSection';
import Footer from './Footer';
import MobileBottomNav from './MobileBottomNav';
import SEO from './SEO';
import { truncateCleanPlainText } from '../utils/seoSanitizer';
import Sidebar from './Sidebar';
import ToolsGrid from './ToolsGrid';
import Jamb2027HomeNotice from './Jamb2027HomeNotice';
import ChristmasDecorations, { HolidayLightGarland } from './ChristmasDecorations';

// Code-split heavy secondary views & modals for faster initial load
const NewsGrid = lazyWithRetry(() => import('./NewsGrid'));
const NewsDetailView = lazyWithRetry(() => import('./NewsDetailView'));
const NewsRouteResolver = lazyWithRetry(() => import('./NewsRouteResolver'));
const Dashboard = lazyWithRetry(() => import('./Dashboard'));
const UniversityDirectory = lazyWithRetry(() => import('./UniversityDirectory'));
const TopRankings = lazyWithRetry(() => import('./TopRankings'));
const SimpleCalculator = lazyWithRetry(() => import('./SimpleCalculator'));
const CalculationStats = lazyWithRetry(() => import('./CalculationStats'));
const CutoffCalculator = lazyWithRetry(() => import('./CutoffCalculator'));
const CbtSimulator = lazyWithRetry(() => import('./CbtSimulator'));
const AboutSection = lazyWithRetry(() => import('./AboutSection'));
const AdminPanel = lazyWithRetry(() => import('./AdminPanel'));
const UserSettingsModal = lazyWithRetry(() => import('./UserSettingsModal'));
const AuthModal = lazyWithRetry(() => import('./AuthModal'));
const LoginPage = lazyWithRetry(() => import('./LoginPage'));
const ShareModal = lazyWithRetry(() => import('./ShareModal'));
const InviteEarnModal = lazyWithRetry(() => import('./InviteEarnModal'));
const ScholarPackModal = lazyWithRetry(() => import('./ScholarPackModal'));
const ContextualNewsRail = lazyWithRetry(() => import('./ContextualNewsRail'));
const SupportModal = lazyWithRetry(() => import('./SupportModal'));
const LegalModal = lazyWithRetry(() => import('./LegalModal'));
const CookieConsent = lazyWithRetry(() => import('./CookieConsent'));
const LegalSection = lazyWithRetry(() => import('./LegalSection'));
const Tour = lazyWithRetry(() => import('./Tour'));
const InstallPrompt = lazyWithRetry(() => import('./InstallPrompt'));
const StatusPage = lazyWithRetry(() => import('./StatusPage'));
const ContactPage = lazyWithRetry(() => import('./ContactPage'));
const ChatPage = lazyWithRetry(() => import('./ChatPage'));
const NotFound = lazyWithRetry(() => import('./NotFound'));
const FeedbackModal = lazyWithRetry(() => import('./FeedbackModal'));
const AdmissionChecklistPage = lazyWithRetry(() => import('./AdmissionChecklistPage'));
const AdmissionSummaryPage = lazyWithRetry(() => import('./AdmissionSummaryPage').then(m => ({ default: m.AdmissionSummaryPage })));
const SyllabusExplorer = lazyWithRetry(() => import('./SyllabusExplorer'));
const AdmissionsExplorer = lazyWithRetry(() => import('./AdmissionsExplorer'));
const JambCapsLiveTrackerPage = lazyWithRetry(() => import('./JambCapsLiveTrackerPage'));
interface CGPACalculatorProps {
  user?: any;
  isPremium?: boolean;
  onUpgrade?: () => void;
  onLoginRequest?: () => void;
  onSignUpRequest?: () => void;
}
const CGPACalculator = lazy(() =>
  import('./CGPACalculator').then(m => ({ default: m.CGPACalculator as React.ComponentType<CGPACalculatorProps> }))
);
const AdvertisePage = lazyWithRetry(() => import('./AdvertisePage'));
const PartnerNetworkPage = lazyWithRetry(() => import('./PartnerNetworkPage'));
import { useDailyReminder } from '../hooks/useDailyReminder';
import { useStandalone } from '../hooks/useStandalone';
import { BrowserRouter as Router, Routes, Route, useNavigate, useParams, useLocation, Navigate } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { auth } from '../services/firebaseConfig';
import { signOut, onAuthStateChanged } from "firebase/auth";
import { initializeUserProfile, subscribeToUserProfile } from '../services/userService';
import { AdminState, NewsItem, UserRole } from '../types';
import { Brain } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { slugify, triggerBrowserNotification } from '../services/utils';
import { GoogleOneTapPrompt } from './GoogleOneTapPrompt';

// Helper to convert Firestore Timestamps, JSON timestamp objects or date strings/numbers to ms
const toMs = (val: any): number => {
  if (!val) return 0;
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.toDate === 'function') return val.toDate().getTime();
  if (typeof val === 'object') {
    if ('seconds' in val) return val.seconds * 1000;
    if ('_seconds' in val) return val._seconds * 1000;
  }
  if (typeof val === 'number') return val;
  const t = new Date(val).getTime();
  return isNaN(t) ? 0 : t;
};



const NewsDetailWrapper = ({ user, isAuthorizedAdmin, news, setIsAuthModalOpen, closeArticle }: any) => {
  const { slug } = useParams();
  const navigate = useNavigate();
  
  const currentNews = news.find((n: NewsItem) => n.id === slug || n.slug === slug || n.title?.toLowerCase().split(' ').join('-') === slug);
  
  // Filter related news excluding the current one
  const filteredRelated = currentNews 
    ? news.filter((n: NewsItem) => n.category === currentNews.category && n.id !== currentNews.id).slice(0, 3)
    : [];

  const handleSelectRelated = (article: NewsItem) => {
    const articleSlug = article.slug || slugify(article.title);
    navigate(`/news/${articleSlug}`);
    window.scrollTo(0, 0);
  };

  return (
    <div className="container mx-auto px-0 md:px-8 max-w-[100vw] overflow-x-hidden pt-4 sm:pt-6 md:pt-8 pb-20 min-h-screen">
      {currentNews && (
        <SEO 
          title={currentNews.title} 
          description={currentNews.excerpt || truncateCleanPlainText(currentNews.fullContent || (currentNews as any).content || '', 155)} 
          image={currentNews.image}
          article={true}
          canonical={`/news/${slug}`}
        />
      )}
      <NewsDetailView 
        news={currentNews}
        user={user} 
        isAdmin={isAuthorizedAdmin}
        onClose={closeArticle} 
        onLoginRequest={() => navigate('/login')}
        relatedNews={filteredRelated} 
        onSelectRelated={handleSelectRelated} 
      />
    </div>
  );
};

const CalculatorSkeleton = () => (
  <div className="min-h-[60vh] flex items-center justify-center p-4">
    <div className="w-full max-w-4xl bg-gray-900/90 border border-white/10 rounded-3xl p-8 space-y-6 animate-pulse text-center backdrop-blur-xl">
      <div className="w-16 h-16 bg-blue-500/20 border border-blue-500/30 rounded-2xl mx-auto flex items-center justify-center text-blue-400">
        <span className="text-2xl animate-spin">⚡</span>
      </div>
      <div className="h-7 bg-slate-800 rounded-xl w-2/3 mx-auto" />
      <div className="h-4 bg-slate-800/60 rounded-lg w-1/2 mx-auto" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4">
        <div className="h-12 bg-slate-800/70 rounded-xl" />
        <div className="h-12 bg-slate-800/70 rounded-xl" />
      </div>
      <div className="h-14 bg-blue-600/40 rounded-2xl w-full" />
    </div>
  </div>
);

const SchoolCalculatorWrapper = ({ user, setIsAuthModalOpen, setAuthModalMode, setIsScholarPackOpen, selectedSchoolForChances, setSelectedSchoolForChances, onGoHome }: any) => {
  const location = useLocation();
  const navigate = useNavigate();
  const rawPath = location.pathname.toLowerCase();

  // Validate that the URL strictly ends with '-aggregate-calculator'
  if (!rawPath.endsWith('-aggregate-calculator')) {
    return <NotFound onGoHome={() => onGoHome ? onGoHome() : navigate('/')} />;
  }

  // Extract the school slug from the pathname (e.g. /unilag-aggregate-calculator -> unilag)
  const schoolSlug = rawPath.replace(/^\//, '').replace(/-aggregate-calculator$/, '');

  if (!schoolSlug) {
    return <NotFound onGoHome={() => onGoHome ? onGoHome() : navigate('/')} />;
  }

  // Try to find the original school name from the slug (e.g. unilag -> University of Lagos)
  let computedSchoolName = selectedSchoolForChances;

  if (schoolSlug === 'unilag') computedSchoolName = 'University of Lagos (UNILAG)';
  else if (schoolSlug === 'lasu') computedSchoolName = 'Lagos State University (LASU)';
  else if (schoolSlug === 'ui') computedSchoolName = 'University of Ibadan (UI)';
  else if (schoolSlug === 'oau') computedSchoolName = 'Obafemi Awolowo University (OAU)';
  else if (schoolSlug === 'uniben') computedSchoolName = 'University of Benin (UNIBEN)';
  else if (schoolSlug === 'unilorin') computedSchoolName = 'University of Ilorin (UNILORIN)';
  else if (schoolSlug === 'unn') computedSchoolName = 'University of Nigeria, Nsukka (UNN)';
  else if (schoolSlug === 'futa') computedSchoolName = 'Federal University of Technology Akure (FUTA)';
  else if (schoolSlug === 'funaab') computedSchoolName = 'Federal University of Agriculture, Abeokuta (FUNAAB)';
  else if (schoolSlug === 'abu') computedSchoolName = 'Ahmadu Bello University (ABU)';
  else if (schoolSlug === 'fuoye') computedSchoolName = 'Federal University Oye-Ekiti (FUOYE)';
  else if (schoolSlug === 'delsu') computedSchoolName = 'Delta State University (DELSU)';
  else if (schoolSlug === 'kwasu') computedSchoolName = 'Kwara State University (KWASU)';
  else if (schoolSlug === 'aaua') computedSchoolName = 'Adekunle Ajasin University (AAUA)';
  else if (schoolSlug === 'yabatech') computedSchoolName = 'Yaba College of Technology (YABATECH)';
  else if (schoolSlug === 'oou') computedSchoolName = 'Olabisi Onabanjo University (OOU)';
  else if (!computedSchoolName) {
    computedSchoolName = schoolSlug.split('-').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
  }

  return (
    <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-950">
      <SEO 
        title={`${computedSchoolName} 2026/2027 Aggregate Calculator`}
        description={`Calculate your ${computedSchoolName} aggregate score for the 2026/2027 admission cycle. Accurate results based on official departmental cut-off marks and merit guidelines.`}
        canonical={rawPath}
      />
      <Suspense fallback={<CalculatorSkeleton />}>
        <CutoffCalculator 
          user={user} 
          onLoginRequest={() => { setAuthModalMode?.('signup'); setIsAuthModalOpen(true); }}
          onSignUpRequest={() => { setAuthModalMode?.('signup'); setIsAuthModalOpen(true); }}
          onPremiumRequired={() => setIsScholarPackOpen(true)}
          onDiscussWithAI={(msg: string) => window.dispatchEvent(new CustomEvent('campusai_open_ai', { detail: msg }))} 
          initialSchoolName={computedSchoolName}
          onClearInitialSchool={() => setSelectedSchoolForChances('')}
        />
      </Suspense>
    </div>
  );
};

const AppContent: React.FC = () => {
  useDailyReminder();
  const navigate = useNavigate();
  const location = useLocation();
  const isStandalone = useStandalone();
  
  const [currentPage, setCurrentPage] = useState('home');
  const [selectedSchoolForChances, setSelectedSchoolForChances] = useState<string>('');
  const [user, setUser] = useState<any>(() => {
    try {
      const stored = localStorage.getItem('campusai_user_profile');
      if (stored) return JSON.parse(stored);
    } catch(e) {}
    return null;
  });
  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const [news, setNews] = useState<NewsItem[]>(() => {
    try {
      const stored = localStorage.getItem('campusai_cached_news');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [];
  });
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [activeArticle, setActiveArticle] = useState<NewsItem | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return (localStorage.getItem('campusai_theme') as any) || 'dark';
    } catch(e) { return 'dark'; }
  });
  
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'signup'>('login');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isTourOpen, setIsTourOpen] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isInviteEarnOpen, setIsInviteEarnOpen] = useState(false);
  const [isSupportOpen, setIsSupportOpen] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [isScholarPackOpen, setIsScholarPackOpen] = useState(false);
  const [paymentConfig, setPaymentConfig] = useState<{ type: 'pack' | 'refill' | 'tool'; amount: number; label: string; toolId?: string } | undefined>(undefined);
  const [legalModal, setLegalModal] = useState<{ isOpen: boolean; type: 'terms' | 'privacy' | 'cookies' }>({ isOpen: false, type: 'terms' });

  // Admin Auth — backed solely by Firebase Auth custom claims or verified admin allowlist
  const { isAdmin: isAdminClaim, verifyAdminClaim, clearAdmin } = useAdminRole();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [directoryInitialCategory, setDirectoryInitialCategory] = useState<'All' | 'Federal' | 'State' | 'Private' | 'Polytechnic' | 'COE' | 'National'>('All');

  const [showImportantBanner, setShowImportantBanner] = useState<boolean>(() => {
    const saved = localStorage.getItem('campusai_show_important_banner');
    return saved !== null ? saved === 'true' : true;
  });

  useEffect(() => {
    const handleConfigChange = () => {
      const saved = localStorage.getItem('campusai_show_important_banner');
      if (saved !== null) setShowImportantBanner(saved === 'true');
    };
    window.addEventListener('storage', handleConfigChange);
    window.addEventListener('campusai_config_updated', handleConfigChange);
    return () => {
      window.removeEventListener('storage', handleConfigChange);
      window.removeEventListener('campusai_config_updated', handleConfigChange);
    };
  }, []);

  // Real-time synchronization and live desktop/mobile push alerts across all users
  const lastSeenSyncRef = useRef<number>(0);
  const lastSyncCheckRef = useRef<number>(0);
  const isFirstSyncRef = useRef<boolean>(true);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('campusai_last_sync_heard');
      if (stored) {
        lastSeenSyncRef.current = parseInt(stored, 10);
      }
    } catch (e) {}

    const checkSync = async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return; // Skip background tabs completely to preserve quota
      }
      const now = Date.now();
      if (now - lastSyncCheckRef.current < 60_000) {
        return; // Debounce rapid tab focus events
      }
      lastSyncCheckRef.current = now;

      const { getGlobalSyncMetadata } = await import('../services/dbService');
      const data = await getGlobalSyncMetadata();
      const currentSyncTime = data.lastSync;
      
      if (isFirstSyncRef.current) {
        if (currentSyncTime > 0) {
          lastSeenSyncRef.current = currentSyncTime;
          try { localStorage.setItem('campusai_last_sync_heard', String(currentSyncTime)); } catch(e) {}
        }
        isFirstSyncRef.current = false;
        return;
      }

      if (currentSyncTime > 0 && currentSyncTime > lastSeenSyncRef.current) {
        const previousSyncTime = lastSeenSyncRef.current;
        lastSeenSyncRef.current = currentSyncTime;
        try { localStorage.setItem('campusai_last_sync_heard', String(currentSyncTime)); } catch(e) {}

        // 1. Notify any open components to automatically reload their news feeds!
        window.dispatchEvent(new Event('campusai_news_sync'));
        window.dispatchEvent(new Event('campusai_news_updated'));

        // 2. Fetch the newly added articles and trigger browser push notifications on desktop/mobile
        try {
          const { getCloudNews } = await import('../services/dbService');
          const newsItems = await getCloudNews(false, false, undefined, undefined, 30);
          
          const newlyAdded = newsItems.filter(item => {
            const itemTime = toMs(item.archivedAt) || toMs(item.createdAt) || toMs(item.updatedAt) || (item.date ? toMs(item.date) : 0);
            return itemTime > previousSyncTime;
          });

          if (newlyAdded.length > 0) {
            // Deduplicate newly added articles to avoid duplicate notifications
            const uniqueNewDocs: any[] = [];
            const seenNormTitles = new Set<string>();
            
            newlyAdded.forEach(article => {
              const norm = article.title?.trim().toLowerCase().replace(/\s+/g, ' ');
              // Basic check for suspicious strings
              if (norm.includes("raw data") || norm.includes("curation failed") || norm.includes("dictionary.com") || norm.includes("definition & meaning")) {
                return;
              }
              // Skip if we see a similar title in this batch
              if (seenNormTitles.has(norm)) return;
              seenNormTitles.add(norm);
              uniqueNewDocs.push(article);
            });

            // Read list of already notified slugs/IDs from localStorage to avoid spamming multiple notifications
            let notifiedSlugs: string[] = [];
            try {
              notifiedSlugs = JSON.parse(localStorage.getItem('campusai_notified_slugs') || '[]');
            } catch (e) {}

            const toNotify = uniqueNewDocs.filter(article => {
              const slug = article.slug || slugify(article.title);
              return !notifiedSlugs.includes(slug);
            });

            if (toNotify.length > 0) {
              toNotify.slice(0, 3).forEach(article => {
                const slug = article.slug || slugify(article.title);
                triggerBrowserNotification(
                  `🔔 News: ${article.title}`,
                  article.excerpt || "Verified Nigerian educational and JAMB update has arrived.",
                  slug
                );
                notifiedSlugs.push(slug);
              });
              
              // Persist notified list with a limit of 100 items
              if (notifiedSlugs.length > 100) {
                notifiedSlugs = notifiedSlugs.slice(-100);
              }
              try {
                localStorage.setItem('campusai_notified_slugs', JSON.stringify(notifiedSlugs));
              } catch (e) {}
            }
          }
        } catch (err) {
          console.error("Failed to process background sync updates:", err);
        }
      }
    };

    const interval = setInterval(checkSync, 600000); // 10 minutes interval (was 3 minutes)
    window.addEventListener('focus', checkSync);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', checkSync);
    };
  }, []);

  const [socialLinks, setSocialLinks] = useState<{
    facebook?: string;
    twitter?: string;
    instagram?: string;
    linkedin?: string;
    youtube?: string;
    tiktok?: string;
    nairaland?: string;
    whatsapp?: string;
  }>(() => {
    try {
      const stored = localStorage.getItem('campusai_social_links');
      return stored ? JSON.parse(stored) : {};
    } catch (e) {
      return {};
    }
  });

  const isAuthorizedAdmin = Boolean(isAdminClaim);

  const adminState: AdminState = { 
    isLoggedIn: isAuthorizedAdmin, 
    email: isAuthorizedAdmin ? (auth.currentUser?.email || user?.email || null) : null 
  };

  useEffect(() => {
    // Referral tracking
    const urlParams = new URLSearchParams(window.location.search);
    const ref = urlParams.get('ref');
    if (ref) {
      localStorage.setItem('campusai_referral_code', ref);
    }
    
    // Request notification permission safely (handling iframe permission policy rejection)
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
      try {
        const res = Notification.requestPermission();
        if (res && typeof (res as any).catch === 'function') {
          (res as any).catch(() => {});
        }
      } catch {}
    }

    // Real-time site traffic tracker and recorder
    const trackVisitorTraffic = async () => {
      try {
        const isNew = !localStorage.getItem('campusai_uniq_visitor');
        if (isNew) {
          localStorage.setItem('campusai_uniq_visitor', 'true');
        }
        const { incrementTrafficStats } = await import('../services/dbService');
        await incrementTrafficStats(isNew);
      } catch (err) {
        console.warn('Traffic tracking not initialized:', err);
      }
    };
    // Slipped timeout to let DOM render first for optimal paint performance
    setTimeout(trackVisitorTraffic, 2000);
  }, []);
  
  useEffect(() => {
    initializeUserProfile(); 

    const loadGlobalSettings = async () => {
      const { getGlobalConfig, getPostUtmeReleases } = await import('../services/dbService');
      const config = await getGlobalConfig();
      if (config) {
        if (config.whatsapp) localStorage.setItem('campusai_whatsapp', config.whatsapp);
        if (config.supportEmail) localStorage.setItem('campusai_support_email', config.supportEmail);
        if (config.flutterwaveKey) localStorage.setItem('campusai_flutterwave_key', config.flutterwaveKey);
        try {
          ['campusai_gemini_key', 'campusai_gemini_key_2', 'campusai_gemini_key_3', 'campusai_firecrawl_key'].forEach((k) =>
            localStorage.removeItem(k)
          );
        } catch {}
        if (config.developerPhoto) localStorage.setItem('campusai_developer_photo', config.developerPhoto);
        if (config.isChatUnderMaintenance !== undefined) {
          localStorage.setItem('campusai_chat_maintenance', config.isChatUnderMaintenance ? 'true' : 'false');
        }
        if (config.showImportantBanner !== undefined) {
          setShowImportantBanner(Boolean(config.showImportantBanner));
          localStorage.setItem('campusai_show_important_banner', config.showImportantBanner ? 'true' : 'false');
        }
        if (config.socialLinks) {
          localStorage.setItem('campusai_social_links', JSON.stringify(config.socialLinks));
          setSocialLinks(config.socialLinks);
        }
        window.dispatchEvent(new Event('storage'));
        window.dispatchEvent(new Event('campusai_config_updated'));
      }

      try {
        const cloudReleases = await getPostUtmeReleases();
        if (cloudReleases && cloudReleases.length > 0) {
          localStorage.setItem('post_utme_releases', JSON.stringify(cloudReleases));
          window.dispatchEvent(new Event('storage'));
          window.dispatchEvent(new Event('campusai_postutme_synced'));
        }
      } catch (err) {
        console.warn("[App] Error loading Post-UTME releases on startup:", err);
      }
    };

    loadGlobalSettings().catch((err) => {
      console.warn("[App] loadGlobalSettings failed gracefully:", err);
    });

    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);

    const reloadNews = async () => {
      try {
        const { getCloudNews, sortNewsBySyncAndDate } = await import('../services/dbService');
        const newsItems = await getCloudNews(false, false, undefined, undefined, 30);
        const sortedNews = [...newsItems].sort((a, b) => sortNewsBySyncAndDate(a, b));
        setNews(sortedNews);
      } catch (err) {
        console.warn("App: reloadNews error:", err);
      }
    };
    reloadNews().catch(() => {});
    window.addEventListener('campusai_news_updated', reloadNews);

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser: any) => {
      if (firebaseUser) {
        const { getLocalProfile, isUserAdmin } = await import('../services/userService');
        const { identifyUser } = await import('../services/analytics');
        const localProfile = getLocalProfile();
        let hasAdminClaim = false;
        try {
          const tokenRes = await firebaseUser.getIdTokenResult();
          const claimRole = String(tokenRes?.claims?.['role'] || '').trim().toLowerCase();
          hasAdminClaim =
            claimRole === 'admin' ||
            claimRole === 'super admin' ||
            tokenRes?.claims?.['admin'] === true;
        } catch {}
        const isAdmin = Boolean(hasAdminClaim || (firebaseUser?.emailVerified && isUserAdmin(firebaseUser?.email)));
        if (localProfile && localProfile.uid === firebaseUser.uid) {
           setUser({ ...firebaseUser, ...localProfile, is_premium: isAdmin ? true : Boolean(localProfile.is_premium), role: isAdmin ? 'Super Admin' : (localProfile.role || 'Pre-Admission'), scholarCredits: isAdmin ? 100 : (localProfile.scholarCredits || 0) });
        } else {
           setUser({ ...firebaseUser, role: isAdmin ? 'Super Admin' : 'Pre-Admission', is_premium: isAdmin, scholarCredits: isAdmin ? 100 : 0 });
        }
        setIsAuthLoading(false);
        
        try {
          const profile = await initializeUserProfile(firebaseUser);
          const fullUser = { 
            ...firebaseUser, 
            ...profile,
            ...(isAdmin ? { is_premium: true, role: 'Super Admin', scholarCredits: Math.max(profile.scholarCredits || 0, 100) } : {})
          };
          setUser(fullUser);
          identifyUser(fullUser);
          subscribeToUserProfile(firebaseUser.uid, (updatedProfile) => {
             const updatedUser = { 
               ...firebaseUser, 
               ...updatedProfile,
               ...(isAdmin ? { is_premium: true, role: 'Super Admin', scholarCredits: Math.max(updatedProfile.scholarCredits || 0, 100) } : {})
             };
             setUser(updatedUser);
             identifyUser(updatedUser);
          });
        } catch (e) {
          console.error("Profile init error:", e);
        }
      } else {
        localStorage.removeItem('campusai_user_profile');
        window.dispatchEvent(new Event('campusai_clear_chat'));
        setUser(null);
        // If we are on dashboard but not logged in, go to home
        if (window.location.pathname === '/dashboard') {
          navigate('/');
        }
        setIsAuthLoading(false);
      }
    });

    const handleProfileUpdate = (e: any) => {
      if (e.detail) {
        setUser((prev: any) => ({ ...(prev || {}), ...e.detail }));
      }
    };
    window.addEventListener('campusai_quota_updated', handleProfileUpdate);
    window.addEventListener('campusai_profile_updated', handleProfileUpdate);

    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('campusai_news_updated', reloadNews);
      window.removeEventListener('campusai_quota_updated', handleProfileUpdate);
      window.removeEventListener('campusai_profile_updated', handleProfileUpdate);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const handleOpenPayment = (e: any) => {
      setPaymentConfig(e.detail || undefined);
      setIsScholarPackOpen(true);
    };
    const handleOpenLogin = () => {
      navigate('/login');
    };
    const handleOpenLegal = (e: any) => {
      setLegalModal({ isOpen: true, type: e.detail || 'terms' });
    };
    const handleOpenFeedback = () => {
      setIsFeedbackOpen(true);
    };
    const handleOpenSupport = () => {
      setIsSupportOpen(true);
    };
    const handleOpenSettings = () => {
      setIsSettingsOpen(true);
    };
    const handleStorageChange = () => {
      try {
        const stored = localStorage.getItem('campusai_social_links');
        if (stored) {
          setSocialLinks(JSON.parse(stored));
        }
      } catch (e) {}
    };
    window.addEventListener('campusai_open_payment', handleOpenPayment);
    window.addEventListener('campusai_open_login', handleOpenLogin);
    window.addEventListener('campusai_open_legal', handleOpenLegal);
    window.addEventListener('campusai_open_feedback', handleOpenFeedback);
    window.addEventListener('campusai_open_support', handleOpenSupport);
    window.addEventListener('campusai_open_settings', handleOpenSettings);
    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener('campusai_open_payment', handleOpenPayment);
      window.removeEventListener('campusai_open_login', handleOpenLogin);
      window.removeEventListener('campusai_open_legal', handleOpenLegal);
      window.removeEventListener('campusai_open_feedback', handleOpenFeedback);
      window.removeEventListener('campusai_open_support', handleOpenSupport);
      window.removeEventListener('campusai_open_settings', handleOpenSettings);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  // Outbound Link Interceptor and Event Listeners
  useEffect(() => {
    const handleGlobalClick = (e: MouseEvent) => {
      // Find closest anchor tag
      let target = e.target as HTMLElement | null;
      while (target && target.tagName !== 'A') {
        target = target.parentElement;
      }
      
      if (target && target.tagName === 'A') {
        const href = target.getAttribute('href');
        if (href && (href.startsWith('http://') || href.startsWith('https://'))) {
          const urlStr = href.toLowerCase();
          
          // List of exempt domains (e.g. social messaging and reviews/shares)
          const isExempt = [
            'whatsapp.com',
            'wa.me',
            't.me',
            'telegram.org',
            'twitter.com',
            'x.com',
            'facebook.com',
            'instagram.com',
            'linkedin.com',
            'youtube.com',
            'tiktok.com',
            'nairaland.com',
            'g.page'
          ].some(domain => urlStr.includes(domain));
          
          if (!isExempt) {
            e.preventDefault();
            e.stopPropagation();
            
            // Open in a new tab directly
            window.open(href, '_blank', 'noopener,noreferrer');
          }
        }
      }
    };

    const handleOpenUrlEvent = (e: any) => {
      if (e.detail && e.detail.url) {
        window.open(e.detail.url, '_blank', 'noopener,noreferrer');
      }
    };

    document.addEventListener('click', handleGlobalClick, true);
    window.addEventListener('campusai_open_url', handleOpenUrlEvent);

    return () => {
      document.removeEventListener('click', handleGlobalClick, true);
      window.removeEventListener('campusai_open_url', handleOpenUrlEvent);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try { localStorage.setItem('campusai_theme', theme); } catch(e) {}
  }, [theme]);

  // Smooth scroll anchor link system for external hashes and routing
  useEffect(() => {
    const path = location.pathname.toLowerCase();
    const state = location.state as any;

    if (state?.scrollTo) {
      const timer = setTimeout(() => {
        const targetElement = document.getElementById(state.scrollTo);
        if (targetElement) {
          const offset = 80; // Account for header
          const elementPosition = targetElement.getBoundingClientRect().top;
          const offsetPosition = elementPosition + window.pageYOffset - offset;
          window.scrollTo({
            top: offsetPosition,
            behavior: 'smooth'
          });
        }
      }, 300);
      return () => clearTimeout(timer);
    }

    if (path.startsWith('/news')) {
      setCurrentPage('news');
    } else if (path.startsWith('/calculator')) {
      setCurrentPage('calculator');
    } else if (path.startsWith('/syllabus')) {
      setCurrentPage('syllabus');
    } else if (path.startsWith('/admissions')) {
      setCurrentPage('admissions');
    } else if (path.startsWith('/result-slip')) {
      setCurrentPage('result-slip');
    } else if (path.startsWith('/dashboard')) {
      setCurrentPage('dashboard');
    } else if (path.includes('privacy')) {
      setCurrentPage('privacy');
    } else if (path.includes('terms')) {
      setCurrentPage('terms');
    } else if (path.includes('cookie')) {
      setCurrentPage('cookies');
    } else if (path.startsWith('/jamb-caps') || path.startsWith('/caps')) {
      setCurrentPage('jamb-caps');
    } else if (path.startsWith('/chat') || path.startsWith('/advisor')) {
      setCurrentPage('chat');
    } else if (path.startsWith('/weekly-mock')) {
      setCurrentPage('weekly-mock');
    } else if (path.startsWith('/cbt-simulator')) {
      setCurrentPage('cbt-simulator');
    } else if (path.startsWith('/contact') || path.startsWith('/support')) {
      setCurrentPage('contact');
    } else if (path.startsWith('/admin')) {
      setCurrentPage('admin');
    } else {
      setCurrentPage('home');
    }
  }, [location.pathname]);

  // Global listener for AI Advisor questions from any component/modal
  useEffect(() => {
    const handleOpenAI = (e: any) => {
      if (e.detail && typeof e.detail === 'string') {
        sessionStorage.setItem('campusai_pending_prompt', e.detail);
      }
      setCurrentPage('chat');
      navigate('/chat');
      window.scrollTo(0, 0);
    };
    window.addEventListener('campusai_open_ai', handleOpenAI);
    return () => window.removeEventListener('campusai_open_ai', handleOpenAI);
  }, [navigate]);

  useEffect(() => {
    const handleScroll = () => {
      if (location.hash) {
        const targetId = location.hash.replace('#', '');
        
        // Wait slightly for layout, fully mount components, and fetch activities
        const timer = setTimeout(() => {
          const targetElement = document.getElementById(targetId);
          if (targetElement) {
            targetElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }, 350); // elegant duration allowing absolute complete rendering

        return () => clearTimeout(timer);
      }
    };

    handleScroll();
  }, [location.hash, location.pathname]);

  const handleAuthSuccess = async (email: string, role?: UserRole) => {
    if (auth.currentUser) {
      const profile = await initializeUserProfile(auth.currentUser, role);
      setUser({ ...auth.currentUser, ...profile });
      // Redirect to dashboard after successful login
      navigate('/dashboard');

      // Auto trigger Tour for newly signed-in/up user if they haven't seen it
      const hasSeenTour = localStorage.getItem('campusai_has_seen_tour');
      if (!hasSeenTour) {
        setIsTourOpen(true);
      }
    }
    setIsAuthModalOpen(false);
  };

  const handleLogout = async () => {
    await signOut(auth);
    localStorage.removeItem('campusai_user_session');
    localStorage.removeItem('campusai_user_profile');
    try {
      sessionStorage.removeItem('campusai_chat_messages');
      if (user?.uid) {
        sessionStorage.removeItem(`campusai_chat_messages_${user.uid}`);
      }
    } catch (e) {}
    window.dispatchEvent(new Event('campusai_clear_chat'));
    setUser(null);
    clearAdmin();
    setCurrentPage('home');
    navigate('/');
  };

  const handleNavigate = useCallback((p: string, params?: any) => {
    if (p === 'settings') {
      setIsSettingsOpen(true);
    } else if (p === 'admin') {
      setCurrentPage('admin');
      navigate('/admin'); 
      window.scrollTo(0, 0);
    } else if (p === 'calculator') {
      setCurrentPage('calculator');
      navigate('/calculator');
      window.scrollTo(0, 0);
    } else if (p === 'cbt-simulator') {
      setCurrentPage('cbt-simulator');
      navigate('/cbt-simulator');
      window.scrollTo(0, 0);
    } else if (p === 'weekly-mock' || p === 'weekly-mocks') {
      setCurrentPage('weekly-mock');
      navigate('/weekly-mock');
      window.scrollTo(0, 0);
    } else if (p === 'study-hub') {
      setCurrentPage('study-hub');
      navigate('/study-hub');
      window.scrollTo(0, 0);
    } else if (p === 'target') {
      setCurrentPage('target');
      navigate('/target');
      window.scrollTo(0, 0);
    } else if (p === 'ai-coach') {
      setCurrentPage('ai-coach');
      navigate('/ai-coach');
      window.scrollTo(0, 0);
    } else if (p === 'cgpa' || p === 'cgpa-calculator') {
      setCurrentPage('cgpa');
      navigate('/cgpa-calculator');
      window.scrollTo(0, 0);
    } else if (p === 'syllabus') {
      setCurrentPage('syllabus');
      navigate('/syllabus');
      window.scrollTo(0, 0);
    } else if (p === 'admissions') {
      setCurrentPage('admissions');
      navigate('/admissions');
      window.scrollTo(0, 0);
    } else if (p === 'universities' || p === 'directory') {
      if (params?.category) {
        setDirectoryInitialCategory(params.category);
      } else {
        setDirectoryInitialCategory('All');
      }
      setCurrentPage('universities');
      navigate('/universities');
      window.scrollTo(0, 0);
    } else if (p === 'result-slip') {
      setCurrentPage('result-slip');
      navigate('/result-slip');
      window.scrollTo(0, 0);
    } else if (p === 'discussions' || p === 'discussion-hub' || p === 'discussion') {
      setCurrentPage('discussions');
      navigate('/discussions');
      window.scrollTo(0, 0);
    } else if (p === 'checklist' || p === 'admission-checklist') {
      setCurrentPage('checklist');
      navigate('/admission-checklist');
      window.scrollTo(0, 0);
    } else if (p === 'admission-summary' || p === 'admission-2026-summary' || p === 'admission-report' || p === 'reports') {
      setCurrentPage('admission-summary');
      navigate('/reports/nigeria-admission-year-in-review/2026-2027');
      window.scrollTo(0, 0);
    } else if (p === 'jamb-caps' || p === 'caps' || p === 'caps-portal') {
      setCurrentPage('jamb-caps');
      navigate('/jamb-caps');
      window.scrollTo(0, 0);
    } else if (p === 'news') {
      setCurrentPage('news');
      navigate('/news');
      window.scrollTo(0, 0);
    } else if (p === 'advertise' || p === 'advertise-with-us' || p === 'ads') {
      setCurrentPage('advertise');
      navigate('/advertise');
      window.scrollTo(0, 0);
    } else if (p === 'partners' || p === 'partner-network' || p === 'partner') {
      setCurrentPage('partners');
      navigate('/partners');
      window.scrollTo(0, 0);
    } else if (p === 'terms' || p === 'privacy' || p === 'cookies') {
      setCurrentPage(p);
      navigate(`/${p}`);
      window.scrollTo(0, 0);
    } else if (p === 'status') {
      setCurrentPage('status');
      navigate('/status');
      window.scrollTo(0, 0);
    } else if (p === 'chat' || p === 'advisor' || p === 'chat-advisor' || p === 'ai-advisor') {
      setCurrentPage('chat');
      navigate('/chat');
      window.scrollTo(0, 0);
    } else if (p === 'contact' || p === 'contact-us' || p === 'support') {
      setCurrentPage('contact');
      navigate('/contact');
      window.scrollTo(0, 0);
    } else if (p === 'about') {
      setCurrentPage('about');
      navigate('/');
      setTimeout(() => {
        const el = document.getElementById('about');
        if (el) el.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    } else if (p === 'admin' || p === '/admin') {
      setCurrentPage('admin');
      navigate('/admin');
      window.scrollTo(0, 0);
    } else if (p.startsWith('/')) {
      navigate(p);
      window.scrollTo(0, 0);
    } else {
      setCurrentPage(p);
      if (p === 'home') {
        if (user) {
          navigate('/dashboard');
        } else {
          navigate('/');
        }
      } else {
        navigate('/');
      }
      window.scrollTo(0, 0);
    }
  }, [navigate, user]);

  const openArticle = (article: NewsItem) => {
    const slug = article.slug || slugify(article.title);
    navigate(`/news/${slug}`, { state: { article } });
    window.scrollTo(0, 0);
  };

  const closeArticle = () => {
    navigate('/news');
  };





  const isAdminPage = location.pathname.startsWith('/admin') || currentPage === 'admin';

  return (
    <div className={`min-h-screen transition-colors duration-500 ${theme === 'dark' ? 'bg-gray-950 text-white' : 'bg-gray-50 text-gray-900'}`}>
      {!isAdminPage && <ChristmasDecorations />}
      <AnimatePresence>
        {!isOnline && (
          <motion.div initial={{ y: -100 }} animate={{ y: 0 }} exit={{ y: -100 }} className="fixed top-0 left-0 right-0 z-[1000] bg-orange-600 text-white px-4 py-2.5 flex items-center justify-center gap-3">
            <span className="text-[10px] font-black uppercase tracking-[0.2em]">Offline Shield Active</span>
          </motion.div>
        )}
      </AnimatePresence>

      {!isAdminPage && (
        <Navbar 
          onNavigate={handleNavigate} 
          currentPage={currentPage} 
          user={user}
          admin={adminState}
          showImportantBanner={showImportantBanner}
          theme={theme}
          onThemeToggle={() => setTheme(t => t === 'light' ? 'dark' : 'light')}
          onLoginRequest={() => navigate('/login')}
          onSignUpRequest={() => navigate('/signup')}
          onShareRequest={() => setIsShareOpen(true)}
          onInviteEarnRequest={() => setIsInviteEarnOpen(true)}
          onScholarPackRequest={() => setIsScholarPackOpen(true)}
          onOpenSidebar={() => setIsSidebarOpen(true)}
        />
      )}

      {!isAdminPage && (
        <Suspense fallback={null}>
          <Sidebar
            isOpen={isSidebarOpen}
            onClose={() => setIsSidebarOpen(false)}
            onNavigate={handleNavigate}
            currentPage={currentPage}
            user={user}
            onLoginRequest={() => navigate('/login')}
            onInviteEarnRequest={() => setIsInviteEarnOpen(true)}
            onScholarPackRequest={() => setIsScholarPackOpen(true)}
            theme={theme}
            onThemeToggle={() => setTheme(t => t === 'light' ? 'dark' : 'light')}
          />
        </Suspense>
      )}

      <main className={isAdminPage ? "min-h-screen" : "pb-40"} style={{ paddingTop: isAdminPage ? '0px' : 'var(--app-header-height, 166px)' }}>
        {!isAdminPage && <HolidayLightGarland className="relative z-20" />}
        <Suspense fallback={
          <div className="min-h-[40vh] bg-gray-950 flex flex-col items-center justify-center p-6 gap-3">
            <div className="w-6 h-6 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin"></div>
            <p className="text-[10px] font-black uppercase tracking-[0.2em] text-gray-500">Loading Section...</p>
          </div>
        }>
          <Routes>
          <Route path="/login" element={<LoginPage user={user} onSuccess={handleAuthSuccess} />} />
          <Route path="/signup" element={<LoginPage user={user} onSuccess={handleAuthSuccess} />} />
          <Route path="/auth" element={<LoginPage user={user} onSuccess={handleAuthSuccess} />} />
          <Route path="/chat" element={
            <ChatPage 
              user={user} 
              onLoginRequest={() => navigate('/login')} 
              onSignUpRequest={() => navigate('/login')} 
              onScholarPackRequest={() => setIsScholarPackOpen(true)}
            />
          } />

          <Route path="/dashboard" element={
            <div className="min-h-screen bg-gray-50 dark:bg-gray-950">
              <SEO 
                title="Student Dashboard | 2027 Prep & 2026 Admission Progress" 
                description="Prepare for 2027 JAMB, monitor your scores, university merit chances, and 2026 institutional benchmarks in real-time on CampusAI."
                canonical="/dashboard"
              />
              <Dashboard 
                user={user} 
                onLoginRequest={() => navigate('/login')} 
                onScholarPackRequest={() => setIsScholarPackOpen(true)}
                onReadArticle={openArticle}
                onOpenSettings={() => setIsSettingsOpen(true)}
              />
            </div>
          } />

          <Route path="/calculator-simple" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <SimpleCalculator />
            </div>
          } />

          <Route path="/admin/stats" element={<CalculationStats />} />
          <Route path="/admin" element={
            <AdminPanel 
              isOpen={true} 
              onClose={() => { setCurrentPage('home'); navigate('/'); }} 
              admin={adminState} 
              onAdminLogin={async () => {
                await verifyAdminClaim().catch(() => false);
              }} 
              onAdminLogout={() => { 
                clearAdmin(); 
                handleLogout(); 
              }}
              systemStatus={{ gemini: 'online', firebase: 'online' }}
            />
          } />
          <Route path="/cbt-simulator" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                setPaymentConfig={setPaymentConfig} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
                initialTab="cbt"
              />
            </div>
          } />
          <Route path="/weekly-mock" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <SEO
                title="Weekly Live 2027 UTME CBT Mock Scheduler & Instant Analytics | CampusAI"
                description="Schedule recurring weekly live 2027 JAMB UTME CBT mock examinations with live exam windows, calendar reminders, and instant /400 score analytics."
                canonical="/weekly-mock"
              />
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                setPaymentConfig={setPaymentConfig} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
                initialTab="weekly-mock"
              />
            </div>
          } />
          <Route path="/cbt-history" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                setPaymentConfig={setPaymentConfig} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
                initialTab="history"
              />
            </div>
          } />
          <Route path="/study-hub" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                setPaymentConfig={setPaymentConfig} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
                initialTab="study"
              />
            </div>
          } />
          <Route path="/target" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                setPaymentConfig={setPaymentConfig} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
                initialTab="target-system"
              />
            </div>
          } />
          <Route path="/ai-coach" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                setPaymentConfig={setPaymentConfig} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
                initialTab="ai-advisor"
              />
            </div>
          } />

          <Route path="/calculator" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-950">
              <SEO 
                title="Official 2026/2027 University Aggregate Calculator" 
                description="Universal 2026/2027 admission aggregate calculator for all Nigerian Universities, Polytechnics, and Colleges of Education. Features official institutional formula compliance."
                canonical="/calculator"
              />
              <Suspense fallback={<CalculatorSkeleton />}>
                <CutoffCalculator 
                  user={user} 
                  onLoginRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }} 
                  onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }} 
                  onPremiumRequired={() => setIsScholarPackOpen(true)}
                  onDiscussWithAI={(msg: string) => window.dispatchEvent(new CustomEvent('campusai_open_ai', { detail: msg }))} 
                  initialSchoolName={selectedSchoolForChances}
                  onClearInitialSchool={() => setSelectedSchoolForChances('')}
                />
              </Suspense>
              <div className="flex justify-center mt-4">
                  <a href="/calculator-simple" className="text-sm text-blue-400 hover:underline">Use Normal Calculator</a>
                </div>
            </div>
          } />

          <Route path="/:schoolSlug-aggregate-calculator" element={
            <SchoolCalculatorWrapper 
              user={user}
              setIsAuthModalOpen={setIsAuthModalOpen}
              setAuthModalMode={setAuthModalMode}
              setIsScholarPackOpen={setIsScholarPackOpen}
              selectedSchoolForChances={selectedSchoolForChances}
              setSelectedSchoolForChances={setSelectedSchoolForChances}
              onGoHome={() => handleNavigate('home')}
            />
          } />

          <Route path="/admissions" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-950">
              <SEO 
                title="2026/2027 Admissions Knowledge Base | Course Requirements"
                description="Explore official JAMB 2026/2027 course requirements, UTME subject combinations, O'Level credits, and institution-specific special considerations."
                canonical="/admissions"
              />
              <AdmissionsExplorer />
            </div>
          } />

          <Route path="/universities" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-white dark:bg-gray-950">
              <SEO 
                title="2026/2027 Institutional Gateways & Portal Directory"
                description="Secure, direct access to verified admission portals, Post-UTME trackers, and academic profiles for over 150 Nigerian universities, polytechnics, and colleges."
                canonical="/universities"
              />
              <Suspense fallback={<div className="py-24 text-center text-gray-400">Loading Directory...</div>}>
                <UniversityDirectory 
                  isPremium={user?.is_premium} 
                  onUpgrade={() => setIsScholarPackOpen(true)} 
                  initialCategory={directoryInitialCategory}
                />
              </Suspense>
            </div>
          } />
          
          <Route path="/university-rankings" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <SEO 
                title="Nigerian University Rankings 2027 | Global & Internal Metrics"
                description="View the official Times Higher Education 2027 world rankings and CampusAI's proprietary institutional quality assessment."
                canonical="/university-rankings"
              />
              <TopRankings onSelectUni={(slug) => navigate(`/calculator/${slug}`)} />
            </div>
          } />

          <Route path="/universities/:slug" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-white dark:bg-gray-950">
              <SEO 
                title="Institutional Portal Profile & Post-UTME Tracker"
                description="Detailed profile, portal link, departments, and Post-UTME screening dates for Nigerian institutions."
                canonical="/universities"
              />
              <Suspense fallback={<div className="py-24 text-center text-gray-400">Loading Institutional Portal...</div>}>
                <UniversityDirectory 
                  isPremium={user?.is_premium} 
                  onUpgrade={() => setIsScholarPackOpen(true)} 
                  initialCategory={directoryInitialCategory}
                />
              </Suspense>
            </div>
          } />

          <Route path="/result-slip" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-950">
              <SEO 
                title="JAMB Original Result Slip Printing Guide & Portal"
                description="Step-by-step guidelines on how to print your original JAMB result slip from the e-Facility portal for Post-UTME screening."
                canonical="/result-slip"
              />
              <AdmissionsExplorer initialArticleId="jamb_result_slip" />
            </div>
          } />

          <Route path="/result-slip-guide" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-950">
              <SEO 
                title="JAMB Original Result Slip Printing Guide & Portal"
                description="Step-by-step guidelines on how to print your original JAMB result slip from the e-Facility portal for Post-UTME screening."
                canonical="/result-slip-guide"
              />
              <AdmissionsExplorer initialArticleId="jamb_result_slip" />
            </div>
          } />

          <Route path="/discussions" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                onLoginRequest={() => setIsAuthModalOpen(true)} 
                initialTab="discussions" 
              />
            </div>
          } />

          <Route path="/discussion-hub" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-50 dark:bg-gray-950">
              <CbtSimulator 
                user={user} 
                setIsScholarPackOpen={setIsScholarPackOpen} 
                onLoginRequest={() => setIsAuthModalOpen(true)} 
                initialTab="discussions" 
              />
            </div>
          } />

          <Route path="/syllabus" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-gray-950 px-4 md:px-8">
              <SEO 
                title="UTME Master Syllabus Explorer - JAMB 2026/2027"
                description="Browse official UTME examination syllabuses for Chemistry, Biology, Physics, Mathematics, English, Commerce, Economics, Government, CRS, French, Art, Arabic, and Computer Studies."
              />
              <SyllabusExplorer 
                onAskAI={(topicQuery: string) => {
                  window.dispatchEvent(new CustomEvent('campusai_open_ai', { detail: topicQuery }));
                }}
              />
            </div>
          } />

          <Route path="/cgpa-calculator" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-white dark:bg-gray-950">
              <SEO 
                title="CGPA Analytics Studio & GPA Planner"
                description="Multi-semester CGPA tracking, trajectory forecasting, and grade analytics for university and polytechnic students in Nigeria."
                canonical="/cgpa-calculator"
              />
              <CGPACalculator 
                user={user} 
                isPremium={user?.is_premium} 
                onUpgrade={() => setIsScholarPackOpen(true)} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
              />
            </div>
          } />

          <Route path="/cgpa" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen bg-white dark:bg-gray-950">
              <SEO 
                title="CGPA Analytics Studio & GPA Planner"
                description="Multi-semester CGPA tracking, trajectory forecasting, and grade analytics for university and polytechnic students in Nigeria."
                canonical="/cgpa-calculator"
              />
              <CGPACalculator 
                user={user} 
                isPremium={user?.is_premium} 
                onUpgrade={() => setIsScholarPackOpen(true)} 
                onLoginRequest={() => { setAuthModalMode('login'); setIsAuthModalOpen(true); }}
                onSignUpRequest={() => { setAuthModalMode('signup'); setIsAuthModalOpen(true); }}
              />
            </div>
          } />

          <Route path="/" element={
            <>
              <SEO />
               {currentPage === 'home' && (
                <>
                  <HeroSection 
                    user={user} 
                    badgeText={user ? `🎄 Merry Christmas, ${user?.displayName?.split(' ')[0] || 'Scholar'} • 2027 Cycle & 2026 Intel` : undefined}
                    title={user ? <>2027 <span className="text-emerald-400">Admission</span> Hub &amp; <span className="text-cyan-400">2026</span> Intelligence</> : undefined}
                    subtitle={user ? "Your AI admission strategist is active for the 2027 JAMB cycle alongside verified 2026 institutional cutoffs. Use the tools below to practice CBT, calculate aggregates, and track your chances." : undefined}
                    onSignUpRequest={() => navigate('/signup')}
                    onLaunchCalculator={() => {
                      setCurrentPage('calculator');
                      navigate('/calculator');
                    }}
                  />

                  <Jamb2027HomeNotice />

                  <Suspense fallback={<div className="h-40 flex items-center justify-center text-blue-500">Loading tools...</div>}>
                    <ToolsGrid />
                  </Suspense>
                </>
              )}

              {currentPage === 'about' && (
                <div className="pt-4 sm:pt-6 md:pt-8">
                  <Suspense fallback={<div className="py-12 text-center text-gray-400">Loading About...</div>}>
                    <AboutSection />
                  </Suspense>
                </div>
              )}

              {currentPage === 'admin' && (
                <AdminPanel 
                    isOpen={true} 
                    onClose={() => setCurrentPage('home')} 
                    admin={adminState} 
                    onAdminLogin={async () => {
                      await verifyAdminClaim().catch(() => false);
                    }} 
                    onAdminLogout={() => { 
                      clearAdmin(); 
                      handleLogout(); 
                    }}
                    systemStatus={{ gemini: 'online', firebase: 'online' }}
                  />

              )}
            </>
          } />
          
          <Route path="/admission-checklist" element={
            <>
              <SEO 
                title="2026/2027 Admission Document Checklist | CampusAI" 
                description="The complete list of required documents for Nigerian university registration. Don't miss a deadline with our comprehensive 2026/2027 checklist."
                canonical="/admission-checklist"
              />
              <AdmissionChecklistPage />
            </>
          } />

          <Route path="/reports/nigeria-admission-year-in-review/2026-2027" element={<AdmissionSummaryPage />} />
          <Route path="/reports/nigeria-admission-year-in-review" element={<Navigate to="/reports/nigeria-admission-year-in-review/2026-2027" replace />} />
          <Route path="/admission-2026-summary" element={<Navigate to="/reports/nigeria-admission-year-in-review/2026-2027" replace />} />
          <Route path="/admission-summary" element={<Navigate to="/reports/nigeria-admission-year-in-review/2026-2027" replace />} />
          <Route path="/admission-report" element={<Navigate to="/reports/nigeria-admission-year-in-review/2026-2027" replace />} />

          <Route path="/news" element={
            <NewsRouteResolver 
              user={user} 
              isAuthorizedAdmin={isAuthorizedAdmin} 
              news={news} 
              setIsAuthModalOpen={setIsAuthModalOpen} 
              closeArticle={closeArticle} 
              openArticle={openArticle}
            />
          } />
              
          <Route path="/news/:slug" element={
            <NewsRouteResolver 
              user={user} 
              isAuthorizedAdmin={isAuthorizedAdmin} 
              news={news} 
              setIsAuthModalOpen={setIsAuthModalOpen} 
              closeArticle={closeArticle} 
              openArticle={openArticle}
            />
          } />

          <Route path="/news/category/:slug" element={
            <NewsRouteResolver 
              user={user} 
              isAuthorizedAdmin={isAuthorizedAdmin} 
              news={news} 
              setIsAuthModalOpen={setIsAuthModalOpen} 
              closeArticle={closeArticle} 
              openArticle={openArticle}
            />
          } />

          <Route path="/fuoye-releases-2026-2027-admission-merit-points" element={<Navigate to="/news/fuoye-releases-2026-2027-admission-merit-points" replace />} />
          <Route path="/fuoye-releases-2026-2027-admission-merit-points/" element={<Navigate to="/news/fuoye-releases-2026-2027-admission-merit-points" replace />} />
          <Route path="/20262027-obafemi-awolowo-university-oau-admission-cut-off-marks" element={<Navigate to="/news/20262027-obafemi-awolowo-university-oau-admission-cut-off-marks" replace />} />
          <Route path="/20262027-obafemi-awolowo-university-oau-admission-cut-off-marks/" element={<Navigate to="/news/20262027-obafemi-awolowo-university-oau-admission-cut-off-marks" replace />} />

          <Route path="/jamb-caps" element={<JambCapsLiveTrackerPage />} />
          <Route path="/caps" element={<JambCapsLiveTrackerPage />} />
          <Route path="/caps-portal" element={<JambCapsLiveTrackerPage />} />
          <Route path="/terms" element={<><SEO title="Terms of Service" canonical="/terms" /><LegalSection type="terms" /></>} />
          <Route path="/terms-of-service" element={<><SEO title="Terms of Service" canonical="/terms" /><LegalSection type="terms" /></>} />
          <Route path="/privacy" element={<><SEO title="Privacy Policy" canonical="/privacy" /><LegalSection type="privacy" /></>} />
          <Route path="/privacy-policy" element={<><SEO title="Privacy Policy" canonical="/privacy" /><LegalSection type="privacy" /></>} />
          <Route path="/calculator-privacy" element={<><SEO title="Calculator Privacy Policy" canonical="/privacy" /><LegalSection type="privacy" /></>} />
          <Route path="/calculation-privacy" element={<><SEO title="Calculator Privacy Policy" canonical="/privacy" /><LegalSection type="privacy" /></>} />
          <Route path="/cookies" element={<><SEO title="Cookie Policy" canonical="/cookies" /><LegalSection type="cookies" /></>} />
          <Route path="/cookie-policy" element={<><SEO title="Cookie Policy" canonical="/cookies" /><LegalSection type="cookies" /></>} />
          
          <Route path="/about" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen">
              <SEO 
                title="About CampusAI.ng | Nigeria's Leading Admissions Intelligence Platform" 
                description="Learn about CampusAI.ng, our mission to empower Nigerian students with accurate aggregate calculators, cut-off marks, and JAMB admission intelligence."
                canonical="/about"
              />
              <AboutSection />
            </div>
          } />
          <Route path="/about-us" element={
            <div className="pt-4 sm:pt-6 md:pt-8 min-h-screen">
              <SEO 
                title="About CampusAI.ng | Nigeria's Leading Admissions Intelligence Platform" 
                description="Learn about CampusAI.ng, our mission to empower Nigerian students with accurate aggregate calculators, cut-off marks, and JAMB admission intelligence."
                canonical="/about"
              />
              <AboutSection />
            </div>
          } />
          <Route path="/status" element={<><SEO title="System Status" canonical="/status" /><StatusPage /></>} />
          <Route path="/advertise" element={<AdvertisePage onNavigate={handleNavigate} />} />
          <Route path="/advertise-with-us" element={<AdvertisePage onNavigate={handleNavigate} />} />
          <Route path="/partners" element={<PartnerNetworkPage onNavigate={handleNavigate} />} />
          <Route path="/partner-network" element={<PartnerNetworkPage onNavigate={handleNavigate} />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/contact-us" element={<ContactPage />} />
          <Route path="/support" element={<ContactPage />} />
          <Route path="/advisor" element={
            <ChatPage 
              user={user} 
              onLoginRequest={() => navigate('/login')} 
              onSignUpRequest={() => navigate('/login')} 
              onScholarPackRequest={() => setIsScholarPackOpen(true)}
            />
          } />
          <Route path="/chat-advisor" element={
            <ChatPage 
              user={user} 
              onLoginRequest={() => navigate('/login')} 
              onSignUpRequest={() => navigate('/login')} 
              onScholarPackRequest={() => setIsScholarPackOpen(true)}
            />
          } />
          <Route path="/ai-advisor" element={
            <ChatPage 
              user={user} 
              onLoginRequest={() => navigate('/login')} 
              onSignUpRequest={() => navigate('/login')} 
              onScholarPackRequest={() => setIsScholarPackOpen(true)}
            />
          } />
          <Route path="*" element={<NotFound onGoHome={() => handleNavigate('home')} />} />
        </Routes>
        </Suspense>
      </main>



      {!isAdminPage && (
        <Footer 
          onNavigate={handleNavigate} 
          onOpenLegal={(type: 'terms' | 'privacy' | 'cookies') => setLegalModal({ isOpen: true, type })} 
          onOpenSupport={() => setIsSupportOpen(true)} 
          isAdmin={isAuthorizedAdmin} 
          socialLinks={socialLinks}
        />
      )}
      
      {!isAdminPage && (
        <MobileBottomNav activeTab={currentPage} user={user} onNavigate={handleNavigate} />
      )}
      
      <Suspense fallback={null}>
        <SupportModal 
          isOpen={isSupportOpen} 
          onClose={() => setIsSupportOpen(false)} 
          onNavigateAI={() => window.dispatchEvent(new CustomEvent('campusai_open_ai', { detail: 'Hello CampusAI, I have some questions about the 2027 JAMB preparation and 2026 admission cycle requirements.' }))} 
        />
        
        <AuthModal isOpen={isAuthModalOpen} onClose={() => setIsAuthModalOpen(false)} onSuccess={handleAuthSuccess} initialMode={authModalMode} />
        <UserSettingsModal 
          isOpen={isSettingsOpen} 
          onClose={() => setIsSettingsOpen(false)} 
          theme={theme} onThemeChange={setTheme} onLogout={handleLogout}
          onLoginRequest={() => navigate('/login')}
          onStartTour={() => setIsTourOpen(true)}
        />
        <ShareModal isOpen={isShareOpen} onClose={() => setIsShareOpen(false)} />
        <InviteEarnModal isOpen={isInviteEarnOpen} onClose={() => setIsInviteEarnOpen(false)} user={user} />
        <ScholarPackModal isOpen={isScholarPackOpen} onClose={() => setIsScholarPackOpen(false)} user={user} paymentConfig={paymentConfig} />
        <LegalModal isOpen={legalModal.isOpen} type={legalModal.type} onClose={() => setLegalModal({ ...legalModal, isOpen: false })} />
        <FeedbackModal isOpen={isFeedbackOpen} onClose={() => setIsFeedbackOpen(false)} user={user} />
        {/* Floating Ask AI Button */}
        {!isAdminPage && currentPage !== 'chat' && (
          <div className="fixed bottom-20 left-3.5 md:left-8 md:bottom-8 z-[150] flex flex-col space-y-2.5">
            {/* Consult Text AI Advisor */}
            <button
              id="campusai-floating-chat-bubble"
              onClick={() => {
                setCurrentPage('chat');
                navigate('/chat');
                window.scrollTo(0, 0);
              }}
              className="relative bg-gradient-to-r from-blue-600 via-indigo-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white p-3 md:p-3.5 rounded-full shadow-2xl flex items-center justify-center hover:scale-105 active:scale-95 transition-all cursor-pointer border border-blue-500/20 group"
              title="Consult AI Admissions Advisor"
            >
              <Brain size={20} className="md:w-5 md:h-5 group-hover:rotate-12 transition-transform duration-300" />
              <span className="max-w-0 overflow-hidden group-hover:max-w-xs group-hover:ml-2 font-black uppercase text-[10px] tracking-widest transition-all duration-300 whitespace-nowrap">
                Ask AI
              </span>
            </button>
          </div>
        )}
        {/* Contextual Academic & Campus News Rail across all pages */}
        <ContextualNewsRail onReadArticle={openArticle} />

        <CookieConsent />
        <InstallPrompt />
        <Tour isOpen={isTourOpen} onClose={() => setIsTourOpen(false)} />
        <GoogleOneTapPrompt user={user} isAuthLoading={isAuthLoading} />
      </Suspense>
    </div>
  );
};

const App: React.FC = () => {
  return (
    <Router>
      <AdminProvider>
        <AppContent />
      </AdminProvider>
    </Router>
  );
};

export default App;
