import type { AccentId, TaskItem, ThemeId, TimerSettings } from './types';

export const APP_NAME = 'Qing View';
export const APP_EN_NAME = 'Qing View';
export const APP_TAGLINE = 'Qing View · 20-20-20 护眼与起身漫步';
export const APP_DOMAIN = 'qingview.hifly512.ggff.net';
export const STORAGE_KEY = 'qingview_eye_care_v1';

// Strict health guardrails
export const MIN_FOCUS_MIN = 5;
export const MAX_FOCUS_MIN = 45;
export const DEFAULT_FOCUS_MIN = 20;

export const MIN_EYE_BREAK_SEC = 20;
export const MAX_EYE_BREAK_SEC = 120;
export const DEFAULT_EYE_BREAK_SEC = 20;

export const MIN_STAND_BREAK_MIN = 1;
export const MAX_STAND_BREAK_MIN = 15;
export const DEFAULT_STAND_BREAK_MIN = 5;

export const MIN_ROUNDS_PER_STAND = 1;
export const MAX_ROUNDS_PER_STAND = 3;
export const DEFAULT_ROUNDS_PER_STAND = 2;

export const SNOOZE_MINUTES = 5;
export const WALK_CADENCE_STEPS_PER_MIN = 90;

export const DEFAULT_TASKS: TaskItem[] = [
  { id: 'default-work', name: '科研' },
  { id: 'default-study', name: '备课' },
  { id: 'default-code', name: '阅读' },
  { id: 'default-leisure', name: '日常' },
];

export const DEFAULT_SETTINGS: TimerSettings = {
  focusMinutes: DEFAULT_FOCUS_MIN,
  eyeBreakSeconds: DEFAULT_EYE_BREAK_SEC,
  standBreakMinutes: DEFAULT_STAND_BREAK_MIN,
  roundsPerStand: DEFAULT_ROUNDS_PER_STAND,
  theme: 'night',
  accent: 'emerald',
  tone: 'chime',
  notifications: 'enabled',
  ambient: 'off',
  ambientVolume: 65,
  autoStartFocus: false,
  autoStartBreak: false,
  showRestModal: true,
  pipMethod: 'document',
  pipDoubleClickRestore: true,
  enableStepCadence: true,
  userName: '',
};

export interface PresetConfig {
  id: string;
  label: string;
  summary: string;
  focusMinutes: number;
  eyeBreakSeconds: number;
  standBreakMinutes: number;
  roundsPerStand: number;
}

export const QUICK_PRESETS: PresetConfig[] = [
  {
    id: 'standard-20',
    label: '20 · 20 · 20',
    summary: '20m 专注 · 20s 远眺 · 5m 漫步',
    focusMinutes: 20,
    eyeBreakSeconds: 20,
    standBreakMinutes: 5,
    roundsPerStand: 2,
  },
  {
    id: 'deep-30',
    label: '30 分钟专注',
    summary: '30m 专注 · 30s 远眺 · 3m 漫步',
    focusMinutes: 30,
    eyeBreakSeconds: 30,
    standBreakMinutes: 3,
    roundsPerStand: 1,
  },
  {
    id: 'cap-45',
    label: '45 分钟上限',
    summary: '45m 上限 · 30s 远眺 · 5m 漫步',
    focusMinutes: 45,
    eyeBreakSeconds: 30,
    standBreakMinutes: 5,
    roundsPerStand: 1,
  },
];

export const THEME_OPTIONS: Array<{ id: ThemeId; label: string; desc: string }> = [
  { id: 'night', label: '夜幕深蓝', desc: '经典 Tomodoro 深紫蓝底，低眩光' },
  { id: 'black', label: '纯黑 OLED', desc: '极简纯黑背景，夜间零光污染' },
  { id: 'sage', label: '豆沙护眼绿', desc: '温和豆沙绿底色，柔和护眼' },
  { id: 'warm', label: '暖纸低蓝光', desc: '羊皮暖纸色调，减少蓝光刺激' },
  { id: 'white', label: '纯净白', desc: '明亮高对比度清爽白底' },
];

export const ACCENT_OPTIONS: Array<{
  id: AccentId;
  label: string;
  darkHex: string;
  lightHex: string;
}> = [
  { id: 'emerald', label: '护眼翡翠', darkHex: '#6ee7b7', lightHex: '#1f8a65' },
  { id: 'lavender', label: '星夜淡紫', darkHex: '#b2b2ff', lightHex: '#6d5ce7' },
  { id: 'sky', label: '晴空澄蓝', darkHex: '#7dd3fc', lightHex: '#1e78c8' },
  { id: 'coral', label: '暖阳珊瑚', darkHex: '#fda4af', lightHex: '#d64f4f' },
  { id: 'amber', label: '柔光琥珀', darkHex: '#fcd34d', lightHex: '#b47412' },
  { id: 'violet', label: '丁香紫', darkHex: '#e879f9', lightHex: '#a23bc4' },
  { id: 'slate', label: '静谧灰', darkHex: '#cbd5e1', lightHex: '#475569' },
];

/**
 * Maximum safe rounds before forcing a stand-up break,
 * ensuring total seated interval never silently balloons past ~60 min.
 */
export function maxRoundsForFocus(focusMinutes: number): number {
  if (focusMinutes >= 30) return 1;
  if (focusMinutes >= 22) return 2;
  return MAX_ROUNDS_PER_STAND;
}

export interface ClampResult {
  value: number;
  clamped: boolean;
  warning?: string;
}

export function clampFocusMinutes(raw: number): ClampResult {
  const num = Number.isFinite(raw) ? Math.round(raw) : DEFAULT_FOCUS_MIN;
  if (num > MAX_FOCUS_MIN) {
    return {
      value: MAX_FOCUS_MIN,
      clamped: true,
      warning: `单次最长 ${MAX_FOCUS_MIN} 分钟，护眼也护腰`,
    };
  }
  if (num < MIN_FOCUS_MIN) {
    return {
      value: MIN_FOCUS_MIN,
      clamped: true,
      warning: `单次最短 ${MIN_FOCUS_MIN} 分钟`,
    };
  }
  return { value: num, clamped: false };
}

export function clampEyeBreakSeconds(raw: number): ClampResult {
  const num = Number.isFinite(raw) ? Math.round(raw) : DEFAULT_EYE_BREAK_SEC;
  if (num < MIN_EYE_BREAK_SEC) {
    return {
      value: MIN_EYE_BREAK_SEC,
      clamped: true,
      warning: `远眺不少于 ${MIN_EYE_BREAK_SEC} 秒（20-20-20 原则）`,
    };
  }
  if (num > MAX_EYE_BREAK_SEC) {
    return {
      value: MAX_EYE_BREAK_SEC,
      clamped: true,
      warning: `远眺最长 ${MAX_EYE_BREAK_SEC} 秒`,
    };
  }
  return { value: num, clamped: false };
}

export function clampStandBreakMinutes(raw: number): ClampResult {
  const num = Number.isFinite(raw) ? Math.round(raw) : DEFAULT_STAND_BREAK_MIN;
  if (num < MIN_STAND_BREAK_MIN) {
    return { value: MIN_STAND_BREAK_MIN, clamped: true };
  }
  if (num > MAX_STAND_BREAK_MIN) {
    return { value: MAX_STAND_BREAK_MIN, clamped: true };
  }
  return { value: num, clamped: false };
}

export function clampSettings(input: Partial<TimerSettings>): TimerSettings {
  const merged = { ...DEFAULT_SETTINGS, ...input };
  const focus = clampFocusMinutes(merged.focusMinutes).value;
  const eye = clampEyeBreakSeconds(merged.eyeBreakSeconds).value;
  const stand = clampStandBreakMinutes(merged.standBreakMinutes).value;
  const maxRounds = maxRoundsForFocus(focus);
  const rawRounds = Number.isFinite(merged.roundsPerStand)
    ? Math.round(merged.roundsPerStand)
    : DEFAULT_ROUNDS_PER_STAND;
  const rounds = Math.min(Math.max(rawRounds, MIN_ROUNDS_PER_STAND), maxRounds);

  const validThemes = new Set<ThemeId>(['night', 'black', 'sage', 'warm', 'white']);
  const validAccents = new Set<AccentId>([
    'lavender',
    'emerald',
    'sky',
    'coral',
    'amber',
    'violet',
    'slate',
  ]);
  const validTones = new Set(['chime', 'bowl', 'bell', 'silent']);
  const validAmbients = new Set(['off', 'pink', 'rain', 'white']);
  const validNotif = new Set(['enabled', 'silent', 'disabled']);
  const validPip = new Set(['document', 'canvas']);

  return {
    focusMinutes: focus,
    eyeBreakSeconds: eye,
    standBreakMinutes: stand,
    roundsPerStand: rounds,
    theme: validThemes.has(merged.theme) ? merged.theme : DEFAULT_SETTINGS.theme,
    accent: validAccents.has(merged.accent) ? merged.accent : DEFAULT_SETTINGS.accent,
    tone: validTones.has(merged.tone) ? merged.tone : DEFAULT_SETTINGS.tone,
    notifications: validNotif.has(merged.notifications)
      ? merged.notifications
      : DEFAULT_SETTINGS.notifications,
    ambient: validAmbients.has(merged.ambient) ? merged.ambient : DEFAULT_SETTINGS.ambient,
    ambientVolume: Math.min(100, Math.max(0, Math.round(Number(merged.ambientVolume) || 0))),
    autoStartFocus: Boolean(merged.autoStartFocus),
    autoStartBreak: Boolean(merged.autoStartBreak),
    showRestModal: merged.showRestModal !== false,
    pipMethod: validPip.has(merged.pipMethod) ? merged.pipMethod : 'document',
    pipDoubleClickRestore: merged.pipDoubleClickRestore !== false,
    enableStepCadence: merged.enableStepCadence !== false,
    userName: (() => {
      if (typeof merged.userName !== 'string') return '';
      const trimmed = merged.userName.trim().slice(0, 16);
      if (trimmed === '\u6674\u5b87' || trimmed === '\u775b\u5b87') return '';
      return trimmed;
    })(),
  };
}
