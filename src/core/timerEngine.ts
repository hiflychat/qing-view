import { SNOOZE_MINUTES, clampSettings } from './constants';
import { computeWalkTarget } from './healthGuide';
import type { Phase, TimerSettings } from './types';

export interface TimerSnapshot {
  phase: Phase;
  status: 'idle' | 'running' | 'paused' | 'awaitingRest';
  pendingRestPhase: 'eyeBreak' | 'standBreak' | null;
  round: number; // 1-based current focus round in cycle
  roundsPerStand: number;
  remainingSec: number;
  totalSec: number;
  progress: number; // 0..1 elapsed fraction
  snoozeCount: number;
  nextStandInMinutes: number;
}

export interface PersistedTimerState {
  phase: Phase;
  status: TimerSnapshot['status'];
  pendingRestPhase: 'eyeBreak' | 'standBreak' | null;
  round: number;
  totalSec: number;
  remainingSec: number;
  endTimestamp: number | null;
  phaseStartedAt: number | null;
  snoozeCount: number;
  savedAt: number;
}

export interface TimerCallbacks {
  onTick?: (snapshot: TimerSnapshot) => void;
  onFocusComplete?: (info: {
    nextRestPhase: 'eyeBreak' | 'standBreak';
    durationSec: number;
    startedAt: number;
    endedAt: number;
  }) => void;
  onRestComplete?: (info: {
    finishedPhase: 'eyeBreak' | 'standBreak';
    durationSec: number;
    estimatedSteps: number;
    startedAt: number;
    endedAt: number;
  }) => void;
}

export class TimerEngine {
  private settings: TimerSettings;
  private callbacks: TimerCallbacks;

  private phase: Phase = 'focus';
  private status: TimerSnapshot['status'] = 'idle';
  private pendingRestPhase: 'eyeBreak' | 'standBreak' | null = null;
  private round = 1;
  private totalSec: number;
  private remainingSec: number;
  private endTimestamp: number | null = null;
  private phaseStartedAt: number | null = null;
  private snoozeCount = 0;

  constructor(settings: TimerSettings, callbacks: TimerCallbacks = {}) {
    this.settings = clampSettings(settings);
    this.callbacks = callbacks;
    this.totalSec = this.getDurationSec('focus');
    this.remainingSec = this.totalSec;
  }

  getSettings(): TimerSettings {
    return { ...this.settings };
  }

  exportState(now = Date.now()): PersistedTimerState {
    return {
      phase: this.phase,
      status: this.status,
      pendingRestPhase: this.pendingRestPhase,
      round: this.round,
      totalSec: this.totalSec,
      remainingSec: this.remainingSec,
      endTimestamp: this.endTimestamp,
      phaseStartedAt: this.phaseStartedAt,
      snoozeCount: this.snoozeCount,
      savedAt: now,
    };
  }

  restoreState(saved: PersistedTimerState | null, now = Date.now()): TimerSnapshot {
    if (!saved || !Number.isFinite(saved.savedAt)) return this.getSnapshot();
    // Ignore stale snapshots older than 4 hours
    if (now - saved.savedAt > 4 * 3600_000) return this.getSnapshot();
    if (saved.status === 'idle') return this.getSnapshot();

    this.phase = saved.phase;
    this.status = saved.status;
    this.pendingRestPhase = saved.pendingRestPhase;
    this.round = Math.min(this.settings.roundsPerStand, Math.max(1, saved.round || 1));
    this.totalSec = Math.max(1, saved.totalSec || this.getDurationSec(saved.phase));
    this.remainingSec = Math.max(0, saved.remainingSec ?? this.totalSec);
    this.endTimestamp = saved.endTimestamp;
    this.phaseStartedAt = saved.phaseStartedAt;
    this.snoozeCount = saved.snoozeCount || 0;

    if (this.status === 'running' && this.endTimestamp !== null) {
      return this.tick(now);
    }
    this.emit();
    return this.getSnapshot();
  }

  updateSettings(next: Partial<TimerSettings>): TimerSettings {
    const prev = this.settings;
    this.settings = clampSettings({ ...prev, ...next });

    if (this.round > this.settings.roundsPerStand) {
      this.round = this.settings.roundsPerStand;
    }

    // If idle (not yet started), immediately reflect new duration for active phase
    if (this.status === 'idle') {
      this.totalSec = this.getDurationSec(this.phase);
      this.remainingSec = this.totalSec;
    }

    this.emit();
    return this.getSettings();
  }

  getDurationSec(phase: Phase): number {
    if (phase === 'focus') return this.settings.focusMinutes * 60;
    if (phase === 'eyeBreak') return this.settings.eyeBreakSeconds;
    return this.settings.standBreakMinutes * 60;
  }

  private getNextRestPhase(): 'eyeBreak' | 'standBreak' {
    return this.round >= this.settings.roundsPerStand ? 'standBreak' : 'eyeBreak';
  }

  getSnapshot(): TimerSnapshot {
    const progress =
      this.totalSec > 0 ? Math.min(1, Math.max(0, 1 - this.remainingSec / this.totalSec)) : 0;

    // Estimate minutes of focus remaining until the next stand-up break
    let nextStandInMinutes = 0;
    if (this.phase === 'standBreak') {
      nextStandInMinutes = 0;
    } else if (this.phase === 'focus') {
      const roundsLeftAfterCurrent = Math.max(0, this.settings.roundsPerStand - this.round);
      nextStandInMinutes =
        Math.ceil(this.remainingSec / 60) + roundsLeftAfterCurrent * this.settings.focusMinutes;
    } else {
      // During eyeBreak, upcoming round is round + 1
      const remainingFocusRounds = Math.max(0, this.settings.roundsPerStand - this.round);
      nextStandInMinutes = remainingFocusRounds * this.settings.focusMinutes;
    }

    return {
      phase: this.phase,
      status: this.status,
      pendingRestPhase: this.pendingRestPhase,
      round: this.round,
      roundsPerStand: this.settings.roundsPerStand,
      remainingSec: this.remainingSec,
      totalSec: this.totalSec,
      progress,
      snoozeCount: this.snoozeCount,
      nextStandInMinutes,
    };
  }

  start(now = Date.now()): TimerSnapshot {
    if (this.status === 'running') return this.getSnapshot();
    if (this.status === 'awaitingRest' && this.pendingRestPhase) {
      return this.startPendingRest(now);
    }

    if (this.phaseStartedAt === null) {
      this.phaseStartedAt = now;
    }
    this.endTimestamp = now + this.remainingSec * 1000;
    this.status = 'running';
    this.emit();
    return this.getSnapshot();
  }

  pause(now = Date.now()): TimerSnapshot {
    if (this.status !== 'running') return this.getSnapshot();
    this.syncRemaining(now);
    this.endTimestamp = null;
    this.status = 'paused';
    this.emit();
    return this.getSnapshot();
  }

  toggle(now = Date.now()): TimerSnapshot {
    return this.status === 'running' ? this.pause(now) : this.start(now);
  }

  resetCurrent(): TimerSnapshot {
    this.endTimestamp = null;
    this.phaseStartedAt = null;
    this.pendingRestPhase = null;
    this.totalSec = this.getDurationSec(this.phase);
    this.remainingSec = this.totalSec;
    this.status = 'idle';
    this.emit();
    return this.getSnapshot();
  }

  /**
   * Manually skip to the next phase (like Tomodoro's Next Round button).
   */
  nextPhase(now = Date.now()): TimerSnapshot {
    this.endTimestamp = null;
    this.phaseStartedAt = null;
    this.pendingRestPhase = null;

    if (this.phase === 'focus') {
      const restPhase = this.getNextRestPhase();
      this.phase = restPhase;
    } else if (this.phase === 'eyeBreak') {
      this.round = Math.min(this.settings.roundsPerStand, this.round + 1);
      this.phase = 'focus';
    } else {
      this.round = 1;
      this.phase = 'focus';
    }

    this.totalSec = this.getDurationSec(this.phase);
    this.remainingSec = this.totalSec;
    this.status = 'idle';
    this.snoozeCount = 0;
    this.emit();
    void now;
    return this.getSnapshot();
  }

  startPendingRest(now = Date.now()): TimerSnapshot {
    const restPhase = this.pendingRestPhase ?? this.getNextRestPhase();
    this.pendingRestPhase = null;
    this.phase = restPhase;
    this.totalSec = this.getDurationSec(restPhase);
    this.remainingSec = this.totalSec;
    this.phaseStartedAt = now;
    this.endTimestamp = now + this.totalSec * 1000;
    this.status = 'running';
    this.emit();
    return this.getSnapshot();
  }

  snooze(now = Date.now(), minutes = SNOOZE_MINUTES): TimerSnapshot {
    this.pendingRestPhase = null;
    this.phase = 'focus';
    this.totalSec = Math.max(60, Math.round(minutes * 60));
    this.remainingSec = this.totalSec;
    this.phaseStartedAt = now;
    this.endTimestamp = now + this.totalSec * 1000;
    this.status = 'running';
    this.snoozeCount += 1;
    this.emit();
    return this.getSnapshot();
  }

  skipPendingRest(): TimerSnapshot {
    const skipped = this.pendingRestPhase ?? this.getNextRestPhase();
    this.pendingRestPhase = null;
    if (skipped === 'standBreak') {
      this.round = 1;
    } else {
      this.round = Math.min(this.settings.roundsPerStand, this.round + 1);
    }
    this.phase = 'focus';
    this.totalSec = this.getDurationSec('focus');
    this.remainingSec = this.totalSec;
    this.phaseStartedAt = null;
    this.endTimestamp = null;
    this.status = 'idle';
    this.snoozeCount = 0;
    this.emit();
    return this.getSnapshot();
  }

  tick(now = Date.now()): TimerSnapshot {
    if (this.status !== 'running' || this.endTimestamp === null) {
      return this.getSnapshot();
    }

    const diffMs = this.endTimestamp - now;
    if (diffMs > 0) {
      const nextRemaining = Math.ceil(diffMs / 1000);
      if (nextRemaining !== this.remainingSec) {
        this.remainingSec = nextRemaining;
        this.emit();
      }
      return this.getSnapshot();
    }

    // Phase completed!
    const finishedPhase = this.phase;
    const endedAt = now;
    const startedAt = this.phaseStartedAt ?? now - this.totalSec * 1000;
    const durationSec = this.totalSec;

    this.remainingSec = 0;
    this.endTimestamp = null;
    this.phaseStartedAt = null;

    if (finishedPhase === 'focus') {
      const nextRestPhase = this.getNextRestPhase();
      this.snoozeCount = 0;
      this.pendingRestPhase = nextRestPhase;
      this.status = 'awaitingRest';

      this.callbacks.onFocusComplete?.({
        nextRestPhase,
        durationSec,
        startedAt,
        endedAt,
      });

      if (this.settings.autoStartBreak) {
        return this.startPendingRest(now);
      }

      this.emit();
      return this.getSnapshot();
    }

    // Completed eyeBreak or standBreak
    const walkTarget = computeWalkTarget(finishedPhase, this.settings);
    this.callbacks.onRestComplete?.({
      finishedPhase,
      durationSec,
      estimatedSteps: walkTarget.recommendedSteps,
      startedAt,
      endedAt,
    });

    if (finishedPhase === 'standBreak') {
      this.round = 1;
    } else {
      this.round = Math.min(this.settings.roundsPerStand, this.round + 1);
    }

    this.phase = 'focus';
    this.totalSec = this.getDurationSec('focus');
    this.remainingSec = this.totalSec;
    this.status = 'idle';

    if (this.settings.autoStartFocus) {
      return this.start(now);
    }

    this.emit();
    return this.getSnapshot();
  }

  private syncRemaining(now: number): void {
    if (this.endTimestamp === null) return;
    this.remainingSec = Math.max(0, Math.ceil((this.endTimestamp - now) / 1000));
  }

  private emit(): void {
    this.callbacks.onTick?.(this.getSnapshot());
  }
}

export function formatTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
