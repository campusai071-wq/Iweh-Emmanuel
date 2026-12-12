import { describe, it, expect, beforeEach } from 'vitest';
import {
  computeNextWeeklyOccurrence,
  computeInstantScoreAnalytics,
  generateWeeklyMockIcs,
  saveWeeklyMockSchedule,
  getWeeklyMockSchedules,
  deleteWeeklyMockSchedule,
  saveWeeklyMockAttempt,
  getWeeklyMockAttempts,
  WeeklyMockSchedule,
} from './weeklyMockService';

describe('weeklyMockService', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('computeNextWeeklyOccurrence', () => {
    it('opens the live window during the 60 minutes following scheduled start', () => {
      // Saturday 2026-12-12 10:25:00 local time
      const now = new Date(2026, 11, 12, 10, 25, 0);
      const win = computeNextWeeklyOccurrence(6, '10:00', now, 'active');

      expect(win.isLiveWindowOpen).toBe(true);
      expect(win.status).toBe('live');
      expect(win.minutesRemainingInWindow).toBe(35);
      expect(win.countdownText).toContain('LIVE NOW');
    });

    it('advances to next week after the 60-minute live window expires', () => {
      // Saturday 2026-12-12 11:15:00 local time (window was 10:00 - 11:00)
      const now = new Date(2026, 11, 12, 11, 15, 0);
      const win = computeNextWeeklyOccurrence(6, '10:00', now, 'active');

      expect(win.isLiveWindowOpen).toBe(false);
      expect(win.status).toBe('upcoming');
      expect(win.nextRunAt.getDay()).toBe(6);
      expect(win.nextRunAt.getDate()).toBe(19);
    });

    it('reports paused status cleanly', () => {
      const now = new Date(2026, 11, 12, 10, 25, 0);
      const win = computeNextWeeklyOccurrence(6, '10:00', now, 'paused');

      expect(win.isLiveWindowOpen).toBe(false);
      expect(win.status).toBe('paused');
      expect(win.countdownText).toBe('Schedule Paused');
    });
  });

  describe('computeInstantScoreAnalytics', () => {
    it('computes UTME scaled score out of 400, pace verdict, subject breakdown, and topic analytics', () => {
      const report = computeInstantScoreAnalytics({
        subjects: ['english-language', 'mathematics', 'physics', 'chemistry'],
        subjectLabels: {
          'english-language': 'English Language',
          mathematics: 'Mathematics',
          physics: 'Physics',
          chemistry: 'Chemistry',
        },
        questionsBySubject: {
          'english-language': [
            { id: 'e1', answer: 'a', metadata: { topic: 'Grammar & Concord' } },
            { id: 'e2', answer: 'b', metadata: { topic: 'Synonyms & Antonyms' } },
          ],
          mathematics: [
            { id: 'm1', answer: 'c', metadata: { topic: 'Calculus' } },
            { id: 'm2', answer: 'd', metadata: { topic: 'Calculus' } },
          ],
          physics: [
            { id: 'p1', answer: 'a', metadata: { topic: 'Optics & Waves' } },
            { id: 'p2', answer: 'b', metadata: { topic: 'Motion & Kinematics' } },
          ],
          chemistry: [
            { id: 'c1', answer: 'a', metadata: { topic: 'Stoichiometry' } },
            { id: 'c2', answer: 'a', metadata: { topic: 'Organic Chemistry' } },
          ],
        },
        answersBySubject: {
          'english-language': { e1: 'a', e2: 'b' }, // 2/2 -> 100
          mathematics: { m1: 'c', m2: 'a' }, // 1/2 -> 50
          physics: { p1: 'a', p2: 'b' }, // 2/2 -> 100
          chemistry: { c1: 'b', c2: 'c' }, // 0/2 -> 0
        },
        timeElapsedSeconds: 240, // 8 attempted -> 30s/question -> Fast
        targetScore: 260,
        previousScores: [215],
      });

      expect(report.totalRawScore).toBe(5);
      expect(report.totalQuestions).toBe(8);
      expect(report.utmeScaledScore).toBe(250);
      expect(report.accuracy).toBe(63);
      expect(report.secondsPerQuestion).toBe(30);
      expect(report.paceVerdict).toBe('Fast');
      expect(report.targetGap).toBe(-10);
      expect(report.readinessTier).toBe('Competitive Track (240-279)');
      expect(report.trendDeltaFromPrevious).toBe(35);
      expect(report.strongestSubjects.map((s) => s.subjectKey)).toContain('english-language');
      expect(report.weakestSubjects.map((s) => s.subjectKey)).toContain('chemistry');
      expect(report.weakestTopics.some((t) => t.topic === 'Stoichiometry')).toBe(true);
    });
  });

  describe('generateWeeklyMockIcs', () => {
    it('outputs a valid weekly recurring iCalendar event with 30-min reminder', () => {
      const schedule: WeeklyMockSchedule = {
        id: 'sched_1',
        recordType: 'weekly_mock_schedule',
        userId: 'guest',
        title: 'Saturday UTME Live Mock',
        dayOfWeek: 6,
        timeOfDay: '09:30',
        subjects: ['english-language', 'mathematics', 'physics', 'chemistry'],
        format: 'full_utme',
        questionsPerSubject: 40,
        durationMinutes: 120,
        targetScore: 280,
        reminderEnabled: true,
        status: 'active',
        createdAt: new Date(2026, 11, 10).toISOString(),
        updatedAt: new Date(2026, 11, 10).toISOString(),
      };

      const ics = generateWeeklyMockIcs(schedule, new Date(2026, 11, 11, 8, 0, 0));
      expect(ics).toContain('BEGIN:VCALENDAR');
      expect(ics).toContain('RRULE:FREQ=WEEKLY;BYDAY=SA');
      expect(ics).toContain('SUMMARY:Saturday UTME Live Mock (280 Target)');
      expect(ics).toContain('TRIGGER:-PT30M');
      expect(ics).toContain('END:VCALENDAR');
    });
  });

  describe('localStorage persistence fallback for schedules and attempts', () => {
    it('saves, lists, and deletes weekly mock schedules for guests', async () => {
      const saved = await saveWeeklyMockSchedule(
        {
          title: 'Sunday Speed Drill',
          dayOfWeek: 0,
          timeOfDay: '16:00',
          subjects: ['mathematics', 'physics', 'chemistry'],
          format: 'express_60',
          questionsPerSubject: 25,
          durationMinutes: 60,
          targetScore: 270,
          reminderEnabled: true,
          status: 'active',
        },
        null
      );

      expect(saved.subjects).toContain('english-language');
      const list = await getWeeklyMockSchedules(null);
      expect(list).toHaveLength(1);
      expect(list[0].title).toBe('Sunday Speed Drill');

      await deleteWeeklyMockSchedule(saved.id, null);
      const afterDelete = await getWeeklyMockSchedules(null);
      expect(afterDelete).toHaveLength(0);
    });

    it('saves and retrieves weekly mock attempt analytics', async () => {
      const report = computeInstantScoreAnalytics({
        subjects: ['english-language', 'mathematics'],
        questionsBySubject: {
          'english-language': [{ id: '1', answer: 'a' }],
          mathematics: [{ id: '2', answer: 'b' }],
        },
        answersBySubject: {
          'english-language': { '1': 'a' },
          mathematics: { '2': 'b' },
        },
        timeElapsedSeconds: 80,
        targetScore: 250,
      });

      const attempt = await saveWeeklyMockAttempt(
        {
          scheduleId: 'sched_test',
          scheduleTitle: 'Weekend Mock',
          report,
        },
        null
      );

      expect(attempt.report.utmeScaledScore).toBe(400);
      const attempts = await getWeeklyMockAttempts(null);
      expect(attempts).toHaveLength(1);
      expect(attempts[0].scheduleTitle).toBe('Weekend Mock');
    });
  });
});
