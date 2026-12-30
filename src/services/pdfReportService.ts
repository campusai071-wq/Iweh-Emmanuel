import { jsPDF } from 'jspdf';
import { getLocalProfile } from './userService';
import { InstantScoreAnalyticsReport, WeeklyMockAttemptAnalytics } from './weeklyMockService';

export interface PdfSubjectRow {
  subjectLabel: string;
  rawScore: number;
  totalQuestions: number;
  scaledScore: number;
  accuracy: number;
}

export interface PdfTopicItem {
  topic: string;
  subjectLabel?: string;
  accuracy: number;
  correct?: number;
  attempted?: number;
}

export interface PdfCbtResultSection {
  title?: string;
  examType: string;
  testMode?: string;
  completedAt?: string;
  score: number;
  maxScore: number; // 400 for UTME/WAEC, 100 for Post-UTME
  totalRawScore: number;
  totalQuestions: number;
  totalAttempted?: number;
  accuracy: number;
  timeElapsedSeconds: number;
  secondsPerQuestion?: number;
  paceVerdict?: string;
  readinessTier?: string;
  targetScore?: number;
  targetGap?: number;
  trendDeltaFromPrevious?: number | null;
  subjectBreakdown: PdfSubjectRow[];
  strongestTopics?: PdfTopicItem[];
  weakestTopics?: PdfTopicItem[];
  aiSummary?: string;
}

export interface PdfAggregateSummarySection {
  institution: string;
  course: string;
  jambScore: string | number;
  postUtmeScore?: string | number;
  isPostUtmePending?: boolean;
  hasPostUtme?: boolean;
  olevelPoints?: number;
  stateOfOrigin?: string;
  aggregateScore: number;
  departmentalCutoff?: string;
  admissionProbability?: number;
  confidenceLevel?: string;
  verdict?: string;
  formulaExplanation?: string;
  recommendation?: string;
  olevelSubjects?: Array<{ name: string; grade: string }>;
  isProjectedEstimate?: boolean;
  calculatedAt?: string;
}

export interface PdfTrendHistoryRow {
  label: string;
  examType: string;
  score: number;
  maxScore: number;
  accuracy: number;
}

export interface CombinedPdfReportInput {
  reportTitle?: string;
  studentName?: string;
  studentEmail?: string;
  targetInstitution?: string;
  targetCourse?: string;
  targetUtmeScore?: number;
  cbtResult?: PdfCbtResultSection | null;
  aggregateSummary?: PdfAggregateSummarySection | null;
  recentCbtTrend?: PdfTrendHistoryRow[];
  userId?: string | null;
}

export interface GeneratedPdfResult {
  doc: jsPDF;
  filename: string;
  pageCount: number;
}

/**
 * Built-in PDF standard fonts (Helvetica) support WinAnsi / ASCII safely.
 * Strip emojis and normalize special punctuation so nothing renders garbled.
 */
export const sanitizePdfText = (input: unknown): string => {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2265/g, '>=')
    .replace(/\u2264/g, '<=')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '-')
    .replace(/\u2026/g, '...')
    // Remove markdown headings/bold markers cleanly when dumping AI prose
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    // Keep standard printable ASCII + basic Latin-1 supplement; drop emojis/surrogates
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
};

const formatDuration = (seconds: number): string => {
  const safe = Math.max(0, Math.round(seconds || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
};

const readJsonLocal = <T>(key: string): T | null => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

export const mapWeeklyAttemptToPdfCbt = (attempt: WeeklyMockAttemptAnalytics): PdfCbtResultSection => {
  const r = attempt.report;
  return {
    title: attempt.scheduleTitle || `Weekly Live Mock (${attempt.weekLabel})`,
    examType: 'JAMB UTME',
    testMode: 'Scheduled Live Mock',
    completedAt: attempt.formattedDate || attempt.completedAt,
    score: r.utmeScaledScore,
    maxScore: 400,
    totalRawScore: r.totalRawScore,
    totalQuestions: r.totalQuestions,
    totalAttempted: r.totalAttempted,
    accuracy: r.accuracy,
    timeElapsedSeconds: r.timeElapsedSeconds,
    secondsPerQuestion: r.secondsPerQuestion,
    paceVerdict: r.paceVerdict,
    readinessTier: r.readinessTier,
    targetScore: r.targetScore,
    targetGap: r.targetGap,
    trendDeltaFromPrevious: r.trendDeltaFromPrevious,
    subjectBreakdown: r.subjectBreakdown.map((sub) => ({
      subjectLabel: sub.subjectLabel,
      rawScore: sub.rawScore,
      totalQuestions: sub.totalQuestions,
      scaledScore: sub.scaledScore,
      accuracy: sub.accuracy,
    })),
    strongestTopics: r.strongestTopics.map((t) => ({
      topic: t.topic,
      subjectLabel: t.subjectLabel,
      accuracy: t.accuracy,
      correct: t.correct,
      attempted: t.attempted,
    })),
    weakestTopics: r.weakestTopics.map((t) => ({
      topic: t.topic,
      subjectLabel: t.subjectLabel,
      accuracy: t.accuracy,
      correct: t.correct,
      attempted: t.attempted,
    })),
  };
};

/**
 * Automatically resolves missing CBT mock or Aggregate summary fields from
 * local caches/user profile so downloads from any page produce a rich combined report.
 */
export const buildCombinedReportSnapshot = (
  input: CombinedPdfReportInput = {}
): CombinedPdfReportInput => {
  const profile = getLocalProfile();
  const targetConfig = readJsonLocal<{ university?: string; course?: string; score?: number | '' }>('campusai_target_config');
  const uid = input.userId || profile?.uid || 'guest';

  const studentName =
    input.studentName ||
    profile?.displayName ||
    (profile?.email ? profile.email.split('@')[0] : 'CampusAI Scholar');
  const studentEmail = input.studentEmail || profile?.email || '';

  const targetInstitution =
    input.targetInstitution ||
    targetConfig?.university ||
    profile?.university ||
    profile?.academicProfile?.targetInstitution ||
    '';

  const targetCourse =
    input.targetCourse ||
    targetConfig?.course ||
    profile?.targetCourse ||
    profile?.academicProfile?.targetCourse ||
    '';

  const targetUtmeScore =
    input.targetUtmeScore ||
    (typeof targetConfig?.score === 'number' && targetConfig.score > 0 ? targetConfig.score : undefined) ||
    profile?.targetScore ||
    profile?.targetUTMEScore ||
    profile?.academicProfile?.targetUTMEScore ||
    260;

  // Resolve CBT result if not explicitly provided
  let cbtResult = input.cbtResult || null;
  const cachedHistory = readJsonLocal<any[]>('campusai_cbt_history_cache') || [];
  const weeklyAttempts =
    readJsonLocal<WeeklyMockAttemptAnalytics[]>(`campusai_weekly_mock_attempts_${uid}`) ||
    readJsonLocal<WeeklyMockAttemptAnalytics[]>('campusai_weekly_mock_attempts_guest') ||
    [];

  if (!cbtResult) {
    if (weeklyAttempts.length > 0) {
      cbtResult = mapWeeklyAttemptToPdfCbt(weeklyAttempts[0]);
    } else if (cachedHistory.length > 0) {
      const latest = cachedHistory[0];
      const maxScore = latest.examType === 'post_utme' ? 100 : 400;
      const subs: PdfSubjectRow[] = Array.isArray(latest.subjectBreakdown)
        ? latest.subjectBreakdown.map((sb: any) => {
            const total = Math.max(1, Number(sb.total) || 1);
            const raw = Number(sb.score) || 0;
            const scaled = Math.round((raw / total) * 100);
            return {
              subjectLabel: sb.subjectLabel || sb.subjectKey || 'Subject',
              rawScore: raw,
              totalQuestions: total,
              scaledScore: scaled,
              accuracy: scaled,
            };
          })
        : [];
      const topics = Array.isArray(latest.topicPerformance) ? latest.topicPerformance : [];
      cbtResult = {
        title: 'Latest CBT Mock Examination',
        examType: (latest.examType || 'jamb').toUpperCase(),
        testMode: latest.testMode === 'full' ? 'Timed Full Simulation' : 'Practice Drill',
        completedAt: latest.formattedDate || latest.createdAt,
        score: Number(latest.score) || 0,
        maxScore,
        totalRawScore: Number(latest.totalRawScore) || 0,
        totalQuestions: Number(latest.totalQuestions) || 0,
        accuracy: Number(latest.percentage) || 0,
        timeElapsedSeconds: Number(latest.timeElapsedSeconds) || 0,
        secondsPerQuestion:
          latest.totalQuestions > 0
            ? Math.round((Number(latest.timeElapsedSeconds) || 0) / Number(latest.totalQuestions))
            : undefined,
        targetScore: targetUtmeScore,
        targetGap: maxScore === 400 ? (Number(latest.score) || 0) - targetUtmeScore : undefined,
        subjectBreakdown: subs,
        strongestTopics: [...topics]
          .filter((t: any) => t.accuracy >= 70)
          .sort((a: any, b: any) => b.accuracy - a.accuracy)
          .slice(0, 4),
        weakestTopics: [...topics]
          .filter((t: any) => t.accuracy < 60)
          .sort((a: any, b: any) => a.accuracy - b.accuracy)
          .slice(0, 4),
      };
    }
  }

  // Build recent CBT trend rows if not passed
  let recentCbtTrend = input.recentCbtTrend;
  if (!recentCbtTrend || recentCbtTrend.length === 0) {
    if (weeklyAttempts.length > 0) {
      recentCbtTrend = weeklyAttempts.slice(0, 6).map((a) => ({
        label: a.formattedDate || a.weekLabel,
        examType: 'UTME Mock',
        score: a.report.utmeScaledScore,
        maxScore: 400,
        accuracy: a.report.accuracy,
      }));
    } else if (cachedHistory.length > 0) {
      recentCbtTrend = cachedHistory.slice(0, 6).map((h: any) => ({
        label: h.formattedDate || (h.createdAt ? new Date(h.createdAt).toLocaleDateString() : 'Mock'),
        examType: (h.examType || 'jamb').toUpperCase(),
        score: Number(h.score) || 0,
        maxScore: h.examType === 'post_utme' ? 100 : 400,
        accuracy: Number(h.percentage) || 0,
      }));
    }
  }

  // Resolve Aggregate summary if not explicitly provided
  let aggregateSummary = input.aggregateSummary || null;
  if (!aggregateSummary) {
    const lastCalc = readJsonLocal<any>('campusai_last_calculation_result');
    const savedAttempts = readJsonLocal<any[]>('campusai_calculation_attempts') || [];
    const fallbackCalc = lastCalc || (savedAttempts.length > 0 ? savedAttempts[0] : null);

    const rawOlevels =
      profile?.olevelGrades ||
      profile?.academicProfile?.olevelGrades ||
      readJsonLocal<Array<{ subject?: string; name?: string; grade: string }>>('campusai_olevel_grades') ||
      [];
    const mappedOlevels = rawOlevels
      .filter((g: any) => (g?.subject || g?.name) && g?.grade)
      .map((g: any) => ({ name: String(g.subject || g.name), grade: String(g.grade) }));

    if (fallbackCalc) {
      const ai = fallbackCalc.aiResult || {};
      aggregateSummary = {
        institution: fallbackCalc.uniName || targetInstitution || 'Target Institution',
        course: fallbackCalc.courseName || targetCourse || 'Target Course',
        jambScore: fallbackCalc.jambScore || cbtResult?.score || profile?.jambScore || 0,
        postUtmeScore: fallbackCalc.postUtmeScore,
        isPostUtmePending: Boolean(fallbackCalc.isPostUtmePending),
        hasPostUtme: ai?.calculation?.usesPostUtme !== undefined ? Boolean(ai.calculation.usesPostUtme) : true,
        olevelPoints: ai?.calculation?.olevelTotalPoints,
        stateOfOrigin: fallbackCalc.stateOfOrigin || profile?.stateOfOrigin || profile?.academicProfile?.stateOfOrigin,
        aggregateScore: Number(fallbackCalc.aggregateScore) || 0,
        departmentalCutoff: ai?.departmentalCutoff,
        admissionProbability: typeof ai?.probability === 'number' ? ai.probability : undefined,
        confidenceLevel: ai?.reliability,
        verdict: ai?.verdict,
        formulaExplanation: ai?.calculation?.formulaExplanation,
        recommendation: ai?.recommendation || ai?.detailedStrategy,
        olevelSubjects: mappedOlevels.length > 0 ? mappedOlevels : undefined,
        isProjectedEstimate: false,
        calculatedAt: fallbackCalc.timestamp ? new Date(fallbackCalc.timestamp).toLocaleDateString() : undefined,
      };
    } else if (targetInstitution || cbtResult) {
      const refUtme =
        cbtResult && cbtResult.maxScore === 400
          ? cbtResult.score
          : Number(profile?.jambScore || profile?.academicProfile?.jambScore || 240);
      const uniLower = (targetInstitution || '').toLowerCase();
      const isFuta = uniLower.includes('futa') || uniLower.includes('akure');
      const estAggregate = isFuta
        ? Number(((refUtme / 8) + 35).toFixed(2))
        : Number((((refUtme / 400) * 50) + 35).toFixed(2));
      aggregateSummary = {
        institution: targetInstitution || 'Target Nigerian Institution',
        course: targetCourse || 'Selected Programme',
        jambScore: refUtme,
        stateOfOrigin: profile?.stateOfOrigin || profile?.academicProfile?.stateOfOrigin,
        aggregateScore: estAggregate,
        verdict: estAggregate >= 65 ? 'Competitive Benchmark Estimate' : 'Additional Score Boost Recommended',
        formulaExplanation: isFuta
          ? 'Projected benchmark using UTME (75% weight) + estimated O-Level credit points (25% weight). Run the Aggregate Calculator for exact departmental verification.'
          : 'Projected screening composite using UTME (50%) + baseline screening benchmark (35/50). Run the Aggregate Calculator for exact institutional weighting.',
        olevelSubjects: mappedOlevels.length > 0 ? mappedOlevels : undefined,
        isProjectedEstimate: true,
      };
    }
  }

  return {
    ...input,
    studentName,
    studentEmail,
    targetInstitution: targetInstitution || aggregateSummary?.institution,
    targetCourse: targetCourse || aggregateSummary?.course,
    targetUtmeScore,
    cbtResult,
    aggregateSummary,
    recentCbtTrend,
  };
};

export const generatePerformancePdfReport = (rawInput: CombinedPdfReportInput): GeneratedPdfResult => {
  const data = buildCombinedReportSnapshot(rawInput);
  const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;
  const bottomMargin = 18;
  const refId = `CAMPUSAI-${Date.now().toString(36).toUpperCase().slice(-7)}`;
  const generatedDateStr = new Date().toLocaleDateString('en-NG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

  let y = 14;

  const ensureSpace = (requiredHeight: number) => {
    if (y + requiredHeight > pageHeight - bottomMargin) {
      doc.addPage();
      y = 16;
    }
  };

  const drawSectionHeader = (label: string, subtitle?: string) => {
    ensureSpace(14);
    doc.setFillColor(241, 245, 249); // slate-100
    doc.setDrawColor(203, 213, 225); // slate-300
    doc.roundedRect(marginX, y, contentWidth, subtitle ? 11 : 8, 2, 2, 'FD');

    doc.setFillColor(16, 185, 129); // emerald-500 accent bar
    doc.rect(marginX, y, 2.5, subtitle ? 11 : 8, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(sanitizePdfText(label.toUpperCase()), marginX + 5.5, y + 5.2);

    if (subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      doc.text(sanitizePdfText(subtitle), marginX + 5.5, y + 9.2);
      y += 14;
    } else {
      y += 11;
    }
  };

  // ── 1. TOP BRANDED HEADER BANNER ──
  doc.setFillColor(15, 23, 42); // slate-900
  doc.roundedRect(marginX, y, contentWidth, 28, 3, 3, 'F');

  // Emerald right accent stripe
  doc.setFillColor(16, 185, 129);
  doc.roundedRect(marginX, y, 4, 28, 1.5, 1.5, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(255, 255, 255);
  doc.text('CampusAI.ng', marginX + 8, y + 9.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(52, 211, 153); // emerald-400
  doc.text(
    sanitizePdfText(data.reportTitle || '2027 UTME CBT MOCK & AGGREGATE PERFORMANCE REPORT'),
    marginX + 8,
    y + 16
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(203, 213, 225);
  doc.text(
    sanitizePdfText(`2027 Admission Cycle & 2026 Intelligence  |  Generated: ${generatedDateStr}`),
    marginX + 8,
    y + 22.5
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(`REF: ${refId}`, pageWidth - marginX - 4, y + 9, { align: 'right' });

  y += 33;

  // ── 2. STUDENT PROFILE & TARGET STRIP ──
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, y, contentWidth, 20, 2.5, 2.5, 'FD');

  const colW = contentWidth / 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('CANDIDATE', marginX + 4, y + 5.5);
  doc.text('TARGET INSTITUTION & PROGRAMME', marginX + colW + 2, y + 5.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(sanitizePdfText(data.studentName || 'CampusAI Scholar'), marginX + 4, y + 11);
  doc.text(
    sanitizePdfText(data.targetInstitution || data.aggregateSummary?.institution || 'Not Configured'),
    marginX + colW + 2,
    y + 11
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const studentSub = [data.studentEmail, data.targetUtmeScore ? `UTME Goal: ${data.targetUtmeScore}/400` : '']
    .filter(Boolean)
    .join('  |  ');
  doc.text(sanitizePdfText(studentSub || '2027 UTME Candidate'), marginX + 4, y + 16.5);
  doc.text(
    sanitizePdfText(data.targetCourse || data.aggregateSummary?.course || 'Set course in Target Planner'),
    marginX + colW + 2,
    y + 16.5
  );

  y += 25;

  // ── 3. CBT MOCK EXAMINATION RESULTS ──
  if (data.cbtResult) {
    const cbt = data.cbtResult;
    drawSectionHeader(
      cbt.title || 'CBT Mock Examination Results',
      `${cbt.examType}${cbt.testMode ? `  |  ${cbt.testMode}` : ''}${cbt.completedAt ? `  |  ${cbt.completedAt}` : ''}`
    );

    // 4 KPI Boxes
    ensureSpace(24);
    const boxGap = 3;
    const boxW = (contentWidth - boxGap * 3) / 4;
    const kpis = [
      {
        label: cbt.maxScore === 100 ? 'POST-UTME SCORE' : 'UTME SCALED SCORE',
        value: `${cbt.score} / ${cbt.maxScore}`,
        sub: cbt.readinessTier || `${cbt.accuracy}% Accuracy`,
        dark: true,
      },
      {
        label: 'RAW ACCURACY',
        value: `${cbt.accuracy}%`,
        sub: `${cbt.totalRawScore} / ${cbt.totalQuestions} correct`,
        dark: false,
      },
      {
        label: 'TIMING & PACE',
        value: formatDuration(cbt.timeElapsedSeconds),
        sub: cbt.secondsPerQuestion
          ? `${cbt.secondsPerQuestion}s/q (${cbt.paceVerdict || 'Logged'})`
          : `${cbt.totalAttempted ?? cbt.totalQuestions} attempted`,
        dark: false,
      },
      {
        label: 'TARGET SCORE GAP',
        value:
          typeof cbt.targetGap === 'number'
            ? `${cbt.targetGap >= 0 ? '+' : ''}${cbt.targetGap} pts`
            : cbt.targetScore
            ? `${cbt.targetScore}/400 Goal`
            : 'Tracked',
        sub: cbt.targetScore ? `Target: ${cbt.targetScore}/${cbt.maxScore}` : 'UTME Readiness',
        dark: false,
      },
    ];

    kpis.forEach((kpi, idx) => {
      const bx = marginX + idx * (boxW + boxGap);
      if (kpi.dark) {
        doc.setFillColor(15, 23, 42);
        doc.setDrawColor(15, 23, 42);
      } else {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
      }
      doc.roundedRect(bx, y, boxW, 20, 2, 2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      doc.setTextColor(kpi.dark ? 148 : 100, kpi.dark ? 163 : 116, kpi.dark ? 184 : 139);
      doc.text(sanitizePdfText(kpi.label), bx + 3, y + 5.2);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(12);
      if (kpi.dark) {
        doc.setTextColor(52, 211, 153);
      } else {
        doc.setTextColor(15, 23, 42);
      }
      doc.text(sanitizePdfText(kpi.value), bx + 3, y + 12);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(kpi.dark ? 203 : 71, kpi.dark ? 213 : 85, kpi.dark ? 225 : 105);
      const subClipped = doc.splitTextToSize(sanitizePdfText(kpi.sub), boxW - 5)[0] || '';
      doc.text(subClipped, bx + 3, y + 17);
    });

    y += 25;

    // Subject Breakdown Table
    if (cbt.subjectBreakdown && cbt.subjectBreakdown.length > 0) {
      ensureSpace(16 + cbt.subjectBreakdown.length * 8);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(30, 41, 59);
      doc.text('SUBJECT-BY-SUBJECT PERFORMANCE BREAKDOWN', marginX, y + 3);
      y += 5;

      // Table Header
      doc.setFillColor(30, 41, 59);
      doc.rect(marginX, y, contentWidth, 7.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      doc.text('SUBJECT', marginX + 3, y + 5);
      doc.text('CORRECT / TOTAL', marginX + 78, y + 5);
      doc.text('SCALED (/100)', marginX + 118, y + 5);
      doc.text('ACCURACY', marginX + 154, y + 5);
      y += 7.5;

      cbt.subjectBreakdown.forEach((sub, idx) => {
        ensureSpace(9);
        doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
        doc.setDrawColor(226, 232, 240);
        doc.rect(marginX, y, contentWidth, 8, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(15, 23, 42);
        doc.text(sanitizePdfText(sub.subjectLabel), marginX + 3, y + 5.3);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.text(`${sub.rawScore} / ${sub.totalQuestions}`, marginX + 78, y + 5.3);

        doc.setFont('helvetica', 'bold');
        if (sub.scaledScore >= 70) doc.setTextColor(5, 150, 105);
        else if (sub.scaledScore >= 50) doc.setTextColor(217, 119, 6);
        else doc.setTextColor(225, 29, 72);
        doc.text(`${sub.scaledScore} / 100`, marginX + 118, y + 5.3);

        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.text(`${sub.accuracy}%`, marginX + 154, y + 5.3);
        y += 8;
      });
      y += 5;
    }

    // Topic Strengths & Priority Revision Topics
    const hasStrong = (cbt.strongestTopics?.length || 0) > 0;
    const hasWeak = (cbt.weakestTopics?.length || 0) > 0;
    if (hasStrong || hasWeak) {
      const maxRows = Math.max(cbt.strongestTopics?.length || 0, cbt.weakestTopics?.length || 0, 1);
      const cardHeight = 11 + Math.min(4, maxRows) * 5.5;
      ensureSpace(cardHeight + 4);

      const halfW = (contentWidth - 4) / 2;

      // Strongest card
      doc.setFillColor(236, 253, 245); // emerald-50
      doc.setDrawColor(167, 243, 208); // emerald-200
      doc.roundedRect(marginX, y, halfW, cardHeight, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(6, 95, 70);
      doc.text('STRONGEST TOPICS (>=70%)', marginX + 3.5, y + 6);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(30, 41, 59);
      const strongList = (cbt.strongestTopics || []).slice(0, 4);
      if (strongList.length === 0) {
        doc.text('Complete full subject sections to surface mastered topics.', marginX + 3.5, y + 12);
      } else {
        strongList.forEach((t, i) => {
          const line = `- ${sanitizePdfText(t.topic)} (${t.accuracy}%)`;
          doc.text(doc.splitTextToSize(line, halfW - 7)[0] || line, marginX + 3.5, y + 11.5 + i * 5.2);
        });
      }

      // Weakest card
      const rightX = marginX + halfW + 4;
      doc.setFillColor(255, 241, 242); // rose-50
      doc.setDrawColor(254, 205, 211); // rose-200
      doc.roundedRect(rightX, y, halfW, cardHeight, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(159, 18, 57);
      doc.text('PRIORITY REVISION TOPICS', rightX + 3.5, y + 6);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(30, 41, 59);
      const weakList = (cbt.weakestTopics || []).slice(0, 4);
      if (weakList.length === 0) {
        doc.text('No low-accuracy topics flagged in this session.', rightX + 3.5, y + 12);
      } else {
        weakList.forEach((t, i) => {
          const line = `- ${sanitizePdfText(t.topic)} (${t.accuracy}%)`;
          doc.text(doc.splitTextToSize(line, halfW - 7)[0] || line, rightX + 3.5, y + 11.5 + i * 5.2);
        });
      }

      y += cardHeight + 6;
    }
  }

  // ── 4. AGGREGATE SUMMARY & ADMISSION READINESS ──
  if (data.aggregateSummary) {
    const agg = data.aggregateSummary;
    drawSectionHeader(
      agg.isProjectedEstimate
        ? 'Projected Admission Aggregate Summary'
        : 'Official Aggregate Calculation Summary',
      `${agg.institution}  |  ${agg.course}${agg.calculatedAt ? `  |  Calculated: ${agg.calculatedAt}` : ''}`
    );

    ensureSpace(34);
    const boxGap = 3;
    const boxW = (contentWidth - boxGap * 3) / 4;
    const aggCards = [
      {
        label: agg.isProjectedEstimate ? 'PROJECTED AGGREGATE' : 'CALCULATED AGGREGATE',
        value: `${agg.aggregateScore}%`,
        sub: agg.verdict || 'Admission Composite',
        highlight: true,
      },
      {
        label: 'UTME SCORE INPUT',
        value: `${agg.jambScore || 0} / 400`,
        sub: agg.stateOfOrigin ? `Quota: ${agg.stateOfOrigin}` : 'JAMB Component',
        highlight: false,
      },
      {
        label: agg.hasPostUtme === false ? "O'LEVEL SCREENING" : 'POST-UTME / SCREENING',
        value:
          agg.hasPostUtme === false
            ? agg.olevelPoints !== undefined
              ? `${agg.olevelPoints} pts`
              : 'Point-Based'
            : agg.isPostUtmePending
            ? 'Pending Est.'
            : agg.postUtmeScore !== undefined && agg.postUtmeScore !== ''
            ? `${agg.postUtmeScore}`
            : 'Baseline',
        sub: agg.hasPostUtme === false ? 'No Post-UTME Exam' : 'Screening Input',
        highlight: false,
      },
      {
        label: 'CUTOFF / PROBABILITY',
        value:
          agg.admissionProbability !== undefined
            ? `${agg.admissionProbability}% Chance`
            : agg.departmentalCutoff || 'Tracked',
        sub: agg.departmentalCutoff
          ? `Cutoff: ${agg.departmentalCutoff}`
          : agg.confidenceLevel || '2026/2027 Matrix',
        highlight: false,
      },
    ];

    aggCards.forEach((card, idx) => {
      const bx = marginX + idx * (boxW + boxGap);
      if (card.highlight) {
        doc.setFillColor(236, 253, 245);
        doc.setDrawColor(16, 185, 129);
      } else {
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
      }
      doc.roundedRect(bx, y, boxW, 20, 2, 2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.6);
      doc.setTextColor(card.highlight ? 6 : 100, card.highlight ? 95 : 116, card.highlight ? 70 : 139);
      doc.text(sanitizePdfText(card.label), bx + 3, y + 5.2);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11.5);
      doc.setTextColor(card.highlight ? 5 : 15, card.highlight ? 150 : 23, card.highlight ? 105 : 42);
      doc.text(doc.splitTextToSize(sanitizePdfText(card.value), boxW - 5)[0] || '', bx + 3, y + 12);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.setTextColor(71, 85, 105);
      doc.text(doc.splitTextToSize(sanitizePdfText(card.sub), boxW - 5)[0] || '', bx + 3, y + 17);
    });

    y += 24;

    if (agg.olevelSubjects && agg.olevelSubjects.length > 0) {
      ensureSpace(16);
      const olevelLine = agg.olevelSubjects
        .slice(0, 6)
        .map((s) => `${sanitizePdfText(s.name)}: ${sanitizePdfText(s.grade)}`)
        .join('   |   ');
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(marginX, y, contentWidth, 12, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(71, 85, 105);
      doc.text("O'LEVEL GRADES SUMMARY", marginX + 3.5, y + 4.8);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(olevelLine, contentWidth - 7)[0] || olevelLine, marginX + 3.5, y + 9.5);
      y += 15;
    }

    const formulaOrNotes = [agg.formulaExplanation, agg.recommendation].filter(Boolean).join('\n\n');
    if (formulaOrNotes) {
      const cleanNotes = sanitizePdfText(formulaOrNotes);
      const wrappedNotes = doc.splitTextToSize(cleanNotes, contentWidth - 8).slice(0, 10);
      const notesHeight = 9 + wrappedNotes.length * 4.2;
      ensureSpace(notesHeight + 4);

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(marginX, y, contentWidth, notesHeight, 2, 2, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(30, 41, 59);
      doc.text('FORMULA & STRATEGIC RECOMMENDATION', marginX + 4, y + 5.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.setTextColor(51, 65, 85);
      wrappedNotes.forEach((line: string, idx: number) => {
        doc.text(line, marginX + 4, y + 10.2 + idx * 4.2);
      });
      y += notesHeight + 5;
    }
  }

  // ── 5. RECENT CBT MOCK PROGRESS TREND ──
  if (data.recentCbtTrend && data.recentCbtTrend.length > 0) {
    drawSectionHeader(
      'Recent CBT Mock Score Trajectory',
      `Last ${Math.min(6, data.recentCbtTrend.length)} recorded simulation attempts`
    );

    const rows = data.recentCbtTrend.slice(0, 6);
    ensureSpace(10 + rows.length * 7.5);

    doc.setFillColor(30, 41, 59);
    doc.rect(marginX, y, contentWidth, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.3);
    doc.setTextColor(255, 255, 255);
    doc.text('SESSION / DATE', marginX + 3, y + 4.8);
    doc.text('EXAM TYPE', marginX + 86, y + 4.8);
    doc.text('SCORE', marginX + 125, y + 4.8);
    doc.text('ACCURACY', marginX + 158, y + 4.8);
    y += 7;

    rows.forEach((row, idx) => {
      ensureSpace(8);
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 250, idx % 2 === 0 ? 255 : 252);
      doc.setDrawColor(226, 232, 240);
      doc.rect(marginX, y, contentWidth, 7.5, 'FD');

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(sanitizePdfText(row.label), 78)[0] || '', marginX + 3, y + 5);
      doc.text(sanitizePdfText(row.examType), marginX + 86, y + 5);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(5, 150, 105);
      doc.text(`${row.score} / ${row.maxScore}`, marginX + 125, y + 5);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.text(`${row.accuracy}%`, marginX + 158, y + 5);
      y += 7.5;
    });
    y += 4;
  }

  // ── 6. FOOTER ON ALL PAGES ──
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 13, pageWidth - marginX, pageHeight - 13);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `CampusAI.ng Official Performance Report  |  2027 UTME & 2026 Cutoffs  |  Ref: ${refId}`,
      marginX,
      pageHeight - 8
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 8, { align: 'right' });
  }

  const safeName = (data.studentName || 'Student').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const dateStamp = new Date().toISOString().slice(0, 10);
  const filename = `CampusAI_${safeName || 'Scholar'}_CBT_Aggregate_Report_${dateStamp}.pdf`;

  return { doc, filename, pageCount: totalPages };
};

export const downloadPerformancePdfReport = (input: CombinedPdfReportInput): GeneratedPdfResult => {
  const result = generatePerformancePdfReport(input);
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const blob = result.doc.output('blob');
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = result.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(blobUrl);
      }, 1000);
    } catch {
      result.doc.save(result.filename);
    }
  }
  return result;
};

export interface HistoricalResearchReportInput {
  simulationId: string;
  institutionName: string;
  academicSession: string;
  simulationDate: string;
  question: string;
  aiResponse: string;
  retrievedEvidenceSummary: string[];
  missingEvidenceNotes?: string | null;
  uncertaintyNotes?: string | null;
  evaluation?: {
    evaluatedAt: string;
    actualHistoricalOutcome: string;
    correctnessScore: number;
    sourceUsageScore: number;
    unsupportedClaimsCount: number;
    missingInfoAcknowledged: boolean;
    verdictSummary: string;
  } | null;
}

export const generateHistoricalResearchPdfReport = (input: HistoricalResearchReportInput): GeneratedPdfResult => {
  const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;
  const bottomMargin = 18;
  const refId = `HIST-${input.simulationId || Date.now().toString(36).toUpperCase()}`;
  const generatedDateStr = new Date().toLocaleDateString('en-NG');

  let y = 14;
  const ensureSpace = (h: number) => {
    if (y + h > pageHeight - bottomMargin) {
      doc.addPage();
      y = 16;
    }
  };

  // Header Banner
  doc.setFillColor(15, 23, 42);
  doc.roundedRect(marginX, y, contentWidth, 26, 3, 3, 'F');
  doc.setFillColor(239, 68, 68); // Red accent bar
  doc.roundedRect(marginX, y, 4, 26, 1.5, 1.5, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text('CampusAI.ng Research Vault', marginX + 8, y + 9);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(252, 165, 165);
  doc.text('HISTORICAL AI SIMULATION & EVALUATION REPORT', marginX + 8, y + 15);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(203, 213, 225);
  doc.text(`Simulation Date Limit: ${input.simulationDate}  |  Generated: ${generatedDateStr}`, marginX + 8, y + 21);
  doc.text(`REF: ${refId}`, pageWidth - marginX - 4, y + 9, { align: 'right' });

  y += 32;

  // Experiment Details Box
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, y, contentWidth, 22, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('TARGET INSTITUTION & SESSION', marginX + 4, y + 5.5);
  doc.text('EXPERIMENT PARAMETERS', marginX + contentWidth / 2 + 2, y + 5.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(sanitizePdfText(input.institutionName), marginX + 4, y + 11.5);
  doc.text(`Session: ${input.academicSession}`, marginX + contentWidth / 2 + 2, y + 11.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(`Simulation Date Cutoff: ${input.simulationDate}`, marginX + 4, y + 17);
  doc.text(`Retrieved Evidence Items: ${input.retrievedEvidenceSummary.length}`, marginX + contentWidth / 2 + 2, y + 17);

  y += 28;

  // Question & AI Response
  ensureSpace(20);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('SIMULATED STUDENT QUESTION:', marginX, y);
  y += 5;

  doc.setFillColor(241, 245, 249);
  doc.setDrawColor(203, 213, 225);
  const qLines = doc.splitTextToSize(sanitizePdfText(input.question), contentWidth - 8);
  const qH = Math.max(12, qLines.length * 4.5 + 6);
  doc.roundedRect(marginX, y, contentWidth, qH, 2, 2, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  qLines.forEach((l: string, idx: number) => {
    doc.text(l, marginX + 4, y + 5.5 + idx * 4.5);
  });
  y += qH + 6;

  // AI Response
  ensureSpace(25);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  doc.text('HISTORICAL AI ADMISSION STRATEGIST RESPONSE:', marginX, y);
  y += 5;

  const respLines = doc.splitTextToSize(sanitizePdfText(input.aiResponse), contentWidth - 8);
  const respH = Math.max(20, respLines.length * 4.2 + 8);
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(marginX, y, contentWidth, respH, 2, 2, 'FD');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(15, 23, 42);
  respLines.slice(0, 45).forEach((l: string, idx: number) => {
    doc.text(l, marginX + 4, y + 6 + idx * 4.2);
  });
  y += respH + 6;

  // Retrieved Evidence
  if (input.retrievedEvidenceSummary.length > 0) {
    ensureSpace(16);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    doc.text('RETRIEVED HISTORICAL EVIDENCE SOURCES:', marginX, y);
    y += 5;

    input.retrievedEvidenceSummary.slice(0, 6).forEach((src) => {
      ensureSpace(8);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(51, 65, 85);
      doc.text(`- ${sanitizePdfText(src)}`, marginX + 4, y);
      y += 5.5;
    });
    y += 4;
  }

  // Evaluation Section
  if (input.evaluation) {
    ensureSpace(35);
    doc.setFillColor(254, 243, 199); // amber-100
    doc.setDrawColor(252, 211, 77); // amber-300
    doc.roundedRect(marginX, y, contentWidth, 32, 2.5, 2.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(146, 64, 14); // amber-800
    doc.text('HISTORICAL EVALUATION & OUTCOME VERIFICATION', marginX + 4, y + 6);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(120, 53, 15);
    doc.text(`Actual Outcome: ${sanitizePdfText(input.evaluation.actualHistoricalOutcome)}`, marginX + 4, y + 12);
    doc.text(`Correctness Score: ${input.evaluation.correctnessScore}%   |   Source Usage: ${input.evaluation.sourceUsageScore}%`, marginX + 4, y + 17.5);
    
    const summaryLines = doc.splitTextToSize(sanitizePdfText(input.evaluation.verdictSummary), contentWidth - 8);
    summaryLines.slice(0, 3).forEach((l: string, idx: number) => {
      doc.text(l, marginX + 4, y + 23 + idx * 4.5);
    });
    y += 38;
  }

  // Footer on all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 13, pageWidth - marginX, pageHeight - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(`CampusAI Research Vault  |  Historical AI Simulator Report  |  Ref: ${refId}`, marginX, pageHeight - 8);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 8, { align: 'right' });
  }

  const filename = `CampusAI_Historical_Simulation_${input.institutionName.replace(/[^a-zA-Z0-9]/g, '_')}_${input.academicSession.replace('/', '-')}.pdf`;
  return { doc, filename, pageCount: totalPages };
};

export const downloadHistoricalResearchPdfReport = (input: HistoricalResearchReportInput): GeneratedPdfResult => {
  const result = generateHistoricalResearchPdfReport(input);
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const blob = result.doc.output('blob');
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = result.filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        if (a.parentNode) a.parentNode.removeChild(a);
        URL.revokeObjectURL(blobUrl);
      }, 1000);
    } catch {
      result.doc.save(result.filename);
    }
  }
  return result;
};

