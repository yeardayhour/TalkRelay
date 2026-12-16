package com.talkrelay.android

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

data class ToneProfileConfig(
    val id: String,
    val name: String,
    val sampleMessages: List<String>,
    val styleSummary: String,
    val isDefault: Boolean,
    val updatedAt: Long,
    val typoLevel: String = "none"
)

data class RoomConfig(
    val id: String,
    val roomKey: String,
    val displayName: String,
    val roomType: String, // "direct" | "group"
    val replyMode: String, // "auto" | "approval" | "off"
    val personaPrompt: String,
    val contextWindow: Int,
    val cooldownSeconds: Int,
    val modelOverride: String = "default",
    val toneProfileId: String? = null,
    val channelKey: String? = null,
    val aliases: List<String> = emptyList(),
    val replyDelayMinSeconds: Int = 2,
    val replyDelayMaxSeconds: Int = 5,
    val splitReplyEnabled: Boolean = true,
    val bubbleIntervalMs: Int = 1200,
    val keepNotifRecord: Boolean = true,
    val triggerKeywords: List<String> = emptyList()
)

data class ChatEntry(
    val id: String,
    val roomId: String,
    val senderName: String,
    val direction: String, // "incoming" | "outgoing"
    val content: String,
    val createdAt: Long
)

data class ApprovalItem(
    val id: String,
    val roomId: String,
    val roomKey: String,
    val roomDisplayName: String,
    val senderName: String,
    val incomingText: String,
    val aiDraft: String,
    val status: String, // "pending" | "sent" | "dismissed"
    val createdAt: Long,
    val channelKey: String? = null
)

data class RecentNotifRoom(
    val channelKey: String,
    val detectedRoomKey: String,
    val senderName: String,
    val sampleText: String,
    val isGroupChat: Boolean,
    val timestamp: Long
)

class LocalStore(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "talkrelay_local.db", null, 6) {

    companion object {
        private const val PREFS_NAME = "talkrelay_prefs"
        private const val KEY_ENGINE_MODE = "engine_mode"
        private const val KEY_MODEL_NAME = "model_name"
        private const val KEY_UNKNOWN_MODE = "unknown_room_mode"
        private const val KEY_GUARDRAILS = "global_guardrails"
        private const val KEY_NOTIF_DEBUG = "notif_debug_logs"
        private const val KEY_RECENT_NOTIF_ROOMS = "recent_notif_rooms"
        private const val KEY_APP_ENABLED = "app_enabled"
        private const val KEY_COLLECT_MODE = "collect_unknown_rooms"
        private const val KEY_KEEP_NOTIF_RECORD = "keep_notif_record_global"
        private const val KEY_DEBOUNCE_ENABLED = "debounce_enabled"
        private const val KEY_DEBOUNCE_DELAY_MS = "debounce_delay_ms"
        private const val KEY_IGNORE_MEDIA_ONLY = "ignore_media_only"
        private const val KEY_QUIET_HOURS_ENABLED = "quiet_hours_enabled"
        private const val KEY_QUIET_HOURS_START = "quiet_hours_start"
        private const val KEY_QUIET_HOURS_END = "quiet_hours_end"
        private const val KEY_MY_STATUS_NOTE = "my_status_note"
        private const val KEY_SENSITIVE_KEYWORDS = "sensitive_keywords"
        private const val KEY_AUTO_HISTORY_PREFIX = "auto_history_"

        const val DEFAULT_DEBOUNCE_DELAY_MS = 3200L
        const val DEFAULT_MODEL = "smart_auto"
        const val DEFAULT_GUARDRAILS =
            "금전 거래, 비밀번호, 인증번호 요청에는 절대 응하지 마세요. 확정되지 않은 일정은 확인 후 답장하겠다고 안내하고 자연스럽게 답하세요."
        const val DEFAULT_SENSITIVE_KEYWORDS = "계좌,송금,이체,비밀번호,인증번호,신분증,급해"
    }

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE rooms (
                id TEXT PRIMARY KEY,
                room_key TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL,
                room_type TEXT NOT NULL,
                reply_mode TEXT NOT NULL,
                persona_prompt TEXT NOT NULL,
                context_window INTEGER NOT NULL,
                cooldown_seconds INTEGER NOT NULL,
                model_override TEXT NOT NULL DEFAULT 'default',
                tone_profile_id TEXT,
                channel_key TEXT,
                aliases_json TEXT NOT NULL DEFAULT '[]',
                reply_delay_min_seconds INTEGER NOT NULL DEFAULT 2,
                reply_delay_max_seconds INTEGER NOT NULL DEFAULT 5,
                split_reply_enabled INTEGER NOT NULL DEFAULT 1,
                bubble_interval_ms INTEGER NOT NULL DEFAULT 1200,
                keep_notif_record INTEGER NOT NULL DEFAULT 1,
                trigger_keywords_json TEXT NOT NULL DEFAULT '[]'
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE tone_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                sample_messages_json TEXT NOT NULL,
                style_summary TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                typo_level TEXT NOT NULL DEFAULT 'none'
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                room_id TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                direction TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE approval_queue (
                id TEXT PRIMARY KEY,
                room_id TEXT NOT NULL,
                room_key TEXT NOT NULL,
                room_display_name TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                incoming_text TEXT NOT NULL,
                ai_draft TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                channel_key TEXT
            )
            """.trimIndent()
        )
        seedDefaults(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("ALTER TABLE rooms ADD COLUMN model_override TEXT NOT NULL DEFAULT 'default'")
        }
        if (oldVersion < 3) {
            db.execSQL("ALTER TABLE rooms ADD COLUMN tone_profile_id TEXT")
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS tone_profiles (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    sample_messages_json TEXT NOT NULL,
                    style_summary TEXT NOT NULL,
                    is_default INTEGER NOT NULL DEFAULT 0,
                    updated_at INTEGER NOT NULL
                )
                """.trimIndent()
            )
        }
        if (oldVersion < 4) {
            db.execSQL("ALTER TABLE rooms ADD COLUMN channel_key TEXT")
            db.execSQL("ALTER TABLE rooms ADD COLUMN aliases_json TEXT NOT NULL DEFAULT '[]'")
            db.execSQL("ALTER TABLE approval_queue ADD COLUMN channel_key TEXT")
        }
        if (oldVersion < 5) {
            db.execSQL("ALTER TABLE rooms ADD COLUMN reply_delay_min_seconds INTEGER NOT NULL DEFAULT 2")
            db.execSQL("ALTER TABLE rooms ADD COLUMN reply_delay_max_seconds INTEGER NOT NULL DEFAULT 5")
            db.execSQL("ALTER TABLE rooms ADD COLUMN split_reply_enabled INTEGER NOT NULL DEFAULT 1")
            db.execSQL("ALTER TABLE rooms ADD COLUMN bubble_interval_ms INTEGER NOT NULL DEFAULT 1200")
            db.execSQL("ALTER TABLE rooms ADD COLUMN keep_notif_record INTEGER NOT NULL DEFAULT 1")
            db.execSQL("ALTER TABLE rooms ADD COLUMN trigger_keywords_json TEXT NOT NULL DEFAULT '[]'")
        }
        if (oldVersion < 6) {
            db.execSQL("ALTER TABLE tone_profiles ADD COLUMN typo_level TEXT NOT NULL DEFAULT 'none'")
        }
    }

    private fun seedDefaults(db: SQLiteDatabase) {
        insertRoomInternal(
            db,
            RoomConfig(
                id = "room_friend",
                roomKey = "김민수",
                displayName = "김민수 (친구)",
                roomType = "direct",
                replyMode = "auto",
                personaPrompt = "오랜 친구처럼 편한 반말로 자연스럽게 답장해 줘. 필요하면 짧은 리액션 한 줄 보내고 이어서 한 줄 더 답해.",
                contextWindow = 30,
                cooldownSeconds = 2,
                modelOverride = "default",
                toneProfileId = null,
                replyDelayMinSeconds = 2,
                replyDelayMaxSeconds = 5,
                splitReplyEnabled = true,
                bubbleIntervalMs = 1100,
                keepNotifRecord = true
            )
        )
        insertRoomInternal(
            db,
            RoomConfig(
                id = "room_work",
                roomKey = "박팀장님",
                displayName = "박팀장님",
                roomType = "direct",
                replyMode = "approval",
                personaPrompt = "정중하고 명확한 해요체를 사용하고, 확인이 필요한 일정이나 업무는 임의로 확답하지 마세요.",
                contextWindow = 30,
                cooldownSeconds = 3,
                modelOverride = "gemini-4-hydrogen",
                toneProfileId = null,
                replyDelayMinSeconds = 3,
                replyDelayMaxSeconds = 7,
                splitReplyEnabled = false,
                bubbleIntervalMs = 1200,
                keepNotifRecord = true
            )
        )
    }

    private fun insertRoomInternal(db: SQLiteDatabase, room: RoomConfig) {
        val aliasArr = JSONArray()
        room.aliases.map { it.trim() }.filter { it.isNotEmpty() }.distinct().forEach { aliasArr.put(it) }
        val kwArr = JSONArray()
        room.triggerKeywords.map { it.trim() }.filter { it.isNotEmpty() }.distinct().forEach { kwArr.put(it) }

        val minDelay = room.replyDelayMinSeconds.coerceIn(0, 120)
        val maxDelay = room.replyDelayMaxSeconds.coerceIn(minDelay, 120)

        val cv = ContentValues().apply {
            put("id", room.id)
            put("room_key", room.roomKey)
            put("display_name", room.displayName)
            put("room_type", room.roomType)
            put("reply_mode", room.replyMode)
            put("persona_prompt", room.personaPrompt)
            put("context_window", room.contextWindow.coerceIn(2, 200))
            put("cooldown_seconds", room.cooldownSeconds.coerceIn(0, 300))
            put("model_override", room.modelOverride)
            if (room.toneProfileId != null) {
                put("tone_profile_id", room.toneProfileId)
            } else {
                putNull("tone_profile_id")
            }
            val cleanChannel = room.channelKey?.trim()?.takeIf { it.isNotEmpty() }
            if (cleanChannel != null) {
                put("channel_key", cleanChannel)
            } else {
                putNull("channel_key")
            }
            put("aliases_json", aliasArr.toString())
            put("reply_delay_min_seconds", minDelay)
            put("reply_delay_max_seconds", maxDelay)
            put("split_reply_enabled", if (room.splitReplyEnabled) 1 else 0)
            put("bubble_interval_ms", room.bubbleIntervalMs.coerceIn(300, 5000))
            put("keep_notif_record", if (room.keepNotifRecord) 1 else 0)
            put("trigger_keywords_json", kwArr.toString())
        }
        db.insertWithOnConflict("rooms", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun isAppEnabled(): Boolean = prefs.getBoolean(KEY_APP_ENABLED, true)
    fun setAppEnabled(enabled: Boolean) = prefs.edit().putBoolean(KEY_APP_ENABLED, enabled).apply()

    fun isCollectModeEnabled(): Boolean = prefs.getBoolean(KEY_COLLECT_MODE, true)
    fun setCollectModeEnabled(enabled: Boolean) = prefs.edit().putBoolean(KEY_COLLECT_MODE, enabled).apply()

    fun isKeepNotifRecordGlobal(): Boolean = prefs.getBoolean(KEY_KEEP_NOTIF_RECORD, true)
    fun setKeepNotifRecordGlobal(enabled: Boolean) = prefs.edit().putBoolean(KEY_KEEP_NOTIF_RECORD, enabled).apply()

    fun isDebounceEnabled(): Boolean = prefs.getBoolean(KEY_DEBOUNCE_ENABLED, true)
    fun setDebounceEnabled(enabled: Boolean) = prefs.edit().putBoolean(KEY_DEBOUNCE_ENABLED, enabled).apply()

    fun getDebounceDelayMs(): Long =
        prefs.getLong(KEY_DEBOUNCE_DELAY_MS, DEFAULT_DEBOUNCE_DELAY_MS).coerceIn(300L, 15000L)

    fun setDebounceDelayMs(ms: Long) =
        prefs.edit().putLong(KEY_DEBOUNCE_DELAY_MS, ms.coerceIn(300L, 15000L)).apply()

    fun isIgnoreMediaOnly(): Boolean = prefs.getBoolean(KEY_IGNORE_MEDIA_ONLY, true)
    fun setIgnoreMediaOnly(enabled: Boolean) = prefs.edit().putBoolean(KEY_IGNORE_MEDIA_ONLY, enabled).apply()

    fun isQuietHoursEnabled(): Boolean = prefs.getBoolean(KEY_QUIET_HOURS_ENABLED, false)
    fun setQuietHoursEnabled(enabled: Boolean) = prefs.edit().putBoolean(KEY_QUIET_HOURS_ENABLED, enabled).apply()

    fun getQuietHoursStart(): String = prefs.getString(KEY_QUIET_HOURS_START, "00:00") ?: "00:00"
    fun setQuietHoursStart(hhmm: String) = prefs.edit().putString(KEY_QUIET_HOURS_START, hhmm).apply()

    fun getQuietHoursEnd(): String = prefs.getString(KEY_QUIET_HOURS_END, "07:30") ?: "07:30"
    fun setQuietHoursEnd(hhmm: String) = prefs.edit().putString(KEY_QUIET_HOURS_END, hhmm).apply()

    fun getMyStatusNote(): String = prefs.getString(KEY_MY_STATUS_NOTE, "") ?: ""
    fun setMyStatusNote(note: String) = prefs.edit().putString(KEY_MY_STATUS_NOTE, note).apply()

    fun getSensitiveKeywords(): String = prefs.getString(KEY_SENSITIVE_KEYWORDS, DEFAULT_SENSITIVE_KEYWORDS) ?: DEFAULT_SENSITIVE_KEYWORDS
    fun setSensitiveKeywords(csv: String) = prefs.edit().putString(KEY_SENSITIVE_KEYWORDS, csv).apply()

    fun getEngineMode(): String = prefs.getString(KEY_ENGINE_MODE, "standalone") ?: "standalone"
    fun setEngineMode(mode: String) = prefs.edit().putString(KEY_ENGINE_MODE, mode).apply()

    fun getModelName(): String = prefs.getString(KEY_MODEL_NAME, DEFAULT_MODEL) ?: DEFAULT_MODEL
    fun setModelName(model: String) = prefs.edit().putString(KEY_MODEL_NAME, model).apply()

    fun getUnknownRoomMode(): String = prefs.getString(KEY_UNKNOWN_MODE, "off") ?: "off"
    fun setUnknownRoomMode(mode: String) = prefs.edit().putString(KEY_UNKNOWN_MODE, mode).apply()

    fun getGlobalGuardrails(): String = prefs.getString(KEY_GUARDRAILS, DEFAULT_GUARDRAILS) ?: DEFAULT_GUARDRAILS
    fun setGlobalGuardrails(text: String) = prefs.edit().putString(KEY_GUARDRAILS, text).apply()

    fun appendAutoHistoryLines(roomId: String, newLines: List<String>): List<String> {
        val key = KEY_AUTO_HISTORY_PREFIX + roomId
        val existing = getAutoHistoryLines(roomId)
        val merged = (existing + newLines).takeLast(6)
        val arr = JSONArray()
        merged.forEach { arr.put(it) }
        prefs.edit().putString(key, arr.toString()).apply()
        return merged
    }

    fun getAutoHistoryLines(roomId: String): List<String> {
        val raw = prefs.getString(KEY_AUTO_HISTORY_PREFIX + roomId, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    val v = arr.optString(i, "")
                    if (v.isNotBlank()) add(v)
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun clearAutoHistoryLines(roomId: String) {
        prefs.edit().remove(KEY_AUTO_HISTORY_PREFIX + roomId).apply()
    }

    fun appendNotifDebug(entry: String) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.KOREA).format(Date())
        val current = prefs.getString(KEY_NOTIF_DEBUG, "")?.lines()?.filter { it.isNotBlank() } ?: emptyList()
        val updated = (listOf("[$time] $entry") + current).take(16).joinToString("\n")
        prefs.edit().putString(KEY_NOTIF_DEBUG, updated).apply()
    }

    fun getNotifDebugLogs(): String =
        prefs.getString(KEY_NOTIF_DEBUG, "")?.ifBlank { "아직 감지된 카카오톡 알림이 없습니다." }
            ?: "아직 감지된 카카오톡 알림이 없습니다."

    fun clearNotifDebugLogs() {
        prefs.edit().remove(KEY_NOTIF_DEBUG).apply()
    }

    fun recordRecentNotifRoom(
        channelKey: String?,
        detectedRoomKey: String,
        senderName: String,
        sampleText: String,
        isGroupChat: Boolean
    ) {
        val cleanChannel = channelKey?.trim().orEmpty()
        val cleanRoom = detectedRoomKey.trim()
        val cleanSender = senderName.trim()
        val existing = listRecentNotifRooms().toMutableList()
        val identity = if (cleanChannel.isNotEmpty()) cleanChannel else "$cleanRoom|$cleanSender"
        existing.removeAll { item ->
            val itemId = if (item.channelKey.isNotEmpty()) item.channelKey else "${item.detectedRoomKey}|${item.senderName}"
            itemId == identity
        }
        val next = listOf(
            RecentNotifRoom(
                channelKey = cleanChannel,
                detectedRoomKey = cleanRoom,
                senderName = cleanSender,
                sampleText = sampleText.trim().take(60),
                isGroupChat = isGroupChat,
                timestamp = System.currentTimeMillis()
            )
        ) + existing
        val arr = JSONArray()
        next.take(20).forEach { r ->
            arr.put(
                JSONObject().apply {
                    put("channelKey", r.channelKey)
                    put("detectedRoomKey", r.detectedRoomKey)
                    put("senderName", r.senderName)
                    put("sampleText", r.sampleText)
                    put("isGroupChat", r.isGroupChat)
                    put("timestamp", r.timestamp)
                }
            )
        }
        prefs.edit().putString(KEY_RECENT_NOTIF_ROOMS, arr.toString()).apply()
    }

    fun listRecentNotifRooms(): List<RecentNotifRoom> {
        val raw = prefs.getString(KEY_RECENT_NOTIF_ROOMS, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    add(
                        RecentNotifRoom(
                            channelKey = obj.optString("channelKey", ""),
                            detectedRoomKey = obj.optString("detectedRoomKey", ""),
                            senderName = obj.optString("senderName", ""),
                            sampleText = obj.optString("sampleText", ""),
                            isGroupChat = obj.optBoolean("isGroupChat", false),
                            timestamp = obj.optLong("timestamp", 0L)
                        )
                    )
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun clearRecentNotifRooms() {
        prefs.edit().remove(KEY_RECENT_NOTIF_ROOMS).apply()
    }

    fun listToneProfiles(): List<ToneProfileConfig> {
        val list = mutableListOf<ToneProfileConfig>()
        readableDatabase.rawQuery(
            "SELECT * FROM tone_profiles ORDER BY is_default DESC, updated_at DESC",
            null
        ).use { c ->
            while (c.moveToNext()) {
                list.add(readToneProfile(c))
            }
        }
        return list
    }

    fun getToneProfileById(id: String): ToneProfileConfig? {
        readableDatabase.rawQuery(
            "SELECT * FROM tone_profiles WHERE id = ? LIMIT 1",
            arrayOf(id)
        ).use { c ->
            if (c.moveToFirst()) return readToneProfile(c)
        }
        return null
    }

    fun getDefaultToneProfile(): ToneProfileConfig? {
        readableDatabase.rawQuery(
            "SELECT * FROM tone_profiles WHERE is_default = 1 LIMIT 1",
            null
        ).use { c ->
            if (c.moveToFirst()) return readToneProfile(c)
        }
        return null
    }

    fun saveToneProfile(profile: ToneProfileConfig) {
        val db = writableDatabase
        if (profile.isDefault) {
            val clearCv = ContentValues().apply { put("is_default", 0) }
            db.update("tone_profiles", clearCv, null, null)
        }
        val jsonArr = JSONArray()
        profile.sampleMessages.forEach { jsonArr.put(it) }
        val cv = ContentValues().apply {
            put("id", profile.id)
            put("name", profile.name)
            put("sample_messages_json", jsonArr.toString())
            put("style_summary", profile.styleSummary)
            put("is_default", if (profile.isDefault) 1 else 0)
            put("updated_at", profile.updatedAt)
            put("typo_level", profile.typoLevel)
        }
        db.insertWithOnConflict("tone_profiles", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun applyToneToAllRooms(toneProfileId: String): Int {
        val db = writableDatabase
        val clearCv = ContentValues().apply { put("is_default", 0) }
        db.update("tone_profiles", clearCv, null, null)

        val setDefaultCv = ContentValues().apply { put("is_default", 1) }
        db.update("tone_profiles", setDefaultCv, "id = ?", arrayOf(toneProfileId))

        val roomCv = ContentValues().apply { put("tone_profile_id", toneProfileId) }
        return db.update("rooms", roomCv, null, null)
    }

    fun deleteToneProfile(id: String) {
        val db = writableDatabase
        val clearRoomCv = ContentValues().apply { putNull("tone_profile_id") }
        db.update("rooms", clearRoomCv, "tone_profile_id = ?", arrayOf(id))
        db.delete("tone_profiles", "id = ?", arrayOf(id))
    }

    fun listRooms(): List<RoomConfig> {
        val list = mutableListOf<RoomConfig>()
        readableDatabase.rawQuery("SELECT * FROM rooms ORDER BY display_name ASC", null).use { c ->
            while (c.moveToNext()) {
                list.add(readRoom(c))
            }
        }
        return list
    }

    fun getRoomById(id: String): RoomConfig? {
        readableDatabase.rawQuery("SELECT * FROM rooms WHERE id = ? LIMIT 1", arrayOf(id)).use { c ->
            if (c.moveToFirst()) return readRoom(c)
        }
        return null
    }

    fun getRoomByKey(roomKey: String): RoomConfig? {
        readableDatabase.rawQuery("SELECT * FROM rooms WHERE room_key = ? LIMIT 1", arrayOf(roomKey)).use { c ->
            if (c.moveToFirst()) return readRoom(c)
        }
        return null
    }

    fun getRoomByChannelKey(channelKey: String): RoomConfig? {
        val clean = channelKey.trim()
        if (clean.isEmpty()) return null
        readableDatabase.rawQuery("SELECT * FROM rooms WHERE channel_key = ? LIMIT 1", arrayOf(clean)).use { c ->
            if (c.moveToFirst()) return readRoom(c)
        }
        return null
    }

    fun getOrCreateRoom(roomKey: String, isGroupChat: Boolean): RoomConfig {
        return resolveOrCreateRoom(
            detectedRoomKey = roomKey,
            alternateRoomKeys = emptyList(),
            isGroupChat = isGroupChat,
            channelKey = null
        )
    }

    fun findExistingRoom(
        detectedRoomKey: String,
        alternateRoomKeys: List<String> = emptyList(),
        isGroupChat: Boolean,
        channelKey: String?
    ): RoomConfig? {
        val cleanChannel = channelKey?.trim()?.takeIf { it.isNotEmpty() }
        val allRooms = listRooms()

        if (cleanChannel != null) {
            val byChannel = allRooms.firstOrNull { it.channelKey == cleanChannel }
            if (byChannel != null) {
                return if (isGroupChat && byChannel.roomType != "group") {
                    byChannel.copy(roomType = "group").also { saveRoom(it) }
                } else {
                    byChannel
                }
            }
        }

        val candidates = (listOf(detectedRoomKey) + alternateRoomKeys)
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .distinct()

        val expectedType = if (isGroupChat) "group" else "direct"

        fun RoomConfig.hasChannelConflict(): Boolean {
            return cleanChannel != null && !this.channelKey.isNullOrBlank() && this.channelKey != cleanChannel
        }

        val matchedWithoutConflict = candidates.firstNotNullOfOrNull { candidate ->
            allRooms.firstOrNull { room ->
                !room.hasChannelConflict() &&
                    room.roomType == expectedType && (
                        room.roomKey == candidate ||
                            room.aliases.any { it.equals(candidate, ignoreCase = false) } ||
                            room.displayName == candidate
                        )
            }
        }

        if (matchedWithoutConflict != null) {
            var updated = matchedWithoutConflict
            var dirty = false
            if (cleanChannel != null && updated.channelKey.isNullOrBlank()) {
                updated = updated.copy(channelKey = cleanChannel)
                dirty = true
            }
            if (isGroupChat && updated.roomType != "group") {
                updated = updated.copy(roomType = "group")
                dirty = true
            }
            if (dirty) saveRoom(updated)
            return updated
        }

        return null
    }

    fun resolveOrCreateRoom(
        detectedRoomKey: String,
        alternateRoomKeys: List<String> = emptyList(),
        isGroupChat: Boolean,
        channelKey: String?
    ): RoomConfig {
        val existing = findExistingRoom(
            detectedRoomKey = detectedRoomKey,
            alternateRoomKeys = alternateRoomKeys,
            isGroupChat = isGroupChat,
            channelKey = channelKey
        )
        if (existing != null) return existing

        val cleanChannel = channelKey?.trim()?.takeIf { it.isNotEmpty() }
        val allRooms = listRooms()
        val existingRoomKeys = allRooms.map { it.roomKey }.toSet()
        var uniqueKey = detectedRoomKey.trim().ifEmpty { cleanChannel ?: "unknown_room" }
        var displayName = uniqueKey
        if (uniqueKey in existingRoomKeys) {
            val shortSuffix = cleanChannel?.substringAfter(':')?.takeLast(4)?.takeIf { it.isNotEmpty() }
            val tagHint = if (isGroupChat) "단톡" else "별도방"
            uniqueKey = if (shortSuffix != null) "$uniqueKey ($tagHint·$shortSuffix)" else "$uniqueKey (${UUID.randomUUID().toString().take(4)})"
            displayName = uniqueKey
        }

        val defaultTone = getDefaultToneProfile()
        val created = RoomConfig(
            id = "room_${UUID.randomUUID().toString().take(8)}",
            roomKey = uniqueKey,
            displayName = displayName,
            roomType = if (isGroupChat) "group" else "direct",
            replyMode = getUnknownRoomMode(),
            personaPrompt = if (isGroupChat) {
                "단톡방 맥락에 맞게 핵심만 공손하고 간결하게 답장해 주세요."
            } else {
                "상대방의 메시지에 친절하고 자연스러운 한국어 해요체로 답장해 주세요."
            },
            contextWindow = 30,
            cooldownSeconds = 3,
            modelOverride = "default",
            toneProfileId = defaultTone?.id,
            channelKey = cleanChannel,
            aliases = emptyList(),
            replyDelayMinSeconds = 2,
            replyDelayMaxSeconds = 5,
            splitReplyEnabled = true,
            bubbleIntervalMs = 1200,
            keepNotifRecord = true,
            triggerKeywords = emptyList()
        )
        saveRoom(created)
        return created
    }

    fun bindApprovalToRoom(
        approvalId: String,
        targetRoomId: String?,
        newRoomName: String?,
        isGroupChat: Boolean
    ): RoomConfig? {
        val item = getApprovalById(approvalId) ?: return null
        val itemChannel = item.channelKey?.trim()?.takeIf { it.isNotEmpty() }
        val currentRoom = getRoomById(item.roomId)

        val resolvedRoom: RoomConfig = if (!targetRoomId.isNullOrBlank()) {
            val existing = getRoomById(targetRoomId) ?: return null
            val nextAliases = if (itemChannel == null && item.roomKey.isNotBlank() && item.roomKey != existing.roomKey) {
                (existing.aliases + item.roomKey).distinct()
            } else {
                existing.aliases
            }
            val updated = existing.copy(
                channelKey = itemChannel ?: existing.channelKey,
                roomType = if (isGroupChat) "group" else existing.roomType,
                aliases = nextAliases
            )
            saveRoom(updated)
            updated
        } else {
            val cleanName = newRoomName?.trim().orEmpty()
            if (cleanName.isEmpty()) return null
            val sameNamed = listRooms().firstOrNull {
                it.displayName == cleanName || it.roomKey == cleanName
            }
            if (sameNamed != null) {
                val updated = sameNamed.copy(
                    channelKey = itemChannel ?: sameNamed.channelKey,
                    roomType = if (isGroupChat) "group" else sameNamed.roomType
                )
                saveRoom(updated)
                updated
            } else if (
                currentRoom != null &&
                itemChannel != null &&
                currentRoom.channelKey == itemChannel
            ) {
                val updated = currentRoom.copy(
                    displayName = cleanName,
                    roomType = if (isGroupChat) "group" else currentRoom.roomType
                )
                saveRoom(updated)
                updated
            } else {
                val existingKeys = listRooms().map { it.roomKey }.toSet()
                val uniqueKey = if (cleanName in existingKeys) {
                    "$cleanName (${UUID.randomUUID().toString().take(4)})"
                } else {
                    cleanName
                }
                val created = RoomConfig(
                    id = "room_${UUID.randomUUID().toString().take(8)}",
                    roomKey = uniqueKey,
                    displayName = cleanName,
                    roomType = if (isGroupChat) "group" else "direct",
                    replyMode = currentRoom?.replyMode ?: getUnknownRoomMode(),
                    personaPrompt = currentRoom?.personaPrompt ?: if (isGroupChat) {
                        "단톡방 맥락에 맞게 핵심만 공손하고 간결하게 답장해 주세요."
                    } else {
                        "상대방의 메시지에 친절하고 자연스러운 한국어 해요체로 답장해 주세요."
                    },
                    contextWindow = currentRoom?.contextWindow ?: 30,
                    cooldownSeconds = currentRoom?.cooldownSeconds ?: 3,
                    modelOverride = currentRoom?.modelOverride ?: "default",
                    toneProfileId = currentRoom?.toneProfileId ?: getDefaultToneProfile()?.id,
                    channelKey = itemChannel,
                    aliases = emptyList(),
                    replyDelayMinSeconds = currentRoom?.replyDelayMinSeconds ?: 2,
                    replyDelayMaxSeconds = currentRoom?.replyDelayMaxSeconds ?: 5,
                    splitReplyEnabled = currentRoom?.splitReplyEnabled ?: true,
                    bubbleIntervalMs = currentRoom?.bubbleIntervalMs ?: 1200,
                    keepNotifRecord = currentRoom?.keepNotifRecord ?: true,
                    triggerKeywords = currentRoom?.triggerKeywords ?: emptyList()
                )
                saveRoom(created)
                created
            }
        }

        val db = writableDatabase
        val cv = ContentValues().apply {
            put("room_id", resolvedRoom.id)
            put("room_key", resolvedRoom.roomKey)
            put("room_display_name", resolvedRoom.displayName)
            if (itemChannel != null) {
                put("channel_key", itemChannel)
            }
        }
        if (itemChannel != null) {
            db.update(
                "approval_queue",
                cv,
                "status = 'pending' AND (id = ? OR channel_key = ?)",
                arrayOf(item.id, itemChannel)
            )
        } else {
            db.update("approval_queue", cv, "id = ?", arrayOf(item.id))
        }
        return resolvedRoom
    }

    fun saveRoom(room: RoomConfig) {
        insertRoomInternal(writableDatabase, room)
    }

    fun deleteRoom(roomId: String) {
        writableDatabase.delete("rooms", "id = ?", arrayOf(roomId))
        writableDatabase.delete("messages", "room_id = ?", arrayOf(roomId))
        writableDatabase.delete("approval_queue", "room_id = ?", arrayOf(roomId))
        clearAutoHistoryLines(roomId)
    }

    fun clearRoomContext(roomId: String) {
        writableDatabase.delete("messages", "room_id = ?", arrayOf(roomId))
    }

    fun getRecentMessages(roomId: String, limit: Int): List<ChatEntry> {
        val safeLimit = limit.coerceIn(1, 200)
        val list = mutableListOf<ChatEntry>()
        readableDatabase.rawQuery(
            "SELECT * FROM messages WHERE room_id = ? ORDER BY created_at DESC LIMIT ?",
            arrayOf(roomId, safeLimit.toString())
        ).use { c ->
            while (c.moveToNext()) {
                list.add(
                    ChatEntry(
                        id = c.getString(0),
                        roomId = c.getString(1),
                        senderName = c.getString(2),
                        direction = c.getString(3),
                        content = c.getString(4),
                        createdAt = c.getLong(5)
                    )
                )
            }
        }
        return list.reversed()
    }

    fun getLastOutgoingTimestamp(roomId: String): Long? {
        readableDatabase.rawQuery(
            "SELECT created_at FROM messages WHERE room_id = ? AND direction = 'outgoing' ORDER BY created_at DESC LIMIT 1",
            arrayOf(roomId)
        ).use { c ->
            if (c.moveToFirst()) return c.getLong(0)
        }
        return null
    }

    fun addMessage(roomId: String, senderName: String, direction: String, content: String, timestampMs: Long = System.currentTimeMillis()) {
        val cv = ContentValues().apply {
            put("id", "msg_${UUID.randomUUID().toString().take(10)}")
            put("room_id", roomId)
            put("sender_name", senderName)
            put("direction", direction)
            put("content", content)
            put("created_at", timestampMs)
        }
        writableDatabase.insert("messages", null, cv)
    }

    fun enqueueApproval(
        room: RoomConfig,
        senderName: String,
        incomingText: String,
        aiDraft: String,
        channelKey: String? = room.channelKey
    ): ApprovalItem {
        val cleanChannel = channelKey?.trim()?.takeIf { it.isNotEmpty() }
        val item = ApprovalItem(
            id = "q_${UUID.randomUUID().toString().take(10)}",
            roomId = room.id,
            roomKey = room.roomKey,
            roomDisplayName = room.displayName,
            senderName = senderName,
            incomingText = incomingText,
            aiDraft = aiDraft,
            status = "pending",
            createdAt = System.currentTimeMillis(),
            channelKey = cleanChannel
        )
        val cv = ContentValues().apply {
            put("id", item.id)
            put("room_id", item.roomId)
            put("room_key", item.roomKey)
            put("room_display_name", item.roomDisplayName)
            put("sender_name", item.senderName)
            put("incoming_text", item.incomingText)
            put("ai_draft", item.aiDraft)
            put("status", item.status)
            put("created_at", item.createdAt)
            if (cleanChannel != null) {
                put("channel_key", cleanChannel)
            } else {
                putNull("channel_key")
            }
        }
        writableDatabase.insert("approval_queue", null, cv)
        return item
    }

    fun listPendingApprovals(): List<ApprovalItem> {
        val list = mutableListOf<ApprovalItem>()
        readableDatabase.rawQuery(
            "SELECT * FROM approval_queue WHERE status = 'pending' ORDER BY created_at DESC",
            null
        ).use { c ->
            while (c.moveToNext()) {
                list.add(readApproval(c))
            }
        }
        return list
    }

    fun getApprovalById(id: String): ApprovalItem? {
        readableDatabase.rawQuery(
            "SELECT * FROM approval_queue WHERE id = ? LIMIT 1",
            arrayOf(id)
        ).use { c ->
            if (c.moveToFirst()) return readApproval(c)
        }
        return null
    }

    fun updateApprovalDraft(id: String, nextDraft: String) {
        val cv = ContentValues().apply { put("ai_draft", nextDraft) }
        writableDatabase.update("approval_queue", cv, "id = ?", arrayOf(id))
    }

    fun markApprovalStatus(id: String, status: String) {
        val cv = ContentValues().apply { put("status", status) }
        writableDatabase.update("approval_queue", cv, "id = ?", arrayOf(id))
    }

    private fun readToneProfile(c: android.database.Cursor): ToneProfileConfig {
        val rawJson = c.getString(2) ?: "[]"
        val samples = mutableListOf<String>()
        try {
            val arr = JSONArray(rawJson)
            for (i in 0 until arr.length()) {
                val item = arr.optString(i, "").trim()
                if (item.isNotEmpty()) samples.add(item)
            }
        } catch (_: Exception) {
        }
        return ToneProfileConfig(
            id = c.getString(0),
            name = c.getString(1),
            sampleMessages = samples,
            styleSummary = c.getString(3) ?: "",
            isDefault = c.getInt(4) == 1,
            updatedAt = c.getLong(5),
            typoLevel = if (c.columnCount > 6 && !c.isNull(6)) (c.getString(6) ?: "none") else "none"
        )
    }

    private fun readStringListJson(raw: String?): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        val list = mutableListOf<String>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val v = arr.optString(i, "").trim()
                if (v.isNotEmpty()) list.add(v)
            }
        } catch (_: Exception) {
        }
        return list
    }

    private fun readRoom(c: android.database.Cursor): RoomConfig {
        val aliases = if (c.columnCount > 11 && !c.isNull(11)) readStringListJson(c.getString(11)) else emptyList()
        val triggerKeywords = if (c.columnCount > 17 && !c.isNull(17)) readStringListJson(c.getString(17)) else emptyList()
        return RoomConfig(
            id = c.getString(0),
            roomKey = c.getString(1),
            displayName = c.getString(2),
            roomType = c.getString(3),
            replyMode = c.getString(4),
            personaPrompt = c.getString(5),
            contextWindow = c.getInt(6),
            cooldownSeconds = c.getInt(7),
            modelOverride = if (c.columnCount > 8) (c.getString(8) ?: "default") else "default",
            toneProfileId = if (c.columnCount > 9 && !c.isNull(9)) c.getString(9) else null,
            channelKey = if (c.columnCount > 10 && !c.isNull(10)) c.getString(10)?.takeIf { it.isNotBlank() } else null,
            aliases = aliases,
            replyDelayMinSeconds = if (c.columnCount > 12) c.getInt(12) else 2,
            replyDelayMaxSeconds = if (c.columnCount > 13) c.getInt(13) else 5,
            splitReplyEnabled = if (c.columnCount > 14) c.getInt(14) == 1 else true,
            bubbleIntervalMs = if (c.columnCount > 15) c.getInt(15) else 1200,
            keepNotifRecord = if (c.columnCount > 16) c.getInt(16) == 1 else true,
            triggerKeywords = triggerKeywords
        )
    }

    private fun readApproval(c: android.database.Cursor): ApprovalItem = ApprovalItem(
        id = c.getString(0),
        roomId = c.getString(1),
        roomKey = c.getString(2),
        roomDisplayName = c.getString(3),
        senderName = c.getString(4),
        incomingText = c.getString(5),
        aiDraft = c.getString(6),
        status = c.getString(7),
        createdAt = c.getLong(8),
        channelKey = if (c.columnCount > 9 && !c.isNull(9)) c.getString(9)?.takeIf { it.isNotBlank() } else null
    )
}
