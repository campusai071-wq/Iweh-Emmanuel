import { OLevelGrade, ScoringSystem } from '../types';
import { UNIVERSITIES_DB } from '../data/universityData';
import {
  getOfficialInstitutionCutoff,
  getOfficialInstitutionProgrammes,
  OfficialCutoffResult,
} from './officialCutoffProvider';
import { evaluateCandidateQuota } from './quotaMapping';

export interface GradeSubjectInput {
  name: string;
  grade: OLevelGrade | string;
}

export interface CompositeCalculationInput {
  jambScore: number;
  postUtmeScore: number;
  subjects: GradeSubjectInput[];
  uniName: string;
  scoringSystem?: ScoringSystem | null;
  oauScale?: 'raw40' | 'percent100';
  sittings?: number;
  isDirectEntry?: boolean;
  dePoints?: number;
  isPostUtmePending?: boolean;
  olevelTotalOverride?: number;
}

export interface CompositeCalculationResult {
  aggregateScore: number;
  jambContribution: number;
  postUtmeContribution: number;
  olevelContribution: number;
  olevelTotalPoints: number;
  olevelMaxPoints: number;
  sittingBonus: number;
  sittingPenalty: number;
  usesPostUtme: boolean;
  usesOLevel: boolean;
  formulaCode: string;
  formulaExplanation: string;
  stepsBreakdown: Array<{ label: string; formula: string; value: number; unit: string }>;
}

export interface EligibilityCheckItem {
  id: 'jamb_minimum' | 'jamb_subjects' | 'olevel_credits' | 'course_accredited' | 'sittings_policy';
  label: string;
  passed: boolean;
  severity: 'pass' | 'warning' | 'disqualified';
  detail: string;
}

export interface DiagnosticInsight {
  title: string;
  detail: string;
}

export type ScoreBand =
  | 'very_strong'
  | 'strong'
  | 'marginal_pass'
  | 'borderline'
  | 'moderate_deficit'
  | 'significant_deficit'
  | 'disqualified';

export interface AlternativeRecommendation {
  name: string;
  matchPercentage: string;
  reasoning: string;
}

export interface ReverseTargetResult {
  valid: boolean;
  error?: string;
  solvedVar?: string;
  requiredValue?: number;
  maxLimit?: number;
  minLimit?: number;
  formulaText?: string;
  isAchievable?: boolean;
  details?: string;
}

export interface RuleBasedAdmissionReport {
  predictionId: string;
  tierGenerated: 'rule_based';
  university: string;
  course: string;
  stateOfOrigin: string;
  isOffered: boolean;
  calculation: CompositeCalculationResult;
  departmentalCutoff: string;
  cutoff: string;
  cutoffValue: number;
  institutionalCutoff: string;
  cutoffIsOfficial: boolean;
  cutoffType: 'official_departmental_cutoff' | 'estimated_benchmark';
  cutoffSource: string;
  cutoffYear: string;
  cutoffQuotaUsed: string;
  quotaPool: 'merit' | 'catchment' | 'elds';
  scoreDiff: number;
  scoreBand: ScoreBand;
  probability: number;
  verdict: string;
  reliability: 'High' | 'Medium' | 'Low';
  predictionConfidenceInterval: string;
  eligibility: {
    overallStatus: 'eligible' | 'conditional' | 'not_eligible';
    checks: EligibilityCheckItem[];
    subjectCombinationValidation: { valid: boolean; reason: string };
  };
  subjectCombinationValidation: { valid: boolean; reason: string };
  diagnosticStrengths: DiagnosticInsight[];
  diagnosticRisks: DiagnosticInsight[];
  strengths: string[];
  riskFactors: string[];
  scoreBreakdown: Array<{ factor: string; impact: string }>;
  detailedStrategy: string;
  recommendation: string;
  actionChecklist: Array<{ id: string; title: string; desc: string; link?: string; linkLabel?: string }>;
  alternatives: AlternativeRecommendation[];
  fresherBudget: string;
  sourcesCited: string[];
  reverseTargets: {
    targetBenchmark: number;
    requiredJamb?: ReverseTargetResult;
    requiredPostUtme?: ReverseTargetResult;
  };
  mathBreakdown: string;
  aiEnriched: boolean;
}

export const getUniversityGradePoints = (uniName: string): {
  gradeMap: Record<OLevelGrade, number>;
  maxPoints: number;
  styleDesc: string;
} => {
  const normalized = (uniName || '').toLowerCase();

  if (normalized.includes('futa') || (normalized.includes('technology') && normalized.includes('akure'))) {
    return {
      gradeMap: { A1: 5.0, B2: 4.0, B3: 3.0, C4: 2.0, C5: 1.0, C6: 1.0, D7: 0, E8: 0, F9: 0 },
      maxPoints: 25,
      styleDesc: "FUTA 75:25 O'Level scale (A1=5.0, B2=4.0, B3=3.0, C4=2.0, C5=1.0, C6=1.0; max 25 points)",
    };
  }

  if (normalized.includes('fuoye') || normalized.includes('oye-ekiti') || normalized.includes('oye ekiti')) {
    return {
      gradeMap: { A1: 6.0, B2: 5.0, B3: 4.0, C4: 3.0, C5: 2.0, C6: 1.0, D7: 0, E8: 0, F9: 0 },
      maxPoints: 30,
      styleDesc: "FUOYE O'Level scale (A1=6, B2=5, B3=4, C4=3, C5=2, C6=1; max 30 points)",
    };
  }

  if (normalized.includes('lasu') || normalized.includes('lagos state')) {
    return {
      gradeMap: { A1: 8, B2: 7, B3: 6, C4: 5, C5: 4, C6: 3, D7: 0, E8: 0, F9: 0 },
      maxPoints: 40,
      styleDesc: "LASU O'Level scale (A1=8, B2=7, B3=6, C4=5, C5=4, C6=3; max 40 points)",
    };
  }

  if (normalized.includes('lautech') || normalized.includes('ladoke')) {
    return {
      gradeMap: { A1: 4.0, B2: 3.6, B3: 3.2, C4: 2.8, C5: 2.4, C6: 2.0, D7: 0, E8: 0, F9: 0 },
      maxPoints: 20,
      styleDesc: "LAUTECH 80:20 O'Level scale (A1=4.0 down to C6=2.0; max 20 points)",
    };
  }

  if (normalized.includes('lagos') || normalized.includes('unilag') || normalized.includes('ilorin') || normalized.includes('unilorin')) {
    return {
      gradeMap: { A1: 4.0, B2: 3.6, B3: 3.2, C4: 2.8, C5: 2.4, C6: 2.0, D7: 0, E8: 0, F9: 0 },
      maxPoints: 20,
      styleDesc: "20-Point O'Level scale (A1=4.0, B2=3.6, B3=3.2, C4=2.8, C5=2.4, C6=2.0)",
    };
  }

  if (normalized.includes('awolowo') || normalized.includes('oau')) {
    return {
      gradeMap: { A1: 2.0, B2: 1.8, B3: 1.6, C4: 1.4, C5: 1.2, C6: 1.0, D7: 0, E8: 0, F9: 0 },
      maxPoints: 10,
      styleDesc: "OAU 10-Point O'Level scale (A1=2.0 down to C6=1.0; max 10 points)",
    };
  }

  if (
    normalized.includes('ibadan') ||
    normalized === 'ui' ||
    normalized.includes('nigeria') ||
    normalized.includes('unn') ||
    normalized.includes('benin') ||
    normalized.includes('uniben') ||
    normalized.includes('port harcourt') ||
    normalized.includes('uniport') ||
    normalized.includes('uyo') ||
    normalized.includes('uniuyo')
  ) {
    return {
      gradeMap: { A1: 0, B2: 0, B3: 0, C4: 0, C5: 0, C6: 0, D7: 0, E8: 0, F9: 0 },
      maxPoints: 0,
      styleDesc: "Admission prerequisite only (O'Level grades not added to aggregate)",
    };
  }

  return {
    gradeMap: { A1: 10, B2: 9, B3: 8, C4: 7, C5: 6, C6: 5, D7: 0, E8: 0, F9: 0 },
    maxPoints: 50,
    styleDesc: "Standard 50-Point O'Level scale (A1=10, B2=9, B3=8, C4=7, C5=6, C6=5)",
  };
};

export const calculateOlevelTotalPoints = (subjects: GradeSubjectInput[], uniName: string): number => {
  const { gradeMap } = getUniversityGradePoints(uniName);
  const safeGrade = (g?: string): OLevelGrade => {
    const up = String(g || 'F9').toUpperCase().trim() as OLevelGrade;
    return up in gradeMap ? up : 'F9';
  };
  const english = safeGrade(subjects.find(s => (s.name || '').toLowerCase().includes('english'))?.grade);
  const math = safeGrade(subjects.find(s => (s.name || '').toLowerCase().includes('math'))?.grade);
  const others = subjects
    .filter(s => !(s.name || '').toLowerCase().includes('english') && !(s.name || '').toLowerCase().includes('math'))
    .sort((a, b) => (gradeMap[safeGrade(b.grade)] || 0) - (gradeMap[safeGrade(a.grade)] || 0))
    .slice(0, 3);

  const sum =
    (gradeMap[english] || 0) +
    (gradeMap[math] || 0) +
    others.reduce((acc, s) => acc + (gradeMap[safeGrade(s.grade)] || 0), 0);

  return parseFloat(sum.toFixed(2));
};

export const resolveFormulaCode = (uniName: string, system?: ScoringSystem | null): string => {
  const normalizedUni = (uniName || '').toLowerCase();
  const desc = (system?.explanation || '').toLowerCase();
  const formula = (system?.formula || '').toLowerCase();

  if (formula === 'futa_75_25' || normalizedUni.includes('futa') || (normalizedUni.includes('technology') && normalizedUni.includes('akure')) || desc.includes('75:25')) {
    return 'futa_75_25';
  }
  if (formula === 'fuoye' || normalizedUni.includes('fuoye') || normalizedUni.includes('oye-ekiti') || normalizedUni.includes('oye ekiti')) {
    return 'fuoye';
  }
  if (formula === 'lautech_80_20' || normalizedUni.includes('lautech') || normalizedUni.includes('ladoke') || desc.includes('80:20')) {
    return 'lautech_80_20';
  }
  if (formula === 'lasu_60_40' || normalizedUni.includes('lasu') || normalizedUni.includes('lagos state') || desc.includes('60:40')) {
    return 'lasu_60_40';
  }
  if (formula === 'lasu_point_based') {
    return 'lasu_point_based';
  }
  if (formula === '70:30' || formula === '70_30' || desc.includes('70:30') || normalizedUni.includes('kwasu')) {
    return '70:30';
  }
  if (formula === '50:40:10' || desc.includes('50:40:10') || normalizedUni.includes('awolowo') || normalizedUni.includes('oau')) {
    return '50:40:10';
  }
  if (formula === '50:20:30' || desc.includes('50:20:30')) {
    return '50:20:30';
  }
  if (formula === '50:50' || desc.includes('50:50') || normalizedUni.includes('ibadan') || normalizedUni === 'ui' || normalizedUni.includes('uniben') || normalizedUni.includes('benin') || normalizedUni.includes('uniport')) {
    return '50:50';
  }
  if (formula === 'pure_jamb' || desc.includes('pure_jamb') || desc.includes('jamb / 4')) {
    return 'pure_jamb';
  }
  if (formula === '50:30:20' || desc.includes('50:30:20')) {
    return '50:30:20';
  }
  if (desc.includes('point-based') || system?.hasPostUtme === false) {
    return 'point_based';
  }
  return system ? '50:30:20' : '50:50';
};

export const calculateCompositeAggregate = (input: CompositeCalculationInput): CompositeCalculationResult => {
  const {
    jambScore,
    postUtmeScore,
    subjects,
    uniName,
    scoringSystem,
    sittings = 1,
    isDirectEntry = false,
    dePoints = 12,
    olevelTotalOverride,
  } = input;

  const { maxPoints } = getUniversityGradePoints(uniName);
  const olevelTotalPoints =
    typeof olevelTotalOverride === 'number'
      ? olevelTotalOverride
      : calculateOlevelTotalPoints(subjects || [], uniName);

  const formulaCode = resolveFormulaCode(uniName, scoringSystem);
  const jambVal = Math.min(400, Math.max(0, Number(jambScore) || 0));
  const rawPost = Math.max(0, Number(postUtmeScore) || 0);

  let jambContribution = 0;
  let postUtmeContribution = 0;
  let olevelContribution = 0;
  let sittingBonus = 0;
  let sittingPenalty = 0;
  let usesPostUtme = true;
  let usesOLevel = true;
  const stepsBreakdown: CompositeCalculationResult['stepsBreakdown'] = [];

  if (isDirectEntry) {
    usesPostUtme = true;
    usesOLevel = true;
    jambContribution = Math.min(50, (Math.max(0, dePoints) / 15) * 50);
    postUtmeContribution = (Math.min(40, rawPost) / 40) * 30;
    olevelContribution = Math.min(20, olevelTotalPoints);
    if (sittings > 1) sittingPenalty = 2;
    stepsBreakdown.push(
      { label: 'Direct Entry Points', formula: `(${dePoints} / 15) × 50`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
      { label: 'Screening Score', formula: `(${rawPost} / 40) × 30`, value: parseFloat(postUtmeContribution.toFixed(2)), unit: 'pts' },
      { label: "O'Level Weight", formula: `Best 5 required grades`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
    );
  } else {
    switch (formulaCode) {
      case 'fuoye': {
        usesPostUtme = false;
        usesOLevel = true;
        jambContribution = (jambVal / 400) * 60;
        olevelContribution = Math.min(30, olevelTotalPoints);
        sittingBonus = sittings === 1 ? 10 : 6;
        stepsBreakdown.push(
          { label: 'UTME (60%)', formula: `(${jambVal} / 400) × 60`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (30%)", formula: `Best 5 grades summed`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' },
          { label: 'Sitting Bonus', formula: sittings === 1 ? '1 Sitting' : '2 Sittings', value: sittingBonus, unit: 'pts' }
        );
        break;
      }
      case 'futa_75_25': {
        usesPostUtme = false;
        usesOLevel = true;
        jambContribution = (jambVal / 400) * 75;
        olevelContribution = Math.min(25, olevelTotalPoints);
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (75%)', formula: `(${jambVal} / 400) × 75`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (25%)", formula: `Sum of 5 core subjects (max 25)`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case 'lautech_80_20': {
        usesPostUtme = false;
        usesOLevel = true;
        jambContribution = (jambVal / 400) * 80;
        olevelContribution = Math.min(20, olevelTotalPoints);
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (80%)', formula: `(${jambVal} / 400) × 80`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (20%)", formula: `Best 5 grades (max 20)`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case 'lasu_60_40': {
        usesPostUtme = false;
        usesOLevel = true;
        jambContribution = (jambVal / 400) * 60;
        olevelContribution = Math.min(40, olevelTotalPoints);
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (60%)', formula: `(${jambVal} / 400) × 60`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (40%)", formula: `Best 5 grades (A1=8 ... C6=3)`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case '70:30': {
        usesPostUtme = false;
        usesOLevel = true;
        jambContribution = (jambVal / 400) * 70;
        olevelContribution = (olevelTotalPoints / 50) * 30;
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (70%)', formula: `(${jambVal} / 400) × 70`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (30%)", formula: `(${olevelTotalPoints.toFixed(1)} / 50) × 30`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case '50:40:10': {
        usesPostUtme = true;
        usesOLevel = true;
        jambContribution = jambVal / 8;
        postUtmeContribution = rawPost > 40 ? (Math.min(100, rawPost) / 100) * 40 : Math.min(40, rawPost);
        olevelContribution = Math.min(10, olevelTotalPoints);
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (50%)', formula: `${jambVal} / 8`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: 'Post-UTME (40%)', formula: `Direct out of 40 marks`, value: parseFloat(postUtmeContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (10%)", formula: `Best 5 grades (max 10)`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case '50:20:30': {
        usesPostUtme = true;
        usesOLevel = true;
        jambContribution = (jambVal / 400) * 50;
        postUtmeContribution = (Math.min(100, rawPost) / 100) * 20;
        olevelContribution = (olevelTotalPoints / 50) * 30;
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (50%)', formula: `(${jambVal} / 400) × 50`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: 'Post-UTME (20%)', formula: `(${rawPost} / 100) × 20`, value: parseFloat(postUtmeContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level (30%)", formula: `(${olevelTotalPoints.toFixed(1)} / 50) × 30`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case '50:50': {
        usesPostUtme = true;
        usesOLevel = false;
        jambContribution = jambVal / 8;
        postUtmeContribution = Math.min(100, rawPost) / 2;
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (50%)', formula: `${jambVal} / 8`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: 'Post-UTME (50%)', formula: `${rawPost} / 2`, value: parseFloat(postUtmeContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case 'lasu_point_based':
      case 'point_based': {
        usesPostUtme = false;
        usesOLevel = true;
        jambContribution = jambVal / 8;
        olevelContribution = olevelTotalPoints;
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME Weight', formula: `${jambVal} / 8`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          { label: "O'Level Weight", formula: `Best 5 grades`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }
        );
        break;
      }
      case 'pure_jamb': {
        usesPostUtme = false;
        usesOLevel = false;
        jambContribution = jambVal / 4;
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push({ label: 'UTME (100%)', formula: `${jambVal} / 4`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' });
        break;
      }
      case '50:30:20':
      default: {
        usesPostUtme = scoringSystem?.hasPostUtme !== false;
        usesOLevel = scoringSystem?.hasOLevel !== false;
        jambContribution = (jambVal / 400) * 50;
        postUtmeContribution = usesPostUtme ? (Math.min(100, rawPost) / 100) * 30 : 0;
        olevelContribution = usesOLevel ? Math.min(20, maxPoints === 50 ? (olevelTotalPoints / 50) * 20 : olevelTotalPoints) : 0;
        if (sittings > 1) sittingPenalty = 2;
        stepsBreakdown.push(
          { label: 'UTME (50%)', formula: `(${jambVal} / 400) × 50`, value: parseFloat(jambContribution.toFixed(2)), unit: 'pts' },
          ...(usesPostUtme
            ? [{ label: 'Post-UTME (30%)', formula: `(${rawPost} / 100) × 30`, value: parseFloat(postUtmeContribution.toFixed(2)), unit: 'pts' }]
            : []),
          ...(usesOLevel
            ? [{ label: "O'Level (20%)", formula: `Best 5 subjects`, value: parseFloat(olevelContribution.toFixed(2)), unit: 'pts' }]
            : [])
        );
        break;
      }
    }
  }

  const rawTotal = jambContribution + postUtmeContribution + olevelContribution + sittingBonus - sittingPenalty;
  const aggregateScore = parseFloat(Math.min(100, Math.max(0, rawTotal)).toFixed(2));
  const formulaExplanation =
    scoringSystem?.explanation ||
    stepsBreakdown.map(s => `${s.label}: ${s.value}`).join(' + ');

  return {
    aggregateScore,
    jambContribution: parseFloat(jambContribution.toFixed(2)),
    postUtmeContribution: parseFloat(postUtmeContribution.toFixed(2)),
    olevelContribution: parseFloat(olevelContribution.toFixed(2)),
    olevelTotalPoints,
    olevelMaxPoints: maxPoints,
    sittingBonus,
    sittingPenalty,
    usesPostUtme,
    usesOLevel,
    formulaCode,
    formulaExplanation,
    stepsBreakdown,
  };
};

export const solveReverseTargetScore = (params: {
  targetAggregate: number;
  solveFor: 'jamb' | 'postUtme';
  jambScore: number;
  postUtmeScore: number;
  olevelTotalPoints: number;
  uniName: string;
  scoringSystem?: ScoringSystem | null;
  sittings?: number;
}): ReverseTargetResult => {
  const { targetAggregate, solveFor, jambScore, postUtmeScore, olevelTotalPoints, uniName, scoringSystem, sittings = 1 } = params;
  if (isNaN(targetAggregate) || targetAggregate <= 0 || targetAggregate > 100) {
    return { valid: false, error: 'Please enter a valid target aggregate between 1 and 100.' };
  }

  const formulaCode = resolveFormulaCode(uniName, scoringSystem);
  const currentJamb = Math.min(400, Math.max(0, jambScore || 200));
  const currentPost = Math.max(0, postUtmeScore || 50);
  const penalty = formulaCode === 'fuoye' ? (sittings === 1 ? -10 : -6) : sittings > 1 ? 2 : 0;
  const adjustedTarget = targetAggregate + penalty;

  if (formulaCode === 'futa_75_25') {
    if (solveFor === 'postUtme') {
      return {
        valid: false,
        error: `${uniName} uses the 75:25 UTME + O'Level point screening model without a Post-UTME exam. Switch to solving for UTME Score.`,
      };
    }
    const reqJamb = Math.round((adjustedTarget - olevelTotalPoints) * (400 / 75));
    return {
      valid: true,
      solvedVar: 'JAMB UTME Score',
      requiredValue: reqJamb,
      minLimit: 100,
      maxLimit: 400,
      formulaText: `JAMB = (Target - O'Level Pts) × (400 / 75)`,
      isAchievable: reqJamb >= 100 && reqJamb <= 400,
      details: `To reach ${targetAggregate.toFixed(1)}% with ${olevelTotalPoints.toFixed(1)}/25 O'Level points, you need JAMB ${Math.max(100, reqJamb)}/400.`,
    };
  }

  if (formulaCode === 'lautech_80_20') {
    if (solveFor === 'postUtme') {
      return {
        valid: false,
        error: `${uniName} uses an 80:20 UTME + O'Level point formula without a separate CBT exam. Solve for UTME Score instead.`,
      };
    }
    const reqJamb = Math.round((adjustedTarget - olevelTotalPoints) * (400 / 80));
    return {
      valid: true,
      solvedVar: 'JAMB UTME Score',
      requiredValue: reqJamb,
      minLimit: 100,
      maxLimit: 400,
      formulaText: `JAMB = (Target - O'Level Pts) × 5`,
      isAchievable: reqJamb >= 100 && reqJamb <= 400,
      details: `To reach ${targetAggregate.toFixed(1)}% at LAUTECH with ${olevelTotalPoints.toFixed(1)}/20 O'Level points, you need JAMB ${Math.max(100, reqJamb)}/400.`,
    };
  }

  if (formulaCode === 'fuoye') {
    if (solveFor === 'postUtme') {
      return {
        valid: false,
        error: `FUOYE uses UTME (60%) + O'Level (30%) + Sitting Bonus (10%). Solve for UTME Score instead.`,
      };
    }
    const reqJamb = Math.round((adjustedTarget - olevelTotalPoints) * (400 / 60));
    return {
      valid: true,
      solvedVar: 'JAMB UTME Score',
      requiredValue: reqJamb,
      minLimit: 100,
      maxLimit: 400,
      formulaText: `JAMB = (Target - O'Level - Sitting Bonus) × (400 / 60)`,
      isAchievable: reqJamb >= 100 && reqJamb <= 400,
      details: `With ${olevelTotalPoints.toFixed(1)}/30 O'Level points and ${sittings === 1 ? '10' : '6'} sitting pts, hitting ${targetAggregate.toFixed(1)}% requires JAMB ${Math.max(100, reqJamb)}/400.`,
    };
  }

  if (formulaCode === 'lasu_60_40' || formulaCode === '70:30' || formulaCode === 'lasu_point_based' || formulaCode === 'pure_jamb') {
    if (solveFor === 'postUtme') {
      return {
        valid: false,
        error: `${uniName} does not weight a Post-UTME exam score into this aggregate formula. Switch to solving for UTME Score.`,
      };
    }
    let reqJamb = 0;
    if (formulaCode === 'lasu_60_40') reqJamb = Math.round((adjustedTarget - olevelTotalPoints) * (400 / 60));
    else if (formulaCode === '70:30') reqJamb = Math.round((adjustedTarget - (olevelTotalPoints / 50) * 30) * (400 / 70));
    else if (formulaCode === 'lasu_point_based') reqJamb = Math.round((adjustedTarget - olevelTotalPoints) * 8);
    else reqJamb = Math.round(adjustedTarget * 4);
    return {
      valid: true,
      solvedVar: 'JAMB UTME Score',
      requiredValue: reqJamb,
      minLimit: 100,
      maxLimit: 400,
      formulaText: `Solved using ${uniName} aggregate weighting`,
      isAchievable: reqJamb >= 100 && reqJamb <= 400,
      details: `To achieve ${targetAggregate.toFixed(1)}% with your current O'Level grades, aim for at least ${Math.max(100, reqJamb)}/400 in UTME.`,
    };
  }

  if (formulaCode === '50:50') {
    if (solveFor === 'jamb') {
      const reqJamb = Math.round((adjustedTarget - currentPost / 2) * 8);
      return {
        valid: true,
        solvedVar: 'JAMB UTME Score',
        requiredValue: reqJamb,
        minLimit: 100,
        maxLimit: 400,
        formulaText: 'JAMB = (Target - Post-UTME/2) × 8',
        isAchievable: reqJamb >= 100 && reqJamb <= 400,
        details: `With Post-UTME ${currentPost}/100, you need JAMB ${Math.max(100, reqJamb)}/400 to hit ${targetAggregate.toFixed(1)}%.`,
      };
    }
    const reqPost = parseFloat(((adjustedTarget - currentJamb / 8) * 2).toFixed(1));
    return {
      valid: true,
      solvedVar: 'Post-UTME Score',
      requiredValue: reqPost,
      minLimit: 0,
      maxLimit: 100,
      formulaText: 'Post-UTME = (Target - JAMB/8) × 2',
      isAchievable: reqPost >= 0 && reqPost <= 100,
      details: `With JAMB ${currentJamb}/400, you need ${Math.max(0, reqPost)}/100 in Post-UTME to reach ${targetAggregate.toFixed(1)}%.`,
    };
  }

  if (formulaCode === '50:40:10') {
    const olevelCapped = Math.min(10, olevelTotalPoints);
    if (solveFor === 'jamb') {
      const postPts = currentPost > 40 ? (currentPost / 100) * 40 : currentPost;
      const reqJamb = Math.round((adjustedTarget - postPts - olevelCapped) * 8);
      return {
        valid: true,
        solvedVar: 'JAMB UTME Score',
        requiredValue: reqJamb,
        minLimit: 100,
        maxLimit: 400,
        formulaText: "JAMB = (Target - Post-UTME/40 - O'Level) × 8",
        isAchievable: reqJamb >= 100 && reqJamb <= 400,
        details: `With O'Level ${olevelCapped.toFixed(1)}/10 and Post-UTME ${postPts.toFixed(1)}/40, you need JAMB ${Math.max(100, reqJamb)}/400.`,
      };
    }
    const reqPost = parseFloat((adjustedTarget - currentJamb / 8 - olevelCapped).toFixed(1));
    return {
      valid: true,
      solvedVar: 'Post-UTME Score (out of 40)',
      requiredValue: reqPost,
      minLimit: 0,
      maxLimit: 40,
      formulaText: "Post-UTME (/40) = Target - JAMB/8 - O'Level",
      isAchievable: reqPost >= 0 && reqPost <= 40,
      details: `With JAMB ${currentJamb}/400 and O'Level ${olevelCapped.toFixed(1)}/10, aim for ${Math.max(0, reqPost)}/40 (${Math.min(100, Math.max(0, (reqPost / 40) * 100)).toFixed(0)}%) on Post-UTME.`,
    };
  }

  // 50:30:20 or 50:20:30 default
  const is502030 = formulaCode === '50:20:30';
  const postWeight = is502030 ? 20 : 30;
  const olevelScaled = is502030 ? (olevelTotalPoints / 50) * 30 : Math.min(20, olevelTotalPoints);

  if (solveFor === 'jamb') {
    const reqJamb = Math.round((adjustedTarget - (currentPost / 100) * postWeight - olevelScaled) * (400 / 50));
    return {
      valid: true,
      solvedVar: 'JAMB UTME Score',
      requiredValue: reqJamb,
      minLimit: 100,
      maxLimit: 400,
      formulaText: `JAMB = (Target - Post-UTME Weight - O'Level Weight) × 8`,
      isAchievable: reqJamb >= 100 && reqJamb <= 400,
      details: `Given Post-UTME ${currentPost}/100 and O'Level ${olevelScaled.toFixed(1)} pts, you need JAMB ${Math.max(100, reqJamb)}/400.`,
    };
  }
  const reqPost = parseFloat((((adjustedTarget - (currentJamb / 400) * 50 - olevelScaled) * 100) / postWeight).toFixed(1));
  return {
    valid: true,
    solvedVar: 'Post-UTME Score',
    requiredValue: reqPost,
    minLimit: 0,
    maxLimit: 100,
    formulaText: `Post-UTME = ((Target - JAMB Weight - O'Level Weight) × 100) / ${postWeight}`,
    isAchievable: reqPost >= 0 && reqPost <= 100,
    details: `With JAMB ${currentJamb}/400 and O'Level ${olevelScaled.toFixed(1)} pts, target ${Math.max(0, reqPost)}/100 in Post-UTME.`,
  };
};

export const estimateHistoricalCourseCutoff = (uniName: string, courseName: string, isCatchment: boolean, isELDS: boolean): { cutoff: number; institutionalUtmeFloor: string } => {
  const n = (uniName || '').toLowerCase();
  const c = (courseName || '').toLowerCase();

  const isTopFederal = ['lagos', 'unilag', 'ibadan', 'awolowo', 'oau', 'nsukka', 'nigeria', 'benin', 'uniben', 'ilorin'].some(k => n.includes(k));
  const isPolyOrCoe = n.includes('polytechnic') || n.includes('yabatech') || n.includes('college of education') || n.includes('eaued');

  let base = 58.0;
  if (['medicine', 'mbbs', 'surgery', 'dentistry', 'nursing', 'pharmacy'].some(k => c.includes(k))) {
    base = isTopFederal ? 78.0 : 73.5;
  } else if (['law', 'll.b', 'computer science', 'software engineer', 'cyber', 'data science', 'electrical', 'mechanical', 'civil', 'petroleum', 'architecture', 'physiotherapy', 'medical lab', 'radiography'].some(k => c.includes(k))) {
    base = isTopFederal ? 70.0 : isPolyOrCoe ? 56.0 : 64.5;
  } else if (['accounting', 'economics', 'mass comm', 'biochemistry', 'microbiology', 'engineer', 'finance', 'business admin'].some(k => c.includes(k))) {
    base = isTopFederal ? 64.0 : isPolyOrCoe ? 52.0 : 58.5;
  } else {
    base = isTopFederal ? 57.0 : isPolyOrCoe ? 46.0 : 53.0;
  }

  const quotaDiscount = isELDS ? 3.5 : isCatchment ? 2.0 : 0;
  const adjusted = parseFloat(Math.max(40, base - quotaDiscount).toFixed(2));
  const institutionalUtmeFloor = isPolyOrCoe ? '120 - 150' : isTopFederal ? '200' : '160 - 180';

  return { cutoff: adjusted, institutionalUtmeFloor };
};

export const getJambMinimumCutoffForInstitution = (uniName: string, category?: string): number => {
  const n = (uniName || '').toLowerCase();
  if (n.includes('akure') || n.includes('futa')) return 180;
  if (['lagos', 'unilag', 'ibadan', 'awolowo', 'oau', 'benin', 'ilorin', 'nsukka', 'nigeria'].some(k => n.includes(k))) return 200;
  if (['lasu', 'lagos state', 'lautech', 'port harcourt', 'uniport', 'abu', 'futo', 'futminna', 'unizik', 'uniuyo', 'unical', 'fuoye', 'delsu'].some(k => n.includes(k))) return 160;
  if (category === 'Polytechnic' || category === 'COE' || n.includes('polytechnic') || n.includes('college of education') || n.includes('yabatech')) return 100;
  return 140;
};

export const validateJambSubjectsDeterministic = (courseName: string, subjects: string[]): { valid: boolean; reason: string } => {
  if (!courseName || !subjects || subjects.length === 0) {
    return { valid: true, reason: 'Standard UTME subject group selected.' };
  }
  const c = courseName.toLowerCase();
  const subList = subjects.map(s => String(s || '').toLowerCase());
  const has = (kw: string) => subList.some(s => s.includes(kw));

  if (['medicine', 'mbbs', 'dentistry', 'nursing', 'pharmacy', 'medical lab', 'radiography', 'physiotherapy', 'anatomy', 'physiology', 'veterinary'].some(k => c.includes(k))) {
    const missing: string[] = [];
    if (!has('bio') && !has('life')) missing.push('Biology');
    if (!has('chem')) missing.push('Chemistry');
    if (!has('phy')) missing.push('Physics');
    if (missing.length > 0) return { valid: false, reason: `${missing.join(', ')} compulsory in JAMB for ${courseName}.` };
  }
  if (c.includes('engineer')) {
    const missing: string[] = [];
    if (!has('math')) missing.push('Mathematics');
    if (!has('phy')) missing.push('Physics');
    if (!has('chem')) missing.push('Chemistry');
    if (missing.length > 0) return { valid: false, reason: `${missing.join(', ')} compulsory in JAMB for Engineering.` };
  }
  if (['computer science', 'cyber', 'software', 'data science', 'information tech'].some(k => c.includes(k))) {
    const missing: string[] = [];
    if (!has('math')) missing.push('Mathematics');
    if (!has('phy')) missing.push('Physics');
    if (missing.length > 0) return { valid: false, reason: `${missing.join(', ')} required in JAMB for Computing disciplines.` };
  }
  if (c.includes('economics') && !c.includes('home')) {
    const missing: string[] = [];
    if (!has('math')) missing.push('Mathematics');
    if (!has('econ')) missing.push('Economics');
    if (missing.length > 0) return { valid: false, reason: `${missing.join(', ')} compulsory in JAMB for Economics.` };
  }
  if (c.includes('law') || c.includes('ll.b') || c.includes('jurisprudence')) {
    if (!has('literat') && !has('lit in eng')) return { valid: false, reason: 'Literature-in-English is compulsory in JAMB for Law (LL.B).' };
  }
  if (['accounting', 'accountancy', 'banking', 'finance', 'business admin'].some(k => c.includes(k))) {
    if (!has('math')) return { valid: false, reason: `Mathematics is compulsory in JAMB for ${courseName}.` };
    if (!has('econ') && !has('commerce') && !has('account')) return { valid: false, reason: `Economics or Commerce is required in JAMB for ${courseName}.` };
  }
  if (['political', 'international relation', 'public admin'].some(k => c.includes(k))) {
    if (!has('govt') && !has('government') && !has('history')) return { valid: false, reason: `Government or History is compulsory in JAMB for ${courseName}.` };
  }
  return { valid: true, reason: `JAMB UTME subject combination satisfies standard requirements for ${courseName}.` };
};

export const validateOLevelCreditsDeterministic = (courseName: string, subjects: GradeSubjectInput[]): { valid: boolean; reason: string } => {
  if (!courseName || !subjects || subjects.length === 0) {
    return { valid: true, reason: "O'Level credits align with entry standards." };
  }
  const failing = ['D7', 'E8', 'F9'];
  const isFail = (g?: string) => !g || failing.includes(g.trim().toUpperCase());
  const getGrade = (kw: string) => subjects.find(s => (s.name || '').toLowerCase().includes(kw))?.grade;

  const english = getGrade('english');
  if (!english || isFail(english)) {
    return { valid: false, reason: `Credit pass (A1-C6) in English Language is mandatory across Nigerian tertiary institutions (current: ${english || 'missing'}).` };
  }

  const c = courseName.toLowerCase();
  const artOnly = ['theatre', 'dramatic', 'music', 'fine art', 'history', 'philosophy', 'religious', 'linguistics', 'french', 'yoruba', 'igbo', 'hausa'].some(k => c.includes(k));
  const math = getGrade('math');
  if (!artOnly && (!math || isFail(math))) {
    return { valid: false, reason: `Credit pass (A1-C6) in Mathematics is required for ${courseName} (current: ${math || 'missing'}).` };
  }

  if (['medicine', 'mbbs', 'dentistry', 'nursing', 'pharmacy', 'medical lab', 'radiography', 'physiotherapy'].some(k => c.includes(k))) {
    const missing = (['bio', 'chem', 'phy'] as const).filter(k => isFail(getGrade(k)));
    if (missing.length > 0) {
      return { valid: false, reason: `Credit passes in Biology, Chemistry, and Physics are compulsory in O'Level for ${courseName}.` };
    }
  }

  if (c.includes('engineer')) {
    const missing = (['phy', 'chem'] as const).filter(k => isFail(getGrade(k)));
    if (missing.length > 0) {
      return { valid: false, reason: `Credit passes in Physics and Chemistry are required in O'Level for Engineering.` };
    }
  }

  if (c.includes('law') || c.includes('ll.b')) {
    const lit = getGrade('literat') || getGrade('lit');
    if (lit && isFail(lit)) {
      return { valid: false, reason: `Credit pass in Literature-in-English is mandatory for Law (LL.B).` };
    }
  }

  return { valid: true, reason: "Candidate satisfies core O'Level credit prerequisites (including English and Mathematics)." };
};

export interface CalibratedOutcome {
  probability: number;
  scoreBand: ScoreBand;
  verdict: string;
  predictionConfidenceInterval: string;
  recommendation: string;
  detailedStrategy: string;
}

/**
 * SINGLE AUTHORITATIVE PROBABILITY & VERDICT ENGINE
 * Ensures the overview card, probability gauge, strategy markdown, and recommendation summary
 * NEVER output conflicting numbers.
 */
export const computeCalibratedAdmissionOutcome = (params: {
  aggregateScore: number;
  cutoffValue: number;
  university: string;
  course: string;
  quotaLabel: string;
  cutoffYear: string;
  isOfficialCutoff: boolean;
  isDisqualified: boolean;
  disqualificationReason?: string;
  isOffered: boolean;
  isAwaitingResult: boolean;
  isPostUtmePending: boolean;
  usesPostUtme: boolean;
  jambScore: number;
  postUtmeScore: number;
  olevelTotalPoints: number;
  scoringSystem?: ScoringSystem | null;
  sittings?: number;
  officialExplanation?: string;
}): CalibratedOutcome => {
  const {
    aggregateScore,
    cutoffValue,
    university,
    course,
    quotaLabel,
    cutoffYear,
    isOfficialCutoff,
    isDisqualified,
    disqualificationReason,
    isOffered,
    isAwaitingResult,
    isPostUtmePending,
    usesPostUtme,
    jambScore,
    postUtmeScore,
    olevelTotalPoints,
    scoringSystem,
    sittings = 1,
    officialExplanation,
  } = params;

  const benchmarkLabel = isOfficialCutoff
    ? `official ${cutoffYear} departmental cutoff`
    : 'estimated historical competitive benchmark';

  if (!isOffered || isDisqualified) {
    const reasonText =
      disqualificationReason ||
      (!isOffered
        ? `${university} may not currently offer ${course} under its accredited catalogue.`
        : 'Core UTME or O-Level prerequisite criteria are not met.');
    return {
      probability: 0,
      scoreBand: 'disqualified',
      verdict: !isOffered ? 'Course Accreditation Warning' : 'Eligibility Requirement Not Met',
      predictionConfidenceInterval: 'Eligibility Blocked — Resolve mandatory subject or institution rules before screening.',
      recommendation: reasonText,
      detailedStrategy: `### 1. Eligibility Audit\n- **Status:** **Action Required / Ineligible as Configured**\n- **Calibrated Estimate:** **0%**\n\n### 2. Why This Occurred\n${reasonText}\n\n### 3. Corrective Path\n- Confirm accredited subject requirements on JAMB IBASS.\n- Perform a Change of Course/Institution on JAMB e-Facility if needed before screening closes.`,
    };
  }

  const diff = parseFloat((aggregateScore - cutoffValue).toFixed(2));
  const cLower = course.toLowerCase();
  const isHighlyCompetitive = ['medicine', 'surgery', 'mbbs', 'law', 'nursing', 'pharmacy', 'computer', 'dentistry', 'engineering'].some(k => cLower.includes(k));
  const lowBand = Math.max(0, Number((cutoffValue - 1.5).toFixed(1)));
  const highBand = Math.min(100, Number((cutoffValue + 1.5).toFixed(1)));
  const ciText = `Typical admission band sits around ${lowBand}% – ${highBand}% (${isOfficialCutoff ? 'published senate threshold' : '±1.5% historical applicant variance'}).`;

  let probability = 50;
  let scoreBand: ScoreBand = 'borderline';
  let verdict = 'Borderline';
  let bandExplanation = '';

  if (diff >= 6.0) {
    probability = Math.min(97, Math.max(84, Math.round(84 + ((diff - 6) / 14) * 13)));
    scoreBand = 'very_strong';
    verdict = 'Very Strong / Merit Safe';
    bandExplanation = `Your aggregate (${aggregateScore}%) leads the ${benchmarkLabel} (${cutoffValue}%) by +${diff.toFixed(2)} points, placing you firmly in the top merit tier.`;
  } else if (diff >= 2.5) {
    probability = Math.min(83, Math.max(72, Math.round(72 + ((diff - 2.5) / 3.5) * 11)));
    scoreBand = 'strong';
    verdict = 'Strong / Competitive';
    bandExplanation = `Your aggregate (${aggregateScore}%) clears the ${benchmarkLabel} (${cutoffValue}%) by +${diff.toFixed(2)} points under ${quotaLabel}. Complete screening verification early.`;
  } else if (diff >= 0) {
    probability = Math.min(71, Math.max(58, Math.round((isHighlyCompetitive ? 58 : 63) + diff * 3.2)));
    scoreBand = 'marginal_pass';
    verdict = isHighlyCompetitive ? 'Competitive / Thin Buffer' : 'Competitive / Above Benchmark';
    bandExplanation = `Your aggregate (${aggregateScore}%) clears the ${benchmarkLabel} (${cutoffValue}%) by a slim +${diff.toFixed(2)} margin. High-demand quotas fill tightly around fractional scores.`;
  } else if (diff >= -2.0) {
    probability = Math.min(54, Math.max(40, Math.round(52 + diff * 5)));
    scoreBand = 'borderline';
    verdict = 'Borderline / Close to Benchmark';
    bandExplanation = `Your aggregate (${aggregateScore}%) is only ${Math.abs(diff).toFixed(2)} points below the ${benchmarkLabel} (${cutoffValue}%). Catchment/ELDS movement or supplementary lists keep this option alive (${probability}% model estimate).`;
  } else if (diff >= -4.5) {
    probability = Math.min(39, Math.max(22, Math.round(37 + (diff + 2) * 5.5)));
    scoreBand = 'moderate_deficit';
    verdict = 'Low Probability / Backup Advised';
    bandExplanation = `Your aggregate (${aggregateScore}%) trails the ${benchmarkLabel} (${cutoffValue}%) by ${Math.abs(diff).toFixed(2)} points (${probability}% model estimate). Keep a backup course or state/private option ready.`;
  } else {
    probability = Math.min(21, Math.max(6, Math.round(19 + (diff + 4.5) * 1.4)));
    scoreBand = 'significant_deficit';
    verdict = 'Below Cut-off Line';
    bandExplanation = `Your aggregate (${aggregateScore}%) has a ${Math.abs(diff).toFixed(2)}-point deficit against ${cutoffValue}% (${probability}% model estimate). A strategic Change of Course or Institution is strongly recommended.`;
  }

  let provisionalNote = '';
  const stillHasPendingScore = isAwaitingResult || (isPostUtmePending && usesPostUtme);
  if (stillHasPendingScore && diff < 0) {
    const revPost = usesPostUtme
      ? solveReverseTargetScore({
          targetAggregate: cutoffValue,
          solveFor: 'postUtme',
          jambScore,
          postUtmeScore,
          olevelTotalPoints,
          uniName: university,
          scoringSystem,
          sittings,
        })
      : null;

    if (revPost?.valid && revPost.isAchievable) {
      provisionalNote = `\n\n### Pending Score Opportunity\nYour exam scores are still provisional. Scoring at least **${Math.ceil(revPost.requiredValue || 0)} / ${revPost.maxLimit}** on your upcoming Post-UTME pushes your aggregate straight to **${cutoffValue}%**.`;
    } else if (isAwaitingResult) {
      provisionalNote = `\n\n### Awaiting O'Level Mode\nYour calculation uses baseline placeholder grades. Stronger WAEC/NECO grades (A1/B2/B3) can meaningfully raise your final composite where O'Level carries scoring weight.`;
    }
  }

  const officialPolicyLine = officialExplanation ? `\n\n**Official Institutional Policy:** ${officialExplanation}` : '';
  const detailedStrategy = `### 1. Verdict Summary\n- **Status:** **${verdict}**\n- **Calibrated Model Estimate:** **${probability}%** (${diff >= 0 ? `+${diff.toFixed(2)}% surplus` : `${diff.toFixed(2)}% variance`} vs ${cutoffValue}% ${quotaLabel} threshold)\n\n### 2. Score Reality Check\n${bandExplanation}${officialPolicyLine}${provisionalNote}\n\n### 3. Core Actions\n- **Verify CAPS Uploads:** Confirm all O'Level subjects appear on your JAMB e-Facility CAPS profile.\n- **Track Screening & Transfer Offers:** Monitor your university screening portal and JAMB CAPS Transfer tab daily.`;

  return {
    probability,
    scoreBand,
    verdict,
    predictionConfidenceInterval: ciText,
    recommendation: `${bandExplanation} (${probability}% calibrated estimate under ${quotaLabel}.)`,
    detailedStrategy,
  };
};

export const estimateUniversityBudget = (uniName: string, courseName: string): string => {
  const n = (uniName || '').toLowerCase();
  const c = (courseName || '').toLowerCase();
  const isMedOrEng = ['medicine', 'nursing', 'pharmacy', 'engineering', 'law', 'computer'].some(k => c.includes(k));

  if (n.includes('covenant') || n.includes('babcock') || n.includes('afe babalola') || n.includes('landmark') || n.includes('bowen') || n.includes('caleb')) {
    return `Estimated 1st-Year Private University Budget: ₦1,400,000 – ₦3,200,000 (covers tuition, hostel accommodation, lab/clinical levy & acceptance fee). Confirm exact current fee schedule on ${uniName} bursary portal.`;
  }
  if (n.includes('lasu') || n.includes('oou') || n.includes('delsu') || n.includes('eksu') || n.includes('uniosun') || n.includes('lautech') || n.includes('kwasu') || n.includes('state university')) {
    return `Estimated 1st-Year State University Budget: ₦165,000 – ₦380,000 (Acceptance: ₦25k–₦60k; Tuition/Charges: ${isMedOrEng ? '₦140k–₦260k' : '₦95k–₦190k'}; Off-campus Hostel: ₦150k–₦350k/yr). Indigenes may qualify for subsidized rates.`;
  }
  if (n.includes('polytechnic') || n.includes('yabatech')) {
    return `Estimated 1st-Year Federal Polytechnic Budget: ₦95,000 – ₦175,000 (Acceptance: ₦20k–₦35k; School/Lab Fees: ₦55k–₦95k; Hostel/Logistics optional). Verify current NBTE/portal fee schedule.`;
  }
  return `Estimated 1st-Year Federal University Budget: ₦145,000 – ₦295,000 (Acceptance: ₦25k–₦50k; Registration/Lab/Faculty charges: ${isMedOrEng ? '₦110k–₦210k' : '₦80k–₦160k'}; Campus Hostel: ₦25k–₦65k where allocated).`;
};

const getFacultySafeFallbackAlternatives = (uniName: string, courseName: string, score: number): AlternativeRecommendation[] => {
  const officialList = getOfficialInstitutionProgrammes(uniName) || [];
  const dbEntry = Object.values(UNIVERSITIES_DB).find(u => u.name.toLowerCase() === uniName.toLowerCase());
  const pool = officialList.length > 0 ? officialList : (dbEntry?.courses || []);

  const c = (courseName || '').toLowerCase();
  const keywords = ['medicine', 'surgery', 'nursing', 'pharmacy', 'dentistry', 'medical'].some(k => c.includes(k))
    ? ['physiology', 'anatomy', 'biochemistry', 'microbiology', 'public health', 'nutrition']
    : ['computer', 'software', 'cyber', 'data science', 'engineer'].some(k => c.includes(k))
      ? ['statistics', 'mathematics', 'physics', 'industrial chemistry', 'information technology', 'marine']
      : ['law', 'political', 'mass comm', 'sociology', 'international'].some(k => c.includes(k))
        ? ['history', 'sociology', 'public administration', 'english', 'criminology', 'philosophy']
        : ['accounting', 'economics', 'finance', 'banking', 'business'].some(k => c.includes(k))
          ? ['banking', 'insurance', 'actuarial', 'industrial relations', 'business']
          : ['biology', 'chemistry', 'crop', 'soil', 'food science', 'agric'];

  const picked: AlternativeRecommendation[] = [];
  for (const kw of keywords) {
    const match = pool.find(p => p.toLowerCase().includes(kw) && p.toLowerCase() !== c);
    if (match && !picked.some(x => x.name.includes(match))) {
      picked.push({
        name: `${match} at ${uniName}`,
        matchPercentage: score >= 60 ? '90%' : '82%',
        reasoning: `Shares your core UTME & O'Level subjects with historically gentler cut-off pressure at ${uniName}.`,
      });
    }
    if (picked.length >= 3) break;
  }

  if (picked.length === 0) {
    const genericSafe =
      ['law', 'political', 'english', 'mass', 'history'].some(k => c.includes(k))
        ? ['History & Diplomatic Studies', 'Sociology', 'Public Administration']
        : ['Biochemistry', 'Microbiology', 'Statistics & Data Analytics'];

    genericSafe.slice(0, 2).forEach((name, idx) => {
      picked.push({
        name: `${name} at ${uniName}`,
        matchPercentage: idx === 0 ? '88%' : '84%',
        reasoning: `Faculty-aligned safety alternative that protects your 2026/2027 admission slot.`,
      });
    });
  }

  return picked;
};

export interface BuildRuleBasedReportParams {
  uniName: string;
  courseName: string;
  jambScore: number;
  postUtmeScore: number;
  subjects: GradeSubjectInput[];
  jambSubjects: string[];
  stateOfOrigin?: string;
  scoringSystem?: ScoringSystem | null;
  oauScale?: 'raw40' | 'percent100';
  sittings?: number;
  isAwaitingResult?: boolean;
  isPostUtmePending?: boolean;
  isDirectEntry?: boolean;
  dePoints?: number;
  directAggregateOverride?: number;
  availableCourses?: string[];
  isCourseSuspectedNotOffered?: boolean;
  uniCategory?: string;
}

export const buildRuleBasedAdmissionReport = (params: BuildRuleBasedReportParams): RuleBasedAdmissionReport => {
  const {
    uniName,
    courseName,
    jambScore,
    postUtmeScore,
    subjects,
    jambSubjects,
    stateOfOrigin = '',
    scoringSystem,
    oauScale = 'raw40',
    sittings = 1,
    isAwaitingResult = false,
    isPostUtmePending = false,
    isDirectEntry = false,
    dePoints = 12,
    directAggregateOverride,
    isCourseSuspectedNotOffered = false,
    uniCategory,
  } = params;

  const predictionId = `pred_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const calculation = calculateCompositeAggregate({
    jambScore,
    postUtmeScore,
    subjects,
    uniName,
    scoringSystem,
    oauScale,
    sittings,
    isDirectEntry,
    dePoints,
    isPostUtmePending,
  });

  const aggregateScore =
    typeof directAggregateOverride === 'number' && !isNaN(directAggregateOverride)
      ? parseFloat(Math.min(100, Math.max(0, directAggregateOverride)).toFixed(2))
      : calculation.aggregateScore;

  if (typeof directAggregateOverride === 'number') {
    calculation.aggregateScore = aggregateScore;
  }

  const candidateQuota = evaluateCandidateQuota(uniName, stateOfOrigin);
  const officialMatch: OfficialCutoffResult | null = getOfficialInstitutionCutoff(uniName, courseName, stateOfOrigin);

  const cutoffValue = officialMatch
    ? officialMatch.cutoff
    : estimateHistoricalCourseCutoff(uniName, courseName, candidateQuota.isCatchment, candidateQuota.isELDS).cutoff;

  const institutionalCutoff = officialMatch
    ? officialMatch.institutionalCutoff
    : estimateHistoricalCourseCutoff(uniName, courseName, candidateQuota.isCatchment, candidateQuota.isELDS).institutionalUtmeFloor;

  const cutoffQuotaUsed = officialMatch?.cutoffQuotaUsed || candidateQuota.quotaLabel;
  const cutoffIsOfficial = Boolean(officialMatch);
  const cutoffType = officialMatch ? 'official_departmental_cutoff' : 'estimated_benchmark';
  const cutoffSource = officialMatch?.cutoffSource || `CampusAI Historical Benchmark (${uniName})`;
  const cutoffYear = officialMatch?.cutoffYear || '2026/2027';
  const departmentalCutoff = officialMatch?.departmentalCutoff || `${Number(cutoffValue.toFixed(2))}%`;

  // Eligibility checks
  const minJambFloor = getJambMinimumCutoffForInstitution(uniName, uniCategory);
  const jambValidFloor = isDirectEntry || isAwaitingResult || jambScore === 0 || jambScore >= minJambFloor;
  const jambSubjectCheck = validateJambSubjectsDeterministic(courseName, jambSubjects);
  const olevelCheck = isAwaitingResult
    ? { valid: true, reason: "Awaiting Result mode enabled — ensure English and Maths credits once WAEC/NECO releases." }
    : validateOLevelCreditsDeterministic(courseName, subjects);

  const isOffered = !isCourseSuspectedNotOffered || Boolean(officialMatch);

  const checks: EligibilityCheckItem[] = [
    {
      id: 'jamb_minimum',
      label: `Institutional UTME Minimum (${minJambFloor})`,
      passed: jambValidFloor,
      severity: jambValidFloor ? 'pass' : 'disqualified',
      detail: jambValidFloor
        ? `UTME score (${jambScore || 'Pending'}) meets the ${minJambFloor} minimum institutional benchmark.`
        : `UTME score (${jambScore}) falls below the ${minJambFloor} institutional minimum required by ${uniName}.`,
    },
    {
      id: 'jamb_subjects',
      label: 'JAMB UTME Subject Combination',
      passed: jambSubjectCheck.valid,
      severity: jambSubjectCheck.valid ? 'pass' : 'disqualified',
      detail: jambSubjectCheck.reason,
    },
    {
      id: 'olevel_credits',
      label: "O'Level Prerequisite Credits (English & Core)",
      passed: olevelCheck.valid,
      severity: olevelCheck.valid ? (isAwaitingResult ? 'warning' : 'pass') : 'disqualified',
      detail: olevelCheck.reason,
    },
    {
      id: 'course_accredited',
      label: 'Programme Accreditation Check',
      passed: isOffered,
      severity: isOffered ? 'pass' : 'disqualified',
      detail: isOffered
        ? `${courseName} matches accredited undergraduate programmes offered at ${uniName}.`
        : `${courseName} does not match ${uniName}'s verified accredited programme catalogue.`,
    },
    {
      id: 'sittings_policy',
      label: "O'Level Sittings Audit",
      passed: sittings === 1,
      severity: sittings === 1 ? 'pass' : 'warning',
      detail:
        sittings === 1
          ? 'Single sitting meets 1-sitting preference for competitive Health/Law/Engineering programmes.'
          : '2 sittings applied (-2 pts modeling adjustment; verify 1-sitting restriction for MBBS/Law/Nursing).',
    },
  ];

  const isDisqualified = !jambValidFloor || !jambSubjectCheck.valid || !olevelCheck.valid || !isOffered;
  const disqualificationReason = checks.find(c => c.severity === 'disqualified')?.detail;

  const outcome = computeCalibratedAdmissionOutcome({
    aggregateScore,
    cutoffValue,
    university: uniName,
    course: courseName,
    quotaLabel: cutoffQuotaUsed,
    cutoffYear,
    isOfficialCutoff: cutoffIsOfficial,
    isDisqualified,
    disqualificationReason,
    isOffered,
    isAwaitingResult,
    isPostUtmePending,
    usesPostUtme: calculation.usesPostUtme,
    jambScore,
    postUtmeScore,
    olevelTotalPoints: calculation.olevelTotalPoints,
    scoringSystem,
    sittings,
    officialExplanation: officialMatch?.explanation,
  });

  // Deterministic Diagnostics ("What helps vs what hurts & WHY")
  const diagnosticStrengths: DiagnosticInsight[] = [];
  const diagnosticRisks: DiagnosticInsight[] = [];
  const scoreDiff = parseFloat((aggregateScore - cutoffValue).toFixed(2));

  if (jambScore >= 280) {
    diagnosticStrengths.push({
      title: `Strong UTME Anchor (${jambScore}/400)`,
      detail: `Your UTME score places you in a top national percentile, contributing +${calculation.jambContribution} points before screening adjustments.`,
    });
  } else if (jambScore >= 240) {
    diagnosticStrengths.push({
      title: `Competitive UTME Foundation (${jambScore}/400)`,
      detail: `Scores in the 240–279 range remain competitive when paired with strong O'Level grades or a sharp Post-UTME score.`,
    });
  } else if (jambScore > 0 && jambScore < 200) {
    diagnosticRisks.push({
      title: `Tight UTME Margin (${jambScore}/400)`,
      detail: `UTME below 200 limits your headroom for high-demand Federal merit lists unless supplemented by strong O'Level or Post-UTME weights.`,
    });
  }

  if (scoreDiff >= 2.5) {
    diagnosticStrengths.push({
      title: `+${scoreDiff.toFixed(2)}% Buffer Over Cutoff`,
      detail: `Exceeding the ${cutoffValue}% benchmark gives measurable insulation against merit quota crowding.`,
    });
  } else if (scoreDiff < 0 && !isDisqualified) {
    diagnosticRisks.push({
      title: `${Math.abs(scoreDiff).toFixed(2)}% Below Target Cutoff`,
      detail: `Trailing the ${cutoffValue}% benchmark increases reliance on Catchment/ELDS adjustments, supplementary lists, or improving pending scores.`,
    });
  }

  if (candidateQuota.isCatchment || candidateQuota.isELDS) {
    diagnosticStrengths.push({
      title: candidateQuota.isCatchment ? `Catchment Area Advantage (${stateOfOrigin})` : `ELDS Concession Pool (${stateOfOrigin})`,
      detail: `${stateOfOrigin || 'Your state'} qualifies for the statutory ${candidateQuota.quotaLabel} sub-pool, reducing cut-off pressure compared to Open Merit.`,
    });
  } else {
    diagnosticRisks.push({
      title: 'Competing in Open Merit Pool (45%)',
      detail: `${stateOfOrigin || 'Selected state'} is evaluated outside ${uniName}'s catchment/ELDS list, requiring the full National Merit threshold.`,
    });
  }

  if (calculation.usesOLevel && subjects.length >= 5) {
    const distCount = subjects.filter(s => ['A1', 'B2', 'B3'].includes(String(s.grade).toUpperCase())).length;
    if (distCount >= 4) {
      diagnosticStrengths.push({
        title: `High O'Level Point Yield (${distCount} Distinctions)`,
        detail: `Strong A1–B3 grades boost your point weight (+${calculation.olevelContribution} pts) where screening scores O'Level results directly.`,
      });
    } else if (distCount <= 1 && !isAwaitingResult) {
      diagnosticRisks.push({
        title: "Modest O'Level Point Weight",
        detail: `Mostly C4–C6 grades yield fewer weighted points (+${calculation.olevelContribution} pts) in point-based screening models.`,
      });
    }
  }

  if (sittings > 1) {
    diagnosticRisks.push({
      title: 'Combined 2 O-Level Sittings',
      detail: `Two sittings incur grading deductions in competitive schools (e.g., UNILAG/LAUTECH MBBS require strict single sitting).`,
    });
  }

  if (isAwaitingResult) {
    diagnosticRisks.push({
      title: "Awaiting O'Level Results",
      detail: `Current estimate assumes placeholder grades. Ensure results are uploaded promptly to JAMB CAPS once released to prevent automatic skipping.`,
    });
  }

  const scoreBreakdown: Array<{ factor: string; impact: string }> = [
    ...calculation.stepsBreakdown.map(step => ({
      factor: `${step.label} (${step.formula})`,
      impact: `+${step.value} pts`,
    })),
    ...(calculation.sittingPenalty > 0
      ? [{ factor: '2-Sitting Adjustment', impact: `-${calculation.sittingPenalty} pts` }]
      : []),
    {
      factor: `Quota Evaluation Pool (${cutoffQuotaUsed})`,
      impact: candidateQuota.isCatchment || candidateQuota.isELDS ? 'Pool Advantage' : 'Strict Merit',
    },
    {
      factor: `Buffer vs ${cutoffIsOfficial ? 'Official' : 'Historical'} Benchmark (${cutoffValue}%)`,
      impact: `${scoreDiff >= 0 ? `+${scoreDiff.toFixed(2)}%` : `${scoreDiff.toFixed(2)}%`}`,
    },
  ];

  const actionChecklist = outcome.probability >= 65
    ? [
        {
          id: 'step1',
          title: 'Confirm Post-UTME / Screening Registration',
          desc: `Verify that your screening biodata and payment receipt are locked on ${uniName}'s official admissions portal.`,
        },
        {
          id: 'step2',
          title: "Verify O'Level Upload on JAMB CAPS",
          desc: 'Confirm WAEC/NECO grades are reflected under "My O\'Level" in JAMB e-Facility CAPS — missing uploads block admission offers.',
          link: 'https://jamb.gov.ng/efacility',
          linkLabel: 'Open JAMB e-Facility',
        },
        {
          id: 'step3',
          title: 'Monitor CAPS for Approval (4-Week Window)',
          desc: 'Once offered admission on CAPS, accept promptly within the 4-week window before auto-reversion.',
        },
      ]
    : [
        {
          id: 'step1',
          title: 'Check JAMB Change of Course Eligibility',
          desc: `Evaluate high-match alternatives at ${uniName} or friendly state institutions on JAMB e-Facility before merit lists close.`,
          link: 'https://jamb.gov.ng/efacility',
          linkLabel: 'Open JAMB e-Facility',
        },
        {
          id: 'step2',
          title: calculation.usesPostUtme && isPostUtmePending ? 'Drill Post-UTME CBT Past Questions' : 'Compare Supplementary & Transfer Options',
          desc: calculation.usesPostUtme && isPostUtmePending
            ? 'Your Post-UTME exam can still swing your aggregate above cutoff. Focus daily timed CBT drills.'
            : 'Keep an eye on CAPS Transfer Approval notifications from the university senate.',
        },
        {
          id: 'step3',
          title: "Verify O'Level Results on CAPS",
          desc: 'Upload final SSCE results at an accredited CBT centre so supplementary lists can pick up your profile.',
        },
      ];

  const reverseJamb = solveReverseTargetScore({
    targetAggregate: cutoffValue,
    solveFor: 'jamb',
    jambScore,
    postUtmeScore,
    olevelTotalPoints: calculation.olevelTotalPoints,
    uniName,
    scoringSystem,
    sittings,
  });

  const reversePostUtme = solveReverseTargetScore({
    targetAggregate: cutoffValue,
    solveFor: 'postUtme',
    jambScore,
    postUtmeScore,
    olevelTotalPoints: calculation.olevelTotalPoints,
    uniName,
    scoringSystem,
    sittings,
  });

  const alternatives = getFacultySafeFallbackAlternatives(uniName, courseName, aggregateScore);

  return {
    predictionId,
    tierGenerated: 'rule_based',
    university: uniName,
    course: courseName,
    stateOfOrigin,
    isOffered,
    calculation,
    departmentalCutoff,
    cutoff: departmentalCutoff,
    cutoffValue,
    institutionalCutoff,
    cutoffIsOfficial,
    cutoffType,
    cutoffSource,
    cutoffYear,
    cutoffQuotaUsed,
    quotaPool: candidateQuota.quotaType,
    scoreDiff,
    scoreBand: outcome.scoreBand,
    probability: outcome.probability,
    verdict: outcome.verdict,
    reliability: isAwaitingResult ? 'Low' : (isPostUtmePending && calculation.usesPostUtme ? 'Medium' : 'High'),
    predictionConfidenceInterval: outcome.predictionConfidenceInterval,
    eligibility: {
      overallStatus: isDisqualified ? 'not_eligible' : (isAwaitingResult || sittings > 1 ? 'conditional' : 'eligible'),
      checks,
      subjectCombinationValidation: jambSubjectCheck.valid ? olevelCheck : jambSubjectCheck,
    },
    subjectCombinationValidation: jambSubjectCheck.valid ? olevelCheck : jambSubjectCheck,
    diagnosticStrengths,
    diagnosticRisks,
    strengths: diagnosticStrengths.map(d => `${d.title}: ${d.detail}`),
    riskFactors: diagnosticRisks.map(d => `${d.title}: ${d.detail}`),
    scoreBreakdown,
    detailedStrategy: outcome.detailedStrategy,
    recommendation: outcome.recommendation,
    actionChecklist,
    alternatives,
    fresherBudget: estimateUniversityBudget(uniName, courseName),
    sourcesCited: [
      cutoffSource,
      'https://ibass.jamb.gov.ng',
      'https://www.jamb.gov.ng',
    ],
    reverseTargets: {
      targetBenchmark: cutoffValue,
      requiredJamb: reverseJamb,
      requiredPostUtme: reversePostUtme,
    },
    mathBreakdown: `${calculation.formulaExplanation} => Total Aggregate: ${aggregateScore}%`,
    aiEnriched: false,
  };
};
