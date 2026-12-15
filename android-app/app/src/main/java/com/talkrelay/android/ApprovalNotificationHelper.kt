package com.talkrelay.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

object ApprovalNotificationHelper {
    private const val CHANNEL_ID = "talkrelay_approval"
    private const val HISTORY_CHANNEL_ID = "talkrelay_auto_history"
    const val ACTION_SEND_DRAFT = "com.talkrelay.android.ACTION_SEND_DRAFT"
    const val ACTION_DISMISS_DRAFT = "com.talkrelay.android.ACTION_DISMISS_DRAFT"
    const val ACTION_CLEAR_HISTORY = "com.talkrelay.android.ACTION_CLEAR_HISTORY"
    const val EXTRA_QUEUE_ID = "extra_queue_id"
    const val EXTRA_ROOM_ID = "extra_room_id"

    fun showApprovalNotification(context: Context, item: ApprovalItem) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "AI 답장 승인 요청",
                NotificationManager.IMPORTANCE_HIGH
            )
            nm.createNotificationChannel(channel)
        }

        val notifId = item.id.hashCode()

        val sendIntent = Intent(context, ApprovalActionReceiver::class.java).apply {
            action = ACTION_SEND_DRAFT
            putExtra(EXTRA_QUEUE_ID, item.id)
        }
        val sendPending = PendingIntent.getBroadcast(
            context,
            notifId * 2,
            sendIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val dismissIntent = Intent(context, ApprovalActionReceiver::class.java).apply {
            action = ACTION_DISMISS_DRAFT
            putExtra(EXTRA_QUEUE_ID, item.id)
        }
        val dismissPending = PendingIntent.getBroadcast(
            context,
            notifId * 2 + 1,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val openAppIntent = PendingIntent.getActivity(
            context,
            notifId,
            Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_dialog_email)
            .setContentTitle("${item.roomDisplayName} · AI 답장 초안")
            .setContentText(item.aiDraft)
            .setStyle(
                NotificationCompat.BigTextStyle()
                    .bigText("수신: ${item.incomingText}\n\n추천 답장:\n${item.aiDraft}")
            )
            .setContentIntent(openAppIntent)
            .setAutoCancel(true)
            .addAction(0, "초안 전송", sendPending)
            .addAction(0, "무시", dismissPending)
            .build()

        nm.notify(notifId, notification)
    }

    /**
     * 자동 답장을 전송하면 카카오톡 자체 알림이 RemoteInput 처리로 사라지므로,
     * 모바일 상단 알림창에 '카톡이 와있던 기록 + 자동 답장 내역'을 남겨 사용자가 나중에 확인할 수 있게 유지합니다.
     */
    fun showAutoReplyHistoryNotification(
        context: Context,
        roomId: String,
        roomDisplayName: String,
        senderName: String,
        incomingLines: List<String>,
        sentBubbles: List<String>
    ) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                HISTORY_CHANNEL_ID,
                "카톡 수신·자동답장 기록 유지",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "자동 답장 후에도 모바일 알림창에 카톡이 왔던 기록을 남겨둡니다."
                setShowBadge(true)
            }
            nm.createNotificationChannel(channel)
        }

        val store = LocalStore(context)
        val combinedIncoming = incomingLines.joinToString(" / ")
        val combinedReplies = sentBubbles.joinToString(" / ")
        val historyEntries = store.appendAutoHistoryLines(
            roomId,
            listOf(
                "수신($senderName): $combinedIncoming",
                "자동답장: $combinedReplies"
            )
        )

        val notifId = ("hist_" + roomId).hashCode()

        // 탭 시 카카오톡 앱(없으면 TalkRelay 앱) 실행
        val kakaoLaunch = context.packageManager.getLaunchIntentForPackage("com.kakao.talk")
            ?: Intent(context, MainActivity::class.java)
        val openPending = PendingIntent.getActivity(
            context,
            notifId,
            kakaoLaunch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val clearIntent = Intent(context, ApprovalActionReceiver::class.java).apply {
            action = ACTION_CLEAR_HISTORY
            putExtra(EXTRA_ROOM_ID, roomId)
        }
        val clearPending = PendingIntent.getBroadcast(
            context,
            notifId + 1,
            clearIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val inboxStyle = NotificationCompat.InboxStyle()
            .setBigContentTitle("$roomDisplayName · 카톡 수신·자동답장 기록")
            .setSummaryText("자동 답장 후 알림창에 기록 유지됨")
        historyEntries.forEach { line ->
            inboxStyle.addLine(line)
        }

        val notification = NotificationCompat.Builder(context, HISTORY_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.sym_action_chat)
            .setContentTitle("$roomDisplayName ($senderName)")
            .setContentText("수신: $combinedIncoming → 답장: $combinedReplies")
            .setStyle(inboxStyle)
            .setContentIntent(openPending)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
            .addAction(0, "기록 지우기", clearPending)
            .build()

        nm.notify(notifId, notification)
    }

    fun cancelHistoryNotification(context: Context, roomId: String) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(("hist_" + roomId).hashCode())
    }

    fun cancelNotification(context: Context, queueId: String) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(queueId.hashCode())
    }
}

class ApprovalActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ApprovalNotificationHelper.ACTION_CLEAR_HISTORY -> {
                val roomId = intent.getStringExtra(ApprovalNotificationHelper.EXTRA_ROOM_ID) ?: return
                LocalStore(context).clearAutoHistoryLines(roomId)
                ApprovalNotificationHelper.cancelHistoryNotification(context, roomId)
                return
            }

            ApprovalNotificationHelper.ACTION_DISMISS_DRAFT -> {
                val queueId = intent.getStringExtra(ApprovalNotificationHelper.EXTRA_QUEUE_ID) ?: return
                LocalStore(context).markApprovalStatus(queueId, "dismissed")
                ApprovalNotificationHelper.cancelNotification(context, queueId)
                context.sendBroadcast(Intent(KakaoNotificationListener.ACTION_DATA_UPDATED).setPackage(context.packageName))
                return
            }

            ApprovalNotificationHelper.ACTION_SEND_DRAFT -> {
                val queueId = intent.getStringExtra(ApprovalNotificationHelper.EXTRA_QUEUE_ID) ?: return
                val pendingResult = goAsync()
                val appContext = context.applicationContext
                CoroutineScope(Dispatchers.IO).launch {
                    try {
                        val store = LocalStore(appContext)
                        val item = store.getApprovalById(queueId)
                        if (item != null) {
                            val room = store.getRoomById(item.roomId)
                            val bubbles = GeminiReplyService.parseReplyBubbles(
                                item.aiDraft,
                                room?.splitReplyEnabled ?: true
                            )
                            val toSend = if (bubbles.isEmpty()) listOf(item.aiDraft) else bubbles
                            val intervalMs = (room?.bubbleIntervalMs ?: 1200).toLong().coerceIn(300L, 5000L)

                            val expectedGroup = room?.let { it.roomType == "group" }
                            var anySent = false
                            for ((idx, line) in toSend.withIndex()) {
                                if (idx > 0) delay(intervalMs)
                                var sent = RemoteInputCache.sendReplyByTarget(
                                    context = appContext,
                                    replyText = line,
                                    channelKeys = listOf(item.channelKey, room?.channelKey),
                                    roomIds = listOf(item.roomId),
                                    roomNames = listOf(item.roomKey, item.roomDisplayName),
                                    expectedIsGroupChat = expectedGroup
                                )
                                if (!sent) {
                                    KakaoNotificationListener.refreshCacheIfAlive()
                                    sent = RemoteInputCache.sendReplyByTarget(
                                        context = appContext,
                                        replyText = line,
                                        channelKeys = listOf(item.channelKey, room?.channelKey),
                                        roomIds = listOf(item.roomId),
                                        roomNames = listOf(item.roomKey, item.roomDisplayName),
                                        expectedIsGroupChat = expectedGroup
                                    )
                                }
                                if (sent) {
                                    anySent = true
                                    store.addMessage(item.roomId, "나 (승인됨)", "outgoing", line)
                                }
                            }
                            if (anySent) {
                                store.markApprovalStatus(item.id, "sent")
                                showToast(appContext, "${item.roomDisplayName}에 답장을 전송했습니다.")
                            } else {
                                showToast(appContext, "알림이 이미 사라져 전송하지 못했습니다. 앱에서 확인해 주세요.")
                            }
                        }
                        ApprovalNotificationHelper.cancelNotification(appContext, queueId)
                        appContext.sendBroadcast(
                            Intent(KakaoNotificationListener.ACTION_DATA_UPDATED).setPackage(appContext.packageName)
                        )
                    } finally {
                        pendingResult.finish()
                    }
                }
            }
        }
    }

    private fun showToast(context: Context, text: String) {
        Handler(Looper.getMainLooper()).post {
            Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
        }
    }
}
