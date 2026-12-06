import { describe, it, expect } from 'vitest';
import {
  getUniversityGradePoints,
  calculateOlevelTotalPoints,
  resolveFormulaCode,
  calculateCompositeAggregate,
  solveReverseTargetScore,
  validateJambSubjectsDeterministic,
  validateOLevelCreditsDeterministic,
  computeCalibratedAdmissionOutcome,
  buildRuleBasedAdmissionReport,
  GradeSubjectInput,
} from './ruleBasedAdmissionEngine';

const ALL_A1_SCIENCE: GradeSubjectInput[] = [
  { name: 'English Language', grade: 'A1' },
  { name: 'Mathematics', grade: 'A1' },
  { name: 'Physics', grade: 'A1' },
  { name: 'Chemistry', grade: 'A1' },
  { name: 'Biology', grade: 'A1' },
];

const MIXED_SCIENCE: GradeSubjectInput[] = [
  { name: 'English Language', grade: 'B2' },
  { name: 'Mathematics', grade: 'B3' },
  { name: 'Physics', grade: 'C4' },
  { name: 'Chemistry', grade: 'C5' },
  { name: 'Biology', grade: 'C6' },
];

describe('ruleBasedAdmissionEngine', () => {
  describe('getUniversityGradePoints & calculateOlevelTotalPoints', () => {
    it('maps UNILAG A1..C6 on a 20-point scale', () => {
      const config = getUniversityGradePoints('University of Lagos');
      expect(config.maxPoints).toBe(20);
      expect(calculateOlevelTotalPoints(ALL_A1_SCIENCE, 'University of Lagos')).toBe(20);
      // B2(3.6) + B3(3.2) + C4(2.8) + C5(2.4) + C6(2.0) = 14.0
      expect(calculateOlevelTotalPoints(MIXED_SCIENCE, 'University of Lagos')).toBe(14);
    });

    it('maps OAU A1..C6 on a 10-point scale', () => {
      const config = getUniversityGradePoints('Obafemi Awolowo University');
      expect(config.maxPoints).toBe(10);
      expect(calculateOlevelTotalPoints(ALL_A1_SCIENCE, 'OAU')).toBe(10);
    });

    it('maps FUTA 75:25 on a 25-point scale', () => {
      const config = getUniversityGradePoints('Federal University of Technology, Akure');
      expect(config.maxPoints).toBe(25);
      expect(calculateOlevelTotalPoints(ALL_A1_SCIENCE, 'FUTA')).toBe(25);
    });

    it('maps FUOYE on a 30-point scale', () => {
      const config = getUniversityGradePoints('Federal University Oye-Ekiti');
      expect(config.maxPoints).toBe(30);
      expect(calculateOlevelTotalPoints(ALL_A1_SCIENCE, 'FUOYE')).toBe(30);
    });

    it('maps LASU on a 40-point scale', () => {
      const config = getUniversityGradePoints('Lagos State University');
      expect(config.maxPoints).toBe(40);
      expect(calculateOlevelTotalPoints(ALL_A1_SCIENCE, 'LASU')).toBe(40);
    });

    it('maps UI & UNIBEN O-Level points to 0 (prerequisite only)', () => {
      expect(getUniversityGradePoints('University of Ibadan').maxPoints).toBe(0);
      expect(getUniversityGradePoints('University of Benin').maxPoints).toBe(0);
    });
  });

  describe('calculateCompositeAggregate across Nigerian universities', () => {
    it('computes UNILAG 50:30:20 aggregate accurately', () => {
      const res = calculateCompositeAggregate({
        jambScore: 320, // 40.0
        postUtmeScore: 80, // 24.0
        subjects: ALL_A1_SCIENCE, // 20.0
        uniName: 'University of Lagos',
        scoringSystem: { formula: '50:30:20', explanation: '50:30:20', hasJamb: true, hasPostUtme: true, hasOLevel: true, postUtmeMax: 100 },
        sittings: 1,
      });

      expect(res.formulaCode).toBe('50:30:20');
      expect(res.jambContribution).toBe(40);
      expect(res.postUtmeContribution).toBe(24);
      expect(res.olevelContribution).toBe(20);
      expect(res.aggregateScore).toBe(84);
      expect(res.usesPostUtme).toBe(true);
    });

    it('computes UI / UNIBEN 50:50 aggregate accurately without O-Level points', () => {
      const res = calculateCompositeAggregate({
        jambScore: 280, // 35.0
        postUtmeScore: 70, // 35.0
        subjects: ALL_A1_SCIENCE,
        uniName: 'University of Ibadan',
        sittings: 1,
      });

      expect(res.formulaCode).toBe('50:50');
      expect(res.usesOLevel).toBe(false);
      expect(res.usesPostUtme).toBe(true);
      expect(res.aggregateScore).toBe(70);
    });

    it('computes OAU 50:40:10 aggregate for both raw40 and percent100 inputs', () => {
      const raw40 = calculateCompositeAggregate({
        jambScore: 240, // 30.0
        postUtmeScore: 28, // 28.0 / 40
        subjects: ALL_A1_SCIENCE, // 10.0
        uniName: 'Obafemi Awolowo University',
        sittings: 1,
      });
      expect(raw40.formulaCode).toBe('50:40:10');
      expect(raw40.aggregateScore).toBe(68);

      const pct100 = calculateCompositeAggregate({
        jambScore: 240, // 30.0
        postUtmeScore: 70, // (70/100)*40 = 28.0
        subjects: ALL_A1_SCIENCE, // 10.0
        uniName: 'Obafemi Awolowo University',
        sittings: 1,
      });
      expect(pct100.aggregateScore).toBe(68);
    });

    it('computes FUTA 75:25 aggregate without Post-UTME', () => {
      const res = calculateCompositeAggregate({
        jambScore: 280, // 52.5
        postUtmeScore: 0,
        subjects: ALL_A1_SCIENCE, // 25.0
        uniName: 'FUTA',
        sittings: 1,
      });
      expect(res.formulaCode).toBe('futa_75_25');
      expect(res.usesPostUtme).toBe(false);
      expect(res.aggregateScore).toBe(77.5);
    });

    it('computes LAUTECH 80:20 aggregate accurately', () => {
      const res = calculateCompositeAggregate({
        jambScore: 280, // (280/400)*80 = 56.0
        postUtmeScore: 0,
        subjects: ALL_A1_SCIENCE, // 20.0
        uniName: 'LAUTECH',
        sittings: 1,
      });
      expect(res.formulaCode).toBe('lautech_80_20');
      expect(res.usesPostUtme).toBe(false);
      expect(res.aggregateScore).toBe(76);
    });

    it('computes FUOYE 60:30 + sitting bonus (10 for 1 sitting, 6 for 2 sittings)', () => {
      const oneSitting = calculateCompositeAggregate({
        jambScore: 260, // (260/400)*60 = 39
        postUtmeScore: 0,
        subjects: ALL_A1_SCIENCE, // 30
        uniName: 'FUOYE',
        sittings: 1,
      });
      expect(oneSitting.formulaCode).toBe('fuoye');
      expect(oneSitting.sittingBonus).toBe(10);
      expect(oneSitting.aggregateScore).toBe(79);

      const twoSittings = calculateCompositeAggregate({
        jambScore: 260,
        postUtmeScore: 0,
        subjects: ALL_A1_SCIENCE,
        uniName: 'FUOYE',
        sittings: 2,
      });
      expect(twoSittings.sittingBonus).toBe(6);
      expect(twoSittings.aggregateScore).toBe(75);
    });

    it('computes LASU 60:40 and KWASU 70:30 formulas accurately', () => {
      const lasu = calculateCompositeAggregate({
        jambScore: 260, // 39
        postUtmeScore: 0,
        subjects: ALL_A1_SCIENCE, // 40
        uniName: 'Lagos State University',
        sittings: 1,
      });
      expect(lasu.formulaCode).toBe('lasu_60_40');
      expect(lasu.aggregateScore).toBe(79);

      const kwasu = calculateCompositeAggregate({
        jambScore: 240, // (240/400)*70 = 42
        postUtmeScore: 0,
        subjects: ALL_A1_SCIENCE, // (50/50)*30 = 30
        uniName: 'KWASU',
        sittings: 1,
      });
      expect(resolveFormulaCode('KWASU')).toBe('70:30');
      expect(kwasu.aggregateScore).toBe(72);
    });
  });

  describe('solveReverseTargetScore', () => {
    it('solves required JAMB and Post-UTME for 50:30:20 and 50:50', () => {
      const revUnilagPost = solveReverseTargetScore({
        targetAggregate: 75,
        solveFor: 'postUtme',
        jambScore: 280, // 35
        postUtmeScore: 60,
        olevelTotalPoints: 16, // 35 + 16 = 51 -> need 24/30 = 80/100
        uniName: 'University of Lagos',
        scoringSystem: { formula: '50:30:20', explanation: '50:30:20', hasJamb: true, hasPostUtme: true, hasOLevel: true, postUtmeMax: 100 },
        sittings: 1,
      });
      expect(revUnilagPost.valid).toBe(true);
      expect(revUnilagPost.requiredValue).toBe(80);
      expect(revUnilagPost.isAchievable).toBe(true);

      const revUiJamb = solveReverseTargetScore({
        targetAggregate: 70,
        solveFor: 'jamb',
        jambScore: 250,
        postUtmeScore: 70, // 35 -> need 35*8 = 280 JAMB
        olevelTotalPoints: 0,
        uniName: 'University of Ibadan',
        sittings: 1,
      });
      expect(revUiJamb.valid).toBe(true);
      expect(revUiJamb.requiredValue).toBe(280);
      expect(revUiJamb.isAchievable).toBe(true);
    });

    it('returns helpful error when solving Post-UTME for no-Post-UTME schools (FUTA, LAUTECH, FUOYE, LASU)', () => {
      for (const uni of ['FUTA', 'LAUTECH', 'FUOYE', 'LASU']) {
        const res = solveReverseTargetScore({
          targetAggregate: 72,
          solveFor: 'postUtme',
          jambScore: 260,
          postUtmeScore: 0,
          olevelTotalPoints: 20,
          uniName: uni,
          sittings: 1,
        });
        expect(res.valid).toBe(false);
        expect(res.error).toBeTruthy();
      }
    });

    it('solves required JAMB for OAU 50:40:10, FUTA 75:25, FUOYE, and LASU 60:40', () => {
      const futaJamb = solveReverseTargetScore({
        targetAggregate: 70,
        solveFor: 'jamb',
        jambScore: 240,
        postUtmeScore: 0,
        olevelTotalPoints: 25, // (70 - 25) * 400 / 75 = 240
        uniName: 'FUTA',
        sittings: 1,
      });
      expect(futaJamb.valid).toBe(true);
      expect(futaJamb.requiredValue).toBe(240);

      const fuoyeJamb = solveReverseTargetScore({
        targetAggregate: 70,
        solveFor: 'jamb',
        jambScore: 240,
        postUtmeScore: 0,
        olevelTotalPoints: 24, // 70 - 10 sitting - 24 olevel = 36 -> 36 * 400 / 60 = 240
        uniName: 'FUOYE',
        sittings: 1,
      });
      expect(fuoyeJamb.valid).toBe(true);
      expect(fuoyeJamb.requiredValue).toBe(240);
    });
  });

  describe('Deterministic Eligibility Validation', () => {
    it('flags missing compulsory JAMB subjects for Medicine & Law', () => {
      const badMed = validateJambSubjectsDeterministic('Medicine & Surgery', ['Use of English', 'Biology', 'Chemistry', 'Mathematics']);
      expect(badMed.valid).toBe(false);
      expect(badMed.reason).toContain('Physics');

      const badLaw = validateJambSubjectsDeterministic('Law (LL.B)', ['Use of English', 'Government', 'CRS', 'Economics']);
      expect(badLaw.valid).toBe(false);
      expect(badLaw.reason).toContain('Literature');

      const goodMed = validateJambSubjectsDeterministic('Medicine & Surgery', ['Use of English', 'Biology', 'Chemistry', 'Physics']);
      expect(goodMed.valid).toBe(true);
    });

    it('flags failing English or Math O-Level credits', () => {
      const d7Eng: GradeSubjectInput[] = [
        { name: 'English Language', grade: 'D7' },
        { name: 'Mathematics', grade: 'A1' },
        { name: 'Biology', grade: 'B2' },
        { name: 'Chemistry', grade: 'B3' },
        { name: 'Physics', grade: 'C4' },
      ];
      const check = validateOLevelCreditsDeterministic('Computer Science', d7Eng);
      expect(check.valid).toBe(false);
      expect(check.reason).toContain('English');
    });
  });

  describe('Unified Probability & Verdict Consistency', () => {
    it('keeps report.probability, report.recommendation, and report.detailedStrategy strictly identical with zero contradiction', () => {
      const report = buildRuleBasedAdmissionReport({
        uniName: 'University of Lagos',
        courseName: 'Computer Science',
        jambScore: 270,
        postUtmeScore: 68,
        subjects: ALL_A1_SCIENCE,
        jambSubjects: ['Use of English', 'Mathematics', 'Physics', 'Chemistry'],
        stateOfOrigin: 'Ogun',
        scoringSystem: { formula: '50:30:20', explanation: '50:30:20', hasJamb: true, hasPostUtme: true, hasOLevel: true, postUtmeMax: 100 },
        sittings: 1,
      });

      const pctMatchesStrategy = report.detailedStrategy.includes(`**${report.probability}%**`);
      const pctMatchesRecommendation = report.recommendation.includes(`${report.probability}%`);

      expect(report.tierGenerated).toBe('rule_based');
      expect(report.aiEnriched).toBe(false);
      expect(pctMatchesStrategy).toBe(true);
      expect(pctMatchesRecommendation).toBe(true);
      expect(report.eligibility.overallStatus).toBe('eligible');
      expect(report.eligibility.checks).toHaveLength(5);
    });

    it('returns 0% probability when disqualified by UTME floor or bad subject combo', () => {
      const lowJambReport = buildRuleBasedAdmissionReport({
        uniName: 'University of Lagos',
        courseName: 'Medicine & Surgery',
        jambScore: 170, // Below UNILAG 200 floor
        postUtmeScore: 70,
        subjects: ALL_A1_SCIENCE,
        jambSubjects: ['Use of English', 'Biology', 'Chemistry', 'Physics'],
        stateOfOrigin: 'Lagos',
        sittings: 1,
      });

      expect(lowJambReport.probability).toBe(0);
      expect(lowJambReport.scoreBand).toBe('disqualified');
      expect(lowJambReport.eligibility.overallStatus).toBe('not_eligible');
      expect(lowJambReport.detailedStrategy).toContain('0%');
    });

    it('returns 0% when course is flagged not offered at institution', () => {
      const outcome = computeCalibratedAdmissionOutcome({
        aggregateScore: 78,
        cutoffValue: 65,
        university: 'Sample University',
        course: 'Aerospace Robotics',
        quotaLabel: 'National Merit (45%)',
        cutoffYear: '2026/2027',
        isOfficialCutoff: false,
        isDisqualified: true,
        isOffered: false,
        isAwaitingResult: false,
        isPostUtmePending: false,
        usesPostUtme: true,
        jambScore: 280,
        postUtmeScore: 70,
        olevelTotalPoints: 20,
      });

      expect(outcome.probability).toBe(0);
      expect(outcome.verdict).toBe('Course Accreditation Warning');
    });
  });
});
