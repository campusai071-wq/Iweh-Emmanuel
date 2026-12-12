import { collection, deleteDoc, doc, getDocs, limit, query, setDoc, where } from 'firebase/firestore';
import { auth, db } from './firebaseConfig';
import { cleanObject } from './utils';
import { handleFirestoreError, OperationType } from './firestoreUtils';

export type WeeklyMockFormat = 'full_utme' | 'express_60' | 'quick_30';

export interface WeeklyMockSchedule {
  id: string;
  recordType: 'weekly_mock_schedule';
  userId: string;
  title: string;
  dayOfWeek: number; // 0 = Sunday ... 6 = Saturday
  timeOfDay: string; // HH:MM (24-hour)
  subjects: string[];
  format: WeeklyMockFormat;
  questionsPerSubject: number;
  durationMinutes: number;
  targetScore: number;
  reminderEnabled: boolean;
  status: 'active' | 'paused';
  createdAt: string;
  updatedAt: string;
  lastCompletedAt?: string;
  lastScore?: number;
}

export interface SubjectAnalyticsBreakdown {
  subjectKey: string;
  subjectLabel: string;
  rawScore: number;
  totalQuestions: number;
  scaledScore: number; // 0 - 100
  accuracy: number; // 0 - 100
}

export interface TopicAnalyticsItem {
  subjectKey: string;
  subjectLabel: string;
  topic: string;
  attempted: number;
  correct: number;
  incorrect: number;
  accuracy: number;
}

export type ReadinessTier =
  | 'Merit Contender (280+)'
  | 'Competitive Track (240-279)'
  | 'Foundation Building (180-239)'
  | 'Intensive Prep Needed (<180)';

export interface InstantScoreAnalyticsReport {
  utmeScaledScore: number; // 0 - 400
  totalRawScore: number;
  totalQuestions: number;
  totalAttempted: number;
  accuracy: number;
  timeElapsedSeconds: number;
  secondsPerQuestion: number;
  paceVerdict: 'Fast' | 'Optimal' | 'Needs Speed';
  targetScore: number;
  targetGap: number; // utmeScaledScore - targetScore
  readinessTier: ReadinessTier;
  subjectBreakdown: SubjectAnalyticsBreakdown[];
  strongestSubjects: SubjectAnalyticsBreakdown[];
  weakestSubjects: SubjectAnalyticsBreakdown[];
  strongestTopics: TopicAnalyticsItem[];
  weakestTopics: TopicAnalyticsItem[];
  trendDeltaFromPrevious: number | null;
}

export interface WeeklyMockAttemptAnalytics {
  id: string;
  recordType: 'weekly_mock_attempt';
  scheduleId?: string;
  scheduleTitle?: string;
  userId: string;
  weekLabel: string;
  completedAt: string;
  formattedDate: string;
  report: InstantScoreAnalyticsReport;
}

export interface WeeklyOccurrenceWindow {
  nextRunAt: Date;
  windowEndsAt: Date;
  isLiveWindowOpen: boolean;
  status: 'live' | 'upcoming' | 'paused';
  msUntilNext: number;
  minutesRemainingInWindow: number;
  countdownText: string;
}

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const ICS_BYDAY = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

export const MOCK_FORMAT_PRESETS: Record<
  WeeklyMockFormat,
  { label: string; questionsPerSubject: number; durationMinutes: number; badge: string; description: string }
> = {
  full_utme: {
    label: 'Full 2027 UTME Standard',
    questionsPerSubject: 40,
    durationMinutes: 120,
    badge: '180 Qs • 120 Mins',
    description: 'Authentic JAMB timing (60 English + 40 per elective subject, 2 hours).',
  },
  express_60: {
    label: 'Express Weekly Mock',
    questionsPerSubject: 25,
    durationMinutes: 60,
    badge: '100 Qs • 60 Mins',
    description: 'Balanced 1-hour weekly benchmark across all 4 UTME subjects.',
  },
  quick_30: {
    label: 'Sprint Check-In',
    questionsPerSubject: 15,
    durationMinutes: 30,
    badge: '60 Qs • 30 Mins',
    description: 'Fast 30-minute weekly speed & topic retention diagnostic.',
  },
};

const SCHEDULES_STORAGE_PREFIX = 'campusai_weekly_mock_schedules_';
const ATTEMPTS_STORAGE_PREFIX = 'campusai_weekly_mock_attempts_';
const LIVE_WINDOW_MINUTES = 60;

const normalizeUid = (userId?: string | null): string => (userId && userId.trim() ? userId.trim() : 'guest');

const readLocalList = <T>(key: string): T[] => {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeLocalList = <T>(key: string, items: T[]): void => {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, 50)));
  } catch {
    // Ignore storage quota errors
  }
};

const parseTimeOfDay = (timeOfDay: string): { hours: number; minutes: number } => {
  const match = /^(\d{1,2}):(\d{2})$/.exec((timeOfDay || '').trim());
  if (!match) return { hours: 10, minutes: 0 };
  const hours = Math.min(23, Math.max(0, Number(match[1])));
  const minutes = Math.min(59, Math.max(0, Number(match[2])));
  return { hours, minutes };
};

export const formatCountdownMs = (ms: number): string => {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(clamped / 86400);
  const hours = Math.floor((clamped % 86400) / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;

  if (days > 0) {
    return `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
};

export const computeNextWeeklyOccurrence = (
  dayOfWeek: number,
  timeOfDay: string,
  now: Date = new Date(),
  status: 'active' | 'paused' = 'active'
): WeeklyOccurrenceWindow => {
  const safeDay = ((Math.floor(dayOfWeek) % 7) + 7) % 7;
  const { hours, minutes } = parseTimeOfDay(timeOfDay);

  const candidateStart = new Date(now);
  const currentDay = now.getDay();
  let dayOffset = safeDay - currentDay;

  candidateStart.setDate(now.getDate() + dayOffset);
  candidateStart.setHours(hours, minutes, 0, 0);

  const windowMs = LIVE_WINDOW_MINUTES * 60 * 1000;
  const nowMs = now.getTime();
  const candidateStartMs = candidateStart.getTime();

  // Check if we are currently inside this week's 60-minute live exam window
  if (status === 'active' && nowMs >= candidateStartMs && nowMs <= candidateStartMs + windowMs) {
    const windowEndsAt = new Date(candidateStartMs + windowMs);
    const minutesRemaining = Math.max(1, Math.ceil((windowEndsAt.getTime() - nowMs) / 60000));
    return {
      nextRunAt: candidateStart,
      windowEndsAt,
      isLiveWindowOpen: true,
      status: 'live',
      msUntilNext: 0,
      minutesRemainingInWindow: minutesRemaining,
      countdownText: `LIVE NOW (${minutesRemaining}m left in window)`,
    };
  }

  // Otherwise advance to next future occurrence
  if (candidateStartMs <= nowMs) {
    candidateStart.setDate(candidateStart.getDate() + 7);
  }

  const nextMs = candidateStart.getTime();
  const msUntilNext = Math.max(0, nextMs - nowMs);
  const windowEndsAt = new Date(nextMs + windowMs);

  return {
    nextRunAt: candidateStart,
    windowEndsAt,
    isLiveWindowOpen: false,
    status: status === 'paused' ? 'paused' : 'upcoming',
    msUntilNext,
    minutesRemainingInWindow: LIVE_WINDOW_MINUTES,
    countdownText: status === 'paused' ? 'Schedule Paused' : formatCountdownMs(msUntilNext),
  };
};

export interface ComputeAnalyticsInput {
  subjects: string[];
  subjectLabels?: Record<string, string>;
  questionsBySubject: Record<string, Array<{ id: string | number; answer: string; option?: Record<string, string>; metadata?: { topic?: string }; section?: string | null }>>;
  answersBySubject: Record<string, Record<string | number, string>>;
  verifiedAnswers?: Record<string | number, string>;
  timeElapsedSeconds: number;
  targetScore?: number;
  previousScores?: number[];
}

export const computeInstantScoreAnalytics = (input: ComputeAnalyticsInput): InstantScoreAnalyticsReport => {
  const {
    subjects,
    subjectLabels = {},
    questionsBySubject,
    answersBySubject,
    verifiedAnswers = {},
    timeElapsedSeconds,
    targetScore = 260,
    previousScores = [],
  } = input;

  let totalRawScore = 0;
  let totalQuestions = 0;
  let totalAttempted = 0;
  let scaledSum = 0;

  const topicMap: Record<string, TopicAnalyticsItem> = {};
  const subjectBreakdown: SubjectAnalyticsBreakdown[] = [];

  const isCorrectQuestion = (
    q: { id: string | number; answer: string; option?: Record<string, string> },
    userAns?: string
  ): boolean => {
    if (!userAns) return false;
    const expected = String(verifiedAnswers[q.id] || q.answer || '').trim().toLowerCase();
    const actual = String(userAns).trim().toLowerCase();
    if (!expected) return false;
    if (expected === actual) return true;
    if (q.option) {
      const actualText = String((q.option as any)[actual] || '').trim().toLowerCase();
      const expectedText = String((q.option as any)[expected] || '').trim().toLowerCase();
      if (actualText && expectedText && actualText === expectedText) return true;
    }
    return false;
  };

  for (const subjectKey of subjects) {
    const qs = questionsBySubject[subjectKey] || [];
    const ansMap = answersBySubject[subjectKey] || {};
    const label = subjectLabels[subjectKey] || subjectKey.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

    let rawScore = 0;
    for (const q of qs) {
      const uAns = ansMap[q.id];
      const hasAnswered = uAns !== undefined && uAns !== null && String(uAns).trim() !== '';
      if (hasAnswered) totalAttempted += 1;

      const correct = isCorrectQuestion(q, uAns);
      if (correct) rawScore += 1;

      if (hasAnswered) {
        const rawTopic =
          q.metadata?.topic ||
          (q.section && q.section.length < 48 && !q.section.includes('<') ? q.section : 'General Concepts');
        const tKey = `${subjectKey}::${rawTopic}`;
        if (!topicMap[tKey]) {
          topicMap[tKey] = {
            subjectKey,
            subjectLabel: label,
            topic: rawTopic,
            attempted: 0,
            correct: 0,
            incorrect: 0,
            accuracy: 0,
          };
        }
        topicMap[tKey].attempted += 1;
        if (correct) {
          topicMap[tKey].correct += 1;
        } else {
          topicMap[tKey].incorrect += 1;
        }
      }
    }

    const qCount = qs.length;
    totalRawScore += rawScore;
    totalQuestions += qCount;

    const scaled = qCount > 0 ? Math.round((rawScore / qCount) * 100) : 0;
    scaledSum += qCount > 0 ? (rawScore / qCount) * 100 : 0;

    subjectBreakdown.push({
      subjectKey,
      subjectLabel: label,
      rawScore,
      totalQuestions: qCount,
      scaledScore: scaled,
      accuracy: scaled,
    });
  }

  // Normalize to 400 scale even if user practiced fewer than 4 subjects
  const subjectFactor = subjects.length > 0 ? 4 / subjects.length : 1;
  const utmeScaledScore = Math.min(400, Math.max(0, Math.round(scaledSum * subjectFactor)));
  const accuracy = totalQuestions > 0 ? Math.round((totalRawScore / totalQuestions) * 100) : 0;
  const safeElapsed = Math.max(0, Math.round(timeElapsedSeconds));
  const secondsPerQuestion =
    totalAttempted > 0
      ? Math.round(safeElapsed / totalAttempted)
      : totalQuestions > 0
      ? Math.round(safeElapsed / totalQuestions)
      : 0;

  let paceVerdict: 'Fast' | 'Optimal' | 'Needs Speed' = 'Optimal';
  if (secondsPerQuestion > 45) {
    paceVerdict = 'Needs Speed';
  } else if (secondsPerQuestion > 0 && secondsPerQuestion <= 34) {
    paceVerdict = 'Fast';
  }

  const normalizedTarget = Math.min(400, Math.max(100, Math.round(targetScore || 260)));
  const targetGap = utmeScaledScore - normalizedTarget;

  let readinessTier: ReadinessTier = 'Intensive Prep Needed (<180)';
  if (utmeScaledScore >= 280) {
    readinessTier = 'Merit Contender (280+)';
  } else if (utmeScaledScore >= 240) {
    readinessTier = 'Competitive Track (240-279)';
  } else if (utmeScaledScore >= 180) {
    readinessTier = 'Foundation Building (180-239)';
  }

  const sortedByScoreDesc = [...subjectBreakdown].sort((a, b) => b.scaledScore - a.scaledScore);
  const strongestSubjects = sortedByScoreDesc.filter((s) => s.scaledScore >= 70).slice(0, 2);
  const weakestSubjects = [...subjectBreakdown]
    .sort((a, b) => a.scaledScore - b.scaledScore)
    .filter((s) => s.scaledScore < 70)
    .slice(0, 2);

  const finalizedTopics = Object.values(topicMap).map((t) => ({
    ...t,
    accuracy: t.attempted > 0 ? Math.round((t.correct / t.attempted) * 100) : 0,
  }));

  const strongestTopics = [...finalizedTopics]
    .filter((t) => t.accuracy >= 70)
    .sort((a, b) => b.accuracy - a.accuracy || b.attempted - a.attempted)
    .slice(0, 4);

  const weakestTopics = [...finalizedTopics]
    .filter((t) => t.accuracy < 70)
    .sort((a, b) => a.accuracy - b.accuracy || b.incorrect - a.incorrect)
    .slice(0, 4);

  const prevLatest = previousScores.length > 0 ? previousScores[previousScores.length - 1] : null;
  const trendDeltaFromPrevious = prevLatest !== null ? utmeScaledScore - prevLatest : null;

  return {
    utmeScaledScore,
    totalRawScore,
    totalQuestions,
    totalAttempted,
    accuracy,
    timeElapsedSeconds: safeElapsed,
    secondsPerQuestion,
    paceVerdict,
    targetScore: normalizedTarget,
    targetGap,
    readinessTier,
    subjectBreakdown,
    strongestSubjects,
    weakestSubjects,
    strongestTopics,
    weakestTopics,
    trendDeltaFromPrevious,
  };
};

export const generateWeeklyMockIcs = (schedule: WeeklyMockSchedule, now: Date = new Date()): string => {
  const occurrence = computeNextWeeklyOccurrence(schedule.dayOfWeek, schedule.timeOfDay, now, 'active');
  const start = occurrence.nextRunAt;
  const end = new Date(start.getTime() + (schedule.durationMinutes || 60) * 60 * 1000);

  const formatIcsUtc = (d: Date) =>
    d
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');

  const safeDay = ICS_BYDAY[((schedule.dayOfWeek % 7) + 7) % 7] || 'SA';
  const cleanTitle = (schedule.title || '2027 UTME Live Weekly Mock').replace(/[\r\n]+/g, ' ');
  const subjectText = (schedule.subjects || []).join(', ');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CampusAI.ng//Weekly 2027 UTME Mock Scheduler//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${schedule.id}@campusai.com.ng`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `RRULE:FREQ=WEEKLY;BYDAY=${safeDay}`,
    `SUMMARY:${cleanTitle} (${schedule.targetScore} Target)`,
    `DESCRIPTION:Weekly Live 2027 UTME CBT Mock on CampusAI.ng. Subjects: ${subjectText}. Duration: ${schedule.durationMinutes} mins.`,
    'BEGIN:VALARM',
    'TRIGGER:-PT30M',
    'ACTION:DISPLAY',
    `DESCRIPTION:Reminder: ${cleanTitle} starts in 30 minutes on CampusAI.ng!`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
};

export const downloadWeeklyMockIcs = (schedule: WeeklyMockSchedule): void => {
  if (typeof window === 'undefined') return;
  const icsContent = generateWeeklyMockIcs(schedule);
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${(schedule.title || 'utme-weekly-mock').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.ics`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

export const triggerWeeklyMockReminderNotification = async (
  schedule: WeeklyMockSchedule
): Promise<{ ok: boolean; message: string }> => {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return {
      ok: false,
      message: 'Browser notifications are unavailable here. Download the .ics calendar file for alerts instead.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      return { ok: false, message: 'Could not request notification permission in this browser.' };
    }
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      message: 'Notifications are blocked. Enable browser notifications or download the .ics calendar reminder.',
    };
  }

  const dayLabel = WEEKDAY_NAMES[schedule.dayOfWeek] || 'Weekly';
  new Notification(`CampusAI 2027 UTME Mock Scheduled`, {
    body: `${schedule.title} runs every ${dayLabel} at ${schedule.timeOfDay} (${schedule.durationMinutes} mins). Target: ${schedule.targetScore}/400.`,
  });

  return { ok: true, message: `Reminder enabled for ${dayLabel}s at ${schedule.timeOfDay}.` };
};

export const getWeeklyMockSchedules = async (userId?: string | null): Promise<WeeklyMockSchedule[]> => {
  const uid = normalizeUid(userId);
  const storageKey = `${SCHEDULES_STORAGE_PREFIX}${uid}`;
  const localItems = readLocalList<WeeklyMockSchedule>(storageKey);

  if (!db || !userId || !auth.currentUser || auth.currentUser.uid !== userId) {
    return localItems.sort((a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime());
  }

  const colPath = `users/${userId}/activities`;
  try {
    const q = query(
      collection(db, 'users', userId, 'activities'),
      where('recordType', '==', 'weekly_mock_schedule'),
      limit(50)
    );
    const snap = await getDocs(q);
    const cloudItems: WeeklyMockSchedule[] = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as any),
    }));

    const mergedMap = new Map<string, WeeklyMockSchedule>();
    for (const item of localItems) mergedMap.set(item.id, item);
    for (const item of cloudItems) mergedMap.set(item.id, item);

    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    );
    writeLocalList(storageKey, merged);
    return merged;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colPath);
    return localItems;
  }
};

export const saveWeeklyMockSchedule = async (
  input: Omit<WeeklyMockSchedule, 'id' | 'recordType' | 'userId' | 'createdAt' | 'updatedAt'> & {
    id?: string;
    createdAt?: string;
  },
  userId?: string | null
): Promise<WeeklyMockSchedule> => {
  const uid = normalizeUid(userId);
  const storageKey = `${SCHEDULES_STORAGE_PREFIX}${uid}`;
  const nowIso = new Date().toISOString();
  const docId = input.id || `weekly_mock_sched_${Date.now()}`;

  const ensuredSubjects = Array.from(new Set(['english-language', ...(input.subjects || [])])).slice(0, 4);

  const schedule: WeeklyMockSchedule = {
    id: docId,
    recordType: 'weekly_mock_schedule',
    userId: uid,
    title: (input.title || 'Weekly 2027 UTME Live Mock').trim(),
    dayOfWeek: ((Math.floor(input.dayOfWeek) % 7) + 7) % 7,
    timeOfDay: input.timeOfDay || '10:00',
    subjects: ensuredSubjects,
    format: input.format || 'express_60',
    questionsPerSubject:
      input.questionsPerSubject || MOCK_FORMAT_PRESETS[input.format || 'express_60'].questionsPerSubject,
    durationMinutes:
      input.durationMinutes || MOCK_FORMAT_PRESETS[input.format || 'express_60'].durationMinutes,
    targetScore: Math.min(400, Math.max(100, Number(input.targetScore) || 260)),
    reminderEnabled: Boolean(input.reminderEnabled),
    status: input.status || 'active',
    createdAt: input.createdAt || nowIso,
    updatedAt: nowIso,
    ...(input.lastCompletedAt ? { lastCompletedAt: input.lastCompletedAt } : {}),
    ...(typeof input.lastScore === 'number' ? { lastScore: input.lastScore } : {}),
  };

  const currentLocal = readLocalList<WeeklyMockSchedule>(storageKey).filter((s) => s.id !== docId);
  writeLocalList(storageKey, [schedule, ...currentLocal]);

  if (db && userId && auth.currentUser && auth.currentUser.uid === userId) {
    const docPath = `users/${userId}/activities/${docId}`;
    try {
      await setDoc(doc(db, 'users', userId, 'activities', docId), cleanObject(schedule), { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    }
  }

  return schedule;
};

export const deleteWeeklyMockSchedule = async (scheduleId: string, userId?: string | null): Promise<void> => {
  const uid = normalizeUid(userId);
  const storageKey = `${SCHEDULES_STORAGE_PREFIX}${uid}`;
  const filtered = readLocalList<WeeklyMockSchedule>(storageKey).filter((s) => s.id !== scheduleId);
  writeLocalList(storageKey, filtered);

  if (db && userId && auth.currentUser && auth.currentUser.uid === userId) {
    const docPath = `users/${userId}/activities/${scheduleId}`;
    try {
      await deleteDoc(doc(db, 'users', userId, 'activities', scheduleId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, docPath);
    }
  }
};

export const getWeeklyMockAttempts = async (userId?: string | null): Promise<WeeklyMockAttemptAnalytics[]> => {
  const uid = normalizeUid(userId);
  const storageKey = `${ATTEMPTS_STORAGE_PREFIX}${uid}`;
  const localItems = readLocalList<WeeklyMockAttemptAnalytics>(storageKey);

  if (!db || !userId || !auth.currentUser || auth.currentUser.uid !== userId) {
    return localItems.sort(
      (a, b) => new Date(b.completedAt || 0).getTime() - new Date(a.completedAt || 0).getTime()
    );
  }

  const colPath = `users/${userId}/activities`;
  try {
    const q = query(
      collection(db, 'users', userId, 'activities'),
      where('recordType', '==', 'weekly_mock_attempt'),
      limit(50)
    );
    const snap = await getDocs(q);
    const cloudItems: WeeklyMockAttemptAnalytics[] = snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as any),
    }));

    const mergedMap = new Map<string, WeeklyMockAttemptAnalytics>();
    for (const item of localItems) mergedMap.set(item.id, item);
    for (const item of cloudItems) mergedMap.set(item.id, item);

    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => new Date(b.completedAt || 0).getTime() - new Date(a.completedAt || 0).getTime()
    );
    writeLocalList(storageKey, merged);
    return merged;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colPath);
    return localItems;
  }
};

export const saveWeeklyMockAttempt = async (
  attemptInput: {
    scheduleId?: string;
    scheduleTitle?: string;
    report: InstantScoreAnalyticsReport;
    completedAt?: string;
  },
  userId?: string | null
): Promise<WeeklyMockAttemptAnalytics> => {
  const uid = normalizeUid(userId);
  const storageKey = `${ATTEMPTS_STORAGE_PREFIX}${uid}`;
  const completedDate = attemptInput.completedAt ? new Date(attemptInput.completedAt) : new Date();
  const docId = `weekly_mock_attempt_${completedDate.getTime()}`;

  const monthShort = completedDate.toLocaleString('en-US', { month: 'short' });
  const weekOfMonth = Math.ceil(completedDate.getDate() / 7);
  const weekLabel = `${monthShort} W${weekOfMonth}`;
  const formattedDate = completedDate.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const attempt: WeeklyMockAttemptAnalytics = {
    id: docId,
    recordType: 'weekly_mock_attempt',
    userId: uid,
    ...(attemptInput.scheduleId ? { scheduleId: attemptInput.scheduleId } : {}),
    ...(attemptInput.scheduleTitle ? { scheduleTitle: attemptInput.scheduleTitle } : {}),
    weekLabel,
    completedAt: completedDate.toISOString(),
    formattedDate,
    report: attemptInput.report,
  };

  const currentLocal = readLocalList<WeeklyMockAttemptAnalytics>(storageKey).filter((a) => a.id !== docId);
  writeLocalList(storageKey, [attempt, ...currentLocal]);

  if (db && userId && auth.currentUser && auth.currentUser.uid === userId) {
    const docPath = `users/${userId}/activities/${docId}`;
    try {
      await setDoc(doc(db, 'users', userId, 'activities', docId), cleanObject(attempt), { merge: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    }
  }

  return attempt;
};

export const recordWeeklyScheduleCompletion = async (
  scheduleId: string,
  score: number,
  userId?: string | null
): Promise<void> => {
  const schedules = await getWeeklyMockSchedules(userId);
  const target = schedules.find((s) => s.id === scheduleId);
  if (!target) return;

  await saveWeeklyMockSchedule(
    {
      ...target,
      lastCompletedAt: new Date().toISOString(),
      lastScore: score,
    },
    userId
  );
};
