export type Phase = 'focus' | 'eyeBreak' | 'standBreak';

export type ThemeId = 'night' | 'black' | 'sage' | 'warm' | 'white';

export type AccentId =
  | 'lavender'
  | 'emerald'
  | 'sky'
  | 'coral'
  | 'amber'
  | 'violet'
  | 'slate';

export type SoundTone = 'chime' | 'bowl' | 'bell' | 'silent';

export type AmbientKind = 'off' | 'pink' | 'rain' | 'white';

export type NotificationMode = 'enabled' | 'silent' | 'disabled';

export type PipMethod = 'document' | 'canvas';

export type StatsPeriod = 'today' | 'week' | 'month' | 'year' | 'all';

export interface TimerSettings {
  focusMinutes: number;       // 5..45 (strict hard cap at 45!)
  eyeBreakSeconds: number;    // 20..120 (strict minimum 20 for 20-20-20!)
  standBreakMinutes: number;  // 1..15
  roundsPerStand: number;     // 1..3 (auto-capped so sedentary stretch stays safe)
  theme: ThemeId;
  accent: AccentId;
  tone: SoundTone;
  notifications: NotificationMode;
  ambient: AmbientKind;
  ambientVolume: number;      // 0..100
  autoStartFocus: boolean;
  autoStartBreak: boolean;
  showRestModal: boolean;
  pipMethod: PipMethod;
  pipDoubleClickRestore: boolean;
  enableStepCadence: boolean;
  userName: string;           // optional sender name when sharing with friends
}

export interface TaskItem {
  id: string;
  name: string;
}

export interface SessionRecord {
  id: string;
  type: Phase;
  taskId: string;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  estimatedSteps?: number;
}

export interface PersistedAppData {
  version: number;
  settings: TimerSettings;
  tasks: TaskItem[];
  activeTaskId: string;
  records: SessionRecord[];
  seenIntro: boolean;
}

export interface SharePayload {
  from?: string;
  note?: string;
  focusMinutes?: number;
  eyeBreakSeconds?: number;
  standBreakMinutes?: number;
  roundsPerStand?: number;
}

export interface RestGuidance {
  phase: 'eyeBreak' | 'standBreak';
  tag: string;
  encouragement: string;
  tokens: [
    { value: string; label: string },
    { value: string; label: string },
    { value: string; label: string },
  ];
  walkTarget: {
    minSteps: number;
    maxSteps: number;
    recommendedSteps: number;
  };
}
