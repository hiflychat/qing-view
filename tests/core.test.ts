import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MAX_FOCUS_MIN,
  MIN_EYE_BREAK_SEC,
  clampEyeBreakSeconds,
  clampFocusMinutes,
  clampSettings,
} from '../src/core/constants';
import {
  ENCOURAGEMENT_LINES,
  computeWalkTarget,
  getRestGuidance,
  pickEncouragement,
} from '../src/core/healthGuide';
import { buildDailyCheckInText, computeStats } from '../src/core/stats';
import { buildShareUrl, parseBackupJson, parseShareUrl } from '../src/core/storage';
import { TimerEngine, formatTime } from '../src/core/timerEngine';
import type { SessionRecord } from '../src/core/types';
import {
  encodeWavBuffer,
  synthesizeAmbientPcm,
  synthesizeTonePcm,
} from '../src/services/audio';

describe('Health guardrails (45-min cap & 20-20-20 floor)', () => {
  it('clamps focus minutes strictly to max 45 minutes with warning', () => {
    const over = clampFocusMinutes(60);
    expect(over.value).toBe(MAX_FOCUS_MIN);
    expect(over.clamped).toBe(true);
    expect(over.warning).toContain('45');

    const huge = clampFocusMinutes(180);
    expect(huge.value).toBe(45);
    expect(huge.clamped).toBe(true);

    const ok = clampFocusMinutes(20);
    expect(ok.value).toBe(20);
    expect(ok.clamped).toBe(false);
  });

  it('enforces 20-second minimum for eye breaks', () => {
    const tooShort = clampEyeBreakSeconds(10);
    expect(tooShort.value).toBe(MIN_EYE_BREAK_SEC);
    expect(tooShort.clamped).toBe(true);
    expect(tooShort.warning).toContain('20');
  });

  it('caps roundsPerStand to 1 when focusMinutes >= 30 so sedentary time stays safe', () => {
    const s = clampSettings({ focusMinutes: 45, roundsPerStand: 3 });
    expect(s.focusMinutes).toBe(45);
    expect(s.roundsPerStand).toBe(1);
  });

  it('clamps out-of-bounds values in backup JSON and share URLs', () => {
    const backup = parseBackupJson(
      JSON.stringify({
        settings: { focusMinutes: 120, eyeBreakSeconds: 5 },
      }),
    );
    expect(backup.ok).toBe(true);
    if (backup.ok) {
      expect(backup.wasClamped).toBe(true);
      expect(backup.data.settings.focusMinutes).toBe(45);
      expect(backup.data.settings.eyeBreakSeconds).toBe(20);
    }

    const share = parseShareUrl('?from=QingView&focus=90&eye=5&stand=5&rounds=3');
    expect(share?.from).toBe('QingView');
    expect(share?.focusMinutes).toBe(45);
    expect(share?.eyeBreakSeconds).toBe(20);
    expect(share?.roundsPerStand).toBe(1);

    const scrubbed = clampSettings({ userName: '\u6674\u5b87' });
    expect(scrubbed.userName).toBe('');
  });
});

describe('Minimalist 20-20-20 guidance & poetic encouragements', () => {
  it('has a curated collection of concise, non-empty encouragement lines', () => {
    expect(ENCOURAGEMENT_LINES.length).toBeGreaterThanOrEqual(15);
    for (const line of ENCOURAGEMENT_LINES) {
      expect(line.trim().length).toBeGreaterThan(8);
      expect(line.length).toBeLessThanOrEqual(34);
      expect(line).not.toContain('环境科学博士');
      expect(line).not.toContain('青年教师');
      expect(line).not.toContain('母亲');
    }

    const first = pickEncouragement(0);
    const second = pickEncouragement(first.nextIndex);
    expect(second.text).not.toBe(first.text);
  });

  it('returns 3 concise glanceable tokens and encouragement quote', () => {
    const guide = getRestGuidance(
      'standBreak',
      {
        ...DEFAULT_SETTINGS,
        focusMinutes: 35,
        eyeBreakSeconds: 20,
        standBreakMinutes: 5,
      },
      2,
    );
    expect(guide.tag).toBe('远眺 · 漫步');
    expect(guide.encouragement).toBe(ENCOURAGEMENT_LINES[2]);
    expect(guide.tokens).toHaveLength(3);
    expect(guide.tokens[0].value).toBe('6 米外');
    expect(guide.tokens[1].value).toBe('20 秒');
    expect(guide.tokens[2].value).toBe('400 步');
    expect(guide.tokens[2].label).toContain('原地');
    expect(guide.walkTarget.minSteps).toBe(350);
    expect(guide.walkTarget.maxSteps).toBe(500);
  });

  it('computes short walking target for eye breaks', () => {
    const target = computeWalkTarget('eyeBreak', DEFAULT_SETTINGS);
    expect(target.minSteps).toBeGreaterThanOrEqual(30);
    expect(target.recommendedSteps).toBe(40);
  });
});

describe('TimerEngine lifecycle', () => {
  it('transitions focus -> awaitingRest(eyeBreak) -> eyeBreak -> focus(round 2) -> standBreak', () => {
    const onFocusComplete = vi.fn();
    const onRestComplete = vi.fn();

    const engine = new TimerEngine(
      { ...DEFAULT_SETTINGS, focusMinutes: 20, eyeBreakSeconds: 20, standBreakMinutes: 5, roundsPerStand: 2 },
      { onFocusComplete, onRestComplete },
    );

    const t0 = 1_700_000_000_000;
    engine.start(t0);

    const afterFocus1 = engine.tick(t0 + 20 * 60 * 1000);
    expect(afterFocus1.status).toBe('awaitingRest');
    expect(afterFocus1.pendingRestPhase).toBe('eyeBreak');
    expect(onFocusComplete).toHaveBeenCalledTimes(1);

    const restStart = t0 + 20 * 60 * 1000 + 2000;
    engine.startPendingRest(restStart);
    expect(engine.getSnapshot().phase).toBe('eyeBreak');

    const afterEye = engine.tick(restStart + 20 * 1000);
    expect(afterEye.phase).toBe('focus');
    expect(afterEye.round).toBe(2);
    expect(onRestComplete).toHaveBeenCalledTimes(1);

    const t2 = restStart + 25 * 1000;
    engine.start(t2);
    const afterFocus2 = engine.tick(t2 + 20 * 60 * 1000);
    expect(afterFocus2.status).toBe('awaitingRest');
    expect(afterFocus2.pendingRestPhase).toBe('standBreak');

    engine.startPendingRest(t2 + 20 * 60 * 1000 + 1000);
    const afterStand = engine.tick(t2 + 25 * 60 * 1000 + 2000);
    expect(afterStand.phase).toBe('focus');
    expect(afterStand.round).toBe(1);
    expect(onRestComplete).toHaveBeenCalledTimes(2);
  });

  it('supports snoozing 5 minutes from awaitingRest', () => {
    const engine = new TimerEngine(DEFAULT_SETTINGS);
    const t0 = 1_700_000_000_000;
    engine.start(t0);
    engine.tick(t0 + 20 * 60 * 1000);

    const snoozed = engine.snooze(t0 + 20 * 60 * 1000 + 1000, 5);
    expect(snoozed.phase).toBe('focus');
    expect(snoozed.status).toBe('running');
    expect(snoozed.remainingSec).toBe(300);
    expect(snoozed.snoozeCount).toBe(1);
  });

  it('recovers running timer and fires completion after iOS background eviction', () => {
    const onFocusComplete = vi.fn();
    const engine1 = new TimerEngine(DEFAULT_SETTINGS);
    const t0 = 1_700_000_000_000;
    engine1.start(t0);
    const saved = engine1.exportState(t0 + 5_000);

    // Mid-countdown recovery after 10 minutes
    const engine2 = new TimerEngine(DEFAULT_SETTINGS);
    const mid = engine2.restoreState(saved, t0 + 10 * 60 * 1000);
    expect(mid.status).toBe('running');
    expect(mid.remainingSec).toBe(600);

    // Recovery after full 20 minutes elapsed while app was evicted
    const engine3 = new TimerEngine(DEFAULT_SETTINGS, { onFocusComplete });
    const done = engine3.restoreState(saved, t0 + 20 * 60 * 1000 + 3000);
    expect(done.status).toBe('awaitingRest');
    expect(done.pendingRestPhase).toBe('eyeBreak');
    expect(onFocusComplete).toHaveBeenCalledTimes(1);
  });

  it('formats MM:SS cleanly', () => {
    expect(formatTime(1200)).toBe('20:00');
    expect(formatTime(20)).toBe('00:20');
    expect(formatTime(0)).toBe('00:00');
  });
});

describe('Statistics & Share URL', () => {
  it('aggregates eye breaks, stand breaks, steps, and check-in text', () => {
    const now = Date.now();
    const records: SessionRecord[] = [
      { id: '1', type: 'focus', taskId: 'default-work', startedAt: now - 1200_000, endedAt: now - 10_000, durationSec: 1200 },
      { id: '2', type: 'eyeBreak', taskId: 'default-work', startedAt: now - 9_000, endedAt: now - 5_000, durationSec: 20, estimatedSteps: 40 },
      { id: '3', type: 'standBreak', taskId: 'default-work', startedAt: now - 4_000, endedAt: now - 1_000, durationSec: 300, estimatedSteps: 400 },
    ];
    const stats = computeStats(
      records,
      [{ id: 'default-work', name: '科研' }],
      'today',
      null,
      now,
    );
    expect(stats.focusRounds).toBe(1);
    expect(stats.eyeBreaks).toBe(1);
    expect(stats.standBreaks).toBe(1);
    expect(stats.totalEstimatedSteps).toBe(440);
    expect(stats.streakDays).toBe(1);

    const text = buildDailyCheckInText(stats, '');
    expect(text).toContain('Qing View');
    expect(text).toContain('440 步');
    expect(text).toContain('qingview.hifly512.ggff.net');
  });

  it('builds share URL with preset params', () => {
    const url = buildShareUrl('https://qingview.hifly512.ggff.net', DEFAULT_SETTINGS, 'Qing View', '记得远眺');
    expect(url).toContain('from=Qing+View');
    expect(url).toContain('focus=20');
    expect(url).toContain('eye=20');
  });
});

describe('iOS WAV audio synthesis', () => {
  it('encodes valid RIFF/WAVE headers and audible PCM for tones and ambient loops', () => {
    const tonePcm = synthesizeTonePcm('chime');
    expect(tonePcm.length).toBeGreaterThan(20_000);
    const toneWav = new DataView(encodeWavBuffer(tonePcm));
    expect(String.fromCharCode(toneWav.getUint8(0), toneWav.getUint8(1), toneWav.getUint8(2), toneWav.getUint8(3))).toBe('RIFF');
    expect(String.fromCharCode(toneWav.getUint8(8), toneWav.getUint8(9), toneWav.getUint8(10), toneWav.getUint8(11))).toBe('WAVE');

    const pinkPcm = synthesizeAmbientPcm('pink');
    let peak = 0;
    for (let i = 0; i < pinkPcm.length; i++) {
      peak = Math.max(peak, Math.abs(pinkPcm[i]));
    }
    expect(peak).toBeGreaterThan(0.4);
  });
});
