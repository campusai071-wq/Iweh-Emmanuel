import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Markdown from 'react-markdown';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Award,
  BookmarkCheck,
  BookOpen,
  Brain,
  Calculator,
  Check,
  CheckCircle2,
  ChevronDown,
  Crown,
  Database,
  Download,
  ExternalLink,
  FileText,
  Info,
  Lightbulb,
  Loader2,
  LogIn,
  MessageCircle,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sliders,
  Sparkles,
  Target,
  TriangleAlert,
  Upload,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { OLevelGrade, ScoringSystem } from '../types';
import { AiAnalysisQuotaStatus } from '../services/userService';
import { formatStrategyMarkdown } from '../services/geminiService';
import {
  RuleBasedAdmissionReport,
  getUniversityGradePoints,
  solveReverseTargetScore,
} from '../utils/ruleBasedAdmissionEngine';
import { trackResultSaved } from '../services/analytics';
import { downloadPerformancePdfReport } from '../services/pdfReportService';
import AdUnit from './AdUnit';
import CalculationAnimation from './CalculationAnimation';
import SideNewsWidget from './SideNewsWidget';

export interface PostUtmeStatusDisplay {
  isOut: boolean;
  statusText: string;
  badgeColor: string;
  textColor: string;
  iconBg: string;
  details: string;
  portalLink?: string;
}

export type ReportSectionKey =
  | 'overview'
  | 'eligibility'
  | 'strengths'
  | 'strategy'
  | 'tools'
  | 'more';

export interface AdmissionReportViewProps {
  user: any;
  report: (RuleBasedAdmissionReport & { evidencePanel?: any[]; aiTierUsed?: string }) | null;
  targetUni: any;
  targetCourse: string;
  jambScore: string;
  postUtmeScore: string;
  subjects: Array<{ name: string; grade: OLevelGrade }>;
  stateOfOrigin: string;
  sittings: number;
  isAR: boolean;
  isPostUtmePending: boolean;
  isOau: boolean;
  computedScoringSystem: ScoringSystem | null;
  isAnalysisLoading: boolean;
  isAiGenerating: boolean;
  aiError: string | null;
  aiQuota: AiAnalysisQuotaStatus | null;
  postUtmeStatus: PostUtmeStatusDisplay | null;
  // Reverse planner
  targetAggregateInput: string;
  setTargetAggregateInput: (val: string) => void;
  reverseSolveFor: 'jamb' | 'postUtme';
  setReverseSolveFor: (val: 'jamb' | 'postUtme') => void;
  // What-If simulator
  isSimulating: boolean;
  setIsSimulating: (val: boolean) => void;
  simJamb: number;
  setSimJamb: (val: number) => void;
  simPost: number;
  setSimPost: (val: number) => void;
  simOlevelTotal: number;
  setSimOlevelTotal: (val: number) => void;
  simulatedAggregate: number;
  simulatedProbability: number;
  onResetSimulator: () => void;
  // Checklists & Subscriptions
  checkedRescueSteps: Record<string, boolean>;
  onToggleRescueStep: (id: string) => void;
  checkedRoadmapTasks: Record<string, boolean>;
  onToggleRoadmapTask: (task: string) => void;
  subscribedUnis: string[];
  onToggleSubscribeUni: (uniName: string) => void;
  // Actions
  onClose: () => void;
  onLoginRequest: () => void;
  onSignUpRequest?: () => void;
  onOpenScholarModal: () => void;
  onRunAiAnalysis: () => void;
  onDiscussWithAI?: (prompt: string) => void;
  onExportPdf: () => void;
  onOpenUploadHub: () => void;
  onShareResults: () => void;
  onSaveScenario: () => void;
  onTryAlternative: (altName: string) => void;
  // Feedback & Calibration
  feedbackStatus: 'none' | 'helpful' | 'not_helpful';
  onSelectHelpful: (helpful: boolean) => void;
  showOutcomeForm: boolean;
  setShowOutcomeForm: (val: boolean) => void;
  outcomeFormSubmitted: boolean;
  selectedOutcomeStatus: 'admitted' | 'not_admitted' | 'changed_course' | 'still_waiting';
  setSelectedOutcomeStatus: (val: 'admitted' | 'not_admitted' | 'changed_course' | 'still_waiting') => void;
  outcomeAdmissionType: 'merit' | 'catchment' | 'elds' | 'transfer' | 'other';
  setOutcomeAdmissionType: (val: 'merit' | 'catchment' | 'elds' | 'transfer' | 'other') => void;
  onSubmitOutcome: () => Promise<void>;
  // Review Prompt
  reviewPromptDismissed: boolean;
  onDismissReview: () => void;
  onReviewed: () => void;
}

const ProbabilityGauge: React.FC<{ probability: number }> = ({ probability }) => {
  const color =
    probability >= 75
      ? 'text-emerald-400'
      : probability >= 50
        ? 'text-cyan-400'
        : probability >= 30
          ? 'text-amber-400'
          : 'text-rose-400';

  return (
    <div className="flex flex-col items-center">
      <div className="relative w-40 h-20 overflow-hidden">
        <div className="absolute top-0 left-0 w-40 h-40 border-[12px] border-white/10 rounded-full" />
        <motion.div
          initial={{ rotate: -90 }}
          animate={{ rotate: -90 + probability * 1.8 }}
          transition={{ duration: 1.1, ease: 'easeOut' }}
          className={`absolute top-0 left-0 w-40 h-40 border-[12px] border-current rounded-full ${color}`}
          style={{ clipPath: 'polygon(50% 50%, 0 0, 100% 0, 100% 50%, 0 50%)' }}
        />
      </div>
      <div className="mt-3 text-center flex flex-col items-center">
        <p className={`text-2xl sm:text-3xl font-black tabular-nums ${color}`}>
          {probability}% — CampusAI Model Estimate
        </p>
        <p className="text-[11px] font-semibold text-gray-300 max-w-[260px] leading-snug mt-1">
          Statistical forecast from your aggregate margin vs. institutional threshold (not an official senate guarantee).
        </p>
      </div>
    </div>
  );
};

interface CollapsibleCardProps {
  id: string;
  indexLabel: string;
  title: string;
  subtitle?: string;
  isOpen: boolean;
  onToggle: () => void;
  badgeText?: string;
  badgeClass?: string;
  children: React.ReactNode;
}

const CollapsibleSection: React.FC<CollapsibleCardProps> = ({
  id,
  indexLabel,
  title,
  subtitle,
  isOpen,
  onToggle,
  badgeText,
  badgeClass = 'bg-white/10 text-gray-200',
  children,
}) => (
  <section
    id={id}
    className="scroll-mt-[calc(var(--app-header-height,110px)+58px)] bg-white/[0.03] border border-white/10 rounded-2xl overflow-hidden transition-colors"
  >
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isOpen}
      className="w-full px-4 sm:px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
    >
      <div className="flex items-center gap-3 min-w-0">
        <span className="shrink-0 w-7 h-7 rounded-lg bg-blue-500/15 border border-blue-500/30 text-blue-300 font-mono text-xs font-black flex items-center justify-center tabular-nums">
          {indexLabel}
        </span>
        <div className="min-w-0">
          <h4 className="text-sm sm:text-base font-black text-white tracking-tight truncate">
            {title}
          </h4>
          {subtitle && (
            <p className="text-xs text-gray-400 truncate mt-0.5">{subtitle}</p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2.5 shrink-0">
        {badgeText && (
          <span className={`hidden sm:inline-flex items-center px-2.5 py-1 rounded-md text-[11px] font-bold ${badgeClass}`}>
            {badgeText}
          </span>
        )}
        <ChevronDown
          size={18}
          className={`text-gray-400 transition-transform duration-200 ${isOpen ? 'rotate-180 text-white' : ''}`}
        />
      </div>
    </button>

    <AnimatePresence initial={false}>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.2 }}
          className="overflow-hidden"
        >
          <div className="px-4 sm:px-6 pb-6 pt-2 border-t border-white/10 space-y-5">
            {children}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  </section>
);

const SECTION_TABS: Array<{ key: ReportSectionKey; short: string; targetId: string }> = [
  { key: 'overview', short: 'Overview', targetId: 'report-section-01' },
  { key: 'eligibility', short: 'Eligibility', targetId: 'report-section-02' },
  { key: 'strengths', short: 'Strengths', targetId: 'report-section-03' },
  { key: 'strategy', short: 'Strategy', targetId: 'report-section-04' },
  { key: 'tools', short: 'Tools', targetId: 'report-section-05' },
  { key: 'more', short: 'More', targetId: 'report-section-06' },
];

export const AdmissionReportView: React.FC<AdmissionReportViewProps> = ({
  user,
  report,
  targetUni,
  targetCourse,
  jambScore,
  postUtmeScore,
  subjects,
  stateOfOrigin,
  sittings,
  isAR,
  isPostUtmePending,
  isOau,
  computedScoringSystem,
  isAnalysisLoading,
  isAiGenerating,
  aiError,
  aiQuota,
  postUtmeStatus,
  targetAggregateInput,
  setTargetAggregateInput,
  reverseSolveFor,
  setReverseSolveFor,
  isSimulating,
  setIsSimulating,
  simJamb,
  setSimJamb,
  simPost,
  setSimPost,
  simOlevelTotal,
  setSimOlevelTotal,
  simulatedAggregate,
  simulatedProbability,
  onResetSimulator,
  checkedRescueSteps,
  onToggleRescueStep,
  checkedRoadmapTasks,
  onToggleRoadmapTask,
  subscribedUnis,
  onToggleSubscribeUni,
  onClose,
  onLoginRequest,
  onSignUpRequest,
  onOpenScholarModal,
  onRunAiAnalysis,
  onDiscussWithAI,
  onExportPdf,
  onOpenUploadHub,
  onShareResults,
  onSaveScenario,
  onTryAlternative,
  feedbackStatus,
  onSelectHelpful,
  showOutcomeForm,
  setShowOutcomeForm,
  outcomeFormSubmitted,
  selectedOutcomeStatus,
  setSelectedOutcomeStatus,
  outcomeAdmissionType,
  setOutcomeAdmissionType,
  onSubmitOutcome,
  reviewPromptDismissed,
  onDismissReview,
  onReviewed,
}) => {
  const [openSections, setOpenSections] = useState<Record<ReportSectionKey, boolean>>({
    overview: true,
    eligibility: false,
    strengths: false,
    strategy: false,
    tools: false,
    more: false,
  });
  const [activeNavKey, setActiveNavKey] = useState<ReportSectionKey>('overview');
  const [scenarioSavedFlash, setScenarioSavedFlash] = useState(false);

  // If a disqualification is detected on load, automatically expand Eligibility so it is immediately clear
  useEffect(() => {
    if (report?.eligibility?.overallStatus === 'not_eligible') {
      setOpenSections(prev => ({ ...prev, overview: true, eligibility: true }));
    }
  }, [report?.predictionId, report?.eligibility?.overallStatus]);

  // When AI enrichment finishes, auto-expand Strengths & Strategy so student sees deep insights immediately
  useEffect(() => {
    if (report?.aiEnriched) {
      setOpenSections(prev => ({ ...prev, overview: true, strengths: true, strategy: true }));
    }
  }, [report?.aiEnriched]);

  const toggleSection = (key: ReportSectionKey) => {
    setOpenSections(prev => ({ ...prev, [key]: !prev[key] }));
    setActiveNavKey(key);
  };

  const jumpToSection = (key: ReportSectionKey, targetId: string) => {
    setOpenSections(prev => ({ ...prev, [key]: true }));
    setActiveNavKey(key);
    setTimeout(() => {
      document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  const uniDisplayName = report?.university || targetUni?.name || 'Selected Institution';
  const courseDisplayName = report?.course || targetCourse || 'Selected Programme';
  const aggScore = report?.calculation?.aggregateScore ?? 0;

  const handleDownloadCombinedReport = () => {
    if (!report) return;
    downloadPerformancePdfReport({
      userId: user?.uid || null,
      studentName: user?.displayName,
      studentEmail: user?.email,
      targetInstitution: uniDisplayName,
      targetCourse: courseDisplayName,
      aggregateSummary: {
        institution: uniDisplayName,
        course: courseDisplayName,
        jambScore,
        postUtmeScore,
        isPostUtmePending,
        hasPostUtme: report.calculation.usesPostUtme,
        olevelPoints: report.calculation.olevelTotalPoints,
        stateOfOrigin,
        aggregateScore: aggScore,
        departmentalCutoff: report.departmentalCutoff,
        admissionProbability: report.probability,
        confidenceLevel: report.reliability,
        verdict: report.verdict,
        formulaExplanation: report.calculation.formulaExplanation,
        recommendation: report.recommendation,
        olevelSubjects: subjects.map((s) => ({ name: s.name, grade: s.grade })),
        isProjectedEstimate: false,
        calculatedAt: new Date().toLocaleDateString(),
      },
    });
    trackResultSaved({
      tool_name: 'combined_cbt_aggregate_pdf',
      result_id: report.predictionId,
      institution: uniDisplayName,
      course: courseDisplayName,
    });
  };

  if (isAnalysisLoading || !report) {
    return (
      <div className="bg-white/5 border border-white/10 rounded-[28px] p-8 md:p-10 relative overflow-hidden">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close results"
          className="absolute top-4 right-4 p-2 bg-white/10 rounded-full hover:bg-white/20 transition-all cursor-pointer"
        >
          <X size={16} />
        </button>
        <div className="flex flex-col items-center justify-center py-12 space-y-6">
          <CalculationAnimation />
          <span className="text-sm font-bold text-gray-300 animate-pulse font-mono uppercase tracking-wider">
            Computing Aggregate & Eligibility Matrix...
          </span>
        </div>
      </div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // TIER 1: FREE CALCULATION VIEW (UNREGISTERED GUESTS — ₦0, UNLIMITED MATH)
  // ───────────────────────────────────────────────────────────────────────────
  if (!user) {
    return (
      <motion.div
        key="guest-results"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -10 }}
        className="space-y-6"
      >
        <div className="bg-white/5 border border-white/10 rounded-[28px] p-5 sm:p-8 relative overflow-hidden space-y-6">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close results"
            className="absolute top-4 right-4 p-2 bg-white/10 rounded-full hover:bg-white/20 transition-all cursor-pointer"
          >
            <X size={16} />
          </button>

          {/* Header Summary */}
          <div className="pr-10 space-y-1">
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-400">
              Free Calculation Complete
            </p>
            <h3 className="text-xl sm:text-2xl font-black text-white leading-tight">
              {courseDisplayName}
            </h3>
            <p className="text-sm text-gray-300 font-medium">{uniDisplayName}</p>
          </div>

          {/* Primary Aggregate Score Box */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                {(isAR || isPostUtmePending) ? 'Projected Aggregate' : 'Aggregate Score'}
              </p>
              <p className="text-3xl font-black text-emerald-400 tabular-nums mt-1">
                {aggScore}%
              </p>
              <p className="text-xs text-emerald-200/80 mt-1">Free unlimited calculation</p>
            </div>

            <div className="p-4 bg-black/40 border border-white/10 rounded-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-gray-400">
                Basic Eligibility
              </p>
              <p
                className={`text-lg font-black mt-1 ${
                  report.eligibility.overallStatus === 'not_eligible'
                    ? 'text-rose-400'
                    : report.eligibility.overallStatus === 'conditional'
                      ? 'text-amber-300'
                      : 'text-emerald-400'
                }`}
              >
                {report.eligibility.overallStatus === 'not_eligible'
                  ? 'Action Needed'
                  : report.eligibility.overallStatus === 'conditional'
                    ? 'Provisional Pass'
                    : 'Eligible'}
              </p>
              <p className="text-xs text-gray-400 mt-1">
                {report.eligibility.subjectCombinationValidation.valid
                  ? 'Subject rules verified'
                  : report.eligibility.subjectCombinationValidation.reason}
              </p>
            </div>

            <div className="p-4 bg-black/40 border border-white/10 rounded-2xl">
              <p className="text-xs font-bold uppercase tracking-wider text-gray-400">
                {report.cutoffIsOfficial ? 'Official Benchmark' : 'Institutional Baseline'}
              </p>
              <p className="text-2xl font-black text-amber-300 tabular-nums mt-1">
                {report.cutoffIsOfficial ? report.departmentalCutoff : `UTME ${report.institutionalCutoff}`}
              </p>
              <p className="text-xs text-gray-400 mt-1">
                {report.cutoffIsOfficial ? report.cutoffQuotaUsed : 'Sign in for full cutoff intelligence'}
              </p>
            </div>
          </div>

          {/* Formula & Steps Breakdown */}
          <div className="p-4 sm:p-5 bg-black/40 border border-white/10 rounded-2xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Calculator size={16} className="text-cyan-400" />
                <span className="text-sm font-black text-white">Calculation Formula & Steps</span>
              </div>
              <span className="text-xs font-semibold text-emerald-400">Exact Mathematical Method</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {report.calculation.stepsBreakdown.map((step, idx) => (
                <div key={idx} className="p-3 bg-white/[0.03] border border-white/10 rounded-xl">
                  <p className="text-xs font-bold text-gray-400">{step.label}</p>
                  <p className="text-xl font-black text-white tabular-nums mt-1">
                    {step.value} <span className="text-xs font-normal text-gray-400">{step.unit}</span>
                  </p>
                  <p className="text-xs text-gray-400 mt-1">{step.formula}</p>
                </div>
              ))}
            </div>

            <div className="p-3 bg-white/[0.03] border border-white/5 rounded-xl text-xs text-gray-300 flex items-start gap-2">
              <Info size={15} className="text-blue-400 shrink-0 mt-0.5" />
              <span>
                <strong>Methodology:</strong> {report.calculation.formulaExplanation}
                {report.calculation.sittingPenalty > 0
                  ? ` (-${report.calculation.sittingPenalty} pts applied for 2 O'Level sittings)`
                  : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={handleDownloadCombinedReport}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl flex items-center gap-2 transition-all cursor-pointer"
              >
                <Download size={14} /> Download Aggregate &amp; CBT PDF
              </button>
            </div>
          </div>

          {/* Guest Basic Eligibility Checks */}
          <div className="p-4 bg-black/30 border border-white/10 rounded-2xl space-y-2.5">
            <p className="text-xs font-black uppercase tracking-wider text-gray-300">
              Basic Eligibility Summary
            </p>
            <div className="space-y-2">
              {report.eligibility.checks.slice(0, 4).map(chk => (
                <div
                  key={chk.id}
                  className={`p-3 rounded-xl border flex items-start gap-2.5 ${
                    chk.passed
                      ? 'bg-emerald-500/5 border-emerald-500/20'
                      : 'bg-rose-500/10 border-rose-500/25'
                  }`}
                >
                  {chk.passed ? (
                    <Check size={15} className="text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <TriangleAlert size={15} className="text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <div className="text-xs">
                    <p className="font-bold text-white">{chk.label}</p>
                    <p className="text-gray-300 mt-0.5">{chk.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Non-blocking Invitation to Create Free Account (Free vs Freemium vs Premium Clarity) */}
          <div className="p-5 sm:p-6 bg-gradient-to-br from-blue-950/60 via-slate-900/90 to-indigo-950/60 border border-blue-500/35 rounded-2xl space-y-5">
            <div className="space-y-1.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-cyan-300">
                <Sparkles size={14} /> Save Your Progress & Unlock Full Intelligence
              </span>
              <h4 className="text-lg sm:text-xl font-black text-white">
                Create a Free Account for Full Breakdown, History & 1 Free Daily AI Analysis
              </h4>
              <p className="text-xs sm:text-sm text-gray-300 leading-relaxed">
                Basic calculations stay free forever without registration. Sign in free to unlock your saved calculation history, target score planner, CGPA tracker, deterministic admission intelligence, and 1 free AI deep report daily.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3.5 bg-black/40 border border-white/10 rounded-xl space-y-1">
                <p className="font-black text-emerald-400">Free (₦0 • No Account)</p>
                <p className="text-gray-300">Unlimited math calculations, formula steps, and basic eligibility checks.</p>
              </div>
              <div className="p-3.5 bg-blue-500/10 border border-blue-500/30 rounded-xl space-y-1">
                <p className="font-black text-cyan-300">Freemium (₦0 • Free Account)</p>
                <p className="text-gray-200">Full deterministic breakdown, history saving, CGPA tracking & 1 free AI analysis/day.</p>
              </div>
              <div className="p-3.5 bg-amber-500/10 border border-amber-500/30 rounded-xl space-y-1">
                <p className="font-black text-amber-300">Scholar Pack (₦500)</p>
                <p className="text-gray-200">5 full AI admission reports + deeper strengths, alternatives, target guidance & ₦100 extra sessions.</p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                onClick={onSignUpRequest || onLoginRequest}
                className="flex-1 py-3.5 px-5 bg-blue-600 hover:bg-blue-500 text-white font-black text-xs sm:text-sm uppercase tracking-wider rounded-xl flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer"
              >
                <LogIn size={16} /> Create Free Account / Sign In
              </button>
              <button
                type="button"
                onClick={onOpenScholarModal}
                className="sm:w-auto py-3.5 px-5 bg-white/10 hover:bg-white/15 text-amber-300 border border-amber-500/30 font-bold text-xs uppercase tracking-wider rounded-xl transition-all cursor-pointer"
              >
                See Scholar Pack (₦500)
              </button>
            </div>
          </div>
        </div>
      </motion.div>
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // TIER 2 & 3: REGISTERED STUDENT REPORT (UNLIMITED RULE-BASED + ON-DEMAND AI)
  // ───────────────────────────────────────────────────────────────────────────
  const reverseResult = solveReverseTargetScore({
    targetAggregate: parseFloat(targetAggregateInput) || report.cutoffValue,
    solveFor: reverseSolveFor,
    jambScore: parseFloat(jambScore) || 0,
    postUtmeScore: parseFloat(postUtmeScore) || 0,
    olevelTotalPoints: report.calculation.olevelTotalPoints,
    uniName: uniDisplayName,
    scoringSystem: computedScoringSystem,
    sittings,
  });

  const chanceBadgeClass =
    report.isOffered === false || report.eligibility.overallStatus === 'not_eligible'
      ? 'bg-rose-500/15 border-rose-500/30 text-rose-300'
      : report.probability >= 75
        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
        : report.probability >= 50
          ? 'bg-cyan-500/15 border-cyan-500/30 text-cyan-300'
          : 'bg-amber-500/15 border-amber-500/30 text-amber-300';

  const quotaHeadline = report.aiEnriched
    ? 'AI Report Active (All 6 Sections Enriched)'
    : aiQuota?.mode === 'admin'
      ? 'Unlimited Admin AI Ready'
      : aiQuota?.mode === 'daily_free'
        ? `1 Free Daily AI Analysis Ready (${aiQuota.scholarCredits} Scholar Credits)`
        : aiQuota?.mode === 'scholar_credit'
          ? `${aiQuota.scholarCredits} Scholar Credit${aiQuota.scholarCredits === 1 ? '' : 's'} Available`
          : 'Daily Free AI Used Today';

  const olevelSummary = (() => {
    const { gradeMap, maxPoints, styleDesc } = getUniversityGradePoints(uniDisplayName);
    const english = subjects.find(s => s.name.toLowerCase().includes('english'))?.grade || 'F9';
    const math = subjects.find(s => s.name.toLowerCase().includes('math'))?.grade || 'F9';
    const others = subjects
      .filter(s => !s.name.toLowerCase().includes('english') && !s.name.toLowerCase().includes('math'))
      .sort((a, b) => (gradeMap[b.grade] || 0) - (gradeMap[a.grade] || 0))
      .slice(0, 3);
    const engPts = gradeMap[english] || 0;
    const mthPts = gradeMap[math] || 0;
    const othersPts = others.reduce((acc, s) => acc + (gradeMap[s.grade] || 0), 0);
    return {
      maxPoints,
      styleDesc,
      totalOlevelPts: parseFloat((engPts + mthPts + othersPts).toFixed(2)),
      rows: [
        { label: 'English', grade: english, pts: engPts },
        { label: 'Math', grade: math, pts: mthPts },
        ...others.map(o => ({ label: o.name, grade: o.grade, pts: gradeMap[o.grade] || 0 })),
      ],
    };
  })();

  const roadmapTasks = [
    'Verify correct course criteria & O-Level alignment on JAMB CAPS',
    postUtmeStatus?.isOut
      ? `Navigate directly to ${uniDisplayName} portal to complete screening steps`
      : `Watch for official updates on ${uniDisplayName} ${report.calculation.usesPostUtme ? 'Post-UTME form' : 'screening portal'}`,
    report.calculation.usesPostUtme
      ? 'Practice timed Post-UTME CBT questions daily'
      : 'Confirm uploaded SSCE grades reflect accurately on JAMB CAPS',
    'Upload final WAEC/NECO results via an accredited CBT centre if awaiting',
    'Monitor CAPS Admission Status weekly and accept offers within 4 weeks',
  ];

  return (
    <motion.div
      key="auth-results"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="flex flex-col space-y-4"
    >
      {/* Top Action Header + Sticky Section Jump Bar */}
      <div className="bg-white/5 border border-white/10 rounded-2xl p-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-black uppercase tracking-wider text-cyan-400">
              {report.aiEnriched ? 'AI Admission Intelligence Report' : 'Freemium Rule-Based Report'}
            </span>
            <span className={`px-2 py-0.5 rounded-md border text-[11px] font-bold ${chanceBadgeClass}`}>
              {report.verdict}
            </span>
          </div>
          <p className="text-sm font-bold text-white truncate mt-0.5">
            {courseDisplayName} — {uniDisplayName}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close results"
          className="p-2 bg-white/10 rounded-full hover:bg-white/20 transition-all shrink-0 cursor-pointer"
        >
          <X size={16} />
        </button>
      </div>

      {/* Compact Sticky Horizontal Jump Bar (<= 44px height, clears dynamic Navbar height) */}
      <div className="sticky top-[calc(var(--app-header-height,70px)+8px)] z-30 bg-gray-950/95 backdrop-blur-md border border-white/10 rounded-xl px-2 py-1.5 shadow-xl">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {SECTION_TABS.map((tab, idx) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => jumpToSection(tab.key, tab.targetId)}
              className={`shrink-0 h-8 px-3 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                activeNavKey === tab.key
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-gray-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              0{idx + 1}. {tab.short}
            </button>
          ))}
        </div>
      </div>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* 01. ADMISSION OVERVIEW (EXPANDED BY DEFAULT ON SCREEN 1)            */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <CollapsibleSection
        id="report-section-01"
        indexLabel="01"
        title="Admission Overview"
        subtitle={`${aggScore}% Aggregate vs ${report.departmentalCutoff} Benchmark`}
        isOpen={openSections.overview}
        onToggle={() => toggleSection('overview')}
        badgeText={`${report.probability}% Chance`}
        badgeClass={chanceBadgeClass}
      >
        {/* Snapshot Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
          <div className="p-3.5 bg-black/40 border border-white/10 rounded-xl">
            <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Institution</p>
            <p className="text-sm font-bold text-white mt-1 truncate">{uniDisplayName}</p>
          </div>
          <div className="p-3.5 bg-black/40 border border-white/10 rounded-xl">
            <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Programme</p>
            <p className="text-sm font-bold text-white mt-1 truncate">{courseDisplayName}</p>
          </div>
          <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/25 rounded-xl">
            <p className="text-[11px] font-bold text-emerald-300 uppercase tracking-wider">
              {isAR || isPostUtmePending ? 'Projected Aggregate' : 'Aggregate Score'}
            </p>
            <p className="text-xl font-black text-emerald-400 tabular-nums mt-0.5">{aggScore}%</p>
          </div>
          <div className="p-3.5 bg-black/40 border border-white/10 rounded-xl">
            <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Quota Pool</p>
            <p className="text-sm font-bold text-purple-300 mt-1 truncate">{report.cutoffQuotaUsed}</p>
          </div>
        </div>

        {/* Cutoff & Score Margin Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-4 bg-black/40 border border-white/10 rounded-xl">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-xs font-bold text-gray-400">Benchmark Cutoff</span>
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                  report.cutoffIsOfficial ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
                }`}
              >
                {report.cutoffIsOfficial ? 'Official Verified' : 'Historical Est.'}
              </span>
            </div>
            <p className="text-2xl font-black text-white tabular-nums">{report.departmentalCutoff}</p>
            <p className="text-xs text-gray-400 mt-1 line-clamp-2">{report.cutoffSource}</p>
          </div>

          <div className="p-4 bg-black/40 border border-white/10 rounded-xl">
            <span className="text-xs font-bold text-gray-400 block mb-1">Margin vs Cutoff (Δ)</span>
            <p
              className={`text-2xl font-black tabular-nums ${
                report.scoreDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {report.scoreDiff >= 0 ? `+${report.scoreDiff.toFixed(2)}%` : `${report.scoreDiff.toFixed(2)}%`}
            </p>
            <p className="text-xs text-gray-400 mt-1">
              {report.scoreDiff >= 2.5
                ? 'Above cutoff with competitive buffer'
                : report.scoreDiff >= 0
                  ? 'Above cutoff — monitor quota tightly'
                  : 'Below merit threshold — check Strategy & Tools'}
            </p>
          </div>

          <div className="p-4 bg-black/40 border border-white/10 rounded-xl">
            <span className="text-xs font-bold text-gray-400 block mb-1">Verdict & Confidence</span>
            <p className="text-base font-black text-cyan-300 mt-0.5">{report.verdict}</p>
            <p className="text-xs text-gray-400 mt-1">{report.predictionConfidenceInterval}</p>
          </div>
        </div>

        {/* Authoritative Gauge */}
        <div className="py-4 bg-black/30 border border-white/10 rounded-2xl flex flex-col items-center px-4">
          <ProbabilityGauge probability={report.isOffered === false ? 0 : report.probability} />
          <p className="mt-3 text-xs sm:text-sm text-gray-200 text-center max-w-xl leading-relaxed">
            <strong>Summary:</strong> {report.recommendation}
          </p>
        </div>

        {/* Single Cohesive AI Analysis CTA / Active Banner */}
        <div
          className={`p-4 sm:p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
            report.aiEnriched
              ? 'bg-emerald-950/30 border-emerald-500/35'
              : 'bg-gradient-to-r from-blue-950/70 via-indigo-950/70 to-cyan-950/50 border-cyan-500/35'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Sparkles size={16} className={report.aiEnriched ? 'text-emerald-400' : 'text-cyan-400'} />
              <span className="text-xs font-black uppercase tracking-wider text-white">
                {quotaHeadline}
              </span>
            </div>
            <p className="text-xs text-gray-300 leading-relaxed">
              {report.aiEnriched
                ? 'One AI charge enriched your Diagnostics, Strategy, Safe Alternatives, Target Guidance, and Entry Budget across all sections below.'
                : aiQuota?.mode === 'exhausted'
                  ? 'You have used your 1 free AI analysis for today. Your rule-based report & math remain 100% unlimited — unlock Scholar Pack (₦500 for 5 AI reports) or an Extra Session (₦100) for deep personalized AI analysis.'
                  : 'Run one cohesive AI admission analysis to personalize strengths & weaknesses, alternatives, action steps, and entry budget across all sections (1 charge total).'}
            </p>
            {aiError && (
              <p className="text-xs text-rose-300 font-semibold pt-1">
                {aiError}
              </p>
            )}
          </div>

          <div className="shrink-0 flex flex-wrap gap-2">
            {!report.aiEnriched && (
              aiQuota?.allowed === false ? (
                <button
                  type="button"
                  onClick={onOpenScholarModal}
                  className="px-4 py-2.5 bg-amber-500 hover:bg-amber-400 text-black font-black text-xs uppercase tracking-wider rounded-xl flex items-center gap-2 shadow-lg transition-all cursor-pointer"
                >
                  <Crown size={15} /> Unlock AI Credits (₦500 / ₦100)
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onRunAiAnalysis}
                  disabled={isAiGenerating}
                  className="px-4 py-2.5 bg-cyan-500 hover:bg-cyan-400 text-black font-black text-xs uppercase tracking-wider rounded-xl flex items-center gap-2 shadow-lg transition-all cursor-pointer disabled:opacity-60"
                >
                  {isAiGenerating ? (
                    <>
                      <Loader2 size={15} className="animate-spin" /> Enriching Report...
                    </>
                  ) : (
                    <>
                      <Brain size={15} />{' '}
                      {aiQuota?.mode === 'daily_free'
                        ? 'Run Free Daily AI Analysis'
                        : aiQuota?.mode === 'admin'
                          ? 'Run AI Deep Analysis'
                          : 'Use 1 Scholar Credit for AI Report'}
                    </>
                  )}
                </button>
              )
            )}
            {report.aiEnriched && (
              <span className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold rounded-xl">
                <CheckCircle2 size={15} /> Enriched Across All 6 Sections
              </span>
            )}
          </div>
        </div>

        {/* Save, Export PDF & Upload Quick Strip */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => {
              trackResultSaved({
                tool_name: 'aggregate_calculator',
                result_id: report.predictionId,
                institution: uniDisplayName,
                course: courseDisplayName,
              });
              onExportPdf();
            }}
            className="px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs rounded-xl flex items-center gap-2 transition-all cursor-pointer"
          >
            <FileText size={15} /> Export PDF / Result Slip
          </button>
          <button
            type="button"
            onClick={handleDownloadCombinedReport}
            className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl flex items-center gap-2 transition-all cursor-pointer"
          >
            <Download size={15} /> Combined CBT &amp; Aggregate PDF
          </button>
          <button
            type="button"
            onClick={onOpenUploadHub}
            className="px-4 py-2.5 bg-white/10 hover:bg-white/15 border border-white/10 text-white font-bold text-xs rounded-xl flex items-center gap-2 transition-all cursor-pointer"
          >
            <Upload size={15} /> Upload Credentials
          </button>
          <button
            type="button"
            onClick={onShareResults}
            className="px-4 py-2.5 bg-white/10 hover:bg-white/15 border border-white/10 text-white font-bold text-xs rounded-xl flex items-center gap-2 transition-all cursor-pointer"
          >
            <Share2 size={15} /> Share Result
          </button>
        </div>
      </CollapsibleSection>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* 02. ELIGIBILITY & SCORE VERIFICATION                                */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <CollapsibleSection
        id="report-section-02"
        indexLabel="02"
        title="Eligibility & Score Verification"
        subtitle="Formula math steps, UTME & O'Level prerequisites, statutory quota pool"
        isOpen={openSections.eligibility}
        onToggle={() => toggleSection('eligibility')}
        badgeText={report.eligibility.overallStatus === 'eligible' ? 'All Checks Passed' : 'Check Notes'}
        badgeClass={
          report.eligibility.overallStatus === 'not_eligible'
            ? 'bg-rose-500/20 text-rose-300'
            : report.eligibility.overallStatus === 'conditional'
              ? 'bg-amber-500/20 text-amber-300'
              : 'bg-emerald-500/20 text-emerald-300'
        }
      >
        {/* Formula Steps */}
        <div className="p-4 bg-black/40 border border-white/10 rounded-xl space-y-3 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
              <Calculator size={14} /> Institutional Scoring Breakdown ({report.calculation.formulaCode})
            </span>
            <span className="text-xs font-mono text-emerald-400 font-bold tabular-nums">
              Total = {aggScore}%
            </span>
          </div>
          <p className="text-xs text-gray-300 bg-black/40 p-2.5 rounded-lg border border-white/5 font-mono">
            {report.calculation.formulaExplanation}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {report.calculation.stepsBreakdown.map((step, idx) => (
              <div key={idx} className="p-3 bg-white/[0.03] border border-white/10 rounded-xl">
                <p className="text-xs font-bold text-gray-400">{step.label}</p>
                <p className="text-lg font-black text-white tabular-nums mt-0.5">
                  +{step.value} <span className="text-xs font-normal text-gray-400">{step.unit}</span>
                </p>
                <p className="text-xs text-gray-400 mt-0.5">{step.formula}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Eligibility Audit Rules */}
        <div className="space-y-2.5">
          <p className="text-xs font-black uppercase tracking-wider text-gray-300">
            5-Point Admission Eligibility Audit
          </p>
          {report.eligibility.checks.map(chk => (
            <div
              key={chk.id}
              className={`p-3.5 rounded-xl border flex items-start gap-3 ${
                chk.severity === 'disqualified'
                  ? 'bg-rose-500/10 border-rose-500/30'
                  : chk.severity === 'warning'
                    ? 'bg-amber-500/10 border-amber-500/25'
                    : 'bg-emerald-500/5 border-emerald-500/20'
              }`}
            >
              {chk.severity === 'disqualified' ? (
                <X size={16} className="text-rose-400 shrink-0 mt-0.5" />
              ) : chk.severity === 'warning' ? (
                <TriangleAlert size={16} className="text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <Check size={16} className="text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="text-xs">
                <p className="font-bold text-white">{chk.label}</p>
                <p className="text-gray-300 mt-0.5 leading-relaxed">{chk.detail}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Statutory Catchment / ELDS / Merit Pool Breakdown */}
        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-xl space-y-2.5 text-xs">
          <p className="font-black uppercase tracking-wider text-gray-300">
            Statutory Quota & Verification Links
          </p>
          <div className="flex justify-between py-1 border-b border-white/5">
            <span className="text-gray-400">Active Pool Applied:</span>
            <strong className="text-cyan-300">{report.cutoffQuotaUsed}</strong>
          </div>
          <div className="flex justify-between py-1 border-b border-white/5">
            <span className="text-gray-400">Institutional UTME Minimum:</span>
            <strong className="text-white tabular-nums">{report.institutionalCutoff}</strong>
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <a
              href="https://ibass.jamb.gov.ng"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 border border-blue-500/30 rounded-lg text-xs font-bold inline-flex items-center gap-1.5"
            >
              <ExternalLink size={12} /> Verify on JAMB IBASS
            </a>
            <a
              href="https://jamb.gov.ng/efacility"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 bg-purple-500/15 hover:bg-purple-500/25 text-purple-300 border border-purple-500/30 rounded-lg text-xs font-bold inline-flex items-center gap-1.5"
            >
              <ExternalLink size={12} /> Open JAMB e-Facility
            </a>
          </div>
        </div>
      </CollapsibleSection>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* 03. STRENGTHS & WEAKNESSES                                          */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <CollapsibleSection
        id="report-section-03"
        indexLabel="03"
        title="Strengths & Weaknesses"
        subtitle="What helps your score, what limits it, and weighted factor breakdown"
        isOpen={openSections.strengths}
        onToggle={() => toggleSection('strengths')}
        badgeText={report.aiEnriched ? 'AI Enhanced' : 'Rule-Based'}
        badgeClass={report.aiEnriched ? 'bg-cyan-500/20 text-cyan-300' : 'bg-white/10 text-gray-300'}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div className="p-4 bg-emerald-500/[0.04] border border-emerald-500/20 rounded-xl space-y-3">
            <p className="text-xs font-black uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <Check size={14} /> What Helps Your Score
            </p>
            {report.diagnosticStrengths.length > 0 ? (
              <div className="space-y-2.5">
                {report.diagnosticStrengths.map((item, idx) => (
                  <div key={idx} className="p-3 bg-black/30 border border-emerald-500/15 rounded-xl">
                    <p className="text-xs font-bold text-emerald-300">{item.title}</p>
                    <p className="text-xs text-gray-300 mt-1 leading-relaxed">{item.detail}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-gray-400">
                Complete any pending exam results or boost your screening score to unlock stronger strengths.
              </p>
            )}
          </div>

          <div className="p-4 bg-amber-500/[0.04] border border-amber-500/20 rounded-xl space-y-3">
            <p className="text-xs font-black uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
              <TriangleAlert size={14} /> What Needs Attention & Why
            </p>
            {report.diagnosticRisks.length > 0 ? (
              <div className="space-y-2.5">
                {report.diagnosticRisks.map((item, idx) => (
                  <div key={idx} className="p-3 bg-black/30 border border-amber-500/15 rounded-xl">
                    <p className="text-xs font-bold text-amber-300">{item.title}</p>
                    <p className="text-xs text-gray-300 mt-1 leading-relaxed">{item.detail}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-emerald-300">
                No major red flags detected against current screening criteria.
              </p>
            )}
          </div>
        </div>

        {/* Weighted Impact Breakdown */}
        <div className="p-4 bg-black/40 border border-white/10 rounded-xl space-y-2.5">
          <p className="text-xs font-black uppercase tracking-wider text-gray-300 flex items-center gap-1.5">
            <Activity size={14} className="text-blue-400" /> Weighted Score Impact Breakdown
          </p>
          <div className="space-y-2">
            {report.scoreBreakdown.map((item, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between p-2.5 bg-white/[0.02] border border-white/5 rounded-lg text-xs"
              >
                <span className="text-gray-300 font-medium">{item.factor}</span>
                <span
                  className={`font-black tabular-nums ${
                    item.impact.startsWith('+')
                      ? 'text-emerald-400'
                      : item.impact.startsWith('-')
                        ? 'text-rose-400'
                        : 'text-cyan-300'
                  }`}
                >
                  {item.impact}
                </span>
              </div>
            ))}
          </div>
        </div>
      </CollapsibleSection>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* 04. PERSONALISED ADMISSION STRATEGY                                 */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <CollapsibleSection
        id="report-section-04"
        indexLabel="04"
        title="Personalised Admission Strategy"
        subtitle="Target score planner, action plan checklist, and safe alternative courses"
        isOpen={openSections.strategy}
        onToggle={() => toggleSection('strategy')}
        badgeText={report.alternatives.length > 0 ? `${report.alternatives.length} Alternatives` : 'Action Plan'}
        badgeClass="bg-indigo-500/20 text-indigo-300"
      >
        {/* Strategy Analysis Markdown */}
        <div className="p-4 sm:p-5 bg-black/40 border border-white/10 rounded-xl space-y-3 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-black uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
              <Lightbulb size={14} /> {report.aiEnriched ? 'AI Admission Strategy Analysis' : 'Structured Admission Playbook'}
            </p>
            {onDiscussWithAI && (
              <button
                type="button"
                onClick={() =>
                  onDiscussWithAI(
                    `My aggregate for ${courseDisplayName} at ${uniDisplayName} is ${aggScore}% against a ${report.departmentalCutoff} benchmark (${report.probability}% calibrated estimate). What specific steps should I take next?`
                  )
                }
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Brain size={13} /> Discuss Strategy with AI Tutor
              </button>
            )}
          </div>

          <div className="markdown-body text-xs sm:text-sm text-gray-200 leading-relaxed space-y-2.5">
            <Markdown
              components={{
                p: ({ children }) => <p className="mb-2 text-gray-200 leading-relaxed">{children}</p>,
                h1: ({ children }) => (
                  <h3 className="font-black text-cyan-300 text-sm uppercase tracking-wide mt-4 mb-1.5 pb-1 border-b border-white/10">
                    {children}
                  </h3>
                ),
                h2: ({ children }) => (
                  <h3 className="font-black text-cyan-300 text-sm uppercase tracking-wide mt-4 mb-1.5 pb-1 border-b border-white/10">
                    {children}
                  </h3>
                ),
                h3: ({ children }) => (
                  <h4 className="font-black text-cyan-300 text-xs sm:text-sm uppercase tracking-wide mt-3 mb-1.5 pb-1 border-b border-white/10">
                    {children}
                  </h4>
                ),
                ul: ({ children }) => <ul className="space-y-1.5 my-2 pl-1">{children}</ul>,
                ol: ({ children }) => <ol className="space-y-1.5 my-2 pl-4 list-decimal">{children}</ol>,
                li: ({ children }) => (
                  <li className="flex items-start gap-2 text-gray-300">
                    <span className="text-cyan-400 font-bold shrink-0">•</span>
                    <span className="flex-1">{children}</span>
                  </li>
                ),
                strong: ({ children }) => <strong className="font-bold text-white">{children}</strong>,
                a: ({ href, children }) => (
                  <a
                    href={href && (href.startsWith('http://') || href.startsWith('https://')) ? href : `https://${href || ''}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-cyan-400 hover:underline font-semibold inline-flex items-center gap-1"
                  >
                    {children} <ExternalLink size={11} />
                  </a>
                ),
              }}
            >
              {formatStrategyMarkdown(report.detailedStrategy)}
            </Markdown>
          </div>
        </div>

        {/* Target Score Reverse Planner (Supports all Nigerian institutions) */}
        <div className="p-4 sm:p-5 bg-blue-950/20 border border-blue-500/25 rounded-xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h5 className="text-xs font-black uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Target size={14} /> Reverse Target Score Planner
              </h5>
              <p className="text-xs text-gray-400 mt-0.5">
                Calculate the exact UTME or Post-UTME score needed to hit your target aggregate.
              </p>
            </div>
            <div className="flex gap-1 bg-black/40 p-1 rounded-lg border border-white/10">
              <button
                type="button"
                onClick={() => setReverseSolveFor('jamb')}
                className={`px-2.5 py-1 rounded text-xs font-bold cursor-pointer ${
                  reverseSolveFor === 'jamb' ? 'bg-cyan-500 text-black' : 'text-gray-300'
                }`}
              >
                Solve JAMB
              </button>
              <button
                type="button"
                onClick={() => setReverseSolveFor('postUtme')}
                className={`px-2.5 py-1 rounded text-xs font-bold cursor-pointer ${
                  reverseSolveFor === 'postUtme' ? 'bg-cyan-500 text-black' : 'text-gray-300'
                }`}
              >
                Solve Post-UTME
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <label className="text-xs font-bold text-gray-300 shrink-0" htmlFor="target-agg-planner">
              Target Aggregate (%):
            </label>
            <input
              id="target-agg-planner"
              type="number"
              step="0.5"
              min="30"
              max="100"
              value={targetAggregateInput}
              onChange={e => setTargetAggregateInput(e.target.value)}
              className="w-32 px-3 py-1.5 bg-black/50 border border-white/15 rounded-lg text-sm font-black text-white tabular-nums outline-none focus:border-cyan-400"
            />
            <button
              type="button"
              onClick={() => setTargetAggregateInput(String(report.cutoffValue))}
              className="text-xs text-cyan-400 hover:underline text-left cursor-pointer"
            >
              Set to {report.departmentalCutoff} benchmark
            </button>
          </div>

          {reverseResult.valid ? (
            <div className="p-3.5 bg-black/40 border border-white/10 rounded-xl space-y-1">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-gray-300">{reverseResult.solvedVar} Needed:</span>
                <span
                  className={`text-lg font-black tabular-nums ${
                    reverseResult.isAchievable ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {reverseResult.requiredValue} / {reverseResult.maxLimit}
                </span>
              </div>
              <p className="text-xs text-gray-300">{reverseResult.details}</p>
            </div>
          ) : (
            <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-3">
              {reverseResult.error}
            </p>
          )}
        </div>

        {/* Action Plan Checklist */}
        <div className="space-y-2.5">
          <p className="text-xs font-black uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
            <Sliders size={14} /> Priority Action Checklist
          </p>
          {report.actionChecklist.map((step, sIdx) => {
            const isChecked = !!checkedRescueSteps[step.id];
            return (
              <div
                key={step.id}
                onClick={() => onToggleRescueStep(step.id)}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer flex gap-3 items-start ${
                  isChecked
                    ? 'bg-amber-500/10 border-amber-500/30'
                    : 'bg-black/30 border-white/10 hover:border-white/20'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
                    isChecked ? 'bg-amber-500 border-amber-500 text-black' : 'border-gray-500 text-transparent'
                  }`}
                >
                  <Check size={12} strokeWidth={3} />
                </div>
                <div className="flex-1 min-w-0 text-xs">
                  <p className={`font-bold ${isChecked ? 'text-amber-300 line-through' : 'text-white'}`}>
                    {sIdx + 1}. {step.title}
                  </p>
                  <p className="text-gray-300 mt-0.5 leading-relaxed">{step.desc}</p>
                  {step.link && (
                    <a
                      href={step.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={e => e.stopPropagation()}
                      className="inline-flex items-center gap-1 mt-1.5 text-xs font-bold text-amber-300 hover:underline"
                    >
                      {step.linkLabel || 'Open Portal'} <ExternalLink size={11} />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Single Verified Safe Alternative Courses Grid (No Duplicates!) */}
        {report.alternatives.length > 0 && (
          <div className="space-y-3 pt-1">
            <p className="text-xs font-black uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
              <ArrowRight size={14} /> Safe Alternative Courses (Subject-Compatible)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {report.alternatives.map((alt, idx) => (
                <div
                  key={idx}
                  className="p-4 bg-black/35 border border-white/10 rounded-xl flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h6 className="font-bold text-white text-xs sm:text-sm leading-snug">{alt.name}</h6>
                      <span className="shrink-0 px-2 py-0.5 bg-cyan-500/15 text-cyan-300 rounded text-[11px] font-bold">
                        {alt.matchPercentage}
                      </span>
                    </div>
                    <p className="text-xs text-gray-300 mt-1.5 leading-relaxed">{alt.reasoning}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onTryAlternative(alt.name)}
                    className="w-full py-2 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                  >
                    <RefreshCw size={12} /> Try Re-Calculate
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </CollapsibleSection>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* 05. INTERACTIVE PLANNING TOOLS                                      */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <CollapsibleSection
        id="report-section-05"
        indexLabel="05"
        title="Interactive Planning Tools"
        subtitle="What-If score simulator, O'Level point mapper, admission roadmap & CBT alerts"
        isOpen={openSections.tools}
        onToggle={() => toggleSection('tools')}
        badgeText="Live Simulator"
        badgeClass="bg-cyan-500/20 text-cyan-300"
      >
        {/* What-If Analysis Simulator */}
        <div className="p-4 sm:p-5 bg-black/40 border border-white/10 rounded-xl space-y-4 pt-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h5 className="text-xs font-black text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                <Zap size={14} /> What-If Score Simulator
              </h5>
              <p className="text-xs text-gray-400 mt-0.5">
                Preview live aggregate & probability shifts using the exact university formula.
              </p>
            </div>
            {!isSimulating ? (
              <button
                type="button"
                onClick={() => setIsSimulating(true)}
                className="px-3 py-1.5 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-bold rounded-lg cursor-pointer"
              >
                Activate Simulator
              </button>
            ) : (
              <button
                type="button"
                onClick={onResetSimulator}
                className="px-3 py-1.5 bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-xs font-bold rounded-lg cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>

          {isSimulating && (
            <div className="space-y-4">
              <div className="space-y-3 bg-white/[0.02] p-4 rounded-xl border border-white/5">
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300 font-semibold">Simulate UTME Score:</span>
                    <span className="font-mono text-cyan-300 font-black tabular-nums">{simJamb} / 400</span>
                  </div>
                  <input
                    type="range"
                    min="100"
                    max="400"
                    value={simJamb}
                    onChange={e => setSimJamb(parseInt(e.target.value, 10))}
                    className="w-full h-1.5 bg-gray-800 rounded-lg cursor-pointer accent-cyan-400"
                  />
                </div>

                {report.calculation.usesPostUtme && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-300 font-semibold">
                        {isOau ? 'Simulate OAU Post-UTME (Max 40):' : 'Simulate Post-UTME Score:'}
                      </span>
                      <span className="font-mono text-pink-300 font-black tabular-nums">
                        {simPost} / {isOau ? '40' : '100'}
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max={isOau ? 40 : 100}
                      value={simPost}
                      onChange={e => setSimPost(parseInt(e.target.value, 10))}
                      className="w-full h-1.5 bg-gray-800 rounded-lg cursor-pointer accent-pink-400"
                    />
                  </div>
                )}

                {report.calculation.usesOLevel && olevelSummary.maxPoints > 0 && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-gray-300 font-semibold">Simulate O'Level Points:</span>
                      <span className="font-mono text-emerald-300 font-black tabular-nums">
                        {simOlevelTotal} / {olevelSummary.maxPoints}
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max={olevelSummary.maxPoints}
                      step="0.5"
                      value={simOlevelTotal}
                      onChange={e => setSimOlevelTotal(parseFloat(e.target.value))}
                      className="w-full h-1.5 bg-gray-800 rounded-lg cursor-pointer accent-emerald-400"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3 p-3.5 bg-cyan-950/25 border border-cyan-500/25 rounded-xl">
                <div>
                  <span className="text-[11px] uppercase tracking-wider text-gray-400 font-bold">Original Score</span>
                  <div className="text-lg font-black text-gray-200 tabular-nums mt-0.5">{aggScore}%</div>
                  <div className="text-xs text-gray-400 tabular-nums">Chance: {report.probability}%</div>
                </div>
                <div>
                  <span className="text-[11px] uppercase tracking-wider text-cyan-400 font-bold">Simulated Score</span>
                  <div className="text-lg font-black text-cyan-300 tabular-nums mt-0.5">{simulatedAggregate}%</div>
                  <div
                    className={`text-xs font-bold tabular-nums ${
                      simulatedProbability >= report.probability ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    Chance: {simulatedProbability}%
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* O-Level Grading Mapper */}
        {report.calculation.usesOLevel && olevelSummary.maxPoints > 0 && (
          <div className="p-4 bg-black/30 border border-white/10 rounded-xl space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h5 className="text-xs font-black text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Database size={13} /> O-Level Grading Mapper
                </h5>
                <p className="text-xs text-gray-400 mt-0.5">{olevelSummary.styleDesc}</p>
              </div>
              <span className="font-mono text-xs font-black px-2.5 py-1 bg-cyan-500/15 text-cyan-300 rounded-md tabular-nums">
                {olevelSummary.totalOlevelPts} / {olevelSummary.maxPoints} pts
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
              {olevelSummary.rows.map((row, idx) => (
                <div key={idx} className="p-2.5 bg-white/[0.03] border border-white/10 rounded-lg">
                  <span className="text-[11px] font-bold text-gray-400 block truncate">{row.label}</span>
                  <span className="font-mono text-sm font-black text-white block mt-0.5">{row.grade}</span>
                  <span className="text-xs text-cyan-400 font-bold tabular-nums">+{row.pts} pts</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Admission Tracker Roadmap */}
        <div className="p-4 bg-blue-950/15 border border-blue-500/20 rounded-xl space-y-3">
          <div className="flex items-center justify-between">
            <h5 className="text-xs font-black text-blue-300 uppercase tracking-wider flex items-center gap-1.5">
              <Target size={13} /> Admission Tracker Roadmap
            </h5>
            <span className="text-xs font-bold text-blue-300 tabular-nums">
              {roadmapTasks.filter(t => checkedRoadmapTasks[t]).length}/{roadmapTasks.length} Done
            </span>
          </div>
          <div className="space-y-2">
            {roadmapTasks.map((task, idx) => {
              const isChecked = !!checkedRoadmapTasks[task];
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onToggleRoadmapTask(task)}
                  className="w-full flex items-start gap-2.5 text-left p-2.5 bg-black/30 hover:bg-black/50 border border-white/5 rounded-xl transition-all cursor-pointer"
                >
                  <div
                    className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 mt-0.5 ${
                      isChecked ? 'bg-blue-600 border-blue-500 text-white' : 'border-white/25'
                    }`}
                  >
                    {isChecked && <Check size={11} strokeWidth={3} />}
                  </div>
                  <span className={`text-xs leading-relaxed ${isChecked ? 'text-gray-500 line-through' : 'text-gray-200'}`}>
                    {task}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Post-UTME Alert Subscription + Save Scenario */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onToggleSubscribeUni(uniDisplayName)}
            className={`p-3.5 border rounded-xl text-left flex items-center justify-between gap-2 transition-all cursor-pointer ${
              subscribedUnis.includes(uniDisplayName)
                ? 'bg-emerald-950/25 border-emerald-500/35 text-emerald-300'
                : 'bg-white/[0.03] border-white/10 text-gray-200 hover:bg-white/[0.06]'
            }`}
          >
            <div className="text-xs">
              <p className="font-bold">Post-UTME Cutoff Alerts</p>
              <p className="text-[11px] text-gray-400">
                {subscribedUnis.includes(uniDisplayName) ? `Subscribed to ${uniDisplayName}` : `Alert me for ${uniDisplayName}`}
              </p>
            </div>
            <span className="text-xs font-black uppercase px-2.5 py-1 rounded bg-white/10">
              {subscribedUnis.includes(uniDisplayName) ? 'Active' : 'Subscribe'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onSaveScenario();
              setScenarioSavedFlash(true);
              setTimeout(() => setScenarioSavedFlash(false), 2000);
            }}
            className="p-3.5 bg-white/[0.03] hover:bg-cyan-500/10 border border-white/10 hover:border-cyan-500/30 rounded-xl text-xs font-bold text-cyan-300 flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <BookmarkCheck size={15} />
            {scenarioSavedFlash ? 'Scenario Saved to Workspace' : 'Save Current Scenario'}
          </button>
        </div>
      </CollapsibleSection>

      {/* ════════════════════════════════════════════════════════════════════ */}
      {/* 06. ADDITIONAL INFORMATION                                          */}
      {/* ════════════════════════════════════════════════════════════════════ */}
      <CollapsibleSection
        id="report-section-06"
        indexLabel="06"
        title="Additional Information"
        subtitle="First-year entry budget, Post-UTME portal status, sources, bulletins & accuracy calibration"
        isOpen={openSections.more}
        onToggle={() => toggleSection('more')}
        badgeText="Budget & Sources"
        badgeClass="bg-emerald-500/15 text-emerald-300"
      >
        {/* Estimated Entry Budget */}
        <div className="p-4 bg-emerald-950/25 border border-emerald-500/20 rounded-xl space-y-2 pt-2">
          <p className="text-xs font-black uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
            <Wallet size={14} /> Estimated First-Year Entry Budget
          </p>
          <p className="text-xs sm:text-sm text-gray-200 leading-relaxed whitespace-pre-wrap">
            {report.fresherBudget}
          </p>
        </div>

        {/* Post-UTME Status */}
        {postUtmeStatus && (
          <div className={`p-4 rounded-xl border ${postUtmeStatus.badgeColor} flex flex-col sm:flex-row sm:items-center justify-between gap-3`}>
            <div className="text-xs space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-gray-300">Post-UTME Status:</span>
                <span className={`font-black px-2 py-0.5 rounded ${postUtmeStatus.textColor} ${postUtmeStatus.iconBg}`}>
                  {postUtmeStatus.statusText}
                </span>
              </div>
              <p className="text-gray-200 leading-relaxed">{postUtmeStatus.details}</p>
            </div>
            {postUtmeStatus.portalLink && (
              <a
                href={postUtmeStatus.portalLink}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 px-3.5 py-2 bg-emerald-500 hover:bg-emerald-400 text-black font-black text-xs rounded-lg inline-flex items-center gap-1.5"
              >
                Open Portal <ArrowRight size={13} />
              </a>
            )}
          </div>
        )}

        {/* Sources Cited */}
        <div className="p-4 bg-black/30 border border-white/10 rounded-xl space-y-2.5">
          <p className="text-xs font-black uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
            <BookOpen size={14} /> Referenced Sources & Grounding
          </p>
          <div className="flex flex-wrap gap-2">
            {report.sourcesCited.map((src, idx) =>
              src.startsWith('http://') || src.startsWith('https://') ? (
                <a
                  key={idx}
                  href={src}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1 bg-white/5 hover:bg-cyan-500/15 border border-white/10 rounded-lg text-xs text-cyan-300 inline-flex items-center gap-1.5"
                >
                  <ExternalLink size={11} /> {src.replace(/^https?:\/\/(www\.)?/, '').slice(0, 42)}
                </a>
              ) : (
                <span key={idx} className="px-3 py-1 bg-white/5 border border-white/10 rounded-lg text-xs text-gray-300">
                  {src}
                </span>
              )
            )}
          </div>
        </div>

        {/* Single Unified Helpfulness & Outcome Calibration Card */}
        <div className="p-4 bg-white/[0.03] border border-white/10 rounded-xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h5 className="text-xs font-black uppercase tracking-wider text-cyan-300">
                Help Calibrate CampusAI Accuracy
              </h5>
              <p className="text-xs text-gray-400 mt-0.5">Was this calculation report helpful?</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectHelpful(true)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  feedbackStatus === 'helpful'
                    ? 'bg-emerald-500 text-black'
                    : 'bg-white/10 hover:bg-white/15 text-gray-200'
                }`}
              >
                Helpful
              </button>
              <button
                type="button"
                onClick={() => onSelectHelpful(false)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  feedbackStatus === 'not_helpful'
                    ? 'bg-rose-500 text-white'
                    : 'bg-white/10 hover:bg-white/15 text-gray-200'
                }`}
              >
                Not Helpful
              </button>
            </div>
          </div>

          {!showOutcomeForm && !outcomeFormSubmitted && (
            <div className="pt-3 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="text-xs text-gray-400">Received your official JAMB/School admission decision?</span>
              <button
                type="button"
                onClick={() => setShowOutcomeForm(true)}
                className="px-3 py-1.5 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-bold rounded-lg cursor-pointer self-start sm:self-auto"
              >
                Confirm Admission Outcome
              </button>
            </div>
          )}

          {showOutcomeForm && !outcomeFormSubmitted && (
            <div className="pt-3 border-t border-white/10 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { id: 'admitted', label: 'Admitted' },
                  { id: 'not_admitted', label: 'Not Admitted' },
                  { id: 'changed_course', label: 'Changed Course' },
                  { id: 'still_waiting', label: 'Still Waiting' },
                ].map(item => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedOutcomeStatus(item.id as any)}
                    className={`p-2 rounded-lg text-xs font-bold border cursor-pointer ${
                      selectedOutcomeStatus === item.id
                        ? 'bg-cyan-500 text-black border-cyan-400'
                        : 'bg-white/5 text-gray-300 border-white/10'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              {selectedOutcomeStatus === 'admitted' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-gray-400">List Type:</span>
                  {(['merit', 'catchment', 'elds', 'transfer'] as const).map(cat => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setOutcomeAdmissionType(cat)}
                      className={`px-2.5 py-1 rounded text-xs font-bold uppercase cursor-pointer ${
                        outcomeAdmissionType === cat ? 'bg-purple-500 text-white' : 'bg-white/10 text-gray-300'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowOutcomeForm(false)}
                  className="px-3 py-1.5 text-xs text-gray-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onSubmitOutcome}
                  className="px-4 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs rounded-lg cursor-pointer"
                >
                  Submit & Calibrate
                </button>
              </div>
            </div>
          )}

          {outcomeFormSubmitted && (
            <p className="text-xs text-emerald-300 font-semibold">
              Thank you — your verified admission outcome helps sharpen benchmarks for Nigerian students.
            </p>
          )}
        </div>

        {/* Google Review Prompt */}
        {!reviewPromptDismissed && (
          <div className="p-4 bg-amber-500/10 border border-amber-500/25 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 relative">
            <div className="flex items-start gap-3 pr-6">
              <Award size={18} className="text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs">
                <p className="font-bold text-amber-300">Helpful calculation? Leave a quick Google Review</p>
                <p className="text-gray-300 mt-0.5">Takes 10 seconds and helps other UTME students discover accurate calculators.</p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  window.open('https://g.page/r/CSYvNrgamqOHEBM/review', '_blank');
                  onReviewed();
                }}
                className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-black font-black text-xs rounded-lg cursor-pointer"
              >
                Write Review
              </button>
              <button
                type="button"
                onClick={onDismissReview}
                aria-label="Dismiss review prompt"
                className="p-1.5 text-gray-400 hover:text-white cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {/* Institutional Bulletins & Ad Unit */}
        <SideNewsWidget
          context="calculator"
          institution={uniDisplayName}
          limit={2}
          title={`Latest ${uniDisplayName} Bulletins`}
        />

        <AdUnit type="billboard" placement="calculator" />

        {/* Disclaimer + WhatsApp Advisor */}
        <div className="p-4 bg-white/[0.02] border border-white/10 rounded-xl space-y-3">
          <div className="flex items-start gap-2.5 text-xs text-gray-400">
            <ShieldCheck size={15} className="text-cyan-400 shrink-0 mt-0.5" />
            <p>
              Benchmarks combine verified institutional senate cutoffs, statutory catchment/ELDS rules, and historical admission modeling. Final admission offers are determined exclusively by each institution's Senate and JAMB.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              window.open('https://wa.me/2349169760634?text=Hello CampusAI, I have a question about my admission report.', '_blank')
            }
            className="w-full py-2.5 bg-emerald-600/15 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-500/30 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <MessageCircle size={14} /> Ask an Advisor on WhatsApp
          </button>
        </div>
      </CollapsibleSection>
    </motion.div>
  );
};

export default AdmissionReportView;
