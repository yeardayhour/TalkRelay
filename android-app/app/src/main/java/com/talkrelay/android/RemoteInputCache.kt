package com.talkrelay.android

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import java.util.concurrent.ConcurrentHashMap

object RemoteInputCache {
    private const val TAG = "RemoteInputCache"

    private data class CachedTarget(
        val action: NotificationCompat.Action,
        val channelKey: String?,
        val roomId: String?,
        val roomKey: String?,
        val isGroupChat: Boolean?,
        val updatedAt: Long = System.currentTimeMillis()
    )

    private val channelCache = ConcurrentHashMap<String, CachedTarget>()
    private val roomIdCache = ConcurrentHashMap<String, CachedTarget>()
    private val typedNameCache = ConcurrentHashMap<String, CachedTarget>()
    private val fallbackNameCache = ConcurrentHashMap<String, CachedTarget>()

    private fun cleanKey(value: String?): String? = value?.trim()?.takeIf { it.isNotEmpty() }

    private fun typedKey(name: String, isGroupChat: Boolean): String =
        "${if (isGroupChat) "G" else "D"}:$name"

    fun putTarget(
        action: NotificationCompat.Action,
        channelKey: String? = null,
        roomId: String? = null,
        roomKey: String? = null,
        extraRoomNames: List<String?> = emptyList(),
        isGroupChat: Boolean? = null
    ) {
        val cleanChannel = cleanKey(channelKey)
        val cleanRoomId = cleanKey(roomId)
        val cleanRoomKey = cleanKey(roomKey)

        val target = CachedTarget(
            action = action,
            channelKey = cleanChannel,
            roomId = cleanRoomId,
            roomKey = cleanRoomKey,
            isGroupChat = isGroupChat
        )

        if (cleanChannel != null) {
            channelCache[cleanChannel] = target
        }
        if (cleanRoomId != null) {
            roomIdCache[cleanRoomId] = target
        }

        val nameKeys = (listOf(cleanRoomKey) + extraRoomNames.map(::cleanKey))
            .filterNotNull()
            .distinct()

        for (name in nameKeys) {
            if (isGroupChat != null) {
                typedNameCache[typedKey(name, isGroupChat)] = target
            }
            if (isGroupChat != true || cleanChannel == null) {
                fallbackNameCache[name] = target
            }
        }
    }

    fun put(roomKey: String, action: NotificationCompat.Action) {
        putTarget(action = action, roomKey = roomKey)
    }

    fun putAll(keys: List<String?>, action: NotificationCompat.Action) {
        val cleaned = keys.map(::cleanKey).filterNotNull().distinct()
        for (k in cleaned) {
            when {
                k.startsWith("shortcut:") || k.startsWith("locus:") || k.startsWith("tag:") || k.startsWith("sbn:") -> {
                    putTarget(action = action, channelKey = k)
                }
                k.startsWith("room_") -> {
                    putTarget(action = action, roomId = k)
                }
                else -> {
                    putTarget(action = action, roomKey = k)
                }
            }
        }
    }

    fun hasAction(roomKey: String): Boolean {
        val k = cleanKey(roomKey) ?: return false
        return channelCache.containsKey(k) ||
            roomIdCache.containsKey(k) ||
            typedNameCache.containsKey(typedKey(k, false)) ||
            typedNameCache.containsKey(typedKey(k, true)) ||
            fallbackNameCache.containsKey(k)
    }

    fun sendReply(context: Context, roomKey: String, replyText: String): Boolean {
        return sendReplyByKeys(context, replyText, roomKey)
    }

    fun sendReplyByTarget(
        context: Context,
        replyText: String,
        channelKeys: List<String?> = emptyList(),
        roomIds: List<String?> = emptyList(),
        roomNames: List<String?> = emptyList(),
        expectedIsGroupChat: Boolean? = null
    ): Boolean {
        val action = findBestAction(
            channelKeys = channelKeys,
            roomIds = roomIds,
            roomNames = roomNames,
            expectedIsGroupChat = expectedIsGroupChat
        ) ?: return false

        return dispatchAction(context, action, replyText)
    }

    fun sendReplyByKeys(context: Context, replyText: String, vararg lookupKeys: String?): Boolean {
        val cleaned = lookupKeys.map(::cleanKey).filterNotNull().distinct()
        if (cleaned.isEmpty()) return false

        val action = cleaned.firstNotNullOfOrNull { channelCache[it]?.action }
            ?: cleaned.firstNotNullOfOrNull { roomIdCache[it]?.action }
            ?: cleaned.firstNotNullOfOrNull { k ->
                typedNameCache[typedKey(k, false)]?.action
                    ?: typedNameCache[typedKey(k, true)]?.action
                    ?: fallbackNameCache[k]?.action
            }
            ?: return false

        return dispatchAction(context, action, replyText)
    }

    private fun findBestAction(
        channelKeys: List<String?>,
        roomIds: List<String?>,
        roomNames: List<String?>,
        expectedIsGroupChat: Boolean?
    ): NotificationCompat.Action? {
        val chAction = channelKeys.map(::cleanKey).filterNotNull()
            .firstNotNullOfOrNull { channelCache[it]?.action }
        if (chAction != null) return chAction

        val idAction = roomIds.map(::cleanKey).filterNotNull()
            .firstNotNullOfOrNull { roomIdCache[it]?.action }
        if (idAction != null) return idAction

        val cleanNames = roomNames.map(::cleanKey).filterNotNull().distinct()
        if (cleanNames.isEmpty()) return null

        if (expectedIsGroupChat != null) {
            val typedAction = cleanNames.firstNotNullOfOrNull {
                typedNameCache[typedKey(it, expectedIsGroupChat)]?.action
            }
            if (typedAction != null) return typedAction

            return cleanNames.firstNotNullOfOrNull { name ->
                val target = fallbackNameCache[name]
                if (target != null && (target.isGroupChat == null || target.isGroupChat == expectedIsGroupChat)) {
                    target.action
                } else {
                    null
                }
            }
        }

        return cleanNames.firstNotNullOfOrNull { name ->
            typedNameCache[typedKey(name, false)]?.action
                ?: typedNameCache[typedKey(name, true)]?.action
                ?: fallbackNameCache[name]?.action
        }
    }

    private fun dispatchAction(
        context: Context,
        action: NotificationCompat.Action,
        replyText: String
    ): Boolean {
        val remoteInputs = action.remoteInputs ?: return false
        val pendingIntent = action.actionIntent ?: return false
        val intent = Intent()
        val bundle = Bundle()
        for (remoteInput in remoteInputs) {
            bundle.putCharSequence(remoteInput.resultKey, replyText)
        }
        RemoteInput.addResultsToIntent(remoteInputs, intent, bundle)
        return try {
            pendingIntent.send(context, 0, intent)
            true
        } catch (e: Exception) {
            Log.e(TAG, "Failed to dispatch RemoteInput reply", e)
            false
        }
    }
}
