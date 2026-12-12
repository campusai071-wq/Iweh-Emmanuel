import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Award,
  Bell,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FileText,
  Flame,
  Gauge,
  PauseCircle,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeNextWeeklyOccurrence,
  deleteWeeklyMockSchedule,
  downloadWeeklyMockIcs,
  getWeeklyMockAttempts,
  getWeeklyMockSchedules,
  MOCK_FORMAT_PRESETS,
  saveWeeklyMockSchedule,
  triggerWeeklyMockReminderNotification,
  WEEKDAY_NAMES,
  WeeklyMockAttemptAnalytics,
  WeeklyMockFormat,
  WeeklyMockSchedule,
} from '../services/weeklyMockService';
import {
  downloadPerformancePdfReport,
  mapWeeklyAttemptToPdfCbt,
} from '../services/pdfReportService';

interface SubjectOptionItem {
  key: string;
  label: string;
  topics?: string[];
}

interface WeeklyMockSchedulerProps {
  user?: any;
  subjectOptions: SubjectOptionItem[];
  defaultTargetScore?: number;
  onLaunchMock: (schedule: WeeklyMockSchedule) => void;
  onPracticeTopic?: (subjectKey: string, topic: string) => void;
}

export const WeeklyMockScheduler: React.FC<WeeklyMockSchedulerProps> = ({
  user,
  subjectOptions,
  defaultTargetScore = 260,
  onLaunchMock,
  onPracticeTopic,
}) => {
  const [schedules, setSchedules] = useState<WeeklyMockSchedule[]>([]);
  const [attempts, setAttempts] = useState<WeeklyMockAttemptAnalytics[]>([]);
  const [selectedScheduleId, setSelectedScheduleId] = useState<string | null>(null);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  // Form states
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState('Saturday 2027 UTME Live Mock');
  const [dayOfWeek, setDayOfWeek] = useState<number>(6); // Saturday
  const [timeOfDay, setTimeOfDay] = useState('10:00');
  const [format, setFormat] = useState<WeeklyMockFormat>('express_60');
  const [subjects, setSubjects] = useState<string[]>([
    'english-language',
    'mathematics',
    'physics',
    'chemistry',
  ]);
  const [targetScore, setTargetScore] = useState<number>(defaultTargetScore || 260);
  const [reminderEnabled, setReminderEnabled] = useState<boolean>(true);
  const [showForm, setShowForm] = useState<boolean>(false);

  const loadData = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [loadedSchedules, loadedAttempts] = await Promise.all([
        getWeeklyMockSchedules(user?.uid || null),
        getWeeklyMockAttempts(user?.uid || null),
      ]);
      setSchedules(loadedSchedules);
      setAttempts(loadedAttempts);
      if (loadedSchedules.length > 0 && !selectedScheduleId) {
        setSelectedScheduleId(loadedSchedules[0].id);
      }
      if (loadedAttempts.length > 0 && !selectedAttemptId) {
        setSelectedAttemptId(loadedAttempts[0].id);
      }
      if (loadedSchedules.length === 0) {
        setShowForm(true);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load weekly mock schedules.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [user?.uid]);

  useEffect(() => {
    const handleAttemptLogged = () => {
      loadData();
    };
    window.addEventListener('campusai_cbt_logged', handleAttemptLogged);
    return () => window.removeEventListener('campusai_cbt_logged', handleAttemptLogged);
  }, [user?.uid]);

  useEffect(() => {
    const interval = setInterval(() => {
      setNowTick(new Date());
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const primarySchedule = useMemo(() => {
    if (schedules.length === 0) return null;
    return schedules.find((s) => s.id === selectedScheduleId) || schedules[0];
  }, [schedules, selectedScheduleId]);

  const primaryOccurrence = useMemo(() => {
    if (!primarySchedule) return null;
    return computeNextWeeklyOccurrence(
      primarySchedule.dayOfWeek,
      primarySchedule.timeOfDay,
      nowTick,
      primarySchedule.status
    );
  }, [primarySchedule, nowTick]);

  const activeAttempt = useMemo(() => {
    if (attempts.length === 0) return null;
    return attempts.find((a) => a.id === selectedAttemptId) || attempts[0];
  }, [attempts, selectedAttemptId]);

  const bestScore = useMemo(() => {
    if (attempts.length === 0) return 0;
    return Math.max(...attempts.map((a) => a.report.utmeScaledScore));
  }, [attempts]);

  const trendChartData = useMemo(() => {
    return [...attempts]
      .reverse()
      .slice(-12)
      .map((a, idx) => ({
        name: a.weekLabel || `Mock ${idx + 1}`,
        score: a.report.utmeScaledScore,
        target: a.report.targetScore || targetScore || 260,
        accuracy: a.report.accuracy,
      }));
  }, [attempts, targetScore]);

  const toggleFormSubject = (key: string) => {
    setSubjects((prev) => {
      if (prev.includes(key)) {
        if (key === 'english-language') return prev;
        return prev.filter((s) => s !== key);
      }
      if (prev.length >= 4) return prev;
      return [...prev, key];
    });
  };

  const resetForm = () => {
    setEditingId(undefined);
    setTitle('Saturday 2027 UTME Live Mock');
    setDayOfWeek(6);
    setTimeOfDay('10:00');
    setFormat('express_60');
    setSubjects(['english-language', 'mathematics', 'physics', 'chemistry']);
    setTargetScore(defaultTargetScore || 260);
    setReminderEnabled(true);
  };

  const handleEditSchedule = (sched: WeeklyMockSchedule) => {
    setEditingId(sched.id);
    setTitle(sched.title);
    setDayOfWeek(sched.dayOfWeek);
    setTimeOfDay(sched.timeOfDay);
    setFormat(sched.format);
    setSubjects(sched.subjects.length > 0 ? sched.subjects : ['english-language', 'mathematics', 'physics', 'chemistry']);
    setTargetScore(sched.targetScore || 260);
    setReminderEnabled(sched.reminderEnabled);
    setShowForm(true);
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const preset = MOCK_FORMAT_PRESETS[format];
      const existing = editingId ? schedules.find((s) => s.id === editingId) : undefined;
      const saved = await saveWeeklyMockSchedule(
        {
          id: editingId,
          createdAt: existing?.createdAt,
          lastCompletedAt: existing?.lastCompletedAt,
          lastScore: existing?.lastScore,
          title: title.trim() || 'Weekly 2027 UTME Live Mock',
          dayOfWeek,
          timeOfDay,
          subjects,
          format,
          questionsPerSubject: preset.questionsPerSubject,
          durationMinutes: preset.durationMinutes,
          targetScore,
          reminderEnabled,
          status: existing?.status || 'active',
        },
        user?.uid || null
      );

      if (reminderEnabled) {
        await triggerWeeklyMockReminderNotification(saved);
      }

      await loadData();
      setSelectedScheduleId(saved.id);
      setShowForm(false);
      resetForm();
      setNoticeMsg(`Saved "${saved.title}" for every ${WEEKDAY_NAMES[saved.dayOfWeek]} at ${saved.timeOfDay}.`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to save weekly mock schedule.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleTogglePause = async (sched: WeeklyMockSchedule) => {
    setErrorMsg(null);
    try {
      const nextStatus = sched.status === 'active' ? 'paused' : 'active';
      await saveWeeklyMockSchedule({ ...sched, status: nextStatus }, user?.uid || null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update schedule status.');
    }
  };

  const handleDeleteSchedule = async (scheduleId: string) => {
    setErrorMsg(null);
    try {
      await deleteWeeklyMockSchedule(scheduleId, user?.uid || null);
      if (selectedScheduleId === scheduleId) setSelectedScheduleId(null);
      await loadData();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to delete schedule.');
    }
  };

  const handleEnableBrowserReminder = async (sched: WeeklyMockSchedule) => {
    const result = await triggerWeeklyMockReminderNotification(sched);
    setNoticeMsg(result.message);
  };

  const getSubjectLabel = (key: string) =>
    subjectOptions.find((s) => s.key === key)?.label ||
    key.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-emerald-950 to-slate-900 text-white p-6 sm:p-8 rounded-3xl shadow-xl border border-emerald-500/30 relative overflow-hidden">
        <div className="pointer-events-none absolute -top-12 -right-12 w-56 h-56 rounded-full bg-emerald-500/15 blur-3xl" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[11px] font-black uppercase tracking-widest border border-emerald-500/30">
              🎄 Weekly Live 2027 UTME CBT Mocks
            </span>
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
              Weekly Live Mock Scheduler &amp; Instant Score Analytics
            </h1>
            <p className="text-slate-300 text-xs sm:text-sm leading-relaxed">
              Lock in recurring weekly UTME mock sessions, launch live timed CBT exams right inside your exam window, and unlock instant `/400` analytics with pacing &amp; topic diagnostics immediately upon submission.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 shrink-0">
            <div className="bg-white/5 border border-white/10 rounded-2xl p-3.5 text-center">
              <div className="text-[10px] font-black uppercase tracking-wider text-slate-400">Schedules</div>
              <div className="text-xl sm:text-2xl font-black text-white mt-0.5">{schedules.length}</div>
            </div>
            <div className="bg-white/5 border border-white/10 rounded-2xl p-3.5 text-center">
              <div className="text-[10px] font-black uppercase tracking-wider text-slate-400">Mocks Done</div>
              <div className="text-xl sm:text-2xl font-black text-cyan-300 mt-0.5">{attempts.length}</div>
            </div>
            <div className="bg-white/5 border border-white/10 rounded-2xl p-3.5 text-center">
              <div className="text-[10px] font-black uppercase tracking-wider text-slate-400">Best UTME</div>
              <div className="text-xl sm:text-2xl font-black text-emerald-400 mt-0.5">
                {bestScore > 0 ? bestScore : '--'}
                <span className="text-[10px] text-slate-400 font-bold">/400</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center gap-2.5">
          <AlertCircle size={16} className="shrink-0 text-rose-600" />
          <span>{errorMsg}</span>
        </div>
      )}

      {noticeMsg && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
            <span>{noticeMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            className="text-[11px] font-black text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Active Countdown & Live Window Hero Card */}
      {primarySchedule && primaryOccurrence && (
        <div
          className={`rounded-3xl border p-6 sm:p-7 shadow-lg transition-all ${
            primaryOccurrence.isLiveWindowOpen
              ? 'bg-gradient-to-br from-emerald-900 via-teal-900 to-slate-900 border-emerald-400/50 text-white'
              : 'bg-white border-slate-200 text-slate-900'
          }`}
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {primaryOccurrence.isLiveWindowOpen ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-400 text-slate-950 text-[11px] font-black uppercase tracking-wider animate-pulse">
                    <span className="w-2 h-2 rounded-full bg-slate-950" /> Live Exam Window Open
                  </span>
                ) : primaryOccurrence.status === 'paused' ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-800 text-[11px] font-black uppercase tracking-wider">
                    <PauseCircle size={13} /> Paused
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-black uppercase tracking-wider">
                    <Clock size={13} /> Next Weekly Live Mock
                  </span>
                )}
                <span
                  className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                    primaryOccurrence.isLiveWindowOpen
                      ? 'bg-white/10 text-emerald-200'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  Every {WEEKDAY_NAMES[primarySchedule.dayOfWeek]} • {primarySchedule.timeOfDay}
                </span>
                <span
                  className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                    primaryOccurrence.isLiveWindowOpen
                      ? 'bg-white/10 text-cyan-200'
                      : 'bg-blue-50 text-blue-700'
                  }`}
                >
                  {MOCK_FORMAT_PRESETS[primarySchedule.format]?.badge || `${primarySchedule.durationMinutes} mins`}
                </span>
              </div>

              <div>
                <h2 className="text-xl sm:text-2xl font-black tracking-tight">{primarySchedule.title}</h2>
                <div className="flex flex-wrap items-center gap-1.5 mt-2">
                  {primarySchedule.subjects.map((subKey) => (
                    <span
                      key={subKey}
                      className={`text-[11px] font-bold px-2.5 py-1 rounded-xl ${
                        primaryOccurrence.isLiveWindowOpen
                          ? 'bg-white/10 text-white border border-white/15'
                          : 'bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      {getSubjectLabel(subKey)}
                    </span>
                  ))}
                  <span
                    className={`text-[11px] font-black px-2.5 py-1 rounded-xl ${
                      primaryOccurrence.isLiveWindowOpen
                        ? 'bg-amber-400/20 text-amber-200 border border-amber-400/30'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    Target: {primarySchedule.targetScore}/400
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-3 shrink-0">
              <div
                className={`px-4 py-2.5 rounded-2xl text-center sm:text-right border ${
                  primaryOccurrence.isLiveWindowOpen
                    ? 'bg-black/25 border-emerald-400/30 text-emerald-200'
                    : 'bg-slate-900 border-slate-800 text-white'
                }`}
              >
                <div className="text-[10px] font-black uppercase tracking-widest opacity-75">
                  {primaryOccurrence.isLiveWindowOpen ? 'Window Status' : 'Countdown to Start'}
                </div>
                <div className="text-lg sm:text-xl font-black font-mono tracking-tight">
                  {primaryOccurrence.countdownText}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onLaunchMock(primarySchedule)}
                  className={`px-5 py-3 rounded-2xl font-black text-xs uppercase tracking-wider shadow-lg flex items-center gap-2 transition-all cursor-pointer active:scale-95 ${
                    primaryOccurrence.isLiveWindowOpen
                      ? 'bg-emerald-400 hover:bg-emerald-300 text-slate-950 shadow-emerald-500/30'
                      : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/20'
                  }`}
                >
                  <Play size={15} fill="currentColor" />
                  <span>{primaryOccurrence.isLiveWindowOpen ? 'Enter Live Exam Now' : 'Launch Practice Mock'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => downloadWeeklyMockIcs(primarySchedule)}
                  className={`px-3.5 py-3 rounded-2xl font-bold text-xs flex items-center gap-1.5 border transition-all cursor-pointer ${
                    primaryOccurrence.isLiveWindowOpen
                      ? 'bg-white/10 hover:bg-white/20 border-white/20 text-white'
                      : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700'
                  }`}
                  title="Download weekly recurring calendar invite (.ics)"
                >
                  <Download size={14} /> Calendar (.ics)
                </button>
                <button
                  type="button"
                  onClick={() => handleEnableBrowserReminder(primarySchedule)}
                  className={`px-3.5 py-3 rounded-2xl font-bold text-xs flex items-center gap-1.5 border transition-all cursor-pointer ${
                    primaryOccurrence.isLiveWindowOpen
                      ? 'bg-white/10 hover:bg-white/20 border-white/20 text-white'
                      : 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700'
                  }`}
                  title="Test & enable browser reminder alert"
                >
                  <Bell size={14} /> Alert
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Schedules Grid + Create/Edit Form */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <Calendar size={20} className="text-emerald-600" />
              Your Weekly Mock Schedules
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Customize recurring weekly UTME mock timetables across your 4 JAMB subjects.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (showForm) {
                  setShowForm(false);
                  resetForm();
                } else {
                  resetForm();
                  setShowForm(true);
                }
              }}
              className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Plus size={15} /> {showForm ? 'Close Form' : 'New Weekly Schedule'}
            </button>
          </div>
        </div>

        {/* Create / Edit Form */}
        {showForm && (
          <form
            onSubmit={handleSaveSchedule}
            className="p-5 sm:p-6 rounded-2xl bg-slate-50 border border-slate-200 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-black uppercase tracking-wider text-slate-800">
                {editingId ? 'Edit Weekly Mock Schedule' : 'Schedule Weekly Live 2027 UTME Mock'}
              </h4>
              {editingId && (
                <button
                  type="button"
                  onClick={() => {
                    resetForm();
                    setShowForm(false);
                  }}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2">
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 mb-1.5">
                  Mock Session Title
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Saturday 2027 UTME Live Mock"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-900 focus:border-emerald-500 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 mb-1.5">
                  Start Time (Local)
                </label>
                <input
                  type="time"
                  required
                  value={timeOfDay}
                  onChange={(e) => setTimeOfDay(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-900 focus:border-emerald-500 outline-none"
                />
              </div>
            </div>

            {/* Weekday Picker */}
            <div>
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 mb-2">
                Weekly Exam Day
              </label>
              <div className="grid grid-cols-4 sm:grid-cols-7 gap-2">
                {WEEKDAY_NAMES.map((dayName, idx) => (
                  <button
                    key={dayName}
                    type="button"
                    onClick={() => setDayOfWeek(idx)}
                    className={`py-2.5 px-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer ${
                      dayOfWeek === idx
                        ? 'bg-emerald-600 border-emerald-600 text-white shadow-sm'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-300'
                    }`}
                  >
                    {dayName.slice(0, 3)}
                  </button>
                ))}
              </div>
            </div>

            {/* Exam Format Preset */}
            <div>
              <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 mb-2">
                Exam Format &amp; Timing
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(Object.keys(MOCK_FORMAT_PRESETS) as WeeklyMockFormat[]).map((fmtKey) => {
                  const preset = MOCK_FORMAT_PRESETS[fmtKey];
                  const active = format === fmtKey;
                  return (
                    <button
                      key={fmtKey}
                      type="button"
                      onClick={() => setFormat(fmtKey)}
                      className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                        active
                          ? 'bg-emerald-50 border-emerald-500 text-emerald-950 shadow-xs'
                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-black">{preset.label}</span>
                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-emerald-600/10 text-emerald-700">
                          {preset.badge}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-snug">{preset.description}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4 Subject Combination */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600">
                  UTME Subjects ({subjects.length} / 4)
                </label>
                <span className="text-[11px] text-slate-500">Use of English is compulsory</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {subjectOptions.map((sub) => {
                  const selected = subjects.includes(sub.key);
                  const compulsory = sub.key === 'english-language';
                  return (
                    <button
                      key={sub.key}
                      type="button"
                      disabled={compulsory}
                      onClick={() => toggleFormSubject(sub.key)}
                      className={`px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-1.5 transition-all ${
                        selected
                          ? 'bg-slate-900 border-slate-900 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                      } ${compulsory ? 'opacity-90 cursor-not-allowed' : 'cursor-pointer'}`}
                    >
                      <span className="truncate">{sub.label}</span>
                      {selected && <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Target Score & Reminder */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div>
                <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 mb-1.5">
                  Target 2027 UTME Score: <span className="text-emerald-700 font-black">{targetScore} / 400</span>
                </label>
                <input
                  type="range"
                  min={160}
                  max={380}
                  step={5}
                  value={targetScore}
                  onChange={(e) => setTargetScore(Number(e.target.value))}
                  className="w-full accent-emerald-600 cursor-pointer"
                />
              </div>

              <label className="flex items-center gap-3 p-3.5 rounded-xl bg-white border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reminderEnabled}
                  onChange={(e) => setReminderEnabled(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600"
                />
                <div>
                  <div className="text-xs font-extrabold text-slate-900">Enable Weekly Reminder Alert</div>
                  <div className="text-[10px] text-slate-500">Prompts notification alert when saving schedule</div>
                </div>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="submit"
                disabled={isSaving || subjects.length === 0}
                className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black text-xs uppercase tracking-wider shadow-md flex items-center gap-2 cursor-pointer"
              >
                {isSaving ? <RefreshCw size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                <span>{isSaving ? 'Saving...' : editingId ? 'Update Weekly Mock' : 'Save Weekly Schedule'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Saved Schedules List */}
        {isLoading ? (
          <div className="py-10 text-center text-xs text-slate-500 font-bold">Loading your weekly mock schedules...</div>
        ) : schedules.length === 0 ? (
          <div className="p-6 rounded-2xl border border-dashed border-slate-300 text-center space-y-2 bg-slate-50/70">
            <p className="text-sm font-bold text-slate-800">No weekly mock schedule saved yet</p>
            <p className="text-xs text-slate-500">
              Use the form above to pick your weekly UTME exam day, time, and 4-subject combination.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {schedules.map((sched) => {
              const occ = computeNextWeeklyOccurrence(sched.dayOfWeek, sched.timeOfDay, nowTick, sched.status);
              const isSelected = primarySchedule?.id === sched.id;
              return (
                <div
                  key={sched.id}
                  onClick={() => setSelectedScheduleId(sched.id)}
                  className={`p-5 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-4 ${
                    isSelected
                      ? 'border-emerald-500 bg-emerald-50/40 shadow-sm'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                            occ.isLiveWindowOpen
                              ? 'bg-emerald-600 text-white'
                              : occ.status === 'paused'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {occ.isLiveWindowOpen ? 'LIVE NOW' : occ.status === 'paused' ? 'Paused' : occ.countdownText}
                        </span>
                        <h4 className="text-base font-black text-slate-900 mt-1.5">{sched.title}</h4>
                      </div>
                      {typeof sched.lastScore === 'number' && (
                        <div className="text-right shrink-0">
                          <div className="text-[10px] font-bold uppercase text-slate-400">Last Score</div>
                          <div className="text-sm font-black text-emerald-700">{sched.lastScore}/400</div>
                        </div>
                      )}
                    </div>

                    <div className="text-xs text-slate-600 font-semibold">
                      Every {WEEKDAY_NAMES[sched.dayOfWeek]} at {sched.timeOfDay} •{' '}
                      {MOCK_FORMAT_PRESETS[sched.format]?.badge || `${sched.durationMinutes}m`} • Target{' '}
                      {sched.targetScore}/400
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {sched.subjects.map((sub) => (
                        <span
                          key={sub}
                          className="text-[10px] font-bold px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700"
                        >
                          {getSubjectLabel(sub)}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200/80"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onLaunchMock(sched)}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 cursor-pointer"
                    >
                      <Zap size={13} /> Start Mock
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => downloadWeeklyMockIcs(sched)}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        title="Download .ics Calendar Reminder"
                      >
                        <Download size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleEditSchedule(sched)}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        title="Edit Schedule"
                      >
                        <Edit3 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleTogglePause(sched)}
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer"
                        title={sched.status === 'active' ? 'Pause Schedule' : 'Resume Schedule'}
                      >
                        {sched.status === 'active' ? <PauseCircle size={14} /> : <Play size={14} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSchedule(sched.id)}
                        className="p-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 cursor-pointer"
                        title="Delete Schedule"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Instant Score Analytics Dashboard */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-50 text-cyan-700 border border-cyan-200 text-[10px] font-black uppercase tracking-wider">
              <Sparkles size={12} /> Zero-Delay Telemetry
            </span>
            <h3 className="text-xl font-black text-slate-900 mt-1 flex items-center gap-2">
              <Gauge size={22} className="text-emerald-600" />
              Instant 2027 UTME Score Analytics
            </h3>
            <p className="text-xs text-slate-500">
              Deterministic UTME `/400` scaling, speed benchmarking (vs 40s JAMB pace), and topic-level diagnostics computed the instant you submit.
            </p>
          </div>

          {attempts.length > 0 && activeAttempt && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={activeAttempt.id}
                onChange={(e) => setSelectedAttemptId(e.target.value)}
                className="px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-50 text-xs font-bold text-slate-800 outline-none focus:border-emerald-500"
              >
                {attempts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.formattedDate} — {a.report.utmeScaledScore}/400 ({a.scheduleTitle || a.weekLabel})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  downloadPerformancePdfReport({
                    userId: user?.uid || null,
                    studentName: user?.displayName,
                    studentEmail: user?.email,
                    targetUtmeScore: activeAttempt.report.targetScore,
                    cbtResult: mapWeeklyAttemptToPdfCbt(activeAttempt),
                    recentCbtTrend: attempts.slice(0, 6).map((a) => ({
                      label: a.formattedDate || a.weekLabel,
                      examType: 'Weekly UTME Mock',
                      score: a.report.utmeScaledScore,
                      maxScore: 400,
                      accuracy: a.report.accuracy,
                    })),
                  })
                }
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-emerald-600 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer shrink-0"
              >
                <FileText size={14} /> Download PDF
              </button>
            </div>
          )}
        </div>

        {!activeAttempt ? (
          <div className="p-8 rounded-2xl bg-slate-50 border border-dashed border-slate-300 text-center space-y-3">
            <Activity size={32} className="mx-auto text-emerald-500" />
            <h4 className="text-base font-black text-slate-900">Complete Your First Weekly Mock for Instant Analytics</h4>
            <p className="text-xs text-slate-500 max-w-lg mx-auto">
              Once you submit any weekly scheduled mock or JAMB UTME simulation, your `/400` scaled score, 4-subject breakdown, pace verdict, and weak-topic action list appear here automatically.
            </p>
            {primarySchedule && (
              <button
                type="button"
                onClick={() => onLaunchMock(primarySchedule)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase tracking-wider cursor-pointer"
              >
                <Zap size={14} /> Start Scheduled Mock Now
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {/* Top Analytics KPI Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-2xl bg-slate-900 text-white space-y-1">
                <div className="text-[10px] font-black uppercase tracking-wider text-slate-400">UTME Scaled Score</div>
                <div className="text-3xl font-black text-emerald-400">
                  {activeAttempt.report.utmeScaledScore}
                  <span className="text-sm text-slate-400 font-bold"> / 400</span>
                </div>
                <div className="text-[11px] font-bold text-slate-300">{activeAttempt.report.readinessTier}</div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Target Gap</div>
                <div
                  className={`text-2xl font-black flex items-center gap-1 ${
                    activeAttempt.report.targetGap >= 0 ? 'text-emerald-600' : 'text-amber-600'
                  }`}
                >
                  {activeAttempt.report.targetGap >= 0 ? (
                    <>
                      <TrendingUp size={20} /> +{activeAttempt.report.targetGap}
                    </>
                  ) : (
                    <>
                      <Target size={20} /> {activeAttempt.report.targetGap}
                    </>
                  )}
                </div>
                <div className="text-[11px] font-semibold text-slate-500">
                  vs {activeAttempt.report.targetScore}/400 target
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Speed &amp; Pacing</div>
                <div className="text-2xl font-black text-slate-900">
                  {activeAttempt.report.secondsPerQuestion}s
                  <span className="text-xs font-bold text-slate-500"> / q</span>
                </div>
                <div
                  className={`text-[11px] font-extrabold ${
                    activeAttempt.report.paceVerdict === 'Fast'
                      ? 'text-emerald-600'
                      : activeAttempt.report.paceVerdict === 'Optimal'
                      ? 'text-blue-600'
                      : 'text-rose-600'
                  }`}
                >
                  {activeAttempt.report.paceVerdict} Pace (40s JAMB benchmark)
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[10px] font-black uppercase tracking-wider text-slate-500">Accuracy &amp; Delta</div>
                <div className="text-2xl font-black text-slate-900">
                  {activeAttempt.report.accuracy}%
                  <span className="text-xs font-bold text-slate-500">
                    {' '}
                    ({activeAttempt.report.totalRawScore}/{activeAttempt.report.totalQuestions})
                  </span>
                </div>
                <div className="text-[11px] font-bold text-slate-600 flex items-center gap-1">
                  {activeAttempt.report.trendDeltaFromPrevious === null ? (
                    'Baseline mock recorded'
                  ) : activeAttempt.report.trendDeltaFromPrevious >= 0 ? (
                    <span className="text-emerald-600 flex items-center gap-1">
                      <TrendingUp size={12} /> +{activeAttempt.report.trendDeltaFromPrevious} pts vs last week
                    </span>
                  ) : (
                    <span className="text-rose-600 flex items-center gap-1">
                      <TrendingDown size={12} /> {activeAttempt.report.trendDeltaFromPrevious} pts vs last week
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 4-Subject Scaled Score Breakdown */}
            <div className="space-y-3">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-600">
                Subject Scaled Scores (out of 100 per paper)
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {activeAttempt.report.subjectBreakdown.map((sub) => {
                  const barColor =
                    sub.scaledScore >= 70
                      ? 'bg-emerald-500'
                      : sub.scaledScore >= 50
                      ? 'bg-amber-500'
                      : 'bg-rose-500';
                  return (
                    <div key={sub.subjectKey} className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between text-xs font-extrabold text-slate-900">
                        <span>{sub.subjectLabel}</span>
                        <span>
                          {sub.scaledScore}/100{' '}
                          <span className="text-slate-500 font-semibold">
                            ({sub.rawScore}/{sub.totalQuestions})
                          </span>
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${sub.scaledScore}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Topic Strength & Weakness Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-5 rounded-2xl bg-emerald-50/60 border border-emerald-200 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-emerald-900 flex items-center gap-1.5">
                  <Award size={15} className="text-emerald-600" /> Strongest Topics
                </h4>
                {activeAttempt.report.strongestTopics.length === 0 ? (
                  <p className="text-xs text-slate-500">Keep practicing to surface mastered topics (≥70% accuracy).</p>
                ) : (
                  <div className="space-y-2">
                    {activeAttempt.report.strongestTopics.map((topic, idx) => (
                      <div
                        key={`${topic.subjectKey}-${topic.topic}-${idx}`}
                        className="p-3 rounded-xl bg-white border border-emerald-200/70 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="text-xs font-extrabold text-slate-900">{topic.topic}</div>
                          <div className="text-[10px] text-slate-500">
                            {topic.subjectLabel} • {topic.correct}/{topic.attempted} correct
                          </div>
                        </div>
                        <span className="text-sm font-black text-emerald-700">{topic.accuracy}%</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-5 rounded-2xl bg-rose-50/60 border border-rose-200 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-rose-900 flex items-center gap-1.5">
                  <Flame size={15} className="text-rose-600" /> Priority Revision Topics
                </h4>
                {activeAttempt.report.weakestTopics.length === 0 ? (
                  <p className="text-xs text-slate-500">Great job — no low-accuracy topics flagged in this session!</p>
                ) : (
                  <div className="space-y-2">
                    {activeAttempt.report.weakestTopics.map((topic, idx) => (
                      <div
                        key={`${topic.subjectKey}-${topic.topic}-${idx}`}
                        className="p-3 rounded-xl bg-white border border-rose-200/70 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="text-xs font-extrabold text-slate-900">{topic.topic}</div>
                          <div className="text-[10px] text-slate-500">
                            {topic.subjectLabel} • {topic.correct}/{topic.attempted} correct
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-black text-rose-600">{topic.accuracy}%</span>
                          {onPracticeTopic && (
                            <button
                              type="button"
                              onClick={() => onPracticeTopic(topic.subjectKey, topic.topic)}
                              className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-black uppercase cursor-pointer"
                            >
                              Drill
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Week-over-Week Score Trajectory Chart */}
            {trendChartData.length > 0 && (
              <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-700">
                      Week-over-Week 2027 UTME Score Trajectory
                    </h4>
                    <p className="text-[11px] text-slate-500">Tracks your weekly live mock progress vs your target score.</p>
                  </div>
                </div>
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={trendChartData}>
                      <defs>
                        <linearGradient id="weeklyMockGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#cbd5e1" opacity={0.4} />
                      <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569', fontWeight: 700 }} />
                      <YAxis domain={[0, 400]} tick={{ fontSize: 11, fill: '#475569', fontWeight: 700 }} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0f172a',
                          borderColor: '#1e293b',
                          borderRadius: '12px',
                          color: '#f8fafc',
                          fontSize: '12px',
                          fontWeight: 700,
                        }}
                      />
                      <ReferenceLine
                        y={activeAttempt.report.targetScore}
                        stroke="#f59e0b"
                        strokeDasharray="4 4"
                        label={{
                          value: `Target ${activeAttempt.report.targetScore}`,
                          position: 'insideTopRight',
                          fill: '#d97706',
                          fontSize: 11,
                          fontWeight: 800,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="score"
                        name="UTME Score (/400)"
                        stroke="#10b981"
                        strokeWidth={3}
                        fill="url(#weeklyMockGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default WeeklyMockScheduler;
