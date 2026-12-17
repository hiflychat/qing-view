import { APP_DOMAIN } from './constants';
import type { SessionRecord, StatsPeriod, TaskItem } from './types';

export interface StatsSummary {
  totalFocusSec: number;
  focusRounds: number;
  eyeBreaks: number;
  standBreaks: number;
  totalEstimatedSteps: number;
  streakDays: number;
  taskBreakdown: Array<{
    taskId: string;
    taskName: string;
    focusSec: number;
    rounds: number;
    percent: number;
  }>;
  timeOfDayBuckets: Array<{ label: string; minutes: number }>;
  weekdayBuckets: Array<{ label: string; minutes: number }>;
  filteredRecords: SessionRecord[];
}

function getPeriodCutoff(period: StatsPeriod, now: number): number {
  const d = new Date(now);
  if (period === 'today') {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  if (period === 'week') {
    return now - 7 * 24 * 60 * 60 * 1000;
  }
  if (period === 'month') {
    return now - 30 * 24 * 60 * 60 * 1000;
  }
  if (period === 'year') {
    return now - 365 * 24 * 60 * 60 * 1000;
  }
  return 0;
}

function toDayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

export function computeStreakDays(records: SessionRecord[], now = Date.now()): number {
  const activeDays = new Set<string>();
  for (const r of records) {
    if (r.type === 'eyeBreak' || r.type === 'standBreak' || r.type === 'focus') {
      activeDays.add(toDayKey(r.endedAt));
    }
  }
  if (activeDays.size === 0) return 0;

  let streak = 0;
  const cursor = new Date(now);
  // If user hasn't logged today yet, check starting from yesterday
  if (!activeDays.has(toDayKey(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (activeDays.has(toDayKey(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

export function computeStats(
  records: SessionRecord[],
  tasks: TaskItem[],
  period: StatsPeriod,
  selectedTaskIds: Set<string> | null,
  now = Date.now(),
): StatsSummary {
  const cutoff = getPeriodCutoff(period, now);
  const taskNameMap = new Map(tasks.map((t) => [t.id, t.name]));

  const filteredRecords = records.filter((r) => {
    if (r.endedAt < cutoff) return false;
    if (selectedTaskIds && selectedTaskIds.size > 0 && !selectedTaskIds.has(r.taskId)) {
      return false;
    }
    return true;
  });

  let totalFocusSec = 0;
  let focusRounds = 0;
  let eyeBreaks = 0;
  let standBreaks = 0;
  let totalEstimatedSteps = 0;

  const taskTotals = new Map<string, { focusSec: number; rounds: number }>();
  const timeOfDaySec = [0, 0, 0, 0]; // 0-6, 6-12, 12-18, 18-24
  const weekdaySec = [0, 0, 0, 0, 0, 0, 0]; // Mon..Sun

  for (const r of filteredRecords) {
    if (r.type === 'focus') {
      totalFocusSec += r.durationSec;
      focusRounds += 1;

      const cur = taskTotals.get(r.taskId) ?? { focusSec: 0, rounds: 0 };
      cur.focusSec += r.durationSec;
      cur.rounds += 1;
      taskTotals.set(r.taskId, cur);

      const d = new Date(r.endedAt);
      const bucketIdx = Math.min(3, Math.floor(d.getHours() / 6));
      timeOfDaySec[bucketIdx] += r.durationSec;

      const dayIdx = (d.getDay() + 6) % 7; // Mon=0..Sun=6
      weekdaySec[dayIdx] += r.durationSec;
    } else if (r.type === 'eyeBreak') {
      eyeBreaks += 1;
      totalEstimatedSteps += r.estimatedSteps ?? 0;
    } else if (r.type === 'standBreak') {
      standBreaks += 1;
      totalEstimatedSteps += r.estimatedSteps ?? 0;
    }
  }

  const taskBreakdown = Array.from(taskTotals.entries())
    .map(([taskId, v]) => ({
      taskId,
      taskName: taskNameMap.get(taskId) ?? '其他场景',
      focusSec: v.focusSec,
      rounds: v.rounds,
      percent: totalFocusSec > 0 ? Math.round((v.focusSec / totalFocusSec) * 100) : 0,
    }))
    .sort((a, b) => b.focusSec - a.focusSec);

  const timeLabels = ['00:00 - 06:00', '06:00 - 12:00', '12:00 - 18:00', '18:00 - 24:00'];
  const weekdayLabels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  return {
    totalFocusSec,
    focusRounds,
    eyeBreaks,
    standBreaks,
    totalEstimatedSteps,
    streakDays: computeStreakDays(records, now),
    taskBreakdown,
    timeOfDayBuckets: timeLabels.map((label, i) => ({
      label,
      minutes: Math.round(timeOfDaySec[i] / 60),
    })),
    weekdayBuckets: weekdayLabels.map((label, i) => ({
      label,
      minutes: Math.round(weekdaySec[i] / 60),
    })),
    filteredRecords: [...filteredRecords].sort((a, b) => b.endedAt - a.endedAt),
  };
}

export function buildDailyCheckInText(
  todayStats: StatsSummary,
  userName: string,
): string {
  const focusMin = Math.round(todayStats.totalFocusSec / 60);
  const name = userName.trim();
  const header = name ? `🌿 Qing View · ${name}今日守护` : `🌿 Qing View · 今日守护`;
  return [
    header,
    `专注 ${focusMin} 分钟 · 远眺 ${todayStats.eyeBreaks + todayStats.standBreaks} 次 · 漫步约 ${todayStats.totalEstimatedSteps} 步`,
    `连续第 ${todayStats.streakDays} 天，愿眼眸常晴。`,
    `https://${APP_DOMAIN}`,
  ].join('\n');
}
