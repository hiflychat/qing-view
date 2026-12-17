import { formatTime, type TimerSnapshot } from '../core/timerEngine';
import type { PipMethod } from '../core/types';

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  window: Window | null;
}

declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPictureApi;
  }
}

export interface PipCallbacks {
  onTogglePlay: () => void;
  onOpenMainForRest: () => void;
  onStateChange: (active: boolean) => void;
}

export class PipService {
  private pipWindow: Window | null = null;
  private pipCanvas: HTMLCanvasElement | null = null;
  private pipVideo: HTMLVideoElement | null = null;
  private active = false;
  private callbacks: PipCallbacks;

  constructor(callbacks: PipCallbacks) {
    this.callbacks = callbacks;
  }

  isActive(): boolean {
    return this.active;
  }

  supportsDocumentPip(): boolean {
    return typeof window !== 'undefined' && 'documentPictureInPicture' in window;
  }

  supportsCanvasPip(): boolean {
    return (
      typeof document !== 'undefined' &&
      'pictureInPictureEnabled' in document &&
      document.pictureInPictureEnabled
    );
  }

  async toggle(
    method: PipMethod,
    doubleClickRestore: boolean,
    snapshot: TimerSnapshot,
  ): Promise<{ ok: boolean; message?: string }> {
    if (this.active) {
      await this.close();
      return { ok: true };
    }

    if (method === 'document' && this.supportsDocumentPip()) {
      try {
        await this.openDocumentPip(doubleClickRestore, snapshot);
        return { ok: true };
      } catch {
        // Fallback to canvas PIP
      }
    }

    if (this.supportsCanvasPip()) {
      try {
        await this.openCanvasPip(snapshot);
        return { ok: true };
      } catch {
        return {
          ok: false,
          message: '当前浏览器未能启动画中画，建议在 Chrome / Edge 桌面端使用置顶微窗。',
        };
      }
    }

    return {
      ok: false,
      message: '当前浏览器暂不支持画中画悬浮窗（推荐使用桌面版 Chrome / Edge）。',
    };
  }

  async close(): Promise<void> {
    if (this.pipWindow && !this.pipWindow.closed) {
      this.pipWindow.close();
    }
    this.pipWindow = null;

    if (document.pictureInPictureElement) {
      try {
        await document.exitPictureInPicture();
      } catch {
        // ignore
      }
    }
    if (this.pipVideo) {
      this.pipVideo.pause();
      this.pipVideo.srcObject = null;
      this.pipVideo.remove();
      this.pipVideo = null;
    }
    this.pipCanvas = null;
    this.active = false;
    this.callbacks.onStateChange(false);
  }

  update(snapshot: TimerSnapshot): void {
    if (!this.active) return;

    if (this.pipWindow && !this.pipWindow.closed) {
      this.renderDocumentPip(snapshot);
      return;
    }

    if (this.pipCanvas) {
      this.renderCanvasPip(snapshot);
    }
  }

  private getThemeColors(): {
    bg: string;
    bg2: string;
    fg: string;
    accent: string;
    focus: string;
    eye: string;
    stand: string;
  } {
    const cs = getComputedStyle(document.documentElement);
    return {
      bg: cs.getPropertyValue('--bg').trim() || '#222233',
      bg2: cs.getPropertyValue('--bg-elevated').trim() || '#333344',
      fg: cs.getPropertyValue('--fg').trim() || '#ddddff',
      accent: cs.getPropertyValue('--accent').trim() || '#6ee7b7',
      focus: cs.getPropertyValue('--phase-focus').trim() || '#e06c75',
      eye: cs.getPropertyValue('--phase-eye').trim() || '#38b28b',
      stand: cs.getPropertyValue('--phase-stand').trim() || '#5aa9e6',
    };
  }

  private async openDocumentPip(
    doubleClickRestore: boolean,
    snapshot: TimerSnapshot,
  ): Promise<void> {
    const api = window.documentPictureInPicture!;
    const pipWin = await api.requestWindow({ width: 250, height: 250 });
    this.pipWindow = pipWin;
    this.active = true;
    this.callbacks.onStateChange(true);

    const doc = pipWin.document;
    doc.title = 'Qing View';
    doc.body.style.margin = '0';
    doc.body.style.overflow = 'hidden';
    doc.body.style.userSelect = 'none';
    doc.body.style.fontFamily = '"Consolas", "SF Mono", ui-monospace, monospace';

    const style = doc.createElement('style');
    style.textContent = `
      * { box-sizing: border-box; }
      body {
        width: 100vw;
        height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--bg);
        color: var(--fg);
      }
      .pip-wrap {
        position: relative;
        width: 86vmin;
        height: 86vmin;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
      }
      svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        transform: rotate(-90deg);
      }
      .pip-time {
        font-size: 20vmin;
        font-weight: 700;
        line-height: 1;
        z-index: 2;
      }
      .pip-label {
        margin-top: 3vmin;
        font-size: 7vmin;
        opacity: 0.85;
        z-index: 2;
      }
      .pip-btn {
        margin-top: 5vmin;
        z-index: 2;
        border: 1.5px solid var(--accent);
        background: transparent;
        color: var(--fg);
        border-radius: 999px;
        padding: 3vmin 7vmin;
        font-size: 6.5vmin;
        cursor: pointer;
        font-family: inherit;
      }
      .pip-btn:hover {
        background: var(--accent);
        color: var(--bg);
      }
    `;
    doc.head.appendChild(style);

    doc.body.innerHTML = `
      <div class="pip-wrap">
        <svg viewBox="0 0 100 100">
          <circle id="pip-bg-ring" cx="50" cy="50" r="45" fill="none" stroke-width="2" opacity="0.28"></circle>
          <circle id="pip-fg-ring" cx="50" cy="50" r="45" fill="none" stroke-width="4.5" stroke-linecap="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="0"></circle>
        </svg>
        <div class="pip-time" id="pip-time">20:00</div>
        <div class="pip-label" id="pip-label">专注用眼</div>
        <button class="pip-btn" id="pip-btn" type="button">开始</button>
      </div>
    `;

    const btn = doc.getElementById('pip-btn');
    btn?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (btn.dataset.mode === 'rest') {
        window.focus();
        this.callbacks.onOpenMainForRest();
      } else {
        this.callbacks.onTogglePlay();
      }
    });

    if (doubleClickRestore) {
      doc.body.addEventListener('dblclick', () => {
        window.focus();
        void this.close();
      });
    }

    pipWin.addEventListener('pagehide', () => {
      this.pipWindow = null;
      this.active = false;
      this.callbacks.onStateChange(false);
    });

    this.renderDocumentPip(snapshot);
  }

  private renderDocumentPip(snapshot: TimerSnapshot): void {
    if (!this.pipWindow || this.pipWindow.closed) return;
    const doc = this.pipWindow.document;
    const colors = this.getThemeColors();
    doc.documentElement.style.setProperty('--bg', colors.bg);
    doc.documentElement.style.setProperty('--fg', colors.fg);
    doc.documentElement.style.setProperty('--accent', colors.accent);

    const ringColor =
      snapshot.phase === 'focus'
        ? colors.focus
        : snapshot.phase === 'eyeBreak'
          ? colors.eye
          : colors.stand;

    const bgRing = doc.getElementById('pip-bg-ring');
    const fgRing = doc.getElementById('pip-fg-ring');
    const timeEl = doc.getElementById('pip-time');
    const labelEl = doc.getElementById('pip-label');
    const btnEl = doc.getElementById('pip-btn');

    if (bgRing) bgRing.setAttribute('stroke', colors.accent);
    if (fgRing) {
      fgRing.setAttribute('stroke', ringColor);
      fgRing.setAttribute('stroke-dashoffset', String(snapshot.progress * 100));
    }
    if (timeEl) {
      timeEl.textContent =
        snapshot.status === 'awaitingRest' ? '休息!' : formatTime(snapshot.remainingSec);
    }
    if (labelEl) {
      if (snapshot.status === 'awaitingRest') {
        labelEl.textContent =
          snapshot.pendingRestPhase === 'standBreak' ? '起身走动' : '20-20-20 护眼';
      } else {
        labelEl.textContent =
          snapshot.phase === 'focus'
            ? `专注 ${snapshot.round}/${snapshot.roundsPerStand}`
            : snapshot.phase === 'eyeBreak'
              ? '远眺护眼'
              : '起身舒展';
      }
    }
    if (btnEl) {
      if (snapshot.status === 'awaitingRest') {
        btnEl.textContent = '查看指南';
        btnEl.dataset.mode = 'rest';
      } else {
        btnEl.textContent = snapshot.status === 'running' ? '暂停' : '开始';
        btnEl.dataset.mode = 'toggle';
      }
    }
  }

  private async openCanvasPip(snapshot: TimerSnapshot): Promise<void> {
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 360;
    this.pipCanvas = canvas;
    this.renderCanvasPip(snapshot);

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.style.position = 'fixed';
    video.style.width = '1px';
    video.style.height = '1px';
    video.style.opacity = '0';
    video.style.pointerEvents = 'none';
    document.body.appendChild(video);

    const stream = canvas.captureStream(2);
    video.srcObject = stream;
    await video.play();
    await video.requestPictureInPicture();

    this.pipVideo = video;
    this.active = true;
    this.callbacks.onStateChange(true);

    video.addEventListener('leavepictureinpicture', () => {
      void this.close();
    });
  }

  private renderCanvasPip(snapshot: TimerSnapshot): void {
    const canvas = this.pipCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const colors = this.getThemeColors();
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = 148;

    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, w, h);

    // Base thin ring
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = colors.bg2;
    ctx.lineWidth = 6;
    ctx.stroke();

    // Progress arc
    const ringColor =
      snapshot.phase === 'focus'
        ? colors.focus
        : snapshot.phase === 'eyeBreak'
          ? colors.eye
          : colors.stand;
    const startAngle = -Math.PI / 2;
    const remainingFraction = 1 - snapshot.progress;
    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, startAngle + Math.PI * 2 * remainingFraction);
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Time text
    ctx.fillStyle = colors.fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 68px Consolas, monospace';
    ctx.fillText(
      snapshot.status === 'awaitingRest' ? '休息啦' : formatTime(snapshot.remainingSec),
      cx,
      cy - 14,
    );

    ctx.font = '24px sans-serif';
    ctx.fillStyle = colors.accent;
    const sub =
      snapshot.status === 'awaitingRest'
        ? '遵循3个20 · 起身走动'
        : snapshot.phase === 'focus'
          ? `专注用眼 ${snapshot.round}/${snapshot.roundsPerStand}`
          : snapshot.phase === 'eyeBreak'
            ? '远眺 6 米外'
            : '起身走动舒展';
    ctx.fillText(sub, cx, cy + 48);
  }
}
