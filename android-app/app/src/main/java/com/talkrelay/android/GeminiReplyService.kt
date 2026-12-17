package com.talkrelay.android

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

data class BridgeReplyOutcome(
    val action: String,
    val dispatchId: String?,
    val roomId: String?,
    val roomKey: String?,
    val channelKey: String?,
    val replyText: String?,
    val replyBubbles: List<String>,
    val replyDelayMs: Long,
    val bubbleIntervalMs: Long,
    val keepNotifRecord: Boolean
)

data class BridgeOutboxItem(
    val id: String,
    val roomId: String?,
    val roomKey: String,
    val channelKey: String?,
    val replyBubbles: List<String>,
    val bubbleIntervalMs: Long,
    val keepNotifRecord: Boolean
)

object GeminiReplyService {
    private const val TAG = "GeminiReplyService"
    const val MODE_SMART_AUTO = "smart_auto"
    const val MODEL_FLASH_LITE = "gemini-3.5-flash-lite"
    const val MODEL_GEMMA_4_26B = "gemma-4-26b-a4b-it"
    const val MODEL_GEMMA_4_31B = "gemma-4-31b-it"
    const val MODEL_HYDROGEN = "gemini-4-hydrogen"

    private val STANDALONE_SHORT_TOKENS = setOf(
        "?", "??", "!", "ㅋ", "ㅋㅋ", "ㅋㅋㅋ", "ㅎ", "ㅎㅎ", "ㅠ", "ㅠㅠ",
        "ㅇㅇ", "ㄴㄴ", "ㅇㅈ", "ㅇㅎ", "ㅇㅋ", "ㄹㅇ", "ㄱㄱ", "ㄱ-", ";;",
        "헐", "와", "아", "음", "하..", "응", "어"
    )

    private val HARSH_PROFANITY_REGEXES = listOf(
        Regex("지랄"),
        Regex("자빠졌"),
        Regex("자빠졋"),
        Regex("미친새"),
        Regex("미친놈"),
        Regex("꺼져"),
        Regex("개맞을"),
        Regex("쌉소리"),
        Regex("개소리"),
        Regex("닥쳐"),
        Regex("씨발"),
        Regex("시발"),
        Regex("ㅅㅂ"),
        Regex("병신"),
        Regex("ㅂㅅ"),
        Regex("좆"),
        Regex("개새"),
        Regex("새끼"),
        Regex("새기")
    )

    private val ROUGH_SLANG_REGEXES = listOf(
        Regex("쌉소리"),
        Regex("개소리"),
        Regex("닥쳐"),
        Regex("꺼져"),
        Regex("지랄"),
        Regex("미친"),
        Regex("개웃"),
        Regex("개빡"),
        Regex("개같"),
        Regex("병맛"),
        Regex("존나"),
        Regex("ㅈㄴ")
    )

    private val EUMSEUM_ENDING_REGEX =
        Regex("(?:[임함음됨봄감줌]|ㄹㅇ임|배신임|소리임|거임|건임)[ㅋㅎㅠㅜ?!.~;\\s]*$")

    private fun isFormalRoom(room: RoomConfig): Boolean {
        return Regex("(?:팀장|상사|직장|거래처|고객|교수|선배|존댓말|해요체|합쇼체|정중|비즈니스)")
            .containsMatchIn(room.personaPrompt)
    }

    private fun isPartnerRoom(room: RoomConfig): Boolean {
        return Regex("(?:연인|애인|여친|남친|여자친구|남자친구|자기야|여보|다정|달달|사랑|커플|아내|남편)")
            .containsMatchIn(room.personaPrompt)
    }

    private val CLUELESS_CONFUSION_REGEX =
        Regex("(?:무슨\\s*뜻이야|누구\\s*말하는\\s*거|누구를\\s*말하는|갑자기\\s*누구)")

    private const val HANGUL_BASE = 0xAC00
    private const val HANGUL_END = 0xD7A3

    private data class HangulJamo(val l: Int, val v: Int, val t: Int)

    private fun decomposeHangul(ch: Char): HangulJamo? {
        val code = ch.code
        if (code < HANGUL_BASE || code > HANGUL_END) return null
        val idx = code - HANGUL_BASE
        return HangulJamo(
            l = idx / (21 * 28),
            v = (idx % (21 * 28)) / 28,
            t = idx % 28
        )
    }

    private fun composeHangul(l: Int, v: Int, t: Int): Char =
        (HANGUL_BASE + (l * 21 + v) * 28 + t).toChar()

    private val CODA_BLEED_RULES = mapOf(
        "4_18" to Pair(6, 5),   // ㄴ + ㅎ -> ㄶ + ㄹ (예: 답변했어요 -> 답볂랫어요)
        "8_18" to Pair(15, 5),  // ㄹ + ㅎ -> ㅀ + ㄹ
        "1_9" to Pair(3, 11),   // ㄱ + ㅅ -> ㄳ + ㅇ
        "17_9" to Pair(18, 11), // ㅂ + ㅅ -> ㅄ + ㅇ
        "4_12" to Pair(5, 11),  // ㄴ + ㅈ -> ㄵ + ㅇ
        "8_0" to Pair(9, 11),   // ㄹ + ㄱ -> ㄺ + ㅇ
        "8_6" to Pair(10, 11),  // ㄹ + ㅁ -> ㄻ + ㅇ
        "8_7" to Pair(11, 11)   // ㄹ + ㅂ -> ㄼ + ㅇ
    )

    private val VOWEL_NEIGHBORS = mapOf(
        1 to 5,
        5 to 1,
        4 to 0,
        6 to 2,
        13 to 17,
        17 to 13
    )

    private val ONSET_NEIGHBORS = mapOf(
        0 to 15,
        15 to 0,
        3 to 16,
        16 to 3,
        7 to 17,
        12 to 14,
        18 to 5
    )

    private fun applyTypoToHangulToken(token: String): String? {
        val chars = token.toCharArray()
        val hangulCount = chars.count { decomposeHangul(it) != null }
        if (hangulCount < 2) return null

        val bleedPositions = mutableListOf<Int>()
        for (i in 0 until chars.size - 1) {
            val a = decomposeHangul(chars[i]) ?: continue
            val b = decomposeHangul(chars[i + 1]) ?: continue
            if (CODA_BLEED_RULES.containsKey("${a.t}_${b.l}")) {
                bleedPositions.add(i)
            }
        }
        if (bleedPositions.isNotEmpty() && Math.random() < 0.72) {
            val pos = bleedPositions.random()
            val a = decomposeHangul(chars[pos])!!
            val b = decomposeHangul(chars[pos + 1])!!
            val (newPrevT, newNextL) = CODA_BLEED_RULES["${a.t}_${b.l}"]!!
            val nextT = if (b.t == 20) 19 else b.t
            chars[pos] = composeHangul(a.l, a.v, newPrevT)
            chars[pos + 1] = composeHangul(newNextL, b.v, nextT)
            return String(chars)
        }

        val ssPositions = mutableListOf<Int>()
        for (i in chars.indices) {
            val d = decomposeHangul(chars[i])
            if (d != null && d.t == 20) ssPositions.add(i)
        }
        if (ssPositions.isNotEmpty() && Math.random() < 0.78) {
            val pos = ssPositions.random()
            val d = decomposeHangul(chars[pos])!!
            chars[pos] = composeHangul(d.l, d.v, 19)
            return String(chars)
        }

        if (hangulCount >= 3) {
            val slipPositions = mutableListOf<Int>()
            for (i in 1 until chars.size) {
                val d = decomposeHangul(chars[i]) ?: continue
                if (VOWEL_NEIGHBORS.containsKey(d.v) || ONSET_NEIGHBORS.containsKey(d.l)) {
                    slipPositions.add(i)
                }
            }
            if (slipPositions.isNotEmpty()) {
                val pos = slipPositions.random()
                val d = decomposeHangul(chars[pos])!!
                val altV = VOWEL_NEIGHBORS[d.v]
                val altL = ONSET_NEIGHBORS[d.l]
                val useVowel = altV != null && (altL == null || Math.random() < 0.6)
                chars[pos] = if (useVowel) {
                    composeHangul(d.l, altV!!, d.t)
                } else {
                    composeHangul(altL!!, d.v, d.t)
                }
                return String(chars)
            }
        }
        return null
    }

    fun applyIntentionalKoreanTypos(
        bubbles: List<String>,
        typoLevel: String,
        formalRoom: Boolean,
        incomingSender: String
    ): List<String> {
        if (typoLevel == "none" || formalRoom || bubbles.isEmpty()) return bubbles
        val triggerProb = if (typoLevel == "natural") 0.62 else 0.30
        if (Math.random() > triggerProb) return bubbles

        val totalChars = bubbles.joinToString(" ").trim().length
        val maxEdits = if (typoLevel == "natural" && totalChars >= 16) 2 else 1
        val senderLower = incomingSender.trim().lowercase()
        var editsMade = 0

        return bubbles.map { bubble ->
            if (editsMade >= maxEdits) return@map bubble
            val trimmed = bubble.trim()
            if (trimmed.isEmpty() || trimmed in STANDALONE_SHORT_TOKENS) return@map bubble

            val tokens = bubble.split(Regex("(?<=\\s)|(?=\\s)")).toMutableList()
            val eligible = mutableListOf<Int>()
            for (i in tokens.indices) {
                val tok = tokens[i]
                if (tok.isBlank() || tok in STANDALONE_SHORT_TOKENS) continue
                if (Regex("\\d|[a-zA-Z]|https?:|www\\.").containsMatchIn(tok)) continue
                if (senderLower.length >= 2 && tok.lowercase().contains(senderLower)) continue
                if (tok.count { decomposeHangul(it) != null } >= 2) eligible.add(i)
            }
            if (eligible.isEmpty()) return@map bubble

            for (attempt in 0 until minOf(3, eligible.size)) {
                val pos = eligible.random()
                val mutated = applyTypoToHangulToken(tokens[pos])
                if (mutated != null && mutated != tokens[pos]) {
                    tokens[pos] = mutated
                    editsMade++
                    if (editsMade >= maxEdits) break
                }
            }
            tokens.joinToString("")
        }
    }

    private fun isHarshOrEumseumLine(line: String): Boolean {
        val t = line.trim()
        if (t.isEmpty()) return false
        return HARSH_PROFANITY_REGEXES.any { it.containsMatchIn(t) } ||
            ROUGH_SLANG_REGEXES.any { it.containsMatchIn(t) } ||
            EUMSEUM_ENDING_REGEX.containsMatchIn(t)
    }

    private class QuotaExceededException(message: String) : IllegalStateException(message)

    fun parseReplyBubbles(rawText: String, splitEnabled: Boolean): List<String> {
        val cleaned = rawText.trim('"', '\'', '「', '」', '『', '』').trim()
        if (cleaned.isBlank()) return emptyList()
        if (!splitEnabled) {
            val single = cleaned.replace(Regex("\\r?\\n+"), " ").replace(Regex("\\s{2,}"), " ").trim()
            return if (single.isNotBlank()) listOf(single) else emptyList()
        }
        val rawLines = cleaned.lines()
            .map { line ->
                line.replace(Regex("^\\s*(?:[-*•]|\\d+[.)])\\s+"), "")
                    .trim('"', '\'', '「', '」', '『', '』')
                    .trim()
            }
            .filter { it.isNotBlank() }
            .toMutableList()

        if (rawLines.isEmpty()) return listOf(cleaned)

        val merged = mutableListOf<String>()
        var i = 0
        while (i < rawLines.size) {
            val line = rawLines[i]
            val isBrokenSingle = line.length == 1 && line !in STANDALONE_SHORT_TOKENS
            if (isBrokenSingle) {
                if (i + 1 < rawLines.size && rawLines[i + 1].length <= 2 && rawLines[i + 1] !in STANDALONE_SHORT_TOKENS) {
                    rawLines[i + 1] = "$line${rawLines[i + 1]}"
                    i++
                    continue
                }
                if (merged.isNotEmpty()) {
                    merged[merged.lastIndex] = "${merged.last()} $line".trim()
                    i++
                    continue
                }
            }
            merged.add(line)
            i++
        }

        if (merged.size <= 2) return merged
        if (merged.size == 3 && merged[0] in STANDALONE_SHORT_TOKENS) return merged
        return listOf(merged.first(), merged.drop(1).joinToString(" "))
    }

    private fun normalizeForSim(text: String): String =
        text.lowercase().replace(Regex("[\\s\\n\\r.,!?~'\"`\\-ㄱ-ㅎㅏ-ㅣ]"), "").trim()

    private fun jaccardBigrams(a: String, b: String): Double {
        val ca = a.lowercase().replace(Regex("\\s+"), "")
        val cb = b.lowercase().replace(Regex("\\s+"), "")
        if (ca.isEmpty() || cb.isEmpty()) return 0.0
        val ga = if (ca.length == 1) setOf(ca) else (0 until ca.length - 1).map { ca.substring(it, it + 2) }.toSet()
        val gb = if (cb.length == 1) setOf(cb) else (0 until cb.length - 1).map { cb.substring(it, it + 2) }.toSet()
        val intersection = ga.count { it in gb }
        val union = ga.size + gb.size - intersection
        return if (union == 0) 0.0 else intersection.toDouble() / union.toDouble()
    }

    private fun extractRecentOutgoingTurns(contextMessages: List<ChatEntry>): List<String> {
        val turns = mutableListOf<String>()
        val buf = mutableListOf<String>()
        for (msg in contextMessages) {
            if (msg.direction == "outgoing") {
                buf.add(msg.content.trim())
            } else if (buf.isNotEmpty()) {
                turns.add(buf.joinToString("\n"))
                buf.clear()
            }
        }
        if (buf.isNotEmpty()) turns.add(buf.joinToString("\n"))
        return turns.takeLast(6)
    }

    private fun detectReplyIssue(
        bubbles: List<String>,
        recentOutgoingTurns: List<String>,
        partnerRoom: Boolean
    ): String? {
        val joined = bubbles.joinToString(" ").trim()
        if (joined.isBlank()) return "빈 응답"
        if (partnerRoom) {
            if (HARSH_PROFANITY_REGEXES.any { it.containsMatchIn(joined) } ||
                ROUGH_SLANG_REGEXES.any { it.containsMatchIn(joined) }
            ) {
                return "연인/다정 대화방이므로 거친 표현('쌉소리', '개소리', 욕설 등)을 빼고 다정하고 부드러운 말투로 다시 작성하세요."
            }
            if (bubbles.any { EUMSEUM_ENDING_REGEX.containsMatchIn(it.trim()) }) {
                return "연인 대화방이므로 친구끼리 쓰는 '~임/~함' 음슴체 대신 다정한 구어체 반말(~해, ~야, ~네, ~다..)로 다시 작성하세요."
            }
        } else if (HARSH_PROFANITY_REGEXES.any { it.containsMatchIn(joined) }) {
            return "과한 욕설/비속어가 포함되었습니다. 거친 표현을 빼고 자연스러운 일상 반말로 다시 작성하세요."
        }
        if (CLUELESS_CONFUSION_REGEX.containsMatchIn(joined)) {
            return "주어가 생략된 말을 못 알아듣고 '누구?'/'무슨 뜻?'으로 되묻지 말고, 맥락상 자연스럽게 받아치세요."
        }
        if (recentOutgoingTurns.isNotEmpty()) {
            val recent4 = recentOutgoingTurns.takeLast(4)
            val candNorm = normalizeForSim(joined)
            for (prev in recent4) {
                val prevNorm = normalizeForSim(prev)
                if (candNorm.isNotEmpty() && prevNorm.isNotEmpty() && candNorm == prevNorm) {
                    return "직전 답장(\"${prev.replace("\n", " / ")}\")과 똑같습니다. 완전히 다른 말과 반응으로 새로 답장하세요."
                }
                if (candNorm.length >= 3 && jaccardBigrams(joined, prev) >= 0.55) {
                    return "최근 답장(\"${prev.replace("\n", " / ")}\")과 표현이 너무 비슷합니다. 겹치는 단어를 피하고 새로운 내용으로 답장하세요."
                }
            }
            if (joined.contains("ㄱ-") && recentOutgoingTurns.takeLast(2).any { it.contains("ㄱ-") }) {
                return "직전 답장에 이미 \"ㄱ-\"을 썼습니다. \"ㄱ-\"을 제거하고 다른 말투로 답장하세요."
            }
        }
        return null
    }

    fun generateReply(
        room: RoomConfig,
        contextMessages: List<ChatEntry>,
        incomingSender: String,
        incomingText: String,
        globalGuardrails: String,
        extraHint: String? = null,
        modelName: String = MODE_SMART_AUTO,
        toneProfile: ToneProfileConfig? = null,
        myStatusNote: String = ""
    ): String {
        val keys = getAvailableKeys()
        val recentOutgoingTurns = extractRecentOutgoingTurns(contextMessages)
        val partnerRoom = isPartnerRoom(room)

        val roomTypeGuide = if (room.roomType == "group") {
            "이 대화방은 여러 명이 참여하는 카카오톡 단톡방(\"${room.displayName}\")입니다. 발신자(\"$incomingSender\")에게 자연스럽게 호응하되, 가벼운 한탄·혼잣말에는 장황하게 묻지 말고 방 페르소나와 내 말투에 맞는 짧은 공감 한 마디만 얹어도 좋습니다."
        } else {
            "이 대화방은 \"${room.displayName}\"님과의 1:1 카카오톡 대화입니다."
        }

        val ellipsisGuide = """
            [주어 생략·무맥락 발화 추론 규칙]
            - 한국어 카톡에서는 주어·목적어를 생략하고 바로 감탄·평가·상태를 말합니다. 직전에 제3자를 언급하던 중이 아니라면 1:1/연인 방에서 갑작스러운 외모 칭찬·평가(예: "개잘생김", "귀엽네")의 주어는 기본적으로 '나(사용자 본인)'로 추론해 자연스럽게 받아치세요.
            - 맥락을 못 알아듣고 "누구?", "누구 말하는 거야?", "무슨 뜻이야?"처럼 엉뚱하게 되묻지 마세요.
        """.trimIndent()

        val typoLevel = toneProfile?.typoLevel ?: "none"
        val toneBlock = buildToneInstructionBlock(toneProfile, partnerRoom)
        val splitRuleBlock = if (room.splitReplyEnabled) {
            """
            [연속 말풍선 나누기 규칙]
            실제 카카오톡처럼 한 번에 길게 쓰지 말고, 말의 호흡에 따라 1~2개(최대 3개)의 짧은 말풍선으로 나눠 작성하세요. 한 단어를 글자 단위로 쪼개지 마세요.
            - 예시 1) 상대: "이거 개재밌지않나?" →
            ?
            음 그정둔가
            - 예시 2) 상대: "오늘 7시에 만날래?" →
            오 좋지 ㅋㅋ
            7시에 어디서 볼까
            - 예시 3) 단답이 자연스러운 경우("ㅇㅇ 알겠어") → 1줄만 출력
            각 말풍선은 줄바꿈(\n)으로만 구분하고 번호나 불릿을 붙이지 마세요.
            """.trimIndent()
        } else {
            "[답장 형식]\n줄바꿈으로 여러 말풍선을 나누지 말고 하나의 자연스러운 메시지로만 작성하세요."
        }

        val moderationBlock = buildString {
            appendLine("[말투 밸런스 및 품질 가드레일]")
            if (partnerRoom) {
                appendLine("- [연인/다정 대화방 최우선 규칙] '쌉소리', '개소리', 욕설 등 거친 표현 및 친구끼리 쓰는 '~임/~함/ㄹㅇ임' 음슴체 금지. 다정하고 부드러운 반말(~해, ~야, ~네, ~다.., ㅎ;, ㅠㅠ)로 답하세요.")
            }
            appendLine("- [AI 말투 금지] '그렇구나!', '좋은 생각이야', '재밌어 보이네', '무슨 뜻이야', '흥미롭네', '어떻게 생각해', '언제든지 말해' 같은 AI 챗봇식 공감·설명조 절대 금지. 실제 사람처럼 짧고 툭 던지듯 답하세요.")
            appendLine("- [욕설 절제] 쌉소리, 개소리, 지랄, 꺼져, 미친, ㅅㅂ 같은 비속어·욕설은 절대 쓰지 말고, 자연스러운 일상 말투로 답하세요.")
            appendLine("- [기호 절제] 'ㄱ-'은 10번 중 1번 이하로만 쓰고 직전 답장에 썼다면 연속 사용 금지. 'ㅋㅋ'만 도배하지 마세요.")
            appendLine("- [적당한 줄바꿈] 보통 1~2줄로 작성하고 한 단어를 글자마다 쪼개지 마세요.")
            if (typoLevel != "none") {
                appendLine("- [자연스러운 구어체 표기] 격식 차리는 맞춤법 교정에 얽매이지 말고 손 가는 대로 편하게 친 카톡 느낌을 살리세요.")
            }
            if (recentOutgoingTurns.isNotEmpty()) {
                val recentPreview = recentOutgoingTurns.takeLast(4).joinToString(", ") { "\"${it.replace("\n", " / ")}\"" }
                appendLine("- [반복 금지 — 최우선] 최근 이미 보낸 답장($recentPreview)과 같은 표현·어미·'ㄱ-'을 절대 재사용하지 마세요.")
            }
        }.trim()

        fun buildSys(retryHint: String? = null): String = buildString {
            appendLine("당신은 사용자의 카카오톡 답장을 대신 작성하는 AI 비서입니다.")
            appendLine(roomTypeGuide)
            appendLine("\n$ellipsisGuide")
            appendLine("\n[대화방 페르소나 및 관계 지침]\n${room.personaPrompt}")
            if (toneBlock.isNotBlank()) {
                appendLine("\n$toneBlock")
                appendLine(
                    "\n[말투 적용 우선순위]\n대화 내용과 예의 수준은 대화방 페르소나를 따르되, 문장 끝맺음·어투·추임새·호흡은 [학습된 내 실제 말투 스타일]과 예시를 참고해 자연스럽게 작성하세요."
                )
            }
            appendLine("\n$moderationBlock")
            if (myStatusNote.isNotBlank()) {
                appendLine("\n[현재 내 상태 및 일정 메모]\n${myStatusNote.trim()}")
            }
            appendLine("\n[전역 안전 규칙]\n$globalGuardrails")
            appendLine("\n$splitRuleBlock")
            if (!extraHint.isNullOrBlank()) {
                appendLine("\n[사용자 추가 요청]\n$extraHint")
            }
            if (!retryHint.isNullOrBlank()) {
                appendLine("\n[재작성 필수 지침]\n$retryHint")
            }
            append("\n출력 형식: 따옴표나 부가 설명 없이 바로 전송할 순수 카톡 답장 텍스트만 출력하세요.")
        }

        val historyBlock = if (contextMessages.isEmpty()) {
            "[최근 대화 맥락 없음]"
        } else {
            val lines = contextMessages.takeLast(room.contextWindow).joinToString("\n") { m ->
                val who = if (m.direction == "outgoing") "나" else m.senderName
                "[$who]: ${m.content}"
            }
            "[최근 대화 맥락 (${contextMessages.size}건)]\n$lines"
        }

        val userPrompt =
            "$historyBlock\n\n[방금 도착한 새 메시지]\n[$incomingSender]: $incomingText\n\n위 문맥과 학습된 말투에 맞는 자연스럽고 새로운 답장을 작성하세요. 직전 내 답장을 반복하지 마세요."

        val raw = runWithFallback(
            keys = keys,
            modelName = modelName,
            systemInstruction = buildSys(),
            userPrompt = userPrompt
        )
        var bubbles = parseReplyBubbles(raw, room.splitReplyEnabled)
        val issue = detectReplyIssue(bubbles, recentOutgoingTurns, partnerRoom)
        if (issue != null) {
            val retryRaw = runWithFallback(
                keys = keys,
                modelName = modelName,
                systemInstruction = buildSys(issue),
                userPrompt = "$userPrompt\n\n(방금 초안 \"${bubbles.joinToString(" / ")}\" 반려 사유: $issue)"
            )
            val retryBubbles = parseReplyBubbles(retryRaw, room.splitReplyEnabled)
            if (retryBubbles.isNotEmpty()) {
                bubbles = retryBubbles
            }
        }
        val finalBubbles = applyIntentionalKoreanTypos(
            bubbles = bubbles,
            typoLevel = typoLevel,
            formalRoom = isFormalRoom(room),
            incomingSender = incomingSender
        )
        return finalBubbles.joinToString("\n")
    }

    fun analyzeToneSamples(
        profileName: String,
        sampleMessages: List<String>,
        modelName: String = MODE_SMART_AUTO
    ): String {
        val cleanSamples = sampleMessages.map { it.trim() }.filter { it.isNotEmpty() }.take(50)
        require(cleanSamples.size >= 2) {
            "말투를 분석하려면 본인이 보낸 카톡 문장을 최소 2줄 이상 입력해 주세요."
        }
        val keys = getAvailableKeys()

        val systemInstruction =
            "당신은 한국어 메신저 말투(종결어미, ㅋㅋ/ㅎㅎ 빈도, 띄어쓰기, 구어체, 문장 길이, 문장부호)를 정밀 분석해 과장이나 반복 없이 AI가 자연스럽게 복제할 수 있는 말투 지침을 작성하는 전문가입니다."

        val userPrompt = buildString {
            appendLine("말투 프로필 이름: $profileName")
            appendLine("[사용자가 실제로 보낸 카톡 문장 샘플 (${cleanSamples.size}개)]")
            cleanSamples.forEachIndexed { index, s ->
                appendLine("${index + 1}. $s")
            }
            appendLine()
            append(
                "위 문장들을 분석해서 (1) 자주 쓰는 종결어미/높임·반말 패턴, (2) ㅋㅋ/ㅎㅎ/물결(~)/느낌표 습관, (3) 문장 길이와 호흡, (4) 대표적인 말버릇을 포함해 답장 생성 AI가 그대로 따라 쓸 수 있는 4~6문장의 구체적인 한국어 말투 모방 지침만 출력하세요. 특정 욕설이나 기호를 매번 반복하도록 쓰지 마세요."
            )
        }

        return runWithFallback(
            keys = keys,
            modelName = modelName,
            systemInstruction = systemInstruction,
            userPrompt = userPrompt
        )
    }

    private fun buildCompactStyleFingerprint(examples: List<String>): String {
        if (examples.size < 3) return ""
        val lengths = examples.map { it.length }.sorted()
        val medianLen = lengths[lengths.size / 2]
        val kkPct = (examples.count { it.contains('ㅋ') } * 100) / examples.size
        val exclaimPct = (examples.count { it.contains('!') } * 100) / examples.size
        val periodPct = (examples.count { it.endsWith(".") } * 100) / examples.size
        val politeRegex = Regex("(?:요|습니다|입니다|세요|해요|군요|네요)[.!?~\\s]*$")
        val politePct = (examples.count { politeRegex.containsMatchIn(it) } * 100) / examples.size
        val registerLabel = when {
            politePct < 15 -> "반말 위주 (존댓말 섞지 말 것)"
            politePct >= 50 -> "존댓말 위주"
            else -> "반말/존댓말 혼합"
        }
        return buildString {
            appendLine("[실측 문체 지문 (${examples.size}개 샘플)]")
            appendLine("- 화법: $registerLabel · 말풍선 중앙 길이 ${medianLen}자 · ㅋㅋ ${kkPct}% · 느낌표 ${exclaimPct}% · 마침표 끝맺음 ${periodPct}%")
            if (exclaimPct <= 5) appendLine("- 금지: 느낌표(!) 남발 금지")
            if (periodPct <= 5) appendLine("- 금지: 문장 끝 마침표(.) 금지")
        }.trim()
    }

    private fun buildToneInstructionBlock(
        toneProfile: ToneProfileConfig?,
        partnerRoom: Boolean = false
    ): String {
        if (toneProfile == null) return ""
        val parts = mutableListOf<String>()
        if (toneProfile.styleSummary.isNotBlank()) {
            parts.add("[학습된 내 실제 말투 스타일: \"${toneProfile.name}\"]\n${toneProfile.styleSummary.trim()}")
        }
        val rawPool = toneProfile.sampleMessages.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        val filteredPool = if (partnerRoom) rawPool.filterNot { isHarshOrEumseumLine(it) } else rawPool
        val cleanPool = if (filteredPool.size >= 3) filteredPool else rawPool
        val fingerprint = buildCompactStyleFingerprint(cleanPool)
        if (fingerprint.isNotBlank()) {
            parts.add(fingerprint)
        }
        val step = maxOf(1, cleanPool.size / 20)
        val examples = cleanPool.filterIndexed { idx, _ -> idx % step == 0 }.take(20)
        if (examples.isNotEmpty()) {
            val numbered = examples.mapIndexed { idx, line -> "${idx + 1}. $line" }.joinToString("\n")
            parts.add(
                "[내가 실제로 보낸 카톡 문장 예시 (${examples.size}개) — 어미와 표기 습관만 참고하고 같은 문장을 반복하지 마세요]\n$numbered"
            )
        }
        return parts.joinToString("\n\n")
    }

    private fun getAvailableKeys(): List<String> {
        val primaryKey = BuildConfig.GEMINI_API_KEY.trim()
        val backupKey = BuildConfig.GEMINI_API_KEY_BACKUP.trim()
        val keys = listOf(primaryKey, backupKey).filter { it.isNotEmpty() && !it.startsWith("여기에_") }
        require(keys.isNotEmpty()) {
            "local.properties에 GEMINI_API_KEY를 입력한 뒤 앱을 다시 빌드해 주세요."
        }
        return keys
    }

    fun testModelConnection(modelName: String): String {
        val keys = getAvailableKeys()
        return runWithFallback(
            keys = keys,
            modelName = modelName,
            systemInstruction = "당신은 한국어 카톡 답장 테스트 비서입니다. 한 문장으로 짧게 답하세요.",
            userPrompt = "연결 테스트입니다. '정상 작동 중입니다'라고 짧게 답해주세요."
        )
    }

    private fun runWithFallback(
        keys: List<String>,
        modelName: String,
        systemInstruction: String,
        userPrompt: String
    ): String {
        val candidateModels = when (modelName) {
            MODEL_HYDROGEN -> listOf(MODEL_HYDROGEN, MODEL_FLASH_LITE, MODEL_GEMMA_4_26B)
            MODEL_FLASH_LITE -> listOf(MODEL_FLASH_LITE, MODEL_GEMMA_4_26B, MODEL_GEMMA_4_31B)
            MODEL_GEMMA_4_26B -> listOf(MODEL_GEMMA_4_26B, MODEL_GEMMA_4_31B)
            MODEL_GEMMA_4_31B -> listOf(MODEL_GEMMA_4_31B, MODEL_GEMMA_4_26B)
            else -> listOf(MODEL_FLASH_LITE, MODEL_GEMMA_4_26B, MODEL_GEMMA_4_31B)
        }

        var lastError: Exception? = null
        for (model in candidateModels) {
            for (apiKey in keys) {
                try {
                    return callModel(
                        model = model,
                        apiKey = apiKey,
                        systemInstruction = systemInstruction,
                        userPrompt = userPrompt,
                        includeThinkingConfig = true
                    )
                } catch (q: QuotaExceededException) {
                    Log.w(TAG, "Quota exceeded on $model, trying fallback...")
                    lastError = q
                } catch (e: Exception) {
                    val msg = e.message.orEmpty()
                    Log.w(TAG, "Error calling $model: $msg")
                    if (msg.contains("400") && (msg.contains("thinking", ignoreCase = true) || msg.contains("generationConfig", ignoreCase = true))) {
                        try {
                            return callModel(
                                model = model,
                                apiKey = apiKey,
                                systemInstruction = systemInstruction,
                                userPrompt = userPrompt,
                                includeThinkingConfig = false
                            )
                        } catch (retryErr: Exception) {
                            lastError = retryErr
                        }
                    } else {
                        lastError = e
                    }
                    val retryNextModel = msg.contains("404") ||
                        msg.contains("NOT_FOUND") ||
                        msg.contains("503") ||
                        msg.contains("UNAVAILABLE") ||
                        msg.contains("timeout", ignoreCase = true)
                    if (!retryNextModel) {
                        throw lastError ?: e
                    }
                }
            }
        }

        throw lastError ?: IllegalStateException("사용 가능한 모델의 무료 할당량을 모두 사용했습니다.")
    }

    private fun callModel(
        model: String,
        apiKey: String,
        systemInstruction: String,
        userPrompt: String,
        includeThinkingConfig: Boolean
    ): String {
        val endpoint = "https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent"
        val isGemma = model.startsWith("gemma-")

        val bodyJson = JSONObject().apply {
            if (isGemma) {
                val combinedPrompt = "[지침]\n$systemInstruction\n\n$userPrompt"
                put(
                    "contents",
                    JSONArray().put(
                        JSONObject()
                            .put("role", "user")
                            .put("parts", JSONArray().put(JSONObject().put("text", combinedPrompt)))
                    )
                )
                if (includeThinkingConfig && model.startsWith("gemma-4")) {
                    put(
                        "generationConfig",
                        JSONObject().put(
                            "thinkingConfig",
                            JSONObject().put("thinkingLevel", "MINIMAL")
                        )
                    )
                }
            } else {
                put(
                    "systemInstruction",
                    JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemInstruction)))
                )
                put(
                    "contents",
                    JSONArray().put(
                        JSONObject()
                            .put("role", "user")
                            .put("parts", JSONArray().put(JSONObject().put("text", userPrompt)))
                    )
                )
                if (includeThinkingConfig && model == MODEL_HYDROGEN) {
                    put(
                        "generationConfig",
                        JSONObject().put(
                            "thinkingConfig",
                            JSONObject().put("thinkingLevel", "LOW")
                        )
                    )
                }
            }
        }

        val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 10000
            readTimeout = 30000
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            setRequestProperty("x-goog-api-key", apiKey)
        }

        return try {
            conn.outputStream.use { it.write(bodyJson.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code == 429) {
                throw QuotaExceededException("할당량 한도 도달 ($model)")
            }
            if (code !in 200..299) {
                throw IllegalStateException("Gemini API 오류 ($code, $model): $raw")
            }
            val parsed = JSONObject(raw)
            val parts = parsed
                .optJSONArray("candidates")
                ?.optJSONObject(0)
                ?.optJSONObject("content")
                ?.optJSONArray("parts")

            val outputChunks = mutableListOf<String>()
            if (parts != null) {
                for (i in 0 until parts.length()) {
                    val part = parts.optJSONObject(i) ?: continue
                    if (part.optBoolean("thought", false)) continue
                    val partText = part.optString("text", "")
                    if (partText.isNotBlank()) {
                        outputChunks.add(partText)
                    }
                }
            }

            val rawCombined = outputChunks.joinToString("\n").trim()
            val text = rawCombined
                .replace(Regex("<\\|channel>thought[\\s\\S]*?<channel\\|>"), "")
                .replace(Regex("<thought>[\\s\\S]*?</thought>"), "")
                .trim()

            if (text.isBlank()) {
                throw IllegalStateException("AI($model)가 빈 응답을 반환했습니다.")
            }
            text.trim('"', '\'', '「', '」')
        } finally {
            conn.disconnect()
        }
    }

    fun callTalkRelayBridge(
        roomKey: String,
        channelKey: String?,
        senderName: String,
        messageText: String,
        isGroupChat: Boolean,
        allowAutoRegister: Boolean = true
    ): BridgeReplyOutcome {
        val serverUrl = BuildConfig.SERVER_URL.trim().trimEnd('/')
        val token = BuildConfig.BRIDGE_TOKEN.trim()
        require(serverUrl.isNotEmpty() && token.isNotEmpty()) {
            "서버 연동 모드를 사용하려면 local.properties에 TALKRELAY_SERVER_URL과 TALKRELAY_BRIDGE_TOKEN을 설정해 주세요."
        }

        val cleanChannel = channelKey?.trim()?.takeIf { it.isNotEmpty() }
        val payload = JSONObject().apply {
            put("roomKey", roomKey)
            if (cleanChannel != null) {
                put("channelKey", cleanChannel)
            }
            put("senderName", senderName)
            put("messageText", messageText)
            put("isGroupChat", isGroupChat)
            put("allowAutoRegister", allowAutoRegister)
            put("asyncMode", true)
        }

        val conn = (URL("$serverUrl/api/kakao/incoming").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 8000
            readTimeout = 35000
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("X-TalkRelay-Async", "1")
            setRequestProperty("Connection", "close")
        }

        val initialJson = try {
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val raw = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
            if (code !in 200..299) {
                throw IllegalStateException("브릿지 서버 오류 ($code): $raw")
            }
            JSONObject(raw)
        } finally {
            conn.disconnect()
        }

        val finalJson = if (initialJson.optString("action") == "processing") {
            val jobId = initialJson.optString("jobId", "").trim()
            val pollAfterMs = initialJson.optLong("pollAfterMs", 650L).coerceIn(400L, 1500L)
            if (jobId.isNotEmpty()) {
                pollBridgeJob(serverUrl, token, jobId, pollAfterMs)
            } else {
                initialJson
            }
        } else {
            initialJson
        }

        return parseBridgeOutcomeJson(finalJson)
    }

    private fun pollBridgeJob(
        serverUrl: String,
        token: String,
        jobId: String,
        pollIntervalMs: Long
    ): JSONObject {
        val encodedId = URLEncoder.encode(jobId, "UTF-8")
        val deadlineMs = System.currentTimeMillis() + 75_000L
        var consecutiveErrors = 0

        Thread.sleep(pollIntervalMs)

        while (System.currentTimeMillis() < deadlineMs) {
            val conn = (URL("$serverUrl/api/kakao/jobs/$encodedId").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10000
                readTimeout = 12000
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Connection", "close")
            }

            try {
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val raw = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
                if (code == 502 || code == 503 || code == 504) {
                    consecutiveErrors++
                    if (consecutiveErrors >= 4) {
                        throw IllegalStateException("브릿지 서버 오류 ($code): $raw")
                    }
                } else if (code !in 200..299) {
                    throw IllegalStateException("브릿지 서버 오류 ($code): $raw")
                } else {
                    val json = JSONObject(raw)
                    consecutiveErrors = 0
                    val status = json.optString("status", "")
                    val action = json.optString("action", "")
                    if (status != "processing" && action != "processing") {
                        return json
                    }
                }
            } catch (e: IOException) {
                consecutiveErrors++
                if (consecutiveErrors >= 4) {
                    throw e
                }
            } finally {
                conn.disconnect()
            }

            Thread.sleep(pollIntervalMs)
        }

        throw IllegalStateException("브릿지 응답 대기 시간이 초과되었습니다.")
    }

    private fun parseBridgeOutcomeJson(json: JSONObject): BridgeReplyOutcome {
        val action = json.optString("action", "ignore")
        val dispatchId = json.optString("dispatchId", "").trim().takeIf { it.isNotEmpty() }
        val resolvedRoomId = json.optString("roomId", "").trim().takeIf { it.isNotEmpty() }
        val resolvedRoomKey = json.optString("roomKey", "").trim().takeIf { it.isNotEmpty() }
        val resolvedChannelKey = json.optString("channelKey", "").trim().takeIf { it.isNotEmpty() }
        val reply = if (json.has("replyText")) json.optString("replyText") else null
        val bubblesJson = json.optJSONArray("replyBubbles")
        val bubbles = if (bubblesJson != null) {
            buildList {
                for (i in 0 until bubblesJson.length()) {
                    val b = bubblesJson.optString(i, "").trim()
                    if (b.isNotEmpty()) add(b)
                }
            }
        } else if (!reply.isNullOrBlank()) {
            parseReplyBubbles(reply, true)
        } else {
            emptyList()
        }
        return BridgeReplyOutcome(
            action = action,
            dispatchId = dispatchId,
            roomId = resolvedRoomId,
            roomKey = resolvedRoomKey,
            channelKey = resolvedChannelKey,
            replyText = reply,
            replyBubbles = bubbles,
            replyDelayMs = json.optLong("replyDelayMs", 0L),
            bubbleIntervalMs = json.optLong("bubbleIntervalMs", 1200L),
            keepNotifRecord = json.optBoolean("keepNotifRecord", true)
        )
    }

    fun fetchBridgeOutbox(): List<BridgeOutboxItem> {
        val serverUrl = BuildConfig.SERVER_URL.trim().trimEnd('/')
        val token = BuildConfig.BRIDGE_TOKEN.trim()
        if (serverUrl.isEmpty() || token.isEmpty()) return emptyList()

        val conn = (URL("$serverUrl/api/kakao/outbox").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 6000
            readTimeout = 8000
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Connection", "close")
        }

        return try {
            if (conn.responseCode !in 200..299) return emptyList()
            val raw = conn.inputStream?.bufferedReader()?.use { it.readText() }.orEmpty()
            val items = JSONObject(raw).optJSONArray("items") ?: return emptyList()
            buildList {
                for (i in 0 until items.length()) {
                    val obj = items.optJSONObject(i) ?: continue
                    val id = obj.optString("id", "").trim()
                    val roomKey = obj.optString("roomKey", "").trim()
                    if (id.isEmpty() || roomKey.isEmpty()) continue
                    val roomId = obj.optString("roomId", "").trim().takeIf { it.isNotEmpty() }
                    val channelKey = obj.optString("channelKey", "").trim().takeIf { it.isNotEmpty() }
                    val bubblesJson = obj.optJSONArray("replyBubbles")
                    val replyText = obj.optString("replyText", "")
                    val bubbles = if (bubblesJson != null) {
                        buildList {
                            for (j in 0 until bubblesJson.length()) {
                                val b = bubblesJson.optString(j, "").trim()
                                if (b.isNotEmpty()) add(b)
                            }
                        }
                    } else if (replyText.isNotBlank()) {
                        parseReplyBubbles(replyText, true)
                    } else {
                        emptyList()
                    }
                    if (bubbles.isNotEmpty()) {
                        add(
                            BridgeOutboxItem(
                                id = id,
                                roomId = roomId,
                                roomKey = roomKey,
                                channelKey = channelKey,
                                replyBubbles = bubbles,
                                bubbleIntervalMs = obj.optLong("bubbleIntervalMs", 1200L),
                                keepNotifRecord = obj.optBoolean("keepNotifRecord", true)
                            )
                        )
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    fun ackBridgeDispatch(dispatchId: String, sentCount: Int, errorReason: String? = null): Boolean {
        val serverUrl = BuildConfig.SERVER_URL.trim().trimEnd('/')
        val token = BuildConfig.BRIDGE_TOKEN.trim()
        if (serverUrl.isEmpty() || token.isEmpty() || dispatchId.isBlank()) return false

        val encodedId = URLEncoder.encode(dispatchId, "UTF-8")
        val payload = JSONObject().apply {
            put("sentCount", sentCount)
            if (!errorReason.isNullOrBlank()) {
                put("errorReason", errorReason)
            }
        }
        val conn = (URL("$serverUrl/api/kakao/dispatch/$encodedId/ack").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 8000
            readTimeout = 10000
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Connection", "close")
        }

        return try {
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            conn.responseCode in 200..299
        } finally {
            conn.disconnect()
        }
    }

    fun ackBridgeOutbox(id: String, sentCount: Int = 1, errorReason: String? = null): Boolean {
        val serverUrl = BuildConfig.SERVER_URL.trim().trimEnd('/')
        val token = BuildConfig.BRIDGE_TOKEN.trim()
        if (serverUrl.isEmpty() || token.isEmpty() || id.isBlank()) return false

        val encodedId = URLEncoder.encode(id, "UTF-8")
        val payload = JSONObject().apply {
            put("sentCount", sentCount)
            if (!errorReason.isNullOrBlank()) {
                put("errorReason", errorReason)
            }
        }
        val conn = (URL("$serverUrl/api/kakao/outbox/$encodedId/ack").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 8000
            readTimeout = 10000
            setRequestProperty("Content-Type", "application/json; charset=UTF-8")
            setRequestProperty("Authorization", "Bearer $token")
            setRequestProperty("Connection", "close")
        }

        return try {
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            conn.responseCode in 200..299
        } finally {
            conn.disconnect()
        }
    }
}
