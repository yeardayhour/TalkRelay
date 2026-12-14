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
    private val cache = ConcurrentHashMap<String, NotificationCompat.Action>()

    fun put(roomKey: String, action: NotificationCompat.Action) {
        val clean = roomKey.trim()
        if (clean.isNotEmpty()) {
            cache[clean] = action
        }
    }

    fun putAll(keys: List<String?>, action: NotificationCompat.Action) {
        keys.mapNotNull { it?.trim()?.takeIf(String::isNotEmpty) }.forEach { key ->
            cache[key] = action
        }
    }

    fun hasAction(roomKey: String): Boolean = cache.containsKey(roomKey)

    fun sendReply(context: Context, roomKey: String, replyText: String): Boolean {
        return sendReplyByKeys(context, replyText, roomKey)
    }

    fun sendReplyByKeys(context: Context, replyText: String, vararg lookupKeys: String?): Boolean {
        val action = lookupKeys
            .mapNotNull { it?.trim()?.takeIf(String::isNotEmpty) }
            .firstNotNullOfOrNull { cache[it] }
            ?: return false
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
