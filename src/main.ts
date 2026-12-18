import './styles.css';
import {
  ACCENT_OPTIONS,
  MIN_EYE_BREAK_SEC,
  QUICK_PRESETS,
  THEME_OPTIONS,
  WALK_CADENCE_STEPS_PER_MIN,
  clampEyeBreakSeconds,
  clampFocusMinutes,
  clampStandBreakMinutes,
  maxRoundsForFocus,
} from './core/constants';
import {
  ENCOURAGEMENT_LINES,
  computeWalkTarget,
  getRestGuidance,
  pickEncouragement,
} from './core/healthGuide';
import { buildDailyCheckInText, computeStats } from './core/stats';
import {
  buildShareUrl,
  loadAppData,
  parseBackupJson,
  parseShareUrl,
  saveAppData,
} from './core/storage';
import {
  TimerEngine,
  formatTime,
  type PersistedTimerState,
  type TimerSnapshot,
} from './core/timerEngine';
import type {
  AmbientKind,
  NotificationMode,
  PersistedAppData,
  PipMethod,
  SessionRecord,
  SharePayload,
  SoundTone,
  StatsPeriod,
  ThemeId,
} from './core/types';
import { AudioService } from './services/audio';
import { NativeNotifyService } from './services/nativeNotify';
import { NotificationService } from './services/notifications';
import { PipService } from './services/pip';
import { PushService, isIosDevice } from './services/push';

const ACTIVE_TIMER_KEY = 'qingview_active_timer_v1';

const PIE_COLORS = ['#6ee7b7', '#5aa9e6', '#e06c75', '#fcd34d', '#b2b2ff', '#e879f9', '#94a3b8'];

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

class QingViewApp {
  private data: PersistedAppData;
  private engine: TimerEngine;
  private audio = new AudioService();
  private nativeNotify = new NativeNotifyService();
  private notifications = new NotificationService();
  private pip: PipService;
  private push = new PushService();

  private statsPeriod: StatsPeriod = 'week';
  private selectedStatTaskIds: Set<string> = new Set();
  private toastTimer: number | null = null;
  private restModalPreviewOnly = false;
  private restModalPhase: 'eyeBreak' | 'standBreak' = 'eyeBreak';
  private quoteIndex: number;
  private pendingShareGreeting: SharePayload | null = null;

  constructor() {
    this.data = loadAppData();
    this.pendingShareGreeting = parseShareUrl(window.location.search);
    this.quoteIndex = Math.floor(Math.random() * ENCOURAGEMENT_LINES.length);

    this.engine = new TimerEngine(this.data.settings, {
      onTick: (snap) => this.renderTimer(snap),
      onFocusComplete: ({ nextRestPhase, durationSec, startedAt, endedAt }) => {
        this.recordSession({
          id: `rec_${endedAt}_${Math.random().toString(36).slice(2, 7)}`,
          type: 'focus',
          taskId: this.data.activeTaskId,
          startedAt,
          endedAt,
          durationSec,
        });
        this.audio.stopAmbient();
        this.audio.playTone(this.data.settings.tone);

        const idx = this.nextQuoteIndex();
        const guidance = getRestGuidance(nextRestPhase, this.data.settings, idx);
        if (document.visibilityState === 'visible') {
          this.cancelScheduledReminders();
        }
        this.notifications.notifyRest(guidance, this.data.settings.notifications);

        if (this.data.settings.showRestModal) {
          this.openRestModal(nextRestPhase, false, idx);
        }
        if (this.data.settings.autoStartBreak) {
          setTimeout(() => this.syncPushSchedule(), 0);
        }
      },
      onRestComplete: ({ finishedPhase, durationSec, estimatedSteps, startedAt, endedAt }) => {
        this.recordSession({
          id: `rec_${endedAt}_${Math.random().toString(36).slice(2, 7)}`,
          type: finishedPhase,
          taskId: this.data.activeTaskId,
          startedAt,
          endedAt,
          durationSec,
          estimatedSteps,
        });
        this.audio.playTone(this.data.settings.tone);
        const { text: quote } = pickEncouragement(this.nextQuoteIndex());
        if (document.visibilityState === 'visible') {
          this.cancelScheduledReminders();
        }
        this.notifications.notifyBackToFocus(this.data.settings.notifications, quote);
        this.closeRestModal();
        this.showCycleWhisper(quote);
        if (this.data.settings.autoStartFocus) {
          setTimeout(() => this.syncPushSchedule(), 0);
        }
      },
    });

    this.pip = new PipService({
      onTogglePlay: () => this.handleTogglePlay(),
      onOpenMainForRest: () => {
        const snap = this.engine.getSnapshot();
        if (snap.status === 'awaitingRest' && snap.pendingRestPhase) {
          this.openRestModal(snap.pendingRestPhase, false);
        }
      },
      onStateChange: (active) => {
        byId('pip-btn').classList.toggle('active', active);
      },
    });

    this.applyTheme();
    this.initStaticOptions();
    this.bindEvents();
    this.renderTaskSelect();
    this.syncSettingsUI();
    this.restoreActiveTimer();
    this.renderTimer(this.engine.getSnapshot());
    this.startLoop();
    this.handleInitialWelcome();
    this.registerServiceWorker();
    void this.refreshPushUI();
  }

  private saveActiveTimer(): void {
    try {
      const state = this.engine.exportState(Date.now());
      if (state.status === 'idle') {
        window.localStorage.removeItem(ACTIVE_TIMER_KEY);
      } else {
        window.localStorage.setItem(ACTIVE_TIMER_KEY, JSON.stringify(state));
      }
    } catch {
      // ignore
    }
  }

  private restoreActiveTimer(): void {
    try {
      const raw = window.localStorage.getItem(ACTIVE_TIMER_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as PersistedTimerState;
      this.engine.restoreState(saved, Date.now());
    } catch {
      // ignore
    }
  }

  private cancelScheduledReminders(): void {
    void this.push.cancel();
    void this.nativeNotify.cancel();
  }

  private async refreshPushUI(): Promise<void> {
    const toggleBtn = byId('push-toggle-btn');
    const testBtn = byId('push-test-btn');

    if (this.nativeNotify.isNative()) {
      const ok = await this.nativeNotify.ensureReady();
      const caps = await this.nativeNotify.getIslandCapabilities();
      if (!ok) {
        toggleBtn.textContent = '开启权限';
        testBtn.hidden = true;
      } else if (caps?.supportsLiveUpdates && !caps.canPostPromoted) {
        toggleBtn.textContent = '开启超级岛';
        testBtn.hidden = false;
      } else {
        toggleBtn.textContent = '超级岛/通知设置';
        testBtn.hidden = false;
      }
      return;
    }

    const status = await this.push.init();
    if (status === 'ready-subscribed') {
      toggleBtn.textContent = '已开启';
      testBtn.hidden = false;
    } else if (status === 'ios-needs-homescreen') {
      toggleBtn.textContent = '需添至主屏';
      testBtn.hidden = true;
    } else if (status === 'denied') {
      toggleBtn.textContent = '已拒绝';
      testBtn.hidden = true;
    } else {
      toggleBtn.textContent = '开启';
      testBtn.hidden = true;
    }
  }

  private syncPushSchedule(): void {
    const canPush = this.push.isSubscribed();
    const canNative = this.nativeNotify.isNative();
    if (!canPush && !canNative) return;

    const snap = this.engine.getSnapshot();
    if (snap.status !== 'running' || snap.remainingSec < 2) {
      this.cancelScheduledReminders();
      return;
    }

    const s = this.engine.getSettings();
    const fireAtMs = Date.now() + snap.remainingSec * 1000;
    const { text: quote } = pickEncouragement(this.quoteIndex);

    if (snap.phase === 'focus') {
      const nextRest = snap.round >= snap.roundsPerStand ? 'standBreak' : 'eyeBreak';
      const target = computeWalkTarget(nextRest, s);
      const title = nextRest === 'standBreak' ? 'Qing View · 歇眼起身' : 'Qing View · 歇一歇眼';
      const body = `远眺 6 米外 ${s.eyeBreakSeconds} 秒 · 走 ${target.recommendedSteps} 步（原地亦可）\n${quote}`;
      if (canPush) {
        void this.push.schedule({ fireAtMs, title, body, tag: 'qingview-rest' });
      }
      if (canNative) {
        void this.nativeNotify.startLiveIsland({
          title: 'Qing View · 专注',
          body: `${s.focusMinutes} 分钟护眼周期 · 结束后远眺 6 米外`,
          chipText: '专注',
          endTimestamp: fireAtMs,
        });
        void this.nativeNotify.schedule({ fireAtMs, title, body });
      }
    } else {
      const title = 'Qing View · 休整完毕';
      if (canPush) {
        void this.push.schedule({ fireAtMs, title, body: quote, tag: 'qingview-focus' });
      }
      if (canNative) {
        const isStand = snap.phase === 'standBreak';
        const target = computeWalkTarget(isStand ? 'standBreak' : 'eyeBreak', s);
        void this.nativeNotify.startLiveIsland({
          title: isStand ? 'Qing View · 漫步' : 'Qing View · 远眺',
          body: isStand ? `起身或原地走 ${target.recommendedSteps} 步` : '望向 6 米外 · 轻缓眨眼',
          chipText: isStand ? '漫步' : '远眺',
          endTimestamp: fireAtMs,
        });
        void this.nativeNotify.schedule({ fireAtMs, title, body: quote });
      }
    }
  }

  private nextQuoteIndex(): number {
    const current = this.quoteIndex;
    this.quoteIndex = (this.quoteIndex + 1) % ENCOURAGEMENT_LINES.length;
    return current;
  }

  private showCycleWhisper(quote: string): void {
    const el = byId('cycle-whisper');
    el.textContent = `“${quote}”`;
    el.hidden = false;
  }

  private hideCycleWhisper(): void {
    byId('cycle-whisper').hidden = true;
  }

  private startLoop(): void {
    window.setInterval(() => {
      this.engine.tick(Date.now());
    }, 250);
  }

  private persist(): void {
    this.data.settings = this.engine.getSettings();
    saveAppData(this.data);
  }

  private recordSession(rec: SessionRecord): void {
    this.data.records.push(rec);
    if (this.data.records.length > 5000) {
      this.data.records = this.data.records.slice(-5000);
    }
    this.persist();
  }

  private applyTheme(): void {
    const { theme, accent } = this.data.settings;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.accent = accent;

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      if (bg) metaTheme.setAttribute('content', bg);
    }
    this.renderSwatches();
    this.pip.update(this.engine.getSnapshot());
  }

  private initStaticOptions(): void {
    const themeSelect = byId<HTMLSelectElement>('select-theme');
    themeSelect.innerHTML = THEME_OPTIONS.map(
      (t) => `<option value="${t.id}">${t.label}</option>`,
    ).join('');

    const presetGrid = byId('preset-grid');
    presetGrid.innerHTML = QUICK_PRESETS.map(
      (p) => `
        <button type="button" class="preset-card" data-preset="${p.id}">
          <strong>${p.label}</strong>
          <span>${p.summary}</span>
        </button>
      `,
    ).join('');

    this.renderSwatches();
  }

  private renderSwatches(): void {
    const row = byId('accent-swatches');
    const isLight = ['sage', 'warm', 'white'].includes(this.data.settings.theme);
    row.innerHTML = ACCENT_OPTIONS.map((a) => {
      const hex = isLight ? a.lightHex : a.darkHex;
      const active = this.data.settings.accent === a.id ? 'active' : '';
      return `<button type="button" class="swatch-btn ${active}" data-accent="${a.id}" title="${a.label}" aria-label="${a.label}" style="background:${hex}"></button>`;
    }).join('');
  }

  private syncSettingsUI(): void {
    const s = this.engine.getSettings();
    byId<HTMLInputElement>('input-focus').value = String(s.focusMinutes);
    byId<HTMLInputElement>('input-eye').value = String(s.eyeBreakSeconds);
    byId<HTMLInputElement>('input-stand').value = String(s.standBreakMinutes);

    const maxRounds = maxRoundsForFocus(s.focusMinutes);
    const roundsInput = byId<HTMLInputElement>('input-rounds');
    roundsInput.max = String(maxRounds);
    roundsInput.value = String(s.roundsPerStand);

    byId<HTMLSelectElement>('select-theme').value = s.theme;
    byId<HTMLSelectElement>('select-tone').value = s.tone;
    byId<HTMLSelectElement>('select-notifications').value = s.notifications;
    byId<HTMLSelectElement>('select-ambient').value = s.ambient;
    byId<HTMLSelectElement>('select-rest-modal').value = s.showRestModal ? 'on' : 'off';
    byId<HTMLSelectElement>('select-cadence').value = s.enableStepCadence ? 'on' : 'off';
    byId<HTMLSelectElement>('select-auto-break').value = s.autoStartBreak ? 'on' : 'off';
    byId<HTMLSelectElement>('select-auto-focus').value = s.autoStartFocus ? 'on' : 'off';
    byId<HTMLSelectElement>('select-pip-method').value = s.pipMethod;
    byId<HTMLSelectElement>('select-pip-dbl').value = s.pipDoubleClickRestore ? 'on' : 'off';

    document.querySelectorAll<HTMLButtonElement>('.preset-card').forEach((card) => {
      const preset = QUICK_PRESETS.find((p) => p.id === card.dataset.preset);
      const isMatch =
        preset &&
        preset.focusMinutes === s.focusMinutes &&
        preset.eyeBreakSeconds === s.eyeBreakSeconds &&
        preset.standBreakMinutes === s.standBreakMinutes &&
        preset.roundsPerStand === s.roundsPerStand;
      card.classList.toggle('active', Boolean(isMatch));
    });

    byId('volume-wrap').hidden = s.ambient === 'off';
    byId<HTMLInputElement>('volume-slider').value = String(s.ambientVolume);
    byId('volume-readout').textContent = String(s.ambientVolume);
  }

  private renderTimer(snap: TimerSnapshot): void {
    const s = this.engine.getSettings();
    document.body.dataset.phase = snap.phase;

    const activeRingVar =
      snap.phase === 'focus'
        ? 'var(--phase-focus)'
        : snap.phase === 'eyeBreak'
          ? 'var(--phase-eye)'
          : 'var(--phase-stand)';
    document.documentElement.style.setProperty('--active-ring', activeRingVar);

    byId('time-display').textContent = formatTime(snap.remainingSec);

    const ringProgress = byId('ring-progress');
    ringProgress.setAttribute('stroke-dashoffset', String(snap.progress * 100.2));

    const phaseLabel = byId('phase-label');
    const liveCue = byId('live-cue');
    if (snap.status === 'awaitingRest') {
      phaseLabel.textContent = '歇一歇';
      liveCue.textContent = '6 米外 · 起身走几步';
      liveCue.hidden = false;
    } else if (snap.phase === 'focus') {
      phaseLabel.textContent = '专注';
      liveCue.hidden = true;
    } else if (snap.phase === 'eyeBreak') {
      phaseLabel.textContent = '远眺';
      liveCue.textContent = '6 米外 · 慢眨眼';
      liveCue.hidden = false;
    } else {
      phaseLabel.textContent = '漫步';
      const target = computeWalkTarget('standBreak', s);
      liveCue.textContent = `约 ${target.recommendedSteps} 步 · 原地亦可`;
      liveCue.hidden = false;
    }

    // Play / Pause SVG icons (use toggleAttribute on SVGElement)
    const isRunning = snap.status === 'running';
    byId('play-icon').toggleAttribute('hidden', isRunning);
    byId('pause-icon').toggleAttribute('hidden', !isRunning);
    byId('play-pause-btn').setAttribute('aria-label', isRunning ? '暂停计时' : '开始计时');

    // Keep focus serene: fade out whisper when actively focusing
    if (isRunning && snap.phase === 'focus') {
      this.hideCycleWhisper();
    }

    // Ambient sound sync
    if (isRunning && snap.phase === 'focus' && s.ambient !== 'off') {
      this.audio.startAmbient(s.ambient, s.ambientVolume);
    } else {
      this.audio.stopAmbient();
    }

    // Walking-in-place cadence indicator during break
    const pacer = byId('walk-pacer');
    if ((snap.phase === 'eyeBreak' || snap.phase === 'standBreak') && s.enableStepCadence) {
      pacer.hidden = false;
      const elapsedSec = Math.max(0, snap.totalSec - snap.remainingSec);
      const stepsSoFar = Math.floor((elapsedSec / 60) * WALK_CADENCE_STEPS_PER_MIN);
      const target = computeWalkTarget(snap.phase, s);
      byId('walk-pacer-text').textContent = isRunning
        ? `原地 · ${stepsSoFar} / ${target.recommendedSteps} 步`
        : `目标 · ${target.recommendedSteps} 步`;
    } else {
      pacer.hidden = true;
    }

    // Minimalist round counter
    const roundPill = byId('round-pill');
    roundPill.textContent = `${snap.round} / ${snap.roundsPerStand}`;
    roundPill.title =
      snap.phase === 'standBreak'
        ? '起身漫步中'
        : `约 ${snap.nextStandInMinutes} 分钟后起身漫步`;

    this.notifications.updateTitle(snap);
    this.pip.update(snap);
    this.saveActiveTimer();
  }

  private renderTaskSelect(): void {
    const select = byId<HTMLSelectElement>('task-select');
    select.innerHTML = this.data.tasks
      .map((t) => `<option value="${t.id}">${this.escapeHtml(t.name)}</option>`)
      .join('');
    select.value = this.data.activeTaskId;
  }

  private renderTasksOverlay(): void {
    const list = byId('tasks-list');
    list.innerHTML = this.data.tasks
      .map((t) => {
        const isActive = t.id === this.data.activeTaskId;
        const canDelete = this.data.tasks.length > 1;
        return `
          <div class="task-card ${isActive ? 'is-active' : ''}">
            <span>${this.escapeHtml(t.name)}</span>
            <div class="inline-controls">
              ${!isActive ? `<button type="button" class="secondary-btn compact-btn" data-select-task="${t.id}">切换</button>` : ''}
              ${canDelete ? `<button type="button" class="close-x-btn" data-delete-task="${t.id}" aria-label="删除">✕</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  private renderStatsOverlay(): void {
    const chipRow = byId('stats-task-chips');
    const allActive = this.selectedStatTaskIds.size === 0;
    chipRow.innerHTML = [
      `<button type="button" class="filter-chip ${allActive ? 'active' : ''}" data-stat-task="__all__">全部</button>`,
      ...this.data.tasks.map((t) => {
        const active = this.selectedStatTaskIds.has(t.id);
        return `<button type="button" class="filter-chip ${active ? 'active' : ''}" data-stat-task="${t.id}">${this.escapeHtml(t.name)}</button>`;
      }),
    ].join('');

    const summary = computeStats(
      this.data.records,
      this.data.tasks,
      this.statsPeriod,
      this.selectedStatTaskIds.size > 0 ? this.selectedStatTaskIds : null,
    );

    byId('kpi-eye').textContent = String(summary.eyeBreaks + summary.standBreaks);
    byId('kpi-stand').textContent = String(summary.standBreaks);
    byId('kpi-steps').textContent = summary.totalEstimatedSteps.toLocaleString();
    byId('kpi-streak').textContent = `${summary.streakDays} 天`;

    const focusMins = Math.round(summary.totalFocusSec / 60);
    byId('stats-remark').innerHTML =
      summary.focusRounds > 0 || summary.eyeBreaks + summary.standBreaks > 0
        ? `累计专注 <strong>${focusMins} 分钟</strong> · 远眺 <strong>${summary.eyeBreaks + summary.standBreaks} 次</strong> · 约 <strong>${summary.totalEstimatedSteps} 步</strong>`
        : '尚无记录，开启第一轮 20-20-20 护眼吧。';

    this.renderPieChart(summary.taskBreakdown);
    this.renderBarChart('chart-time-of-day', summary.timeOfDayBuckets);
    this.renderBarChart('chart-weekday', summary.weekdayBuckets);
    this.renderRecordsList(summary.filteredRecords);
  }

  private renderPieChart(
    items: Array<{ taskId: string; taskName: string; focusSec: number; rounds: number; percent: number }>,
  ): void {
    const svg = byId('stats-pie');
    const legend = byId('stats-pie-legend');

    if (items.length === 0) {
      svg.innerHTML = `<circle cx="110" cy="110" r="82" fill="none" stroke="var(--bg-elevated)" stroke-width="26"></circle><text x="110" y="116" text-anchor="middle" fill="var(--fg-muted)" font-size="14">暂无</text>`;
      legend.innerHTML = '';
      return;
    }

    const radius = 82;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;

    const slices = items.map((item, idx) => {
      const frac = item.percent / 100;
      const len = Math.max(2, frac * circumference);
      const color = PIE_COLORS[idx % PIE_COLORS.length];
      const circle = `<circle cx="110" cy="110" r="${radius}" fill="none" stroke="${color}" stroke-width="26" stroke-dasharray="${len} ${circumference}" stroke-dashoffset="${-offset}" transform="rotate(-90 110 110)"></circle>`;
      offset += len;
      return circle;
    });

    svg.innerHTML = `${slices.join('')}<text x="110" y="108" text-anchor="middle" fill="var(--fg)" font-size="22" font-weight="700">${items.reduce((s, i) => s + i.rounds, 0)} 轮</text><text x="110" y="130" text-anchor="middle" fill="var(--fg-muted)" font-size="12">专注</text>`;

    legend.innerHTML = items
      .map((item, idx) => {
        const color = PIE_COLORS[idx % PIE_COLORS.length];
        const mins = Math.round(item.focusSec / 60);
        return `
          <div class="legend-card">
            <div class="legend-card-top">
              <span class="legend-dot" style="background:${color}"></span>
              <span>${this.escapeHtml(item.taskName)}</span>
            </div>
            <span>${item.percent}% · ${mins}m</span>
          </div>
        `;
      })
      .join('');
  }

  private renderBarChart(
    containerId: string,
    buckets: Array<{ label: string; minutes: number }>,
  ): void {
    const el = byId(containerId);
    const maxVal = Math.max(1, ...buckets.map((b) => b.minutes));
    el.innerHTML = buckets
      .map((b) => {
        const pct = Math.round((b.minutes / maxVal) * 100);
        return `
          <div class="bar-row">
            <span>${b.label}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            <span class="bar-val">${b.minutes}m</span>
          </div>
        `;
      })
      .join('');
  }

  private renderRecordsList(records: SessionRecord[]): void {
    const grid = byId('stats-records-grid');
    if (records.length === 0) {
      grid.innerHTML = '<p class="section-note">暂无记录</p>';
      return;
    }
    const taskMap = new Map(this.data.tasks.map((t) => [t.id, t.name]));
    grid.innerHTML = records
      .slice(0, 60)
      .map((r) => {
        const typeLabel =
          r.type === 'focus' ? '专注' : r.type === 'eyeBreak' ? '远眺' : '漫步';
        const durText =
          r.durationSec < 120 ? `${r.durationSec}s` : `${Math.round(r.durationSec / 60)}m`;
        const dt = new Date(r.endedAt).toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });
        const stepsText = r.estimatedSteps ? ` · ${r.estimatedSteps}步` : '';
        return `
          <div class="record-card">
            <div class="record-meta">
              <strong>${typeLabel} · ${durText}${stepsText}</strong>
              <span class="record-time">${this.escapeHtml(taskMap.get(r.taskId) ?? '')} · ${dt}</span>
            </div>
            <button type="button" class="close-x-btn" data-delete-record="${r.id}" aria-label="删除">✕</button>
          </div>
        `;
      })
      .join('');
  }

  private openRestModal(
    phase: 'eyeBreak' | 'standBreak',
    previewOnly: boolean,
    explicitQuoteIdx?: number,
  ): void {
    this.restModalPreviewOnly = previewOnly;
    this.restModalPhase = phase;
    const s = this.engine.getSettings();
    const qIdx = explicitQuoteIdx ?? this.nextQuoteIndex();
    const guidance = getRestGuidance(phase, s, qIdx);

    byId('rest-badge').textContent = guidance.tag;
    byId('rest-quote').textContent = guidance.encouragement;

    byId('rest-tokens').innerHTML = guidance.tokens
      .map(
        (t) => `
          <div class="rest-token">
            <span class="token-val">${t.value}</span>
            <span class="token-lbl">${t.label}</span>
          </div>
        `,
      )
      .join('');

    const startBtn = byId('rest-start-btn');
    const snoozeBtn = byId('rest-snooze-btn');
    const skipBtn = byId('rest-skip-btn');

    if (previewOnly) {
      const snap = this.engine.getSnapshot();
      startBtn.textContent = snap.phase === 'focus' ? '继续专注' : '返回计时';
      snoozeBtn.hidden = true;
      skipBtn.hidden = snap.phase !== 'focus';
      skipBtn.textContent = '现在歇一歇';
    } else {
      startBtn.textContent =
        phase === 'standBreak'
          ? `起身漫步 · ${s.standBreakMinutes}m`
          : `开始远眺 · ${s.eyeBreakSeconds}s`;
      snoozeBtn.hidden = false;
      skipBtn.hidden = false;
      skipBtn.textContent = '跳过';
    }

    byId('rest-modal').hidden = false;
  }

  private closeRestModal(): void {
    byId('rest-modal').hidden = true;
  }

  private showGuardrailAlert(msg?: string): void {
    const el = byId('guardrail-alert');
    if (!msg) {
      el.hidden = true;
      return;
    }
    el.textContent = msg;
    el.hidden = false;
    this.showToast(msg);
  }

  private showToast(message: string): void {
    const toast = byId('toast');
    toast.textContent = message;
    toast.hidden = false;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      toast.hidden = true;
      this.toastTimer = null;
    }, 3000);
  }

  private handleTogglePlay(): void {
    this.audio.unlock();
    void this.notifications.ensurePermission(this.data.settings.notifications);
    const snap = this.engine.getSnapshot();
    if (snap.status === 'awaitingRest' && snap.pendingRestPhase) {
      this.closeRestModal();
      this.engine.startPendingRest(Date.now());
      this.syncPushSchedule();
      return;
    }
    const next = this.engine.toggle(Date.now());
    if (next.status === 'running') {
      this.syncPushSchedule();
    } else {
      this.cancelScheduledReminders();
    }
  }

  private handleInitialWelcome(): void {
    const share = this.pendingShareGreeting;
    if (!share) return;

    try {
      window.history.replaceState({}, '', window.location.pathname);
    } catch {
      // ignore
    }

    const from = share.from || '朋友';
    byId('welcome-badge').textContent = `来自 ${from}`;
    byId('welcome-quote').textContent =
      share.note || pickEncouragement(this.nextQuoteIndex()).text;

    const parts: string[] = [];
    if (share.focusMinutes) parts.push(`${share.focusMinutes}m 专注`);
    if (share.eyeBreakSeconds) parts.push(`${share.eyeBreakSeconds}s 远眺`);
    if (share.standBreakMinutes) parts.push(`${share.standBreakMinutes}m 漫步`);
    byId('welcome-rhythm').textContent = parts.join(' · ');

    byId('welcome-modal').hidden = false;
  }

  private updateSharePreview(): void {
    const from = byId<HTMLInputElement>('share-from-input').value.trim() || 'Qing View';
    const note = byId<HTMLInputElement>('share-note-input').value.trim();
    const url = buildShareUrl(window.location.origin, this.engine.getSettings(), from, note);
    byId('share-preview-box').textContent = url;
  }

  private bindEvents(): void {
    byId('play-pause-btn').addEventListener('click', () => this.handleTogglePlay());
    byId('reset-btn').addEventListener('click', () => {
      this.engine.resetCurrent();
      this.cancelScheduledReminders();
      this.showToast('已重置');
    });
    byId('next-btn').addEventListener('click', () => {
      this.closeRestModal();
      this.engine.nextPhase(Date.now());
      this.cancelScheduledReminders();
    });
    byId('open-guide-btn').addEventListener('click', () => {
      const snap = this.engine.getSnapshot();
      const targetPhase = snap.round >= snap.roundsPerStand ? 'standBreak' : 'eyeBreak';
      this.openRestModal(targetPhase, snap.status !== 'awaitingRest');
    });

    // Task switcher
    byId<HTMLSelectElement>('task-select').addEventListener('change', (e) => {
      this.data.activeTaskId = (e.target as HTMLSelectElement).value;
      this.persist();
    });

    // Settings toggle & explicit close button (essential on mobile/iPhone)
    const menuBtn = byId('menu-btn');
    const settingsOverlay = byId('settings-overlay');
    const closeSettings = () => {
      settingsOverlay.hidden = true;
      menuBtn.classList.remove('is-open');
    };
    menuBtn.addEventListener('click', () => {
      const opening = settingsOverlay.hidden;
      settingsOverlay.hidden = !opening;
      menuBtn.classList.toggle('is-open', opening);
      if (opening) {
        byId('tasks-overlay').hidden = true;
        byId('stats-overlay').hidden = true;
        this.syncSettingsUI();
      }
    });
    byId('close-settings-btn').addEventListener('click', closeSettings);

    // Sync timer immediately when returning from iPhone lock-screen or background tab
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.engine.tick(Date.now());
      }
    });

    // Tap dimmed backdrop to dismiss modals on touch devices
    byId('rest-modal').addEventListener('click', (e) => {
      if (e.target === byId('rest-modal')) this.closeRestModal();
    });
    byId('share-modal').addEventListener('click', (e) => {
      if (e.target === byId('share-modal')) byId('share-modal').hidden = true;
    });

    // Tasks overlay
    byId('tasks-btn').addEventListener('click', () => {
      settingsOverlay.hidden = true;
      menuBtn.classList.remove('is-open');
      byId('stats-overlay').hidden = true;
      byId('tasks-overlay').hidden = false;
      this.renderTasksOverlay();
    });
    byId('close-tasks-btn').addEventListener('click', () => {
      byId('tasks-overlay').hidden = true;
    });
    byId('tasks-list').addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const selId = target.dataset.selectTask;
      if (selId) {
        this.data.activeTaskId = selId;
        this.persist();
        this.renderTaskSelect();
        this.renderTasksOverlay();
        return;
      }
      const delId = target.dataset.deleteTask;
      if (delId && this.data.tasks.length > 1) {
        this.data.tasks = this.data.tasks.filter((t) => t.id !== delId);
        if (this.data.activeTaskId === delId) {
          this.data.activeTaskId = this.data.tasks[0].id;
        }
        this.persist();
        this.renderTaskSelect();
        this.renderTasksOverlay();
      }
    });
    byId('new-task-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = byId<HTMLInputElement>('new-task-input');
      const name = input.value.trim().slice(0, 25);
      if (!name) return;
      const newTask = { id: `task_${Date.now()}`, name };
      this.data.tasks.push(newTask);
      this.data.activeTaskId = newTask.id;
      input.value = '';
      this.persist();
      this.renderTaskSelect();
      this.renderTasksOverlay();
      this.showToast(`已切换至「${name}」`);
    });

    // Stats overlay
    byId('stats-btn').addEventListener('click', () => {
      settingsOverlay.hidden = true;
      menuBtn.classList.remove('is-open');
      byId('tasks-overlay').hidden = true;
      byId('stats-overlay').hidden = false;
      this.renderStatsOverlay();
    });
    byId('close-stats-btn').addEventListener('click', () => {
      byId('stats-overlay').hidden = true;
    });
    byId<HTMLSelectElement>('stats-period-select').addEventListener('change', (e) => {
      this.statsPeriod = (e.target as HTMLSelectElement).value as StatsPeriod;
      this.renderStatsOverlay();
    });
    byId('stats-task-chips').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-stat-task]');
      if (!btn) return;
      const id = btn.dataset.statTask!;
      if (id === '__all__') {
        this.selectedStatTaskIds.clear();
      } else if (this.selectedStatTaskIds.has(id)) {
        this.selectedStatTaskIds.delete(id);
      } else {
        this.selectedStatTaskIds.add(id);
      }
      this.renderStatsOverlay();
    });
    byId('stats-records-grid').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-delete-record]');
      if (!btn) return;
      const id = btn.dataset.deleteRecord;
      this.data.records = this.data.records.filter((r) => r.id !== id);
      this.persist();
      this.renderStatsOverlay();
    });
    byId('copy-checkin-btn').addEventListener('click', async () => {
      const todayStats = computeStats(this.data.records, this.data.tasks, 'today', null);
      const text = buildDailyCheckInText(todayStats, this.data.settings.userName);
      await this.copyText(text, '打卡已复制');
    });

    // Share modal
    byId('share-btn').addEventListener('click', () => {
      byId<HTMLInputElement>('share-from-input').value = this.data.settings.userName;
      this.updateSharePreview();
      byId('share-modal').hidden = false;
    });
    byId('share-close-x').addEventListener('click', () => {
      byId('share-modal').hidden = true;
    });
    byId('share-cancel-btn').addEventListener('click', () => {
      byId('share-modal').hidden = true;
    });
    byId('share-from-input').addEventListener('input', () => {
      const val = byId<HTMLInputElement>('share-from-input').value.trim();
      if (val) {
        this.engine.updateSettings({ userName: val });
        this.persist();
      }
      this.updateSharePreview();
    });
    byId('share-note-input').addEventListener('input', () => this.updateSharePreview());
    byId('copy-share-link-btn').addEventListener('click', async () => {
      this.updateSharePreview();
      const url = byId('share-preview-box').textContent || window.location.origin;
      await this.copyText(url, '链接已复制');
    });

    // Friend Greeting modal
    byId('welcome-start-btn').addEventListener('click', () => {
      if (this.pendingShareGreeting) {
        const p = this.pendingShareGreeting;
        this.engine.updateSettings({
          ...(p.focusMinutes ? { focusMinutes: p.focusMinutes } : {}),
          ...(p.eyeBreakSeconds ? { eyeBreakSeconds: p.eyeBreakSeconds } : {}),
          ...(p.standBreakMinutes ? { standBreakMinutes: p.standBreakMinutes } : {}),
          ...(p.roundsPerStand ? { roundsPerStand: p.roundsPerStand } : {}),
        });
        this.pendingShareGreeting = null;
        this.syncSettingsUI();
      }
      this.data.seenIntro = true;
      this.persist();
      byId('welcome-modal').hidden = true;
    });

    // Rest Modal
    byId('rest-quote-btn').addEventListener('click', () => {
      const guidance = getRestGuidance(
        this.restModalPhase,
        this.engine.getSettings(),
        this.nextQuoteIndex(),
      );
      byId('rest-quote').textContent = guidance.encouragement;
    });
    byId('rest-start-btn').addEventListener('click', () => {
      this.audio.unlock();
      this.closeRestModal();
      if (!this.restModalPreviewOnly) {
        this.engine.startPendingRest(Date.now());
        this.syncPushSchedule();
      }
    });
    byId('rest-snooze-btn').addEventListener('click', () => {
      this.closeRestModal();
      this.engine.snooze(Date.now(), 5);
      this.syncPushSchedule();
      this.showToast('5 分钟后再提醒');
    });
    byId('rest-skip-btn').addEventListener('click', () => {
      this.closeRestModal();
      if (this.restModalPreviewOnly) {
        this.engine.startPendingRest(Date.now());
        this.syncPushSchedule();
      } else {
        this.engine.skipPendingRest();
        this.cancelScheduledReminders();
      }
    });
    byId('rest-close-x').addEventListener('click', () => this.closeRestModal());

    // PIP (on Android native APK, shortcut to Super Island / Live Updates notification settings)
    byId('pip-btn').addEventListener('click', async () => {
      if (this.nativeNotify.isNative()) {
        this.showToast('正在打开超级岛 / 实时通知设置');
        await this.nativeNotify.openIslandSettings();
        return;
      }
      if (isIosDevice()) {
        this.showToast('iPhone 请在设置中开启「锁屏推送」');
        return;
      }
      const s = this.engine.getSettings();
      const res = await this.pip.toggle(
        s.pipMethod,
        s.pipDoubleClickRestore,
        this.engine.getSnapshot(),
      );
      if (!res.ok && res.message) {
        this.showToast(res.message);
      }
    });

    // Ambient volume
    const volWrap = byId('volume-wrap');
    byId('volume-btn').addEventListener('click', () => {
      volWrap.classList.toggle('open');
    });
    byId<HTMLInputElement>('volume-slider').addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      byId('volume-readout').textContent = String(val);
      this.engine.updateSettings({ ambientVolume: val });
      this.audio.setAmbientVolume(val);
      this.persist();
    });
    byId('mute-btn').addEventListener('click', () => {
      const nextMuted = !this.audio.isMuted();
      this.audio.setMuted(nextMuted);
      byId('mute-btn').textContent = nextMuted ? '🔊' : '🔇';
    });

    // Presets
    byId('preset-grid').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-preset]');
      if (!btn) return;
      const preset = QUICK_PRESETS.find((p) => p.id === btn.dataset.preset);
      if (!preset) return;
      this.engine.updateSettings({
        focusMinutes: preset.focusMinutes,
        eyeBreakSeconds: preset.eyeBreakSeconds,
        standBreakMinutes: preset.standBreakMinutes,
        roundsPerStand: preset.roundsPerStand,
      });
      this.persist();
      this.showGuardrailAlert(undefined);
      this.syncSettingsUI();
    });

    // Steppers & inputs with strict 45-min / 20-sec guardrails
    const applyFocusValue = (raw: number) => {
      const res = clampFocusMinutes(raw);
      this.engine.updateSettings({ focusMinutes: res.value });
      this.persist();
      this.syncSettingsUI();
      this.showGuardrailAlert(res.clamped ? res.warning : undefined);
    };

    const applyEyeValue = (raw: number) => {
      const res = clampEyeBreakSeconds(raw);
      this.engine.updateSettings({ eyeBreakSeconds: res.value });
      this.persist();
      this.syncSettingsUI();
      this.showGuardrailAlert(res.clamped ? res.warning : undefined);
    };

    const applyStandValue = (raw: number) => {
      const res = clampStandBreakMinutes(raw);
      this.engine.updateSettings({ standBreakMinutes: res.value });
      this.persist();
      this.syncSettingsUI();
    };

    const applyRoundsValue = (raw: number) => {
      const maxR = maxRoundsForFocus(this.engine.getSettings().focusMinutes);
      this.showGuardrailAlert(
        raw > maxR ? `当前专注时长下最多 ${maxR} 轮即需起身` : undefined,
      );
      this.engine.updateSettings({ roundsPerStand: raw });
      this.persist();
      this.syncSettingsUI();
    };

    document.querySelectorAll<HTMLButtonElement>('.stepper-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.step;
        const delta = Number(btn.dataset.delta);
        const s = this.engine.getSettings();
        if (kind === 'focus') applyFocusValue(s.focusMinutes + delta);
        if (kind === 'eye') applyEyeValue(s.eyeBreakSeconds + delta);
        if (kind === 'stand') applyStandValue(s.standBreakMinutes + delta);
        if (kind === 'rounds') applyRoundsValue(s.roundsPerStand + delta);
      });
    });

    byId<HTMLInputElement>('input-focus').addEventListener('change', (e) => {
      applyFocusValue(Number((e.target as HTMLInputElement).value));
    });
    byId<HTMLInputElement>('input-eye').addEventListener('change', (e) => {
      const raw = Number((e.target as HTMLInputElement).value);
      applyEyeValue(Number.isFinite(raw) ? raw : MIN_EYE_BREAK_SEC);
    });
    byId<HTMLInputElement>('input-stand').addEventListener('change', (e) => {
      applyStandValue(Number((e.target as HTMLInputElement).value));
    });
    byId<HTMLInputElement>('input-rounds').addEventListener('change', (e) => {
      applyRoundsValue(Number((e.target as HTMLInputElement).value));
    });

    // Theme & accent
    byId<HTMLSelectElement>('select-theme').addEventListener('change', (e) => {
      const theme = (e.target as HTMLSelectElement).value as ThemeId;
      this.engine.updateSettings({ theme });
      this.persist();
      this.applyTheme();
    });
    byId('accent-swatches').addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-accent]');
      if (!btn) return;
      this.engine.updateSettings({
        accent: btn.dataset.accent as PersistedAppData['settings']['accent'],
      });
      this.persist();
      this.applyTheme();
    });

    // Audio, notifications, automation, PIP
    byId<HTMLSelectElement>('select-tone').addEventListener('change', (e) => {
      this.engine.updateSettings({ tone: (e.target as HTMLSelectElement).value as SoundTone });
      this.persist();
    });
    byId('test-tone-btn').addEventListener('click', () => {
      this.audio.unlock();
      const tone = this.engine.getSettings().tone;
      if (tone === 'silent') {
        this.showToast('当前为静音');
      } else {
        this.audio.playTone(tone);
      }
    });
    byId('test-ambient-btn').addEventListener('click', () => {
      this.audio.unlock();
      const s = this.engine.getSettings();
      if (s.ambient === 'off') {
        this.showToast('请先选择一款环境音');
      } else {
        this.audio.previewAmbient(s.ambient, s.ambientVolume, 4000);
        this.showToast('正在试听环境音（4 秒）');
      }
    });
    byId<HTMLSelectElement>('select-notifications').addEventListener('change', (e) => {
      const mode = (e.target as HTMLSelectElement).value as NotificationMode;
      this.engine.updateSettings({ notifications: mode });
      this.persist();
      if (mode !== 'disabled') {
        void this.notifications.ensurePermission(mode);
      }
    });
    byId('push-toggle-btn').addEventListener('click', async () => {
      if (this.nativeNotify.isNative()) {
        const ok = await this.nativeNotify.ensureReady();
        await this.refreshPushUI();
        if (!ok) {
          this.showToast('请在系统设置中允许 Qing View 通知');
        }
        await this.nativeNotify.openIslandSettings();
        return;
      }
      if (this.push.isSubscribed()) {
        await this.push.disable();
        await this.refreshPushUI();
        this.showToast('已关闭锁屏推送');
        return;
      }
      const res = await this.push.enable();
      await this.refreshPushUI();
      this.showToast(res.message);
      if (res.ok) {
        this.syncPushSchedule();
      }
    });
    byId('push-test-btn').addEventListener('click', async () => {
      if (this.nativeNotify.isNative()) {
        await this.nativeNotify.schedule({
          fireAtMs: Date.now() + 5000,
          title: 'Qing View · 锁屏提醒已就绪',
          body: '远眺 6 米外 20 秒 · 即使锁屏也会准时提醒你。',
        });
        this.showToast('已预约 5 秒后提醒，现在可以锁屏试试看');
        return;
      }
      const res = await this.push.sendTest(5);
      this.showToast(res.message);
    });
    byId<HTMLSelectElement>('select-ambient').addEventListener('change', (e) => {
      this.audio.unlock();
      const ambient = (e.target as HTMLSelectElement).value as AmbientKind;
      this.engine.updateSettings({ ambient });
      this.persist();
      this.syncSettingsUI();
      const snap = this.engine.getSnapshot();
      if (ambient === 'off') {
        this.audio.stopAmbient();
      } else if (snap.status === 'running' && snap.phase === 'focus') {
        this.audio.startAmbient(ambient, this.engine.getSettings().ambientVolume);
      } else {
        // Immediate 3-second preview on selection so iPhone users confirm sound right away
        this.audio.previewAmbient(ambient, this.engine.getSettings().ambientVolume, 3000);
      }
    });

    byId<HTMLSelectElement>('select-rest-modal').addEventListener('change', (e) => {
      this.engine.updateSettings({ showRestModal: (e.target as HTMLSelectElement).value === 'on' });
      this.persist();
    });
    byId<HTMLSelectElement>('select-cadence').addEventListener('change', (e) => {
      this.engine.updateSettings({ enableStepCadence: (e.target as HTMLSelectElement).value === 'on' });
      this.persist();
    });
    byId<HTMLSelectElement>('select-auto-break').addEventListener('change', (e) => {
      this.engine.updateSettings({ autoStartBreak: (e.target as HTMLSelectElement).value === 'on' });
      this.persist();
    });
    byId<HTMLSelectElement>('select-auto-focus').addEventListener('change', (e) => {
      this.engine.updateSettings({ autoStartFocus: (e.target as HTMLSelectElement).value === 'on' });
      this.persist();
    });
    byId<HTMLSelectElement>('select-pip-method').addEventListener('change', (e) => {
      this.engine.updateSettings({ pipMethod: (e.target as HTMLSelectElement).value as PipMethod });
      this.persist();
    });
    byId<HTMLSelectElement>('select-pip-dbl').addEventListener('change', (e) => {
      this.engine.updateSettings({
        pipDoubleClickRestore: (e.target as HTMLSelectElement).value === 'on',
      });
      this.persist();
    });

    // Backup export / import
    byId('export-backup-btn').addEventListener('click', () => {
      this.persist();
      const blob = new Blob([JSON.stringify(this.data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `qingview-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      this.showToast('备份已导出');
    });

    byId<HTMLInputElement>('import-backup-input').addEventListener('change', async (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = parseBackupJson(text);
      input.value = '';
      if (!parsed.ok) {
        this.showToast(parsed.error);
        return;
      }
      this.data = parsed.data;
      this.engine.updateSettings(this.data.settings);
      this.persist();
      this.applyTheme();
      this.renderTaskSelect();
      this.syncSettingsUI();
      this.showToast(parsed.wasClamped ? '备份已恢复（超限时长已按护栏修正）' : '备份已恢复');
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        const anyModalOpen =
          !byId('rest-modal').hidden ||
          !byId('share-modal').hidden ||
          !byId('welcome-modal').hidden ||
          !byId('settings-overlay').hidden ||
          !byId('tasks-overlay').hidden ||
          !byId('stats-overlay').hidden;
        if (!anyModalOpen) {
          e.preventDefault();
          this.handleTogglePlay();
        }
      } else if (e.key === 'Escape') {
        byId('settings-overlay').hidden = true;
        menuBtn.classList.remove('is-open');
        byId('tasks-overlay').hidden = true;
        byId('stats-overlay').hidden = true;
        byId('share-modal').hidden = true;
        this.closeRestModal();
      }
    });
  }

  private async copyText(text: string, successMessage: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.showToast(successMessage);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      this.showToast(successMessage);
    }
  }

  private registerServiceWorker(): void {
    if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

new QingViewApp();
