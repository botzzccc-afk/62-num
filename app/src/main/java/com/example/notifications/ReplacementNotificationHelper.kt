package com.example.notifications

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.example.MainActivity
import com.example.R
import com.example.data.model.AppNotification

/**
 * Helper notifikasi lokal yang aman & bebas duplikasi untuk memberi tahu pengguna
 * ketika nomor virtual berhasil diganti otomatis atau pergantian mengalami kegagalan.
 */
object ReplacementNotificationHelper {
    private const val CHANNEL_ID = "number_replacement_alerts"
    private const val CHANNEL_NAME = "Pergantian Nomor +62"
    private const val PREFS_NAME = "replacement_notif_prefs"
    private const val KEY_SEEN_IDS = "seen_notification_ids"
    private const val MAX_SEEN_IDS = 100

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val existing = manager.getNotificationChannel(CHANNEL_ID)
            if (existing == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply {
                    description = "Notifikasi saat nomor virtual diganti otomatis atau memerlukan perhatian."
                }
                manager.createNotificationChannel(channel)
            }
        }
    }

    fun hasNotificationPermission(context: Context): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        }
    }

    /**
     * Memposting notifikasi lokal untuk setiap notifikasi backend yang belum dibaca dan belum pernah
     * ditampilkan sebelumnya pada perangkat ini.
     */
    fun notifyUnreadReplacements(context: Context, userId: String, notifications: List<AppNotification>) {
        if (notifications.isEmpty() || !hasNotificationPermission(context)) return
        ensureChannel(context)

        val prefs = context.getSharedPreferences("${PREFS_NAME}_${userId}", Context.MODE_PRIVATE)
        val seen = prefs.getStringSet(KEY_SEEN_IDS, emptySet())?.toMutableSet() ?: mutableSetOf()
        val manager = NotificationManagerCompat.from(context)

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        var changed = false
        for (notif in notifications) {
            if (notif.read || notif.id.isBlank() || seen.contains(notif.id)) continue
            if (notif.kind != "NUMBER_REPLACED" && notif.kind != "REPLACEMENT_FAILED") continue

            val built = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setContentTitle(notif.title.ifBlank { "Pembaruan Nomor +62" })
                .setContentText(notif.body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(notif.body))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(pendingIntent)
                .setAutoCancel(true)
                .build()

            try {
                manager.notify(notif.id.hashCode(), built)
                seen.add(notif.id)
                changed = true
            } catch (_: SecurityException) {
                return
            }
        }

        if (changed) {
            val trimmed = seen.toList().takeLast(MAX_SEEN_IDS).toSet()
            prefs.edit().putStringSet(KEY_SEEN_IDS, trimmed).apply()
        }
    }
}
