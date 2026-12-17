import { APP_NAME } from '../core/constants';
import { formatTime, type TimerSnapshot } from '../core/timerEngine';
import type { NotificationMode, RestGuidance } from '../core/types';

export class NotificationService {
  private flashTimer: number | null = null;
  private flashToggle = false;

  isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  async ensurePermission(mode: NotificationMode): Promise<NotificationPermission | 'unsupported'> {
    if (!this.isSupported() || mode === 'disabled') return 'unsupported';
    if (Notification.permission === 'default') {
      try {
        return await Notification.requestPermission();
      } catch {
        return 'denied';
      }
    }
    return Notification.permission;
  }

  notifyRest(guidance: RestGuidance, mode: NotificationMode): void {
    if (!this.isSupported() || mode === 'disabled') return;
    if (Notification.permission !== 'granted') return;

    const title = `${APP_NAME} · 歇一歇`;
    const body = `远眺 6 米外 ${guidance.tokens[1].value} · 起身或原地走 ${guidance.walkTarget.recommendedSteps} 步`;

    try {
      const n = new Notification(title, {
        body,
        silent: mode === 'silent',
        icon: '/icon.svg',
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // Ignore environments blocking Notification constructor
    }
  }

  notifyBackToFocus(mode: NotificationMode, quote?: string): void {
    if (!this.isSupported() || mode === 'disabled') return;
    if (Notification.permission !== 'granted') return;
    try {
      const n = new Notification(`${APP_NAME} · 休整完毕`, {
        body: quote || '眼眸已清朗，从容继续吧。',
        silent: mode === 'silent',
        icon: '/icon.svg',
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // ignore
    }
  }

  updateTitle(snapshot: TimerSnapshot): void {
    if (snapshot.status === 'awaitingRest') {
      this.startTitleFlash('🌿 歇一歇眼');
      return;
    }

    this.stopTitleFlash();
    const label =
      snapshot.phase === 'focus'
        ? '专注'
        : snapshot.phase === 'eyeBreak'
          ? '远眺'
          : '漫步';
    document.title = `${formatTime(snapshot.remainingSec)} ${label} - ${APP_NAME}`;
  }

  private startTitleFlash(alertText: string): void {
    if (this.flashTimer !== null) return;
    this.flashToggle = false;
    document.title = `${alertText} - ${APP_NAME}`;
    this.flashTimer = window.setInterval(() => {
      this.flashToggle = !this.flashToggle;
      document.title = this.flashToggle ? `🔔 ${alertText}` : APP_NAME;
    }, 1000);
  }

  stopTitleFlash(): void {
    if (this.flashTimer !== null) {
      window.clearInterval(this.flashTimer);
      this.flashTimer = null;
    }
  }
}
