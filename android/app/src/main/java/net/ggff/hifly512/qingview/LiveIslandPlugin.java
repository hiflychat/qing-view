package net.ggff.hifly512.qingview;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/**
 * Native Live Island / Ongoing Countdown Notification plugin for Qing View.
 * - Android 16+ (including Xiaomi HyperOS 3 Super Island): requests Promoted Ongoing Live Update
 *   with a live native countdown chronometer and status-bar chip text.
 * - Xiaomi HyperOS Focus / Super Island (when device grants focus permission): attaches
 *   miui.focus.param structured countdown payload.
 * - All Android / HyperOS 1-2 devices: shows a crisp ongoing live countdown card pinned at the
 *   top of the notification shade and lock screen.
 */
@CapacitorPlugin(name = "LiveIsland")
public class LiveIslandPlugin extends Plugin {
    private static final String LIVE_CHANNEL_ID = "qingview-live-island";
    private static final int LIVE_NOTIFICATION_ID = 2001;
    private static final String EXTRA_REQUEST_PROMOTED_ONGOING = "android.requestPromotedOngoing";
    private static final String ACTION_MANAGE_PROMOTED = "android.settings.MANAGE_APP_PROMOTED_NOTIFICATIONS";

    private void ensureLiveChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            if (nm == null) return;
            NotificationChannel existing = nm.getNotificationChannel(LIVE_CHANNEL_ID);
            if (existing == null) {
                NotificationChannel ch = new NotificationChannel(
                    LIVE_CHANNEL_ID,
                    "Qing View 实时倒计时（超级岛/锁屏）",
                    NotificationManager.IMPORTANCE_DEFAULT
                );
                ch.setDescription("在状态栏胶囊、小米超级岛与锁屏上显示实时倒计时");
                ch.setSound(null, null);
                ch.enableVibration(false);
                ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private boolean canShowXiaomiFocus(Context ctx) {
        try {
            Uri uri = Uri.parse("content://miui.statusbar.notification.public");
            Bundle extras = new Bundle();
            extras.putString("package", ctx.getPackageName());
            Bundle result = ctx.getContentResolver().call(uri, "canShowFocus", null, extras);
            return result != null && result.getBoolean("canShowFocus", false);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private String buildXiaomiFocusJson(String title, String body, String chipText, long endTimestamp) {
        try {
            JSONObject timerInfo = new JSONObject();
            timerInfo.put("timerType", -1); // countdown
            timerInfo.put("timerWhen", endTimestamp);
            timerInfo.put("timerTotal", Math.max(1000L, endTimestamp - System.currentTimeMillis()));

            JSONObject baseInfo = new JSONObject();
            baseInfo.put("type", 2);
            baseInfo.put("title", title);
            baseInfo.put("content", body);
            baseInfo.put("colorTitle", "#6EE7B7");

            JSONObject islandSummary = new JSONObject();
            islandSummary.put("title", chipText);
            islandSummary.put("timerInfo", timerInfo);

            JSONObject paramV2 = new JSONObject();
            paramV2.put("protocol", 1);
            paramV2.put("enableFloat", false);
            paramV2.put("updatable", true);
            paramV2.put("baseInfo", baseInfo);
            paramV2.put("timerInfo", timerInfo);
            paramV2.put("island", islandSummary);

            JSONObject root = new JSONObject();
            root.put("param_v2", paramV2);
            return root.toString();
        } catch (Throwable ignored) {
            return null;
        }
    }

    @PluginMethod
    public void startLive(PluginCall call) {
        Context ctx = getContext();
        ensureLiveChannel(ctx);

        String title = call.getString("title", "Qing View · 专注");
        String body = call.getString("body", "每 20 分钟远眺 6 米外 20 秒");
        String chipText = call.getString("chipText", "专注");
        Long endTimestampObj = call.getLong("endTimestamp");
        long endTimestamp = endTimestampObj != null ? endTimestampObj : (System.currentTimeMillis() + 20 * 60_000L);

        Intent openIntent = new Intent(ctx, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pendingIntent = PendingIntent.getActivity(ctx, LIVE_NOTIFICATION_ID, openIntent, piFlags);

        Bundle extraBundle = new Bundle();
        extraBundle.putBoolean(EXTRA_REQUEST_PROMOTED_ONGOING, true);

        if (canShowXiaomiFocus(ctx)) {
            String focusJson = buildXiaomiFocusJson(title, body, chipText, endTimestamp);
            if (focusJson != null) {
                extraBundle.putString("miui.focus.param", focusJson);
            }
        }

        Notification notification;
        if (Build.VERSION.SDK_INT >= 36) {
            Notification.Builder builder = new Notification.Builder(ctx, LIVE_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_qingview)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(pendingIntent)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setWhen(endTimestamp)
                .setUsesChronometer(true)
                .setChronometerCountDown(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_STOPWATCH)
                .setShortCriticalText(chipText)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .addExtras(extraBundle);
            notification = builder.build();
        } else {
            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, LIVE_CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_qingview)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(pendingIntent)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setShowWhen(true)
                .setWhen(endTimestamp)
                .setUsesChronometer(true)
                .setChronometerCountDown(true)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .addExtras(extraBundle);
            notification = builder.build();
        }

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(LIVE_NOTIFICATION_ID, notification);
        }

        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("apiLevel", Build.VERSION.SDK_INT);
        ret.put("xiaomiFocusGranted", canShowXiaomiFocus(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void stopLive(PluginCall call) {
        Context ctx = getContext();
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(LIVE_NOTIFICATION_ID);
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        Context ctx = getContext();
        boolean supportsLiveUpdates = Build.VERSION.SDK_INT >= 36;
        boolean canPostPromoted = false;
        if (Build.VERSION.SDK_INT >= 36) {
            try {
                NotificationManager nm = ctx.getSystemService(NotificationManager.class);
                if (nm != null) {
                    canPostPromoted = nm.canPostPromotedNotifications();
                }
            } catch (Throwable ignored) {
                canPostPromoted = false;
            }
        }

        JSObject ret = new JSObject();
        ret.put("apiLevel", Build.VERSION.SDK_INT);
        ret.put("manufacturer", Build.MANUFACTURER);
        ret.put("supportsLiveUpdates", supportsLiveUpdates);
        ret.put("canPostPromoted", canPostPromoted);
        ret.put("xiaomiFocusGranted", canShowXiaomiFocus(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void openIslandSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            if (Build.VERSION.SDK_INT >= 36) {
                Intent intent = new Intent(ACTION_MANAGE_PROMOTED);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                call.resolve();
                return;
            }
        } catch (Throwable ignored) {
            // Fall back to standard app notification settings
        }

        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Throwable ignored) {
            // ignore
        }
        call.resolve();
    }
}
