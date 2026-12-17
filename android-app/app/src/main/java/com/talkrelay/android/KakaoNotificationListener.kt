package com.talkrelay.android

import android.app.Notification
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CancellationException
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

        @Volatile
        private var activeInstance: KakaoNotificationListener? = null

        fun refreshCacheIfAlive() {
            activeInstance?.refreshRemoteInputCacheFromActiveNotifications()
        }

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
        val notifChannelKey: String,
        val detectedRoomKey: String,
        val safeRoomName: String?,
        val isGroupChat: Boolean,
        val debugDetails: String
    )

    private data class ParsedKakaoNotif(
        val title: String,
        val safeRoomTitle: String?,
        val detectedRoomKey: String,
        val senderName: String,
        val messageText: String,
        val isGroupChat: Boolean,
        val notifChannelKey: String,
        val alternateRoomKeys: List<String>,
        val replyAction: NotificationCompat.Action?,
        val debugDetails: String
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val recentKeys = LinkedHashSet<String>()
    private val pendingJobs = ConcurrentHashMap<String, Job>()
    private val pendingBatches = ConcurrentHashMap<String, MutableList<PendingMsg>>()
    private val inFlightStandaloneRooms = ConcurrentHashMap.newKeySet<String>()

    private val pendingBridgeJobs = ConcurrentHashMap<String, Job>()
    private val pendingBridgeBatches = ConcurrentHashMap<String, MutableList<PendingMsg>>()
    private val inFlightBridgeKeys = ConcurrentHashMap.newKeySet<String>()

    private val outboxRetryCounts = ConcurrentHashMap<String, Int>()
    private val inFlightOutboxIds = ConcurrentHashMap.newKeySet<String>()
    private lateinit var store: LocalStore

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        store = LocalStore(this)
        startBridgeOutboxPoller()
    }

    private fun startBridgeOutboxPoller() {
        scope.launch {
            while (true) {
                delay(2500L)
                if (!store.isAppEnabled() || store.getEngineMode() != "bridge") continue
                if (BuildConfig.SERVER_URL.isBlank() || BuildConfig.BRIDGE_TOKEN.isBlank()) continue
                try {
                    val items = GeminiReplyService.fetchBridgeOutbox()
                    for (item in items) {
                        if (!inFlightOutboxIds.add(item.id)) continue
                        scope.launch {
                            try {
                                dispatchOutboxItem(item)
                            } finally {
                                inFlightOutboxIds.remove(item.id)
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Bridge outbox poll error: ${e.message}")
                }
            }
        }
    }

    private suspend fun dispatchOutboxItem(item: BridgeOutboxItem) {
        var sentAny = false
        val sentBubbles = mutableListOf<String>()
        for ((idx, bubble) in item.replyBubbles.withIndex()) {
            if (idx > 0) delay(item.bubbleIntervalMs.coerceIn(300L, 5000L))
            val ok = sendReplyWithActiveFallback(
                replyText = bubble,
                channelKeys = listOf(item.channelKey),
                roomIds = listOf(item.roomId),
                roomNames = listOf(item.roomKey),
                expectedIsGroupChat = null
            )
            if (ok) {
                sentAny = true
                sentBubbles.add(bubble)
            }
        }
        if (sentAny) {
            outboxRetryCounts.remove(item.id)
            GeminiReplyService.ackBridgeOutbox(item.id, sentBubbles.size)
            store.appendNotifDebug("✅ 아웃박스 카톡 전송 완료 (${item.roomKey}, ${sentBubbles.size}개)")
            if (item.keepNotifRecord && store.isKeepNotifRecordGlobal()) {
                ApprovalNotificationHelper.showAutoReplyHistoryNotification(
                    context = this@KakaoNotificationListener,
                    roomId = item.roomId ?: item.roomKey,
                    roomDisplayName = item.roomKey,
                    senderName = item.roomKey,
                    incomingLines = listOf("(웹 브릿지 전송)"),
                    sentBubbles = sentBubbles
                )
            }
            notifyUiUpdated()
        } else {
            val attempts = (outboxRetryCounts[item.id] ?: 0) + 1
            if (attempts >= 2) {
                outboxRetryCounts.remove(item.id)
                GeminiReplyService.ackBridgeOutbox(
                    item.id,
                    0,
                    "카톡 알림이 닫혀 있어 답장할 수 없습니다"
                )
                store.appendNotifDebug("❌ 아웃박스 카톡 전송 실패 (${item.roomKey}): 알림이 닫혀 있거나 답장 액션이 없습니다")
                notifyUiUpdated()
            } else {
                outboxRetryCounts[item.id] = attempts
            }
        }
    }

    override fun onDestroy() {
        if (activeInstance === this) {
            activeInstance = null
        }
        super.onDestroy()
        scope.cancel()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        handleNotification(sbn, currentRanking)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?, rankingMap: RankingMap?) {
        handleNotification(sbn, rankingMap ?: currentRanking)
    }

    private fun parseKakaoNotification(
        sbn: StatusBarNotification?,
        rankingMap: RankingMap?,
        requireText: Boolean
    ): ParsedKakaoNotif? {
        if (sbn == null || sbn.packageName != KAKAO_PACKAGE) return null
        val notification = sbn.notification ?: return null
        if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return null

        val extras = notification.extras ?: return null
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
        if (requireText && messageText.isBlank()) return null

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

        if (detectedRoomKey.isBlank()) return null

        val senderName = if (isGroupChat) {
            msgSender
                .ifBlank { extractSenderFromTitle(title, detectedRoomKey) }
                .ifBlank { title }
                .ifBlank { detectedRoomKey }
        } else {
            title.ifBlank { msgSender }.ifBlank { detectedRoomKey }
        }

        val safeRoomTitle = if (isGroupChat && (title == msgSender || title == senderName)) {
            null
        } else {
            title.takeIf { it.isNotBlank() }
        }

        val notifChannelKey = extractNotifChannelKey(sbn, notification)
        val alternateRoomKeys = listOf(
            validSubText,
            validShortcutLabel,
            safeRoomTitle.orEmpty(),
            validMsgConvTitle,
            validExtraConvTitle,
            validSummaryText,
            validCarRoom,
            validWearableRoom
        ).filter { it.isNotBlank() && (!isGroupChat || it != msgSender) }.distinct()

        val extraDebug = collectExtraDebugSummary(extras)
        val sbnTag = sbn.tag.orEmpty()
        val shortcutId = notification.shortcutId.orEmpty()
        val template = extras.getString(Notification.EXTRA_TEMPLATE).orEmpty()
        val ticker = notification.tickerText?.toString()?.trim().orEmpty()
        val debugDetails = "title='$title', sub='$subText', summary='$summaryText', info='$infoText', " +
            "conv='$msgConvTitle', extraConv='$extraConvTitle', hiddenConv='$hiddenConvTitle', " +
            "shortcutLabel='$shortcutInfoLabel', car='$carRoomTitle', wear='$wearableRoomTitle', " +
            "titleBig='$titleBig', msgSender='$msgSender', msgIsGroup=$msgIsGroup, " +
            "tpl='$template', ticker='$ticker', tag='$sbnTag', shortcut='$shortcutId'$extraDebug"

        return ParsedKakaoNotif(
            title = title,
            safeRoomTitle = safeRoomTitle,
            detectedRoomKey = detectedRoomKey,
            senderName = senderName,
            messageText = messageText,
            isGroupChat = isGroupChat,
            notifChannelKey = notifChannelKey,
            alternateRoomKeys = alternateRoomKeys,
            replyAction = findReplyAction(notification),
            debugDetails = debugDetails
        )
    }

    private fun handleNotification(sbn: StatusBarNotification?, rankingMap: RankingMap?) {
        if (!store.isAppEnabled()) return
        val parsed = parseKakaoNotification(sbn, rankingMap, requireText = true) ?: return
        val safeSbn = sbn ?: return

        val detectedRoomKey = parsed.detectedRoomKey
        val senderName = parsed.senderName
        val messageText = parsed.messageText
        val isGroupChat = parsed.isGroupChat
        val notifChannelKey = parsed.notifChannelKey
        val alternateRoomKeys = parsed.alternateRoomKeys
        val replyAction = parsed.replyAction

        if (store.isIgnoreMediaOnly() && isMediaOnlyMessage(messageText)) {
            return
        }

        val dedupeKey = "${safeSbn.key}|${safeSbn.postTime}|$notifChannelKey|$detectedRoomKey|$senderName|$messageText"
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

        val matchedExisting = store.findExistingRoom(
            detectedRoomKey = detectedRoomKey,
            alternateRoomKeys = alternateRoomKeys,
            isGroupChat = isGroupChat,
            channelKey = notifChannelKey
        )

        val isBridgeMode = store.getEngineMode() == "bridge"
        val allowAutoRegister = store.isCollectModeEnabled()
        if (!isBridgeMode && matchedExisting == null && !allowAutoRegister) {
            return
        }

        if (!isBridgeMode || matchedExisting != null) {
            store.appendNotifDebug(
                "방='$detectedRoomKey' | 보낸이='$senderName' | 단톡=${if (isGroupChat) "Y" else "N"} " +
                    "| ch='$notifChannelKey' (${parsed.debugDetails})"
            )

            store.recordRecentNotifRoom(
                channelKey = notifChannelKey,
                detectedRoomKey = detectedRoomKey,
                senderName = senderName,
                sampleText = messageText,
                isGroupChat = isGroupChat
            )
        }

        if (replyAction != null) {
            RemoteInputCache.putTarget(
                action = replyAction,
                channelKey = notifChannelKey,
                roomId = matchedExisting?.id,
                roomKey = matchedExisting?.roomKey ?: detectedRoomKey,
                extraRoomNames = listOf(detectedRoomKey, parsed.safeRoomTitle),
                isGroupChat = isGroupChat
            )
            if (!matchedExisting?.channelKey.isNullOrBlank() && matchedExisting?.channelKey != notifChannelKey) {
                RemoteInputCache.putTarget(
                    action = replyAction,
                    channelKey = matchedExisting?.channelKey,
                    roomId = matchedExisting?.id,
                    isGroupChat = isGroupChat
                )
            }
        }

        if (isBridgeMode) {
            val bridgeRoomKey = matchedExisting?.roomKey ?: detectedRoomKey
            val bridgeBatchKey = matchedExisting?.channelKey ?: notifChannelKey

            val bridgeBatch = pendingBridgeBatches.getOrPut(bridgeBatchKey) { mutableListOf() }
            synchronized(bridgeBatch) {
                bridgeBatch.add(
                    PendingMsg(
                        senderName = senderName,
                        text = messageText,
                        notifChannelKey = notifChannelKey,
                        detectedRoomKey = detectedRoomKey,
                        safeRoomName = parsed.safeRoomTitle,
                        isGroupChat = isGroupChat,
                        debugDetails = parsed.debugDetails
                    )
                )
            }

            if (!inFlightBridgeKeys.contains(bridgeBatchKey)) {
                if (store.isDebounceEnabled()) {
                    pendingBridgeJobs[bridgeBatchKey]?.cancel()
                }
                pendingBridgeJobs[bridgeBatchKey] = launchBridgeBatchJob(
                    batchKey = bridgeBatchKey,
                    bridgeRoomKey = bridgeRoomKey,
                    matchedExisting = matchedExisting
                )
            }
            return
        }

        val room = matchedExisting ?: store.resolveOrCreateRoom(
            detectedRoomKey = detectedRoomKey,
            alternateRoomKeys = alternateRoomKeys,
            isGroupChat = isGroupChat,
            channelKey = notifChannelKey
        )

        if (replyAction != null) {
            RemoteInputCache.putTarget(
                action = replyAction,
                channelKey = notifChannelKey,
                roomId = room.id,
                roomKey = room.roomKey,
                extraRoomNames = listOf(detectedRoomKey, parsed.safeRoomTitle),
                isGroupChat = isGroupChat
            )
        }

        if (room.replyMode == "off") {
            store.addMessage(room.id, senderName, "incoming", messageText)
            notifyUiUpdated()
            return
        }

        val batchList = pendingBatches.getOrPut(room.id) { mutableListOf() }
        synchronized(batchList) {
            batchList.add(
                PendingMsg(
                    senderName = senderName,
                    text = messageText,
                    notifChannelKey = notifChannelKey,
                    detectedRoomKey = detectedRoomKey,
                    safeRoomName = parsed.safeRoomTitle,
                    isGroupChat = isGroupChat,
                    debugDetails = parsed.debugDetails
                )
            )
        }

        if (!inFlightStandaloneRooms.contains(room.id)) {
            if (store.isDebounceEnabled()) {
                pendingJobs[room.id]?.cancel()
            }
            pendingJobs[room.id] = launchStandaloneBatchJob(room)
        }
    }

    private fun formatMergedIncomingMessages(
        drained: List<PendingMsg>,
        isGroupChat: Boolean
    ): String {
        if (drained.size == 1) {
            return drained.first().text
        }
        if (!isGroupChat) {
            return drained.joinToString("\n") { it.text }
        }
        val sb = StringBuilder()
        var prevSender: String? = null
        for ((idx, msg) in drained.withIndex()) {
            if (idx > 0) sb.append('\n')
            if (prevSender != msg.senderName) {
                sb.append("[${msg.senderName}] ").append(msg.text)
                prevSender = msg.senderName
            } else {
                sb.append(msg.text)
            }
        }
        return sb.toString()
    }

    private fun launchBridgeBatchJob(
        batchKey: String,
        bridgeRoomKey: String,
        matchedExisting: RoomConfig?
    ): Job {
        return scope.launch {
            var markedInFlight = false
            try {
                if (store.isDebounceEnabled()) {
                    val debounceMs = store.getDebounceDelayMs()
                    if (debounceMs > 0L) {
                        delay(debounceMs)
                    }
                }

                inFlightBridgeKeys.add(batchKey)
                markedInFlight = true

                val bridgeBatch = pendingBridgeBatches[batchKey] ?: return@launch
                val drained: List<PendingMsg>
                synchronized(bridgeBatch) {
                    drained = bridgeBatch.toList()
                    bridgeBatch.clear()
                }
                if (drained.isEmpty()) return@launch

                val latestMsg = drained.last()
                val combinedText = formatMergedIncomingMessages(drained, latestMsg.isGroupChat)

                val requestStartElapsedMs = SystemClock.elapsedRealtime()
                val outcome = GeminiReplyService.callTalkRelayBridge(
                    roomKey = bridgeRoomKey,
                    channelKey = latestMsg.notifChannelKey,
                    senderName = latestMsg.senderName,
                    messageText = combinedText,
                    isGroupChat = latestMsg.isGroupChat,
                    allowAutoRegister = store.isCollectModeEnabled()
                )
                val serverElapsedMs = (SystemClock.elapsedRealtime() - requestStartElapsedMs).coerceAtLeast(0L)

                if (outcome.action == "not_collected" || outcome.action == "ignored_media") {
                    return@launch
                }

                if (matchedExisting == null) {
                    store.appendNotifDebug(
                        "방='${latestMsg.detectedRoomKey}' | 보낸이='${latestMsg.senderName}' | 단톡=${if (latestMsg.isGroupChat) "Y" else "N"} " +
                            "| ch='${latestMsg.notifChannelKey}' (${latestMsg.debugDetails})"
                    )
                    store.recordRecentNotifRoom(
                        channelKey = latestMsg.notifChannelKey,
                        detectedRoomKey = latestMsg.detectedRoomKey,
                        senderName = latestMsg.senderName,
                        sampleText = latestMsg.text,
                        isGroupChat = latestMsg.isGroupChat
                    )
                }

                if (outcome.action == "reply" && outcome.replyBubbles.isNotEmpty()) {
                    val remainingDelayMs = (outcome.replyDelayMs - serverElapsedMs).coerceAtLeast(0L)
                    if (remainingDelayMs > 0) {
                        delay(remainingDelayMs)
                    }

                    val targetChannelKeys = listOf(
                        outcome.channelKey,
                        latestMsg.notifChannelKey,
                        matchedExisting?.channelKey
                    )
                    val targetRoomIds = listOf(outcome.roomId, matchedExisting?.id)
                    val targetRoomNames = listOf(
                        outcome.roomKey,
                        bridgeRoomKey,
                        latestMsg.detectedRoomKey,
                        latestMsg.safeRoomName
                    )

                    val sentBubbles = mutableListOf<String>()
                    for ((idx, bubble) in outcome.replyBubbles.withIndex()) {
                        if (idx > 0) delay(outcome.bubbleIntervalMs.coerceIn(300L, 5000L))
                        val ok = sendReplyWithActiveFallback(
                            replyText = bubble,
                            channelKeys = targetChannelKeys,
                            roomIds = targetRoomIds,
                            roomNames = targetRoomNames,
                            expectedIsGroupChat = latestMsg.isGroupChat
                        )
                        if (ok) sentBubbles.add(bubble)
                    }

                    val errMsg = if (sentBubbles.isEmpty()) {
                        "카톡 알림이 닫혀 있거나 답장 액션이 없습니다"
                    } else {
                        null
                    }
                    outcome.dispatchId?.let { dispatchId ->
                        runCatching {
                            GeminiReplyService.ackBridgeDispatch(
                                dispatchId = dispatchId,
                                sentCount = sentBubbles.size,
                                errorReason = errMsg
                            )
                        }
                    }

                    val labelName = matchedExisting?.displayName ?: outcome.roomKey ?: bridgeRoomKey
                    if (sentBubbles.isNotEmpty()) {
                        store.appendNotifDebug("✅ 브릿지 카톡 전송 완료 ($labelName, ${sentBubbles.size}개, 서버 ${serverElapsedMs}ms)")
                        if (outcome.keepNotifRecord && store.isKeepNotifRecordGlobal()) {
                            runCatching {
                                ApprovalNotificationHelper.showAutoReplyHistoryNotification(
                                    context = this@KakaoNotificationListener,
                                    roomId = outcome.roomId ?: matchedExisting?.id ?: bridgeRoomKey,
                                    roomDisplayName = labelName,
                                    senderName = latestMsg.senderName,
                                    incomingLines = drained.map { it.text },
                                    sentBubbles = sentBubbles
                                )
                            }
                        }
                    } else {
                        store.appendNotifDebug("❌ 모바일 카톡 전송 실패 ($labelName): $errMsg")
                    }
                } else if (outcome.action == "group_skipped") {
                    val labelName = matchedExisting?.displayName ?: outcome.roomKey ?: bridgeRoomKey
                    store.appendNotifDebug("⏭ 단톡방 맥락상 답장 생략 ($labelName)")
                }
                notifyUiUpdated()
            } catch (_: CancellationException) {
                // Debounced by a newer consecutive message in the same room before HTTP request started
            } catch (e: Exception) {
                Log.e(TAG, "Bridge error", e)
                val msg = e.message?.takeIf { it.isNotBlank() }
                val errSummary = listOfNotNull(
                    e.javaClass.simpleName.takeIf { it.isNotBlank() },
                    msg
                ).joinToString(": ").ifBlank { "알 수 없는 오류" }
                val suffix = if (msg?.contains("브릿지 서버 오류 (") == true) "" else " (아웃박스로 재시도 대기)"
                store.appendNotifDebug("❌ 브릿지 오류: $errSummary$suffix")
                notifyUiUpdated()
            } finally {
                if (markedInFlight) {
                    inFlightBridgeKeys.remove(batchKey)
                    val remaining = pendingBridgeBatches[batchKey]
                    val hasMore = remaining?.let { synchronized(it) { it.isNotEmpty() } } ?: false
                    if (hasMore) {
                        pendingBridgeJobs[batchKey] = launchBridgeBatchJob(
                            batchKey = batchKey,
                            bridgeRoomKey = bridgeRoomKey,
                            matchedExisting = matchedExisting
                        )
                    }
                }
            }
        }
    }

    private fun launchStandaloneBatchJob(initialRoom: RoomConfig): Job {
        return scope.launch {
            var markedInFlight = false
            try {
                val freshRoom = store.getRoomById(initialRoom.id) ?: initialRoom
                val debounceMs = if (store.isDebounceEnabled()) store.getDebounceDelayMs() else 0L
                val waitMs = if (freshRoom.replyMode == "auto") {
                    val configured = computeReplyDelayMs(freshRoom.replyDelayMinSeconds, freshRoom.replyDelayMaxSeconds)
                    maxOf(debounceMs, configured)
                } else {
                    debounceMs
                }

                if (waitMs > 0) {
                    delay(waitMs)
                }

                inFlightStandaloneRooms.add(initialRoom.id)
                markedInFlight = true

                val batchList = pendingBatches[initialRoom.id] ?: return@launch
                val drained: List<PendingMsg>
                synchronized(batchList) {
                    drained = batchList.toList()
                    batchList.clear()
                }
                if (drained.isEmpty()) return@launch

                val latestMsg = drained.last()
                val latestChannelKey = latestMsg.notifChannelKey
                val primarySender = latestMsg.senderName
                val combinedIncoming = formatMergedIncomingMessages(
                    drained = drained,
                    isGroupChat = freshRoom.roomType == "group"
                )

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
                        val sent = sendReplyWithActiveFallback(
                            replyText = bubble,
                            channelKeys = listOf(latestChannelKey, freshRoom.channelKey),
                            roomIds = listOf(freshRoom.id),
                            roomNames = listOf(freshRoom.roomKey, latestMsg.detectedRoomKey, latestMsg.safeRoomName),
                            expectedIsGroupChat = (freshRoom.roomType == "group")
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
            } catch (_: CancellationException) {
                // Debounced by a newer consecutive message in the same room
            } catch (e: Exception) {
                Log.e(TAG, "Error handling KakaoTalk notification", e)
                store.appendNotifDebug("❌ 답장 생성 오류: ${e.message ?: "알 수 없는 오류"}")
                notifyUiUpdated()
            } finally {
                if (markedInFlight) {
                    inFlightStandaloneRooms.remove(initialRoom.id)
                    val remaining = pendingBatches[initialRoom.id]
                    val hasMore = remaining?.let { synchronized(it) { it.isNotEmpty() } } ?: false
                    if (hasMore) {
                        val latestRoom = store.getRoomById(initialRoom.id) ?: initialRoom
                        pendingJobs[initialRoom.id] = launchStandaloneBatchJob(latestRoom)
                    }
                }
            }
        }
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

    private fun extractNotifChannelKey(sbn: StatusBarNotification, notification: Notification): String {
        val shortcut = notification.shortcutId?.trim()?.takeIf { it.isNotEmpty() }
        if (shortcut != null) return "shortcut:$shortcut"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val locus = notification.locusId?.id?.trim()?.takeIf { it.isNotEmpty() }
            if (locus != null) return "locus:$locus"
        }
        val tag = sbn.tag?.trim()?.takeIf { it.isNotEmpty() }
        if (tag != null) return "tag:$tag"
        val key = sbn.key?.trim()?.takeIf { it.isNotEmpty() }
        if (key != null) return "sbn:$key"
        return "id:${sbn.id}"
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

    private fun sendReplyWithActiveFallback(
        replyText: String,
        channelKeys: List<String?>,
        roomIds: List<String?>,
        roomNames: List<String?>,
        expectedIsGroupChat: Boolean?
    ): Boolean {
        if (
            RemoteInputCache.sendReplyByTarget(
                context = this,
                replyText = replyText,
                channelKeys = channelKeys,
                roomIds = roomIds,
                roomNames = roomNames,
                expectedIsGroupChat = expectedIsGroupChat
            )
        ) {
            return true
        }
        refreshRemoteInputCacheFromActiveNotifications()
        return RemoteInputCache.sendReplyByTarget(
            context = this,
            replyText = replyText,
            channelKeys = channelKeys,
            roomIds = roomIds,
            roomNames = roomNames,
            expectedIsGroupChat = expectedIsGroupChat
        )
    }

    private fun refreshRemoteInputCacheFromActiveNotifications() {
        try {
            val active = activeNotifications ?: return
            for (sbn in active) {
                val parsed = parseKakaoNotification(sbn, currentRanking, requireText = false) ?: continue
                val action = parsed.replyAction ?: continue
                val matched = store.findExistingRoom(
                    detectedRoomKey = parsed.detectedRoomKey,
                    alternateRoomKeys = parsed.alternateRoomKeys,
                    isGroupChat = parsed.isGroupChat,
                    channelKey = parsed.notifChannelKey
                )
                RemoteInputCache.putTarget(
                    action = action,
                    channelKey = parsed.notifChannelKey,
                    roomId = matched?.id,
                    roomKey = matched?.roomKey ?: parsed.detectedRoomKey,
                    extraRoomNames = listOf(parsed.detectedRoomKey, parsed.safeRoomTitle) + parsed.alternateRoomKeys,
                    isGroupChat = parsed.isGroupChat
                )
                if (!matched?.channelKey.isNullOrBlank() && matched?.channelKey != parsed.notifChannelKey) {
                    RemoteInputCache.putTarget(
                        action = action,
                        channelKey = matched?.channelKey,
                        roomId = matched?.id,
                        isGroupChat = parsed.isGroupChat
                    )
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to refresh RemoteInputCache from activeNotifications: ${e.message}")
        }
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
