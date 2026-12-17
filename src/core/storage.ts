import {
  DEFAULT_SETTINGS,
  DEFAULT_TASKS,
  STORAGE_KEY,
  clampSettings,
} from './constants';
import type {
  PersistedAppData,
  SessionRecord,
  SharePayload,
  TaskItem,
  TimerSettings,
} from './types';

export function createDefaultData(): PersistedAppData {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    tasks: DEFAULT_TASKS.map((t) => ({ ...t })),
    activeTaskId: DEFAULT_TASKS[0].id,
    records: [],
    seenIntro: false,
  };
}

function sanitizeTasks(raw: unknown): TaskItem[] {
  if (!Array.isArray(raw)) return DEFAULT_TASKS.map((t) => ({ ...t }));
  const cleaned: TaskItem[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as TaskItem).id === 'string' &&
      typeof (item as TaskItem).name === 'string'
    ) {
      const id = (item as TaskItem).id.trim();
      const name = (item as TaskItem).name.trim().slice(0, 25);
      if (id && name && !seenIds.has(id)) {
        seenIds.add(id);
        cleaned.push({ id, name });
      }
    }
  }
  return cleaned.length > 0 ? cleaned : DEFAULT_TASKS.map((t) => ({ ...t }));
}

function sanitizeRecords(raw: unknown): SessionRecord[] {
  if (!Array.isArray(raw)) return [];
  const validTypes = new Set(['focus', 'eyeBreak', 'standBreak']);
  const cleaned: SessionRecord[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const rec = r as SessionRecord;
    if (
      typeof rec.id === 'string' &&
      validTypes.has(rec.type) &&
      typeof rec.taskId === 'string' &&
      Number.isFinite(rec.startedAt) &&
      Number.isFinite(rec.endedAt) &&
      Number.isFinite(rec.durationSec) &&
      rec.durationSec > 0
    ) {
      cleaned.push({
        id: rec.id,
        type: rec.type,
        taskId: rec.taskId,
        startedAt: rec.startedAt,
        endedAt: rec.endedAt,
        durationSec: Math.round(rec.durationSec),
        estimatedSteps:
          typeof rec.estimatedSteps === 'number' && Number.isFinite(rec.estimatedSteps)
            ? Math.max(0, Math.round(rec.estimatedSteps))
            : undefined,
      });
    }
  }
  return cleaned.slice(-5000);
}

export function normalizePersistedData(raw: unknown): PersistedAppData {
  if (!raw || typeof raw !== 'object') return createDefaultData();
  const obj = raw as Partial<PersistedAppData>;
  const settings = clampSettings(obj.settings ?? {});
  const tasks = sanitizeTasks(obj.tasks);
  const activeTaskId =
    typeof obj.activeTaskId === 'string' && tasks.some((t) => t.id === obj.activeTaskId)
      ? obj.activeTaskId
      : tasks[0].id;
  const records = sanitizeRecords(obj.records);

  return {
    version: 1,
    settings,
    tasks,
    activeTaskId,
    records,
    seenIntro: Boolean(obj.seenIntro),
  };
}

export function loadAppData(storage: Storage = window.localStorage): PersistedAppData {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultData();
    return normalizePersistedData(JSON.parse(raw));
  } catch {
    return createDefaultData();
  }
}

export function saveAppData(
  data: PersistedAppData,
  storage: Storage = window.localStorage,
): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors gracefully
  }
}

export function parseBackupJson(jsonText: string): {
  ok: true;
  data: PersistedAppData;
  wasClamped: boolean;
} | {
  ok: false;
  error: string;
} {
  try {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: '备份文件格式不正确。' };
    }
    const rawFocus = Number(parsed?.settings?.focusMinutes);
    const rawEye = Number(parsed?.settings?.eyeBreakSeconds);
    const normalized = normalizePersistedData(parsed);
    const wasClamped =
      (Number.isFinite(rawFocus) && rawFocus !== normalized.settings.focusMinutes) ||
      (Number.isFinite(rawEye) && rawEye !== normalized.settings.eyeBreakSeconds);
    return { ok: true, data: normalized, wasClamped };
  } catch {
    return { ok: false, error: '无法解析 JSON 备份文件，请确认文件完整。' };
  }
}

export function parseShareUrl(search: string): SharePayload | null {
  const params = new URLSearchParams(search);
  const from = params.get('from')?.trim().slice(0, 16);
  const note = params.get('note')?.trim().slice(0, 80);
  const focusRaw = params.get('focus');
  const eyeRaw = params.get('eye');
  const standRaw = params.get('stand');
  const roundsRaw = params.get('rounds');

  if (!from && !note && !focusRaw && !eyeRaw && !standRaw && !roundsRaw) {
    return null;
  }

  const partial: Partial<TimerSettings> = {};
  if (focusRaw !== null) partial.focusMinutes = Number(focusRaw);
  if (eyeRaw !== null) partial.eyeBreakSeconds = Number(eyeRaw);
  if (standRaw !== null) partial.standBreakMinutes = Number(standRaw);
  if (roundsRaw !== null) partial.roundsPerStand = Number(roundsRaw);

  const clamped = clampSettings(partial);

  return {
    from: from || undefined,
    note: note || undefined,
    focusMinutes: focusRaw !== null ? clamped.focusMinutes : undefined,
    eyeBreakSeconds: eyeRaw !== null ? clamped.eyeBreakSeconds : undefined,
    standBreakMinutes: standRaw !== null ? clamped.standBreakMinutes : undefined,
    roundsPerStand: roundsRaw !== null ? clamped.roundsPerStand : undefined,
  };
}

export function buildShareUrl(
  origin: string,
  settings: TimerSettings,
  fromName: string,
  note?: string,
): string {
  const url = new URL('/', origin);
  const safeFrom = fromName.trim().slice(0, 16) || 'Qing View';
  url.searchParams.set('from', safeFrom);
  url.searchParams.set('focus', String(settings.focusMinutes));
  url.searchParams.set('eye', String(settings.eyeBreakSeconds));
  url.searchParams.set('stand', String(settings.standBreakMinutes));
  url.searchParams.set('rounds', String(settings.roundsPerStand));
  if (note && note.trim()) {
    url.searchParams.set('note', note.trim().slice(0, 80));
  }
  return url.toString();
}
