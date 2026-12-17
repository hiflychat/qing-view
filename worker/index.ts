import { DurableObject } from 'cloudflare:workers';
import { buildPushPayload, type PushSubscription } from '@block65/webcrypto-web-push';

export interface Env {
  ASSETS: Fetcher;
  REMINDER_SCHEDULER: DurableObjectNamespace<ReminderScheduler>;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT: string;
}

interface ScheduleBody {
  subscription: PushSubscription;
  fireAtMs: number;
  title?: string;
  body?: string;
  tag?: string;
  url?: string;
}

interface TestBody {
  subscription: PushSubscription;
  delaySec?: number;
  title?: string;
  body?: string;
}

interface CancelBody {
  endpoint?: string;
  subscription?: { endpoint?: string };
}

type StoredJob = {
  subscription_json: string;
  title: string;
  body: string;
  tag: string;
  url: string;
  fire_at: number;
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function isValidSubscription(sub: unknown): sub is PushSubscription {
  if (!sub || typeof sub !== 'object') return false;
  const s = sub as PushSubscription;
  if (typeof s.endpoint !== 'string' || !s.endpoint.startsWith('https://')) return false;
  if (!s.keys || typeof s.keys.auth !== 'string' || typeof s.keys.p256dh !== 'string') {
    return false;
  }
  return s.keys.auth.length >= 10 && s.keys.p256dh.length >= 40;
}

async function endpointToDoKey(endpoint: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sendWebPush(
  env: Env,
  subscription: PushSubscription,
  msg: { title: string; body: string; tag: string; url: string },
): Promise<{ ok: boolean; status: number }> {
  const payload = await buildPushPayload(
    {
      data: msg,
      options: {
        ttl: 300,
        urgency: 'high',
      },
    },
    subscription,
    {
      subject: env.VAPID_SUBJECT,
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    },
  );

  const res = await fetch(subscription.endpoint, payload);
  return { ok: res.ok, status: res.status };
}

export class ReminderScheduler extends DurableObject<Env> {
  private ensureSchema(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS scheduled_push (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        subscription_json TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        tag TEXT NOT NULL,
        url TEXT NOT NULL,
        fire_at INTEGER NOT NULL
      )
    `);
  }

  async schedule(job: {
    subscription: PushSubscription;
    fireAtMs: number;
    title: string;
    body: string;
    tag: string;
    url: string;
  }): Promise<void> {
    this.ensureSchema();
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO scheduled_push (id, subscription_json, title, body, tag, url, fire_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
      JSON.stringify(job.subscription),
      job.title.slice(0, 80),
      job.body.slice(0, 220),
      job.tag.slice(0, 40),
      job.url.slice(0, 120),
      Math.round(job.fireAtMs),
    );
    await this.ctx.storage.setAlarm(Math.round(job.fireAtMs));
  }

  async cancel(): Promise<void> {
    this.ensureSchema();
    this.ctx.storage.sql.exec('DELETE FROM scheduled_push WHERE id = 1');
    await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    this.ensureSchema();
    const rows = this.ctx.storage.sql
      .exec<StoredJob>(
        'SELECT subscription_json, title, body, tag, url, fire_at FROM scheduled_push WHERE id = 1',
      )
      .toArray();

    if (rows.length === 0) return;

    const job = rows[0];
    // Clear first so an expired/bad push never loops forever
    this.ctx.storage.sql.exec('DELETE FROM scheduled_push WHERE id = 1');

    let subscription: PushSubscription;
    try {
      subscription = JSON.parse(job.subscription_json) as PushSubscription;
    } catch {
      return;
    }

    const result = await sendWebPush(this.env, subscription, {
      title: job.title,
      body: job.body,
      tag: job.tag,
      url: job.url,
    });

    // 404/410 means subscription expired; don't throw/retry
    if (!result.ok && result.status >= 500) {
      throw new Error(`Push service transient error: ${result.status}`);
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/push/public-key' && request.method === 'GET') {
      if (!env.VAPID_PUBLIC_KEY) {
        return jsonResponse({ error: 'Push not configured' }, 503);
      }
      return jsonResponse({ publicKey: env.VAPID_PUBLIC_KEY });
    }

    if (url.pathname === '/api/push/schedule' && request.method === 'POST') {
      let body: ScheduleBody;
      try {
        body = (await request.json()) as ScheduleBody;
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400);
      }

      if (!isValidSubscription(body.subscription)) {
        return jsonResponse({ error: 'Invalid push subscription' }, 400);
      }

      const now = Date.now();
      const fireAtMs = Number(body.fireAtMs);
      if (!Number.isFinite(fireAtMs) || fireAtMs < now + 1000 || fireAtMs > now + 2 * 3600_000) {
        return jsonResponse({ error: 'Invalid fireAtMs window' }, 400);
      }

      const key = await endpointToDoKey(body.subscription.endpoint);
      const stub = env.REMINDER_SCHEDULER.get(env.REMINDER_SCHEDULER.idFromName(key));
      await stub.schedule({
        subscription: body.subscription,
        fireAtMs,
        title: body.title?.trim() || 'Qing View · 歇一歇',
        body: body.body?.trim() || '远眺 6 米外 20 秒 · 起身或原地走几步',
        tag: body.tag?.trim() || 'qingview-rest',
        url: body.url?.trim() || '/',
      });

      return jsonResponse({ ok: true, fireAtMs });
    }

    if (url.pathname === '/api/push/cancel' && request.method === 'POST') {
      let body: CancelBody;
      try {
        body = (await request.json()) as CancelBody;
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400);
      }

      const endpoint = body.endpoint || body.subscription?.endpoint;
      if (typeof endpoint !== 'string' || !endpoint.startsWith('https://')) {
        return jsonResponse({ error: 'Invalid endpoint' }, 400);
      }

      const key = await endpointToDoKey(endpoint);
      const stub = env.REMINDER_SCHEDULER.get(env.REMINDER_SCHEDULER.idFromName(key));
      await stub.cancel();
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/api/push/test' && request.method === 'POST') {
      let body: TestBody;
      try {
        body = (await request.json()) as TestBody;
      } catch {
        return jsonResponse({ error: 'Invalid JSON' }, 400);
      }

      if (!isValidSubscription(body.subscription)) {
        return jsonResponse({ error: 'Invalid push subscription' }, 400);
      }

      const delaySec = Math.min(15, Math.max(0, Math.round(Number(body.delaySec ?? 5))));
      const msg = {
        title: body.title?.trim() || 'Qing View · 锁屏推送已就绪',
        body: body.body?.trim() || '远眺 6 米外 20 秒 · 即使锁屏也会准时提醒你。',
        tag: 'qingview-test',
        url: '/',
      };

      if (delaySec === 0) {
        const res = await sendWebPush(env, body.subscription, msg);
        return jsonResponse({ ok: res.ok, status: res.status }, res.ok ? 200 : 502);
      }

      const fireAtMs = Date.now() + delaySec * 1000;
      const key = await endpointToDoKey(body.subscription.endpoint);
      const stub = env.REMINDER_SCHEDULER.get(env.REMINDER_SCHEDULER.idFromName(key));
      await stub.schedule({
        subscription: body.subscription,
        fireAtMs,
        ...msg,
      });
      return jsonResponse({ ok: true, scheduledInSec: delaySec, fireAtMs });
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonResponse({ error: 'Not found' }, 404);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
