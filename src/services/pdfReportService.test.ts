import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  buildCombinedReportSnapshot,
  downloadPerformancePdfReport,
  generatePerformancePdfReport,
  sanitizePdfText,
} from './pdfReportService';

describe('pdfReportService', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('sanitizes emojis, arrows, and markdown symbols cleanly for standard PDF fonts', () => {
    const cleaned = sanitizePdfText('🎄 **2027 UTME** → Score ≥ 280 • Target “FUTA” — Pass');
    expect(cleaned).toBe('2027 UTME -> Score >= 280 - Target "FUTA" - Pass');
    expect(cleaned).not.toContain('🎄');
    expect(cleaned).not.toContain('**');
  });

  it('generates a multi-section PDF with CBT results, subject breakdown, and aggregate summary', () => {
    const result = generatePerformancePdfReport({
      studentName: 'Adaeze Okafor',
      studentEmail: 'adaeze@example.com',
      targetInstitution: 'University of Lagos (UNILAG)',
      targetCourse: 'Computer Science',
      targetUtmeScore: 300,
      cbtResult: {
        title: 'Saturday 2027 UTME Live Mock',
        examType: 'JAMB UTME',
        testMode: 'Scheduled Live Mock',
        completedAt: 'Dec 12, 2026',
        score: 296,
        maxScore: 400,
        totalRawScore: 74,
        totalQuestions: 100,
        accuracy: 74,
        timeElapsedSeconds: 2950,
        secondsPerQuestion: 30,
        paceVerdict: 'Fast',
        readinessTier: 'Merit Contender (280+)',
        targetScore: 300,
        targetGap: -4,
        subjectBreakdown: [
          { subjectLabel: 'Use of English', rawScore: 20, totalQuestions: 25, scaledScore: 80, accuracy: 80 },
          { subjectLabel: 'Mathematics', rawScore: 18, totalQuestions: 25, scaledScore: 72, accuracy: 72 },
          { subjectLabel: 'Physics', rawScore: 19, totalQuestions: 25, scaledScore: 76, accuracy: 76 },
          { subjectLabel: 'Chemistry', rawScore: 17, totalQuestions: 25, scaledScore: 68, accuracy: 68 },
        ],
        strongestTopics: [{ topic: 'Calculus', subjectLabel: 'Mathematics', accuracy: 90 }],
        weakestTopics: [{ topic: 'Organic Chemistry', subjectLabel: 'Chemistry', accuracy: 45 }],
      },
      aggregateSummary: {
        institution: 'University of Lagos (UNILAG)',
        course: 'Computer Science',
        jambScore: 296,
        postUtmeScore: 24,
        hasPostUtme: true,
        aggregateScore: 78.5,
        departmentalCutoff: '76.2%',
        admissionProbability: 84,
        confidenceLevel: 'High',
        verdict: 'Strong Merit Contender',
        formulaExplanation: 'UTME/8 (37.0) + Post-UTME (24.0) + O-Level (17.5) = 78.5%.',
        olevelSubjects: [
          { name: 'English Language', grade: 'B2' },
          { name: 'Mathematics', grade: 'A1' },
          { name: 'Physics', grade: 'A1' },
          { name: 'Chemistry', grade: 'B3' },
          { name: 'Further Mathematics', grade: 'B2' },
        ],
      },
      recentCbtTrend: [
        { label: 'Week 49', examType: 'UTME Mock', score: 270, maxScore: 400, accuracy: 68 },
        { label: 'Week 50', examType: 'UTME Mock', score: 296, maxScore: 400, accuracy: 74 },
      ],
    });

    expect(result.filename).toContain('CampusAI_Adaeze_Okafor_CBT_Aggregate_Report_');
    expect(result.filename.endsWith('.pdf')).toBe(true);
    expect(result.pageCount).toBeGreaterThanOrEqual(1);

    const pdfBytes = result.doc.output('arraybuffer');
    expect(pdfBytes.byteLength).toBeGreaterThan(1500);
  });

  it('auto-hydrates missing CBT and aggregate data from localStorage caches', () => {
    localStorage.setItem(
      'campusai_target_config',
      JSON.stringify({ university: 'FUTA', course: 'Software Engineering', score: 290 })
    );
    localStorage.setItem(
      'campusai_last_calculation_result',
      JSON.stringify({
        uniName: 'FUTA',
        courseName: 'Software Engineering',
        jambScore: '284',
        aggregateScore: 76.25,
        aiResult: { verdict: 'Merit Qualified', probability: 88, departmentalCutoff: '72.0%' },
        timestamp: Date.now(),
      })
    );
    localStorage.setItem(
      'campusai_cbt_history_cache',
      JSON.stringify([
        {
          id: 'cbt_1',
          examType: 'jamb',
          score: 284,
          totalRawScore: 71,
          totalQuestions: 100,
          percentage: 71,
          timeElapsedSeconds: 2100,
          formattedDate: 'Dec 12, 2026',
          subjectBreakdown: [{ subjectKey: 'mathematics', subjectLabel: 'Mathematics', score: 20, total: 25 }],
        },
      ])
    );

    const snapshot = buildCombinedReportSnapshot();
    expect(snapshot.targetInstitution).toBe('FUTA');
    expect(snapshot.targetCourse).toBe('Software Engineering');
    expect(snapshot.cbtResult?.score).toBe(284);
    expect(snapshot.aggregateSummary?.aggregateScore).toBe(76.25);
    expect(snapshot.aggregateSummary?.isProjectedEstimate).toBe(false);
    expect(snapshot.recentCbtTrend?.length).toBe(1);
  });

  it('triggers PDF blob download cleanly without throwing in browser environment', () => {
    const createObjSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-pdf');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const res = downloadPerformancePdfReport({
      studentName: 'Test Scholar',
      targetInstitution: 'UI',
      targetCourse: 'Medicine',
    });

    expect(res.filename).toContain('Test_Scholar');
    expect(createObjSpy).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    createObjSpy.mockRestore();
    revokeSpy.mockRestore();
    clickSpy.mockRestore();
  });
});
