package com.talkrelay.android

import android.app.Notification
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Calendar
import java.util.concurrent.ConcurrentHashMap
import kotlin.random.Random

class KakaoNotificationListener : NotificationListenerService() {

    companion object {
        private const val TAG = "TalkRelayListener"
        private const val KAKAO_PACKAGE = "com.kakao.talk"
        const val ACTION_DATA_UPDATED = "com.talkrelay.android.DATA_UPDATED"

        private val NOISE_COUNT_REGEX = Regex("^\\+?\\d+(\\s*(개|명|건))?$")
        private val NOISE_UNREAD_KO_REGEX = Regex("^(\\d+개의\\s*)?(새|안\\s*읽은|읽지\\s*않은)\\s*메시지(\\s*\\d+개?)?$")
        private val NOISE_MSG_COUNT_KO_REGEX = Regex("^메시지\\s*\\d+개?$")
        private val NOISE_MSG_COUNT_EN_REGEX = Regex("^\\d+\\s+(new\\s+|unread\\s+)?messages?$", RegexOption.IGNORE_CASE)
        private val NOISE_OTHERS_KO_REGEX = Regex("^외\\s*\\d+명$")

        private val MEDIA_ONLY_SET = setOf(
            "사진", "동영상", "이모티콘", "음성메시지", "파일", "연락처", "위치",
            "사진을 보냈습니다.", "동영상을 보냈습니다.", "이모티콘을 보냈습니다.",
            "음성메시지를 보냈습니다.", "삭제된 메시지입니다."
        )
        private val PHOTO_COUNT_REGEX = Regex("^사진\\s*\\d+장을\\s*보냈습니다\\.?$")
    }

    private data class PendingMsg(
        val senderName: String,
        val text: String,
        val notifChannelKey: String?,
        val isGroupChat: Boolean
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val recentKeys = LinkedHashSet<String>()
    private val pendingJobs = ConcurrentHashMap<String, Job>()
    private val pendingBatches = ConcurrentHashMap<String, MutableList<PendingMsg>>()
    private lateinit var store: LocalStore

    override fun onCreate() {
        super.onCreate()
        store = LocalStore(this)
        startBridgeOutboxPoller()
    }

    private fun startBridgeOutboxPoller() {
        scope.launch {
            while (true) {
                delay(5000L)
                if (!store.isAppEnabled() || store.getEngineMode() != "bridge") continue
                if (BuildConfig.SERVER_URL.isBlank() || BuildConfig.BRIDGE_TOKEN.isBlank()) continue
                try {
                    val items = GeminiReplyService.fetchBridgeOutbox()
                    for (item in items) {
                        var sentAny = false
                        val sentBubbles = mutableListOf<String>()
                        for ((idx, bubble) in item.replyBubbles.withIndex()) {
                            if (idx > 0) delay(item.bubbleIntervalMs.coerceIn(300L, 5000L))
                            val ok = RemoteInputCache.sendReplyByKeys(
                                this@KakaoNotificationListener,
                                bubble,
                                item.roomKey
                            )
                            if (ok) {
                                sentAny = true
                                sentBubbles.add(bubble)
                            }
                        }
                        if (sentAny) {
                            GeminiReplyService.ackBridgeOutbox(item.id)
                            if (item.keepNotifRecord && store.isKeepNotifRecordGlobal()) {
                                ApprovalNotificationHelper.showAutoReplyHistoryNotification(
                                    context = this@KakaoNotificationListener,
                                    roomId = item.roomKey,
                                    roomDisplayName = item.roomKey,
                                    senderName = item.roomKey,
                                    incomingLines = listOf("(웹 승인 대기함 전송)"),
                                    sentBubbles = sentBubbles
                                )
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Bridge outbox poll error: ${e.message}")
                }
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        scope.cancel()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        handleNotification(sbn, currentRanking)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?, rankingMap: RankingMap?) {
        handleNotification(sbn, rankingMap ?: currentRanking)
    }

    private fun handleNotification(sbn: StatusBarNotification?, rankingMap: RankingMap?) {
        if (sbn == null || sbn.packageName != KAKAO_PACKAGE) return
        if (!store.isAppEnabled()) return
        val notification = sbn.notification ?: return
        if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return

        val extras = notification.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val titleBig = extras.getCharSequence(Notification.EXTRA_TITLE_BIG)?.toString()?.trim().orEmpty()
        val subText = extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim().orEmpty()
        val extraConvTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()
        val hiddenConvTitle = extras.getCharSequence("android.hiddenConversationTitle")?.toString()?.trim().orEmpty()
        val summaryText = extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT)?.toString()?.trim().orEmpty()
        val infoText = extras.getCharSequence(Notification.EXTRA_INFO_TEXT)?.toString()?.trim().orEmpty()
        val selfDisplayName = extras.getCharSequence("android.selfDisplayName")?.toString()?.trim().orEmpty()

        val messagingStyle = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notification)
        val msgConvTitle = messagingStyle?.conversationTitle?.toString()?.trim().orEmpty()
        val msgIsGroup = (messagingStyle?.isGroupConversation == true) ||
            extras.getBoolean("android.isGroupConversation", false)
        val lastMessage = messagingStyle?.messages?.lastOrNull()
        val msgSender = lastMessage?.person?.name?.toString()?.trim().orEmpty()
            .ifBlank { extractSenderFromRawMessages(extras) }

        val messageText = extractMessageText(extras, lastMessage)
        if (messageText.isBlank()) return

        if (store.isIgnoreMediaOnly() && isMediaOnlyMessage(messageText)) {
            return
        }

        val shortcutInfoLabel = extractShortcutLabel(sbn, rankingMap)
        val carRoomTitle = extractCarParticipant(notification)
        val wearableRoomTitle = extractWearableRoomTitle(notification, msgSender)

        val validSubText = subText.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validSummaryText = summaryText.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validTitleBig = titleBig.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validInfoText = infoText.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validMsgConvTitle = msgConvTitle.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validExtraConvTitle = extraConvTitle.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validHiddenConvTitle = hiddenConvTitle.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validShortcutLabel = shortcutInfoLabel.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validCarRoom = carRoomTitle.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val validWearableRoom = wearableRoomTitle.takeUnless { isNoiseMetadata(it) }.orEmpty()
        val cleanTitlePrefix = extractRoomPrefixFromTitle(title, msgSender)

        val distinctGroupRoomCandidate = listOf(
            validSubText.takeIf { it != msgSender && it != title }.orEmpty(),
            validMsgConvTitle.takeIf { it != msgSender && it != title }.orEmpty(),
            validExtraConvTitle.takeIf { it != msgSender && it != title }.orEmpty(),
            validShortcutLabel.takeIf { it != msgSender && it != title }.orEmpty(),
            validSummaryText.takeIf { it != msgSender && it != title }.orEmpty(),
            validHiddenConvTitle.takeIf { it != msgSender && it != title }.orEmpty(),
            cleanTitlePrefix,
            validCarRoom.takeIf { it != msgSender && it != title }.orEmpty(),
            validWearableRoom.takeIf { it != msgSender && it != title }.orEmpty()
        ).firstOrNull { it.isNotBlank() }.orEmpty()

        val senderDiffersFromTitle = msgSender.isNotBlank() &&
            title.isNotBlank() &&
            title != msgSender &&
            !title.equals("나", ignoreCase = true) &&
            title != selfDisplayName &&
            msgSender != selfDisplayName

        val isGroupChat = msgIsGroup ||
            distinctGroupRoomCandidate.isNotBlank() ||
            senderDiffersFromTitle

        val detectedRoomKey = if (isGroupChat) {
            listOf(
                validSubText.takeIf { it != msgSender }.orEmpty(),
                distinctGroupRoomCandidate,
                validMsgConvTitle.takeIf { it != msgSender }.orEmpty(),
                validExtraConvTitle.takeIf { it != msgSender }.orEmpty(),
                validShortcutLabel.takeIf { it != msgSender }.orEmpty(),
                validSummaryText.takeIf { it != msgSender }.orEmpty(),
                validHiddenConvTitle.takeIf { it != msgSender }.orEmpty(),
                validTitleBig.takeIf { it != msgSender }.orEmpty(),
                title.takeIf { it.isNotBlank() && it != msgSender }.orEmpty(),
                validInfoText,
                title
            ).firstOrNull { it.isNotBlank() }.orEmpty()
        } else {
            listOf(
                validShortcutLabel,
                title,
                validMsgConvTitle,
                validExtraConvTitle,
                validSubText
            ).firstOrNull { it.isNotBlank() }.orEmpty()
        }

        val senderName = if (isGroupChat) {
            msgSender
                .ifBlank { extractSenderFromTitle(title, detectedRoomKey) }
                .ifBlank { title }
                .ifBlank { detectedRoomKey }
        } else {
            title.ifBlank { msgSender }.ifBlank { detectedRoomKey }
        }

        if (detectedRoomKey.isBlank()) return

        val notifChannelKey = extractNotifChannelKey(sbn, notification)
        val alternateRoomKeys = listOf(
            validSubText,
            validShortcutLabel,
            title,
            validMsgConvTitle,
            validExtraConvTitle,
            validSummaryText,
            validCarRoom,
            validWearableRoom
        ).filter { it.isNotBlank() }.distinct()

        val dedupeKey = "${sbn.key}|${sbn.postTime}|${notifChannelKey.orEmpty()}|$detectedRoomKey|$senderName|$messageText"
        synchronized(recentKeys) {
            if (!recentKeys.add(dedupeKey)) return
            if (recentKeys.size > 150) {
                val it = recentKeys.iterator()
                if (it.hasNext()) {
                    it.next()
                    it.remove()
                }
            }
        }

        val extraDebug = collectExtraDebugSummary(extras)
        val sbnTag = sbn.tag.orEmpty()
        val shortcutId = notification.shortcutId.orEmpty()
        val template = extras.getString(Notification.EXTRA_TEMPLATE).orEmpty()
        val ticker = notification.tickerText?.toString()?.trim().orEmpty()

        store.appendNotifDebug(
            "방='$detectedRoomKey' | 보낸이='$senderName' | 단톡=${if (isGroupChat) "Y" else "N"} " +
                "| ch='${notifChannelKey.orEmpty()}' " +
                "(title='$title', sub='$subText', summary='$summaryText', info='$infoText', " +
                "conv='$msgConvTitle', extraConv='$extraConvTitle', hiddenConv='$hiddenConvTitle', " +
                "shortcutLabel='$shortcutInfoLabel', car='$carRoomTitle', wear='$wearableRoomTitle', " +
                "titleBig='$titleBig', msgSender='$msgSender', msgIsGroup=$msgIsGroup, " +
                "tpl='$template', ticker='$ticker', tag='$sbnTag', shortcut='$shortcutId'$extraDebug)"
        )

        store.recordRecentNotifRoom(
            channelKey = notifChannelKey,
            detectedRoomKey = detectedRoomKey,
            senderName = senderName,
            sampleText = messageText,
            isGroupChat = isGroupChat
        )

        val replyAction = findReplyAction(notification)
        if (replyAction != null) {
            RemoteInputCache.putAll(
                listOf(notifChannelKey, detectedRoomKey, title),
                replyAction
            )
        }

        val matchedExisting = store.findExistingRoom(
            detectedRoomKey = detectedRoomKey,
            alternateRoomKeys = alternateRoomKeys,
            isGroupChat = isGroupChat,
            channelKey = notifChannelKey
        )

        if (store.getEngineMode() == "bridge") {
            val bridgeRoomKey = matchedExisting?.roomKey ?: detectedRoomKey
            if (replyAction != null) {
                RemoteInputCache.putAll(
                    listOf(
                        notifChannelKey,
                        matchedExisting?.channelKey,
                        matchedExisting?.id,
                        bridgeRoomKey,
                        detectedRoomKey,
                        title
                    ),
                    replyAction
                )
            }
            scope.launch {
                try {
                    val outcome = GeminiReplyService.callTalkRelayBridge(
                        roomKey = bridgeRoomKey,
                        senderName = senderName,
                        messageText = messageText,
                        isGroupChat = isGroupChat
                    )
                    if (outcome.action == "reply" && outcome.replyBubbles.isNotEmpty()) {
                        if (outcome.replyDelayMs > 0) delay(outcome.replyDelayMs)
                        val sentBubbles = mutableListOf<String>()
                        for ((idx, bubble) in outcome.replyBubbles.withIndex()) {
                            if (idx > 0) delay(outcome.bubbleIntervalMs.coerceIn(300L, 5000L))
                            val ok = RemoteInputCache.sendReplyByKeys(
                                this@KakaoNotificationListener,
                                bubble,
                                notifChannelKey,
                                matchedExisting?.channelKey,
                                matchedExisting?.id,
                                bridgeRoomKey,
                                detectedRoomKey,
                                title
                            )
                            if (ok) sentBubbles.add(bubble)
                        }
                        if (sentBubbles.isNotEmpty() && outcome.keepNotifRecord && store.isKeepNotifRecordGlobal()) {
                            ApprovalNotificationHelper.showAutoReplyHistoryNotification(
                                context = this@KakaoNotificationListener,
                                roomId = matchedExisting?.id ?: bridgeRoomKey,
                                roomDisplayName = matchedExisting?.displayName ?: bridgeRoomKey,
                                senderName = senderName,
                                incomingLines = listOf(messageText),
                                sentBubbles = sentBubbles
                            )
                        }
                    }
                    notifyUiUpdated()
                } catch (e: Exception) {
                    Log.e(TAG, "Bridge error", e)
                    store.appendNotifDebug("❌ 브릿지 오류: ${e.message ?: "알 수 없는 오류"}")
                    notifyUiUpdated()
                }
            }
            return
        }

        // 수집 모드(Collect Mode) 검사: 단독 실행 시 OFF이면 미등록 방을 수집하지 않음
        if (matchedExisting == null && !store.isCollectModeEnabled()) {
            store.appendNotifDebug("수집 모드 OFF · 미등록 방 제외됨: '$detectedRoomKey'")
            notifyUiUpdated()
            return
        }

        val room = matchedExisting ?: store.resolveOrCreateRoom(
            detectedRoomKey = detectedRoomKey,
            alternateRoomKeys = alternateRoomKeys,
            isGroupChat = isGroupChat,
            channelKey = notifChannelKey
        )

        if (replyAction != null) {
            RemoteInputCache.putAll(
                listOf(notifChannelKey, room.channelKey, room.id, room.roomKey, detectedRoomKey),
                replyAction
            )
        }

        if (room.replyMode == "off") {
            store.addMessage(room.id, senderName, "incoming", messageText)
            notifyUiUpdated()
            return
        }

        // 연속 메시지 묶기(Debounce) + 대답 텀(Reply Delay)
        val batchList = pendingBatches.getOrPut(room.id) { mutableListOf() }
        synchronized(batchList) {
            batchList.add(PendingMsg(senderName, messageText, notifChannelKey, isGroupChat))
        }

        if (store.isDebounceEnabled()) {
            pendingJobs[room.id]?.cancel()
        }

        val job = scope.launch {
            try {
                val freshRoom = store.getRoomById(room.id) ?: room
                val waitMs = if (freshRoom.replyMode == "auto") {
                    computeReplyDelayMs(freshRoom.replyDelayMinSeconds, freshRoom.replyDelayMaxSeconds)
                } else if (store.isDebounceEnabled()) {
                    1200L
                } else {
                    0L
                }

                if (waitMs > 0) {
                    delay(waitMs)
                }

                val drained: List<PendingMsg>
                synchronized(batchList) {
                    drained = batchList.toList()
                    batchList.clear()
                }
                if (drained.isEmpty()) return@launch

                val latestChannelKey = drained.last().notifChannelKey ?: notifChannelKey
                val primarySender = drained.last().senderName
                val combinedIncoming = if (drained.size == 1) {
                    drained.first().text
                } else {
                    drained.joinToString("\n") { msg ->
                        if (freshRoom.roomType == "group") "[${msg.senderName}] ${msg.text}" else msg.text
                    }
                }

                // 단톡방 호출 키워드 필터
                if (freshRoom.triggerKeywords.isNotEmpty()) {
                    val matchedKw = findMatchedKeyword(combinedIncoming, freshRoom.triggerKeywords)
                    if (matchedKw == null) {
                        drained.forEachIndexed { idx, msg ->
                            store.addMessage(freshRoom.id, msg.senderName, "incoming", msg.text, System.currentTimeMillis() + idx)
                        }
                        notifyUiUpdated()
                        return@launch
                    }
                }

                // 쿨다운 확인
                if (freshRoom.replyMode == "auto" && freshRoom.cooldownSeconds > 0) {
                    val lastSent = store.getLastOutgoingTimestamp(freshRoom.id)
                    if (lastSent != null && System.currentTimeMillis() - lastSent < freshRoom.cooldownSeconds * 1000L) {
                        drained.forEachIndexed { idx, msg ->
                            store.addMessage(freshRoom.id, msg.senderName, "incoming", msg.text, System.currentTimeMillis() + idx)
                        }
                        notifyUiUpdated()
                        return@launch
                    }
                }

                val activeModel = if (freshRoom.modelOverride == "default") store.getModelName() else freshRoom.modelOverride
                val activeTone = freshRoom.toneProfileId?.let { store.getToneProfileById(it) }
                val contextMessages = store.getRecentMessages(freshRoom.id, freshRoom.contextWindow)
                val replyText = GeminiReplyService.generateReply(
                    room = freshRoom,
                    contextMessages = contextMessages,
                    incomingSender = primarySender,
                    incomingText = combinedIncoming,
                    globalGuardrails = store.getGlobalGuardrails(),
                    modelName = activeModel,
                    toneProfile = activeTone,
                    myStatusNote = store.getMyStatusNote()
                )

                val bubbles = GeminiReplyService.parseReplyBubbles(replyText, freshRoom.splitReplyEnabled)
                val nowBase = System.currentTimeMillis()
                drained.forEachIndexed { idx, msg ->
                    store.addMessage(freshRoom.id, msg.senderName, "incoming", msg.text, nowBase + idx)
                }

                // 안전 폴백: 방해 금지 시간 또는 민감 키워드 포함 시 승인 모드로 전환
                var effectiveMode = freshRoom.replyMode
                if (effectiveMode == "auto") {
                    val sensitiveList = store.getSensitiveKeywords()
                        .split(",")
                        .map { it.trim() }
                        .filter { it.isNotEmpty() }
                    val matchedSensitive = findMatchedKeyword(combinedIncoming, sensitiveList)
                    if (matchedSensitive != null) {
                        effectiveMode = "approval"
                        store.appendNotifDebug("🛡 민감 키워드('$matchedSensitive') 감지로 승인 모드 전환")
                    } else if (isWithinQuietHours(store.isQuietHoursEnabled(), store.getQuietHoursStart(), store.getQuietHoursEnd())) {
                        effectiveMode = "approval"
                        store.appendNotifDebug("🌙 방해 금지 시간대로 승인 모드 전환")
                    }
                }

                if (effectiveMode == "auto") {
                    val sentBubbles = mutableListOf<String>()
                    val bubbleInterval = freshRoom.bubbleIntervalMs.toLong().coerceIn(300L, 5000L)

                    for ((idx, bubble) in bubbles.withIndex()) {
                        if (idx > 0) {
                            delay(bubbleInterval)
                        }
                        val sent = RemoteInputCache.sendReplyByKeys(
                            this@KakaoNotificationListener,
                            bubble,
                            latestChannelKey,
                            freshRoom.channelKey,
                            freshRoom.id,
                            freshRoom.roomKey
                        )
                        if (sent) {
                            sentBubbles.add(bubble)
                            store.addMessage(
                                freshRoom.id,
                                "나 (AI 자동)",
                                "outgoing",
                                bubble,
                                System.currentTimeMillis() + idx
                            )
                        }
                    }

                    if (sentBubbles.isNotEmpty()) {
                        // 자동 답장 후 모바일 알림창에 카톡 수신·답장 기록 유지
                        if (freshRoom.keepNotifRecord && store.isKeepNotifRecordGlobal()) {
                            ApprovalNotificationHelper.showAutoReplyHistoryNotification(
                                context = this@KakaoNotificationListener,
                                roomId = freshRoom.id,
                                roomDisplayName = freshRoom.displayName,
                                senderName = primarySender,
                                incomingLines = drained.map { it.text },
                                sentBubbles = sentBubbles
                            )
                        }
                    } else {
                        val queued = store.enqueueApproval(
                            freshRoom,
                            primarySender,
                            combinedIncoming,
                            bubbles.joinToString("\n"),
                            latestChannelKey
                        )
                        ApprovalNotificationHelper.showApprovalNotification(this@KakaoNotificationListener, queued)
                    }
                } else {
                    val queued = store.enqueueApproval(
                        freshRoom,
                        primarySender,
                        combinedIncoming,
                        bubbles.joinToString("\n"),
                        latestChannelKey
                    )
                    ApprovalNotificationHelper.showApprovalNotification(this@KakaoNotificationListener, queued)
                }

                notifyUiUpdated()
            } catch (e: kotlinx.coroutines.CancellationException) {
                // Debounced by a newer consecutive message in the same room
            } catch (e: Exception) {
                Log.e(TAG, "Error handling KakaoTalk notification", e)
                store.appendNotifDebug("❌ 답장 생성 오류: ${e.message ?: "알 수 없는 오류"}")
                notifyUiUpdated()
            }
        }
        pendingJobs[room.id] = job
    }

    private fun computeReplyDelayMs(minSec: Int, maxSec: Int): Long {
        val minMs = minSec.coerceAtLeast(0) * 1000L
        val maxMs = maxSec.coerceAtLeast(minSec.coerceAtLeast(0)) * 1000L
        if (maxMs <= minMs) return minMs
        return Random.nextLong(minMs, maxMs + 1L)
    }

    private fun findMatchedKeyword(text: String, keywords: List<String>): String? {
        if (keywords.isEmpty()) return null
        val lower = text.lowercase()
        return keywords.firstOrNull { kw -> kw.isNotBlank() && lower.contains(kw.lowercase()) }
    }

    private fun isWithinQuietHours(enabled: Boolean, startHHMM: String, endHHMM: String): Boolean {
        if (!enabled) return false
        fun toMin(s: String): Int? {
            val parts = s.trim().split(":")
            if (parts.size != 2) return null
            val h = parts[0].toIntOrNull() ?: return null
            val m = parts[1].toIntOrNull() ?: return null
            if (h !in 0..23 || m !in 0..59) return null
            return h * 60 + m
        }
        val start = toMin(startHHMM) ?: return false
        val end = toMin(endHHMM) ?: return false
        if (start == end) return false
        val cal = Calendar.getInstance()
        val nowMin = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        return if (start < end) {
            nowMin in start until end
        } else {
            nowMin >= start || nowMin < end
        }
    }

    private fun isMediaOnlyMessage(text: String): Boolean {
        val t = text.trim()
        if (t.isEmpty()) return true
        if (t in MEDIA_ONLY_SET) return true
        if (PHOTO_COUNT_REGEX.matches(t)) return true
        return false
    }

    private fun extractNotifChannelKey(sbn: StatusBarNotification, notification: Notification): String? {
        val shortcut = notification.shortcutId?.trim()?.takeIf { it.isNotEmpty() }
        if (shortcut != null) return "shortcut:$shortcut"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val locus = notification.locusId?.id?.trim()?.takeIf { it.isNotEmpty() }
            if (locus != null) return "locus:$locus"
        }
        val tag = sbn.tag?.trim()?.takeIf { it.isNotEmpty() }
        if (tag != null) return "tag:$tag"
        return null
    }

    private fun extractShortcutLabel(sbn: StatusBarNotification, rankingMap: RankingMap?): String {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R || rankingMap == null) return ""
        return try {
            val ranking = Ranking()
            if (rankingMap.getRanking(sbn.key, ranking)) {
                val info = ranking.conversationShortcutInfo
                val longLabel = info?.longLabel?.toString()?.trim().orEmpty()
                val shortLabel = info?.shortLabel?.toString()?.trim().orEmpty()
                longLabel.ifBlank { shortLabel }
            } else {
                ""
            }
        } catch (_: Exception) {
            ""
        }
    }

    @Suppress("DEPRECATION")
    private fun extractCarParticipant(notification: Notification): String {
        return try {
            val car = NotificationCompat.CarExtender(notification)
            car.unreadConversation?.participant?.trim().orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    private fun extractWearableRoomTitle(notification: Notification, msgSender: String): String {
        return try {
            val pages = NotificationCompat.WearableExtender(notification).pages
            for (page in pages) {
                val pe = page.extras ?: continue
                val sub = pe.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString()?.trim().orEmpty()
                if (sub.isNotBlank() && !isNoiseMetadata(sub) && sub != msgSender) return sub
                val conv = pe.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()
                if (conv.isNotBlank() && !isNoiseMetadata(conv) && conv != msgSender) return conv
                val title = pe.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
                if (title.isNotBlank() && !isNoiseMetadata(title) && title != msgSender) return title
            }
            ""
        } catch (_: Exception) {
            ""
        }
    }

    private fun isNoiseMetadata(text: String): Boolean {
        val t = text.trim()
        if (t.isBlank()) return true
        if (t.equals("카카오톡", ignoreCase = true) || t.equals("KakaoTalk", ignoreCase = true)) return true
        if (NOISE_COUNT_REGEX.matches(t)) return true
        if (NOISE_UNREAD_KO_REGEX.matches(t)) return true
        if (NOISE_MSG_COUNT_KO_REGEX.matches(t)) return true
        if (NOISE_MSG_COUNT_EN_REGEX.matches(t)) return true
        if (NOISE_OTHERS_KO_REGEX.matches(t)) return true
        return false
    }

    private fun extractRoomPrefixFromTitle(title: String, msgSender: String): String {
        if (title.isBlank() || msgSender.isBlank() || title == msgSender) return ""
        val suffixes = listOf(": $msgSender", " : $msgSender", ":$msgSender")
        for (suffix in suffixes) {
            if (title.endsWith(suffix)) {
                val prefix = title.removeSuffix(suffix).trim()
                if (prefix.isNotBlank() && !isNoiseMetadata(prefix)) {
                    return prefix
                }
            }
        }
        return ""
    }

    private fun extractSenderFromTitle(title: String, roomKey: String): String {
        if (title.isBlank() || roomKey.isBlank() || title == roomKey) return ""
        val prefixes = listOf("$roomKey: ", "$roomKey : ", "$roomKey:")
        for (prefix in prefixes) {
            if (title.startsWith(prefix)) {
                val sender = title.removePrefix(prefix).trim()
                if (sender.isNotBlank()) return sender
            }
        }
        return ""
    }

    @Suppress("DEPRECATION")
    private fun extractSenderFromRawMessages(extras: Bundle): String {
        val rawMessages = extras.getParcelableArray(Notification.EXTRA_MESSAGES) ?: return ""
        val last = rawMessages.lastOrNull() as? Bundle ?: return ""
        val legacySender = last.getCharSequence("sender")?.toString()?.trim().orEmpty()
        if (legacySender.isNotBlank()) return legacySender
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val person = last.getParcelable<android.app.Person>("sender_person")
            val personName = person?.name?.toString()?.trim().orEmpty()
            if (personName.isNotBlank()) return personName
        }
        return ""
    }

    @Suppress("DEPRECATION")
    private fun collectExtraDebugSummary(extras: Bundle): String {
        val knownKeys = setOf(
            Notification.EXTRA_TITLE,
            Notification.EXTRA_TITLE_BIG,
            Notification.EXTRA_SUB_TEXT,
            Notification.EXTRA_CONVERSATION_TITLE,
            "android.hiddenConversationTitle",
            Notification.EXTRA_SUMMARY_TEXT,
            Notification.EXTRA_INFO_TEXT,
            Notification.EXTRA_TEXT,
            Notification.EXTRA_BIG_TEXT,
            Notification.EXTRA_TEMPLATE,
            "android.selfDisplayName"
        )
        val extraPairs = extras.keySet()
            .filter { it !in knownKeys }
            .mapNotNull { key ->
                val raw = extras.get(key)
                when (raw) {
                    is CharSequence -> raw.toString().trim().takeIf { it.isNotEmpty() }?.let { "$key='$it'" }
                    is Array<*> -> {
                        val joined = raw.mapNotNull { it?.toString()?.trim()?.takeIf(String::isNotEmpty) }.take(3).joinToString("|")
                        if (joined.isNotEmpty()) "$key=[$joined]" else null
                    }
                    is Bundle -> {
                        val subKeys = raw.keySet().mapNotNull { sk ->
                            raw.get(sk)?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { "$sk=$it" }
                        }.take(3).joinToString(",")
                        if (subKeys.isNotEmpty()) "$key={$subKeys}" else null
                    }
                    else -> null
                }
            }
            .take(6)
        return if (extraPairs.isEmpty()) "" else ", other=${extraPairs.joinToString(", ")}"
    }

    private fun extractMessageText(
        extras: Bundle,
        lastMessage: NotificationCompat.MessagingStyle.Message?
    ): String {
        val latest = lastMessage?.text?.toString()?.trim()
        if (!latest.isNullOrBlank()) return latest

        return extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim()
            ?: extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim()
            ?: ""
    }

    private fun findReplyAction(notification: Notification): NotificationCompat.Action? {
        val count = NotificationCompat.getActionCount(notification)
        for (i in 0 until count) {
            val action = NotificationCompat.getAction(notification, i) ?: continue
            if (!action.remoteInputs.isNullOrEmpty()) return action
        }
        return null
    }

    private fun notifyUiUpdated() {
        sendBroadcast(Intent(ACTION_DATA_UPDATED).setPackage(packageName))
    }
}
