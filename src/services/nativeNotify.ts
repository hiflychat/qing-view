import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';

const CHANNEL_ID = 'qingview-reminders';
const REMINDER_NOTIFICATION_ID = 1001;

export class NativeNotifyService {
  private channelReady = false;

  isNative(): boolean {
    try {
      return Capacitor.isNativePlatform();
    } catch {
      return false;
    }
  }

  async ensureReady(): Promise<boolean> {
    if (!this.isNative()) return false;
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') {
        const req = await LocalNotifications.requestPermissions();
        if (req.display !== 'granted') return false;
      }

      if (!this.channelReady && Capacitor.getPlatform() === 'android') {
        await LocalNotifications.createChannel({
          id: CHANNEL_ID,
          name: 'Qing View 护眼与漫步提醒',
          description: '20-20-20 护眼远眺与起身漫步定时提醒',
          importance: 4,
          visibility: 1,
          vibration: true,
        });
        this.channelReady = true;
      }
      return true;
    } catch {
      return false;
    }
  }

  async schedule(params: { fireAtMs: number; title: string; body: string }): Promise<void> {
    if (!this.isNative()) return;
    const ready = await this.ensureReady();
    if (!ready) return;

    try {
      await LocalNotifications.cancel({ notifications: [{ id: REMINDER_NOTIFICATION_ID }] });
      await LocalNotifications.schedule({
        notifications: [
          {
            id: REMINDER_NOTIFICATION_ID,
            title: params.title,
            body: params.body,
            channelId: CHANNEL_ID,
            schedule: {
              at: new Date(params.fireAtMs),
              allowWhileIdle: true,
            },
          },
        ],
      });
    } catch {
      // ignore if scheduling fails
    }
  }

  async cancel(): Promise<void> {
    if (!this.isNative()) return;
    try {
      await LocalNotifications.cancel({ notifications: [{ id: REMINDER_NOTIFICATION_ID }] });
    } catch {
      // ignore
    }
  }
}
