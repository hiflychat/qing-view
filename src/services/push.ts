export type PushAvailability =
  | 'ready-subscribed'
  | 'ready-unsubscribed'
  | 'ios-needs-homescreen'
  | 'denied'
  | 'unsupported';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export class PushService {
  private subscription: PushSubscription | null = null;
  private initialized = false;

  async init(): Promise<PushAvailability> {
    this.initialized = true;
    if (isIosDevice() && !isStandalonePwa()) {
      return 'ios-needs-homescreen';
    }
    if (
      typeof window === 'undefined' ||
      window.location.protocol !== 'https:' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window)
    ) {
      return 'unsupported';
    }
    if (Notification.permission === 'denied') {
      return 'denied';
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      this.subscription = await reg.pushManager.getSubscription();
      return this.subscription ? 'ready-subscribed' : 'ready-unsubscribed';
    } catch {
      return 'unsupported';
    }
  }

  isSubscribed(): boolean {
    return this.subscription !== null;
  }

  async enable(): Promise<{ ok: boolean; status: PushAvailability; message: string }> {
    if (isIosDevice() && !isStandalonePwa()) {
      return {
        ok: false,
        status: 'ios-needs-homescreen',
        message: '请先在 Safari 点「分享 → 添加到主屏幕」，再从桌面图标打开即可开启',
      };
    }

    if (
      window.location.protocol !== 'https:' ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      !('Notification' in window)
    ) {
      return {
        ok: false,
        status: 'unsupported',
        message: '当前浏览器暂不支持锁屏推送',
      };
    }

    // Request permission immediately inside user gesture (critical for iOS Safari)
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      return {
        ok: false,
        status: perm === 'denied' ? 'denied' : 'ready-unsubscribed',
        message: '未获得通知权限，请在系统设置中允许通知',
      };
    }

    try {
      const keyRes = await fetch('/api/push/public-key', { cache: 'no-store' });
      if (!keyRes.ok) {
        return {
          ok: false,
          status: 'unsupported',
          message: '当前域名未开启云端推送（请使用 qingview.hifly512.ggff.net）',
        };
      }
      const { publicKey } = (await keyRes.json()) as { publicKey?: string };
      if (!publicKey) {
        return { ok: false, status: 'unsupported', message: '推送公钥未配置' };
      }

      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      this.subscription =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        }));

      return {
        ok: true,
        status: 'ready-subscribed',
        message: '锁屏推送已开启',
      };
    } catch {
      return {
        ok: false,
        status: 'ready-unsubscribed',
        message: '开启推送失败，请稍后重试',
      };
    }
  }

  async disable(): Promise<void> {
    if (!this.subscription) return;
    const sub = this.subscription;
    this.subscription = null;
    try {
      await fetch('/api/push/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      });
    } catch {
      // ignore
    }
    try {
      await sub.unsubscribe();
    } catch {
      // ignore
    }
  }

  async schedule(params: {
    fireAtMs: number;
    title: string;
    body: string;
    tag: string;
  }): Promise<void> {
    if (!this.initialized) {
      await this.init();
    }
    if (!this.subscription) return;
    try {
      await fetch('/api/push/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: this.subscription.toJSON(),
          fireAtMs: params.fireAtMs,
          title: params.title,
          body: params.body,
          tag: params.tag,
          url: '/',
        }),
      });
    } catch {
      // Fail silently offline; local timer still runs
    }
  }

  async cancel(): Promise<void> {
    if (!this.subscription) return;
    try {
      await fetch('/api/push/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: this.subscription.endpoint }),
      });
    } catch {
      // ignore
    }
  }

  async sendTest(delaySec = 5): Promise<{ ok: boolean; message: string }> {
    if (!this.subscription) {
      return { ok: false, message: '请先开启锁屏推送' };
    }
    try {
      const res = await fetch('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subscription: this.subscription.toJSON(),
          delaySec,
        }),
      });
      if (!res.ok) {
        return { ok: false, message: '测试推送请求失败' };
      }
      return {
        ok: true,
        message: `已预约 ${delaySec} 秒后推送，现在可以锁屏试试看`,
      };
    } catch {
      return { ok: false, message: '网络异常，测试失败' };
    }
  }
}
