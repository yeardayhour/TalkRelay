package com.talkrelay.android

import android.Manifest
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.content.ClipData
import android.content.ClipboardManager
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.google.android.material.switchmaterial.SwitchMaterial
import com.google.android.material.tabs.TabLayout
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

class MainActivity : AppCompatActivity() {

    private lateinit var store: LocalStore
    private lateinit var contentContainer: LinearLayout
    private lateinit var mainScroll: ScrollView
    private lateinit var tabLayout: TabLayout
    private lateinit var statusBannerText: TextView
    private lateinit var masterSwitch: SwitchMaterial
    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var currentTabIndex = 0

    // State for My Tone editor inside "내 말투" tab
    private var editingToneId: String? = null
    private var toneNameDraft: String = "내 평소 말투"
    private var toneSamplesDraft: String = ""
    private var toneSummaryDraft: String = ""
    private var toneIsDefaultDraft: Boolean = true
    private var toneTypoLevelDraft: String = "none"

    private val updateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            renderCurrentTab()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Android 15 Edge-to-Edge 대응: 상단 알림바(Status Bar) 및 하단 내비게이션 바가 앱 화면과 겹치지 않도록 안전 여백(WindowInsets) 적용
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = true
            isAppearanceLightNavigationBars = true
        }

        store = LocalStore(this)
        store.listToneProfiles().firstOrNull()?.let { first ->
            loadToneIntoDraft(first)
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F8FAFC"))
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(dp(20), dp(14), dp(20), dp(12))
            setBackgroundColor(Color.WHITE)
            gravity = Gravity.CENTER_VERTICAL
        }

        val titleView = TextView(this).apply {
            text = "TalkRelay"
            textSize = 20f
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }

        val addRoomBtn = createStyledButton("+ 새 대화방", isPrimary = true) {
            showRoomEditorDialog(null)
        }

        header.addView(titleView)
        header.addView(addRoomBtn)

        val powerBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(6), dp(20), dp(8))
            setBackgroundColor(Color.WHITE)
        }
        statusBannerText = TextView(this).apply {
            textSize = 12f
            setTypeface(typeface, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        masterSwitch = SwitchMaterial(this).apply {
            isChecked = store.isAppEnabled()
            setOnCheckedChangeListener { _, isChecked ->
                store.setAppEnabled(isChecked)
                updatePowerBannerUi()
                if (currentTabIndex == 3) {
                    renderCurrentTab()
                }
            }
        }
        powerBar.addView(statusBannerText)
        powerBar.addView(masterSwitch)
        updatePowerBannerUi()

        tabLayout = TabLayout(this).apply {
            setBackgroundColor(Color.WHITE)
            tabMode = TabLayout.MODE_SCROLLABLE
            setSelectedTabIndicatorColor(Color.parseColor("#0F172A"))
            setTabTextColors(Color.parseColor("#64748B"), Color.parseColor("#0F172A"))
            addTab(newTab().setText("승인 대기함"))
            addTab(newTab().setText("대화방 페르소나"))
            addTab(newTab().setText("내 말투 학습"))
            addTab(newTab().setText("권한 및 설정"))
            addOnTabSelectedListener(object : TabLayout.OnTabSelectedListener {
                override fun onTabSelected(tab: TabLayout.Tab) {
                    currentTabIndex = tab.position
                    renderCurrentTab()
                }
                override fun onTabUnselected(tab: TabLayout.Tab) = Unit
                override fun onTabReselected(tab: TabLayout.Tab) = Unit
            })
        }

        val divider = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
            setBackgroundColor(Color.parseColor("#E2E8F0"))
        }

        mainScroll = ScrollView(this).apply {
            clipToPadding = false
            isFillViewport = true
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }

        contentContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(28))
        }
        mainScroll.addView(contentContainer)

        root.addView(header)
        root.addView(powerBar)
        root.addView(tabLayout)
        root.addView(divider)
        root.addView(mainScroll)
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { _, windowInsets ->
            val bars = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            header.setPadding(
                dp(20) + bars.left,
                bars.top + dp(12),
                dp(20) + bars.right,
                dp(6)
            )
            powerBar.setPadding(
                dp(20) + bars.left,
                dp(4),
                dp(20) + bars.right,
                dp(6)
            )
            tabLayout.setPadding(bars.left, 0, bars.right, 0)
            // 키보드(IME)가 올라오면 root 하단에 키보드 높이만큼 여백을 주어 ScrollView가 줄어들고 입력창이 화면 위로 올라오도록 함
            root.setPadding(0, 0, 0, ime.bottom)
            val scrollBottomPad = if (ime.bottom > 0) dp(24) else dp(28) + bars.bottom
            contentContainer.setPadding(
                dp(16) + bars.left,
                dp(16),
                dp(16) + bars.right,
                scrollBottomPad
            )
            windowInsets
        }
        ViewCompat.requestApplyInsets(root)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        val filter = IntentFilter(KakaoNotificationListener.ACTION_DATA_UPDATED)
        ContextCompat.registerReceiver(this, updateReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onResume() {
        super.onResume()
        renderCurrentTab()
    }

    override fun onStop() {
        super.onStop()
        unregisterReceiver(updateReceiver)
    }

    override fun onDestroy() {
        super.onDestroy()
        uiScope.cancel()
    }

    private fun loadToneIntoDraft(profile: ToneProfileConfig) {
        editingToneId = profile.id
        toneNameDraft = profile.name
        toneSamplesDraft = profile.sampleMessages.joinToString("\n")
        toneSummaryDraft = profile.styleSummary
        toneIsDefaultDraft = profile.isDefault
        toneTypoLevelDraft = profile.typoLevel
    }

    private fun updatePowerBannerUi() {
        val enabled = store.isAppEnabled()
        if (::masterSwitch.isInitialized && masterSwitch.isChecked != enabled) {
            masterSwitch.isChecked = enabled
        }
        if (::statusBannerText.isInitialized) {
            if (enabled) {
                statusBannerText.text = "● AI 비서 동작 중 (카톡 알림 감지 활성)"
                statusBannerText.setTextColor(Color.parseColor("#047857"))
            } else {
                statusBannerText.text = "⏸ 일시정지됨 (카톡 알림 감지 중단)"
                statusBannerText.setTextColor(Color.parseColor("#B45309"))
            }
        }
    }

    private fun shortModelLabel(model: String): String = when (model) {
        GeminiReplyService.MODEL_FLASH_LITE -> "Flash-Lite"
        GeminiReplyService.MODEL_GEMMA_4_26B -> "Gemma 4 (26B)"
        GeminiReplyService.MODEL_GEMMA_4_31B -> "Gemma 4 (31B)"
        GeminiReplyService.MODEL_HYDROGEN -> "Hydrogen"
        GeminiReplyService.MODE_SMART_AUTO -> "스마트 절약"
        else -> model
    }

    private fun renderCurrentTab() {
        updatePowerBannerUi()
        contentContainer.removeAllViews()
        when (currentTabIndex) {
            0 -> renderApprovalsTab()
            1 -> renderRoomsTab()
            2 -> renderToneLearningTab()
            3 -> renderSettingsTab()
        }
    }

    private fun renderApprovalsTab() {
        val items = store.listPendingApprovals()
        if (items.isEmpty()) {
            contentContainer.addView(
                makeCard(
                    "승인 대기 중인 답장이 없습니다",
                    "승인 모드로 설정된 대화방에 카카오톡이 오면 이곳과 상단 알림에 AI 추천 초안이 표시됩니다."
                )
            )
            return
        }

        for (item in items) {
            val card = makeCardContainer()
            val room = store.getRoomById(item.roomId)
            val typeTag = if (room?.roomType == "group") "[단톡방] " else ""
            val headerRow = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(0, 0, 0, dp(4))
            }
            val titleView = makeHeading("$typeTag${item.roomDisplayName} · ${item.senderName}").apply {
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                setPadding(0, 0, dp(8), 0)
            }
            val bindBtn = createStyledButton("방 지정", isPrimary = false) {
                showBindRoomDialog(item)
            }.apply {
                textSize = 11f
                minHeight = dp(30)
                minimumHeight = dp(30)
                setPadding(dp(10), dp(4), dp(10), dp(4))
            }
            headerRow.addView(titleView)
            headerRow.addView(bindBtn)
            card.addView(headerRow)
            card.addView(makeBody("수신: ${item.incomingText}"))

            val draftInput = createStyledInput(
                item.aiDraft,
                "답장 초안 (줄바꿈 시 여러 말풍선으로 연속 전송)",
                minLines = 2
            )
            card.addView(draftInput)

            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(12), 0, 0)
            }

            lateinit var approveBtn: Button
            approveBtn = createStyledButton("답장 전송", isPrimary = true) {
                val replyText = draftInput.text.toString().trim()
                if (replyText.isEmpty()) return@createStyledButton
                val splitEnabled = room?.splitReplyEnabled ?: true
                val bubbles = GeminiReplyService.parseReplyBubbles(replyText, splitEnabled)
                if (bubbles.isEmpty()) return@createStyledButton
                val intervalMs = (room?.bubbleIntervalMs ?: 1200).coerceIn(300, 5000).toLong()
                val keepRecord = room?.keepNotifRecord ?: store.isKeepNotifRecordGlobal()

                approveBtn.isEnabled = false
                approveBtn.text = "전송 중..."
                uiScope.launch {
                    var sentCount = 0
                    withContext(Dispatchers.IO) {
                        val expectedGroup = room?.let { it.roomType == "group" }
                        for ((idx, bubble) in bubbles.withIndex()) {
                            if (idx > 0) {
                                delay(intervalMs)
                            }
                            var ok = RemoteInputCache.sendReplyByTarget(
                                context = this@MainActivity,
                                replyText = bubble,
                                channelKeys = listOf(item.channelKey, room?.channelKey),
                                roomIds = listOf(item.roomId),
                                roomNames = listOf(item.roomKey, item.roomDisplayName),
                                expectedIsGroupChat = expectedGroup
                            )
                            if (!ok) {
                                KakaoNotificationListener.refreshCacheIfAlive()
                                ok = RemoteInputCache.sendReplyByTarget(
                                    context = this@MainActivity,
                                    replyText = bubble,
                                    channelKeys = listOf(item.channelKey, room?.channelKey),
                                    roomIds = listOf(item.roomId),
                                    roomNames = listOf(item.roomKey, item.roomDisplayName),
                                    expectedIsGroupChat = expectedGroup
                                )
                            }
                            if (!ok) break
                            sentCount += 1
                            store.addMessage(item.roomId, "나 (승인됨)", "outgoing", bubble)
                        }
                    }
                    if (sentCount > 0) {
                        store.markApprovalStatus(item.id, "sent")
                        ApprovalNotificationHelper.cancelNotification(this@MainActivity, item.id)
                        if (keepRecord) {
                            ApprovalNotificationHelper.showAutoReplyHistoryNotification(
                                context = this@MainActivity,
                                roomId = item.roomId,
                                roomDisplayName = item.roomDisplayName,
                                senderName = item.senderName,
                                incomingLines = listOf(item.incomingText),
                                sentBubbles = bubbles.take(sentCount)
                            )
                        }
                        Toast.makeText(
                            this@MainActivity,
                            "카톡으로 ${sentCount}개 말풍선을 전송했습니다.",
                            Toast.LENGTH_SHORT
                        ).show()
                        renderCurrentTab()
                    } else {
                        approveBtn.isEnabled = true
                        approveBtn.text = "답장 전송"
                        Toast.makeText(
                            this@MainActivity,
                            "해당 카톡 알림이 닫혀 있어 전송할 수 없습니다. 새 메시지가 올 때까지 기다리거나 직접 답장해 주세요.",
                            Toast.LENGTH_LONG
                        ).show()
                    }
                }
            }

            lateinit var regenBtn: Button
            regenBtn = createStyledButton("재생성", isPrimary = false) {
                regenBtn.isEnabled = false
                uiScope.launch {
                    try {
                        val currentRoom = withContext(Dispatchers.IO) {
                            store.getRoomById(item.roomId) ?: store.getRoomByKey(item.roomKey)
                        }
                        if (currentRoom != null) {
                            val nextDraft = withContext(Dispatchers.IO) {
                                val ctx = store.getRecentMessages(currentRoom.id, currentRoom.contextWindow)
                                val activeModel = if (currentRoom.modelOverride == "default") store.getModelName() else currentRoom.modelOverride
                                val activeTone = currentRoom.toneProfileId?.let { store.getToneProfileById(it) }
                                GeminiReplyService.generateReply(
                                    room = currentRoom,
                                    contextMessages = ctx,
                                    incomingSender = item.senderName,
                                    incomingText = item.incomingText,
                                    globalGuardrails = store.getGlobalGuardrails(),
                                    extraHint = "이전 초안과 조금 다르게 더 자연스럽게 작성해 줘.",
                                    modelName = activeModel,
                                    toneProfile = activeTone,
                                    myStatusNote = store.getMyStatusNote()
                                )
                            }
                            store.updateApprovalDraft(item.id, nextDraft)
                            renderCurrentTab()
                        }
                    } catch (e: Exception) {
                        Toast.makeText(this@MainActivity, e.message ?: "오류 발생", Toast.LENGTH_LONG).show()
                        regenBtn.isEnabled = true
                    }
                }
            }

            val dismissBtn = createStyledButton("무시", isPrimary = false) {
                store.markApprovalStatus(item.id, "dismissed")
                ApprovalNotificationHelper.cancelNotification(this@MainActivity, item.id)
                renderCurrentTab()
            }

            row.addView(approveBtn, buttonGapParams())
            row.addView(regenBtn, buttonGapParams())
            row.addView(dismissBtn)
            card.addView(row)
            contentContainer.addView(card)
        }
    }

    private fun renderRoomsTab() {
        val rooms = store.listRooms()
        if (rooms.isEmpty()) {
            contentContainer.addView(
                makeCard("등록된 대화방이 없습니다", "상단의 '+ 새 대화방' 버튼을 눌러 상대별 말투와 모드를 설정하세요.")
            )
            return
        }

        for (room in rooms) {
            val card = makeCardContainer()
            val modeLabel = when (room.replyMode) {
                "auto" -> "자동 답장"
                "approval" -> "승인 모드"
                else -> "꺼짐"
            }
            val typeLabel = if (room.roomType == "group") "단톡방" else "1:1"
            val modelLabel = if (room.modelOverride == "default") {
                "기본 (${shortModelLabel(store.getModelName())})"
            } else {
                shortModelLabel(room.modelOverride)
            }
            val toneLabel = room.toneProfileId?.let { store.getToneProfileById(it)?.name } ?: "미적용"
            val aliasText = if (room.aliases.isNotEmpty()) " · 별칭: ${room.aliases.joinToString(", ")}" else ""
            val triggerText = if (room.triggerKeywords.isNotEmpty()) " · 호출어: ${room.triggerKeywords.joinToString(", ")}" else ""
            val splitLabel = if (room.splitReplyEnabled) "분할답장(${room.bubbleIntervalMs}ms)" else "단일답장"
            val notifLabel = if (room.keepNotifRecord) " · 알림기록유지" else ""
            val channelBadge = if (!room.channelKey.isNullOrBlank()) " · 톡방 채널 연결됨" else ""
            card.addView(makeHeading("${room.displayName} ($modeLabel)"))
            card.addView(
                makeBody(
                    "알림 키: ${room.roomKey} · $typeLabel · 기억 ${room.contextWindow}건 · " +
                        "텀 ${room.replyDelayMinSeconds}~${room.replyDelayMaxSeconds}초 · $splitLabel$notifLabel · " +
                        "모델: $modelLabel · 내 말투: $toneLabel$aliasText$triggerText$channelBadge"
                )
            )
            card.addView(makeBody(room.personaPrompt))

            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                setPadding(0, dp(8), 0, 0)
            }
            val editBtn = createStyledButton("설정 편집", isPrimary = false) { showRoomEditorDialog(room) }
            val clearBtn = createStyledButton("기억 초기화", isPrimary = false) {
                store.clearRoomContext(room.id)
                Toast.makeText(this@MainActivity, "대화 기억을 초기화했습니다.", Toast.LENGTH_SHORT).show()
            }
            val deleteBtn = createStyledButton("삭제", isPrimary = false) {
                store.deleteRoom(room.id)
                renderCurrentTab()
            }
            row.addView(editBtn, buttonGapParams())
            row.addView(clearBtn, buttonGapParams())
            row.addView(deleteBtn)
            card.addView(row)
            contentContainer.addView(card)
        }
    }

    private fun renderToneLearningTab() {
        val tones = store.listToneProfiles()

        val listCard = makeCardContainer()
        val listHeaderRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(8))
        }
        val listTitle = makeHeading("저장된 내 말투 프로필 (${tones.size})").apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            setPadding(0, 0, 0, 0)
        }
        val newToneBtn = createStyledButton("+ 새 말투", isPrimary = false) {
            editingToneId = null
            toneNameDraft = ""
            toneSamplesDraft = ""
            toneSummaryDraft = ""
            toneIsDefaultDraft = tones.isEmpty()
            toneTypoLevelDraft = "none"
            renderCurrentTab()
        }
        listHeaderRow.addView(listTitle)
        listHeaderRow.addView(newToneBtn)
        listCard.addView(listHeaderRow)

        if (tones.isEmpty()) {
            listCard.addView(
                makeBody("아직 학습된 말투가 없습니다. 아래에 평소 내가 보낸 카톡 문장을 입력하고 'AI로 말투 분석'을 눌러보세요.")
            )
        } else {
            for (tone in tones) {
                val itemRow = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    setPadding(0, dp(8), 0, dp(10))
                }
                val defaultTag = if (tone.isDefault) " · 기본 말투" else ""
                itemRow.addView(
                    makeHeading("${tone.name} (예시 ${tone.sampleMessages.size}문장$defaultTag)")
                )
                if (tone.styleSummary.isNotBlank()) {
                    itemRow.addView(makeBody(tone.styleSummary))
                }
                val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                val editBtn = createStyledButton("편집", isPrimary = false) {
                    loadToneIntoDraft(tone)
                    renderCurrentTab()
                }
                val applyAllBtn = createStyledButton("모든 방에 적용", isPrimary = true) {
                    val count = store.applyToneToAllRooms(tone.id)
                    Toast.makeText(
                        this@MainActivity,
                        "'${tone.name}' 말투를 대화방 ${count}개에 모두 적용했습니다.",
                        Toast.LENGTH_SHORT
                    ).show()
                    renderCurrentTab()
                }
                val deleteBtn = createStyledButton("삭제", isPrimary = false) {
                    store.deleteToneProfile(tone.id)
                    if (editingToneId == tone.id) {
                        editingToneId = null
                        toneNameDraft = "내 평소 말투"
                        toneSamplesDraft = ""
                        toneSummaryDraft = ""
                        toneTypoLevelDraft = "none"
                    }
                    renderCurrentTab()
                }
                actions.addView(editBtn, buttonGapParams())
                actions.addView(applyAllBtn, buttonGapParams())
                actions.addView(deleteBtn)
                itemRow.addView(actions)
                listCard.addView(itemRow)
            }
        }
        contentContainer.addView(listCard)

        // Editor Card
        val editorCard = makeCardContainer()
        editorCard.addView(
            makeHeading(if (editingToneId == null) "새 말투 학습시키기" else "말투 프로필 편집")
        )
        editorCard.addView(
            makeBody("평소 내가 보낸 카톡 문장을 한 줄에 하나씩 붙여넣은 뒤 AI로 분석하면 내 어미, ㅋㅋ/ㅎㅎ 빈도, 문장 호흡을 그대로 학습합니다.")
        )

        val nameInput = createStyledInput(toneNameDraft, "말투 이름 (예: 내 평소 말투 / 직장 존댓말)").apply {
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    toneNameDraft = s?.toString().orEmpty()
                }
            })
        }
        val samplesInput = createStyledInput(
            toneSamplesDraft,
            "내가 보낸 카톡 문장 (한 줄에 1문장씩)\n예:\n오 완전 좋지 ㅋㅋㅋ 몇시에 볼까?\n지금 가는중!! 10분뒤 도착할듯",
            minLines = 5
        ).apply {
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    toneSamplesDraft = s?.toString().orEmpty()
                }
            })
        }
        val summaryInput = createStyledInput(
            toneSummaryDraft,
            "AI가 분석한 말투 규칙 (분석 버튼을 누르면 자동 작성됩니다)",
            minLines = 4
        ).apply {
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    toneSummaryDraft = s?.toString().orEmpty()
                }
            })
        }
        val defaultCheck = CheckBox(this).apply {
            text = "새 대화방이 자동 생성될 때 이 말투를 기본으로 적용"
            isChecked = toneIsDefaultDraft
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(8), 0, dp(8))
        }

        val typoGroup = RadioGroup(this).apply {
            orientation = RadioGroup.VERTICAL
            setPadding(0, dp(2), 0, dp(8))
        }
        val typoNoneRadio = RadioButton(this).apply {
            id = View.generateViewId()
            text = "사용 안 함 (정확한 맞춤법)"
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
        }
        val typoSubtleRadio = RadioButton(this).apply {
            id = View.generateViewId()
            text = "가끔 손가락 오타 허용 (권장 · 예: 햇어, 답볂랫어요)"
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
        }
        val typoNaturalRadio = RadioButton(this).apply {
            id = View.generateViewId()
            text = "자주 급한 타자 오타 허용"
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
        }
        typoGroup.addView(typoNoneRadio)
        typoGroup.addView(typoSubtleRadio)
        typoGroup.addView(typoNaturalRadio)
        typoGroup.check(
            when (toneTypoLevelDraft) {
                "subtle" -> typoSubtleRadio.id
                "natural" -> typoNaturalRadio.id
                else -> typoNoneRadio.id
            }
        )
        typoGroup.setOnCheckedChangeListener { _, checkedId ->
            toneTypoLevelDraft = when (checkedId) {
                typoSubtleRadio.id -> "subtle"
                typoNaturalRadio.id -> "natural"
                else -> "none"
            }
        }

        editorCard.addView(makeLabel("말투 이름"))
        editorCard.addView(nameInput)
        editorCard.addView(makeLabel("내 실제 카톡 문장 샘플 (2줄 이상)"))
        editorCard.addView(samplesInput)
        editorCard.addView(makeLabel("AI 말투 복제 지침"))
        editorCard.addView(summaryInput)
        editorCard.addView(makeLabel("손가락 오타·실수 시뮬레이션"))
        editorCard.addView(typoGroup)
        editorCard.addView(defaultCheck)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(10), 0, 0)
        }

        lateinit var analyzeBtn: Button
        analyzeBtn = createStyledButton("AI로 내 말투 분석", isPrimary = false) {
            val nm = nameInput.text.toString().trim().ifEmpty { "내 말투" }
            val lines = samplesInput.text.toString().lines().map { it.trim() }.filter { it.isNotEmpty() }
            if (lines.size < 2) {
                Toast.makeText(this@MainActivity, "최소 2줄 이상의 카톡 문장을 입력하세요.", Toast.LENGTH_SHORT).show()
                return@createStyledButton
            }
            toneNameDraft = nm
            toneSamplesDraft = samplesInput.text.toString()
            toneIsDefaultDraft = defaultCheck.isChecked

            analyzeBtn.isEnabled = false
            analyzeBtn.text = "분석 중..."
            uiScope.launch {
                try {
                    val analyzed = withContext(Dispatchers.IO) {
                        GeminiReplyService.analyzeToneSamples(
                            profileName = nm,
                            sampleMessages = lines,
                            modelName = store.getModelName()
                        )
                    }
                    toneSummaryDraft = analyzed
                    summaryInput.setText(analyzed)
                    Toast.makeText(this@MainActivity, "말투 분석이 완료되었습니다. 저장 버튼을 눌러 적용하세요.", Toast.LENGTH_SHORT).show()
                } catch (e: Exception) {
                    Toast.makeText(this@MainActivity, e.message ?: "분석 중 오류 발생", Toast.LENGTH_LONG).show()
                } finally {
                    analyzeBtn.isEnabled = true
                    analyzeBtn.text = "AI로 내 말투 분석"
                }
            }
        }

        val saveToneBtn = createStyledButton("말투 저장", isPrimary = true) {
            val nm = nameInput.text.toString().trim()
            val lines = samplesInput.text.toString().lines().map { it.trim() }.filter { it.isNotEmpty() }.take(50)
            val summary = summaryInput.text.toString().trim()
            if (nm.isEmpty()) {
                Toast.makeText(this@MainActivity, "말투 이름을 입력해 주세요.", Toast.LENGTH_SHORT).show()
                return@createStyledButton
            }
            if (lines.isEmpty() && summary.isEmpty()) {
                Toast.makeText(this@MainActivity, "예시 문장이나 말투 지침을 입력해 주세요.", Toast.LENGTH_SHORT).show()
                return@createStyledButton
            }
            val saved = ToneProfileConfig(
                id = editingToneId ?: "tone_${UUID.randomUUID().toString().take(8)}",
                name = nm,
                sampleMessages = lines,
                styleSummary = summary,
                isDefault = defaultCheck.isChecked,
                updatedAt = System.currentTimeMillis(),
                typoLevel = toneTypoLevelDraft
            )
            store.saveToneProfile(saved)
            loadToneIntoDraft(saved)
            Toast.makeText(this@MainActivity, "'${saved.name}' 말투를 저장했습니다.", Toast.LENGTH_SHORT).show()
            renderCurrentTab()
        }

        btnRow.addView(analyzeBtn, buttonGapParams())
        btnRow.addView(saveToneBtn)
        editorCard.addView(btnRow)
        contentContainer.addView(editorCard)
    }

    private fun renderSettingsTab() {
        val appEnabledCard = makeCardContainer()
        val isAppOn = store.isAppEnabled()
        appEnabledCard.addView(makeHeading("AI 답장 서비스 전체 제어"))
        appEnabledCard.addView(
            makeBody(
                if (isAppOn) {
                    "현재 상태: 동작 중. 카카오톡 알림이 오면 방 설정에 따라 자동/승인 답장을 처리합니다."
                } else {
                    "현재 상태: 일시정지됨. 알림 접근 권한을 끄지 않아도 카카오톡 알림 감지와 AI 답장 생성이 완전히 중단됩니다."
                }
            )
        )
        val toggleBtn = createStyledButton(
            if (isAppOn) "앱 사용 일시정지하기" else "앱 사용 다시 시작하기",
            isPrimary = !isAppOn
        ) {
            store.setAppEnabled(!isAppOn)
            updatePowerBannerUi()
            renderCurrentTab()
        }
        appEnabledCard.addView(toggleBtn)
        contentContainer.addView(appEnabledCard)

        val behaviorCard = makeCardContainer()
        behaviorCard.addView(makeHeading("실사용 편의 · 새 방 기본값 · 안전 설정"))
        val unknownModeGroup = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
        val rUnknownOff = RadioButton(this).apply { id = View.generateViewId(); text = "끄기 (기록만 · 권장)" }
        val rUnknownApproval = RadioButton(this).apply { id = View.generateViewId(); text = "승인 대기" }
        unknownModeGroup.addView(rUnknownOff)
        unknownModeGroup.addView(rUnknownApproval)
        unknownModeGroup.check(if (store.getUnknownRoomMode() == "approval") rUnknownApproval.id else rUnknownOff.id)

        val autoRegisterDesc = TextView(this).apply {
            textSize = 12f
            setTextColor(Color.parseColor("#64748B"))
            setPadding(0, dp(2), 0, dp(8))
        }
        fun syncUnknownModeState(enabled: Boolean) {
            autoRegisterDesc.text = if (enabled) {
                "켜짐: 등록되지 않은 새 카톡방이 오면 페르소나 목록에 자동 추가합니다."
            } else {
                "꺼짐: 미등록 새 카톡방 알림이 와도 페르소나·대화 기록·감지 로그에 전혀 남기지 않고 무시합니다. (AI 비서 전체 전원과는 별개)"
            }
            rUnknownOff.isEnabled = enabled
            rUnknownApproval.isEnabled = enabled
            unknownModeGroup.alpha = if (enabled) 1.0f else 0.45f
        }
        val autoRegisterSwitch = SwitchMaterial(this).apply {
            isChecked = store.isCollectModeEnabled()
            setOnCheckedChangeListener { _, isChecked ->
                store.setCollectModeEnabled(isChecked)
                syncUnknownModeState(isChecked)
            }
        }
        syncUnknownModeState(autoRegisterSwitch.isChecked)
        val autoRegisterHeader = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(6), 0, dp(2))
            addView(
                TextView(this@MainActivity).apply {
                    text = "새 대화방 자동 등록"
                    textSize = 14f
                    setTypeface(null, Typeface.BOLD)
                    setTextColor(Color.parseColor("#0F172A"))
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                }
            )
            addView(autoRegisterSwitch)
        }
        val keepNotifGlobalCheck = CheckBox(this).apply {
            text = "자동 답장 후에도 모바일 상단 알림창에 카톡 기록 남기기"
            isChecked = store.isKeepNotifRecordGlobal()
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(4), 0, dp(4))
        }
        val debounceCheck = CheckBox(this).apply {
            text = "연속 카톡이 연달아 오면 묶어서 한 번에 답장하기 (디바운스)"
            isChecked = store.isDebounceEnabled()
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(4), 0, dp(4))
        }
        val debounceRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(2), 0, dp(6))
        }
        val debounceMsInput = createStyledInput(
            store.getDebounceDelayMs().toString(),
            "3200"
        ).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            layoutParams = LinearLayout.LayoutParams(dp(96), LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = dp(8)
            }
        }
        val debounceUnitText = TextView(this).apply {
            text = "ms (300~15000)"
            textSize = 12f
            setTextColor(Color.parseColor("#64748B"))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { marginEnd = dp(8) }
        }
        val presetBtn15 = createStyledButton("1.5초", isPrimary = false) {
            debounceMsInput.setText("1500")
        }
        val presetBtn32 = createStyledButton("3.2초", isPrimary = false) {
            debounceMsInput.setText("3200")
        }
        val presetBtn50 = createStyledButton("5초", isPrimary = false) {
            debounceMsInput.setText("5000")
        }
        debounceRow.addView(debounceMsInput)
        debounceRow.addView(debounceUnitText)
        debounceRow.addView(presetBtn15, buttonGapParams())
        debounceRow.addView(presetBtn32, buttonGapParams())
        debounceRow.addView(presetBtn50)

        val ignoreMediaCheck = CheckBox(this).apply {
            text = "사진·이모티콘·삭제 메시지 전용 알림은 답장하지 않고 무시"
            isChecked = store.isIgnoreMediaOnly()
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(4), 0, dp(6))
        }
        val statusNoteInput = createStyledInput(
            store.getMyStatusNote(),
            "내 현재 상태 메모 (예: 운전 중이라 답변 느림, 회의 중)"
        )
        val quietCheck = CheckBox(this).apply {
            text = "방해 금지 시간대 활성화 (이 시간에는 자동 답장 대신 승인 대기함으로 전환)"
            isChecked = store.isQuietHoursEnabled()
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(8), 0, dp(4))
        }
        val quietRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val quietStartInput = createStyledInput(store.getQuietHoursStart(), "00:00").apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val quietDash = TextView(this).apply {
            text = " ~ "
            textSize = 14f
            setTextColor(Color.parseColor("#475569"))
        }
        val quietEndInput = createStyledInput(store.getQuietHoursEnd(), "07:30").apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        quietRow.addView(quietStartInput)
        quietRow.addView(quietDash)
        quietRow.addView(quietEndInput)

        val sensitiveInput = createStyledInput(
            store.getSensitiveKeywords(),
            "민감 키워드 (쉼표 구분: 계좌,송금,이체,비밀번호,인증번호,신분증,급해)"
        )
        val saveBehaviorBtn = createStyledButton("편의 · 안전 설정 저장", isPrimary = true) {
            store.setCollectModeEnabled(autoRegisterSwitch.isChecked)
            store.setUnknownRoomMode(if (unknownModeGroup.checkedRadioButtonId == rUnknownApproval.id) "approval" else "off")
            store.setKeepNotifRecordGlobal(keepNotifGlobalCheck.isChecked)
            store.setDebounceEnabled(debounceCheck.isChecked)
            val parsedDebounceMs = debounceMsInput.text.toString().trim().toLongOrNull()
                ?.coerceIn(300L, 15000L)
                ?: LocalStore.DEFAULT_DEBOUNCE_DELAY_MS
            store.setDebounceDelayMs(parsedDebounceMs)
            debounceMsInput.setText(parsedDebounceMs.toString())
            store.setIgnoreMediaOnly(ignoreMediaCheck.isChecked)
            store.setMyStatusNote(statusNoteInput.text.toString().trim())
            store.setQuietHoursEnabled(quietCheck.isChecked)
            val startStr = quietStartInput.text.toString().trim().ifEmpty { "00:00" }
            val endStr = quietEndInput.text.toString().trim().ifEmpty { "07:30" }
            store.setQuietHoursStart(startStr)
            store.setQuietHoursEnd(endStr)
            store.setSensitiveKeywords(sensitiveInput.text.toString().trim())
            updatePowerBannerUi()
            Toast.makeText(
                this@MainActivity,
                "설정을 저장했습니다 (디바운스 ${parsedDebounceMs}ms).",
                Toast.LENGTH_SHORT
            ).show()
        }
        behaviorCard.addView(autoRegisterHeader)
        behaviorCard.addView(autoRegisterDesc)
        behaviorCard.addView(makeLabel("새 대화방 자동 추가 시 기본 응답 모드"))
        behaviorCard.addView(unknownModeGroup)
        behaviorCard.addView(keepNotifGlobalCheck)
        behaviorCard.addView(debounceCheck)
        behaviorCard.addView(makeLabel("연속 입력 대기 시간 · 디바운스 (ms)"))
        behaviorCard.addView(debounceRow)
        behaviorCard.addView(ignoreMediaCheck)
        behaviorCard.addView(makeLabel("내 현재 상태 메모 (AI 프롬프트 반영)"))
        behaviorCard.addView(statusNoteInput)
        behaviorCard.addView(quietCheck)
        behaviorCard.addView(quietRow)
        behaviorCard.addView(makeLabel("민감 키워드 안전망 (포함 시 승인 대기로 전환)"))
        behaviorCard.addView(sensitiveInput)
        val saveBehaviorWrap = LinearLayout(this).apply { setPadding(0, dp(10), 0, 0) }
        saveBehaviorWrap.addView(saveBehaviorBtn)
        behaviorCard.addView(saveBehaviorWrap)
        contentContainer.addView(behaviorCard)

        val permCard = makeCardContainer()
        val listenerEnabled = isNotificationListenerEnabled()
        permCard.addView(makeHeading("알림 접근 권한 (NotificationListenerService)"))
        permCard.addView(
            makeBody(
                if (listenerEnabled) {
                    "상태: 허용됨. 카카오톡 알림이 도착하면 자동으로 감지합니다."
                } else {
                    "상태: 꺼져 있음. 아래 버튼을 눌러 'TalkRelay 카톡 AI 비서'를 허용하세요.\n" +
                        "Android 14 이상에서 스위치가 비활성화되어 있다면 [설정 > 앱 > TalkRelay > 우측 상단 ⋮ > 제한된 설정 허용]을 먼저 눌러주세요."
                }
            )
        )
        val openSettingsBtn = createStyledButton("알림 접근 권한 설정 열기", isPrimary = true) {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        permCard.addView(openSettingsBtn)
        contentContainer.addView(permCard)

        val engineCard = makeCardContainer()
        engineCard.addView(makeHeading("AI 실행 엔진 및 전역 안전 규칙"))
        val hasDirectKey = BuildConfig.GEMINI_API_KEY.isNotBlank() && !BuildConfig.GEMINI_API_KEY.startsWith("여기에_")
        engineCard.addView(
            makeBody(
                if (hasDirectKey) {
                    "Gemini API 키(BuildConfig)가 설정되어 있습니다."
                } else {
                    "아직 local.properties에 GEMINI_API_KEY가 설정되지 않았습니다."
                }
            )
        )

        val modeGroup = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        val radioStandalone = RadioButton(this).apply {
            id = View.generateViewId()
            text = "안드로이드 단독 실행 (Gemini 직접 호출)"
        }
        val radioBridge = RadioButton(this).apply {
            id = View.generateViewId()
            text = "TalkRelay 웹 서버 브릿지 연동"
        }
        modeGroup.addView(radioStandalone)
        modeGroup.addView(radioBridge)
        modeGroup.check(if (store.getEngineMode() == "bridge") radioBridge.id else radioStandalone.id)
        modeGroup.setOnCheckedChangeListener { _, checkedId ->
            store.setEngineMode(if (checkedId == radioBridge.id) "bridge" else "standalone")
        }
        engineCard.addView(modeGroup)

        val hasBackupKey = BuildConfig.GEMINI_API_KEY_BACKUP.isNotBlank() && !BuildConfig.GEMINI_API_KEY_BACKUP.startsWith("여기에_")
        if (hasBackupKey) {
            engineCard.addView(makeBody("보조 API 키(GEMINI_API_KEY_BACKUP)도 연결되어 있어 한도 도달 시 자동 전환됩니다."))
        }

        engineCard.addView(makeHeading("기본 AI 모델 및 무료 할당량 전략"))
        val modelGroup = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        val radioSmart = RadioButton(this).apply {
            id = View.generateViewId()
            text = "스마트 무료 절약 (Flash-Lite 500회 → 한도 시 Gemma 4 자동 전환)"
        }
        val radioLite = RadioButton(this).apply {
            id = View.generateViewId()
            text = "gemini-3.5-flash-lite (무료 일 500회 · 분당 15회)"
        }
        val radioGemma = RadioButton(this).apply {
            id = View.generateViewId()
            text = "gemma-4-26b-a4b-it (오픈 모델 · 대용량 무료)"
        }
        val radioHydrogen = RadioButton(this).apply {
            id = View.generateViewId()
            text = "gemini-4-hydrogen (고품질 · 무료 일 20회)"
        }
        modelGroup.addView(radioSmart)
        modelGroup.addView(radioLite)
        modelGroup.addView(radioGemma)
        modelGroup.addView(radioHydrogen)
        when (store.getModelName()) {
            GeminiReplyService.MODEL_FLASH_LITE -> modelGroup.check(radioLite.id)
            GeminiReplyService.MODEL_GEMMA_4_26B -> modelGroup.check(radioGemma.id)
            GeminiReplyService.MODEL_HYDROGEN -> modelGroup.check(radioHydrogen.id)
            else -> modelGroup.check(radioSmart.id)
        }
        modelGroup.setOnCheckedChangeListener { _, checkedId ->
            val next = when (checkedId) {
                radioLite.id -> GeminiReplyService.MODEL_FLASH_LITE
                radioGemma.id -> GeminiReplyService.MODEL_GEMMA_4_26B
                radioHydrogen.id -> GeminiReplyService.MODEL_HYDROGEN
                else -> GeminiReplyService.MODE_SMART_AUTO
            }
            store.setModelName(next)
        }
        engineCard.addView(modelGroup)

        val testResultText = makeBody("").apply {
            visibility = View.GONE
        }
        lateinit var testModelBtn: Button
        testModelBtn = createStyledButton("선택한 AI 모델 연결 테스트", isPrimary = false) {
            val active = store.getModelName()
            testModelBtn.isEnabled = false
            testModelBtn.text = "테스트 중..."
            testResultText.visibility = View.VISIBLE
            testResultText.text = "${shortModelLabel(active)} 모델 응답을 확인하는 중입니다..."
            uiScope.launch {
                try {
                    val reply = withContext(Dispatchers.IO) {
                        GeminiReplyService.testModelConnection(active)
                    }
                    testResultText.setTextColor(Color.parseColor("#047857"))
                    testResultText.text = "✅ ${shortModelLabel(active)} 응답 성공: $reply"
                } catch (e: Exception) {
                    testResultText.setTextColor(Color.parseColor("#B91C1C"))
                    testResultText.text = "❌ 연결 실패: ${e.message}"
                } finally {
                    testModelBtn.isEnabled = true
                    testModelBtn.text = "선택한 AI 모델 연결 테스트"
                }
            }
        }
        val testWrapper = LinearLayout(this).apply { setPadding(0, dp(8), 0, dp(10)) }
        testWrapper.addView(testModelBtn)
        engineCard.addView(testWrapper)
        engineCard.addView(testResultText)

        val guardrailInput = createStyledInput(store.getGlobalGuardrails(), "전역 안전 규칙", minLines = 2)
        val saveBtn = createStyledButton("전역 안전 규칙 저장", isPrimary = true) {
            store.setGlobalGuardrails(guardrailInput.text.toString().trim())
            Toast.makeText(this@MainActivity, "저장되었습니다.", Toast.LENGTH_SHORT).show()
        }
        engineCard.addView(makeLabel("전역 안전 프롬프트"))
        engineCard.addView(guardrailInput)
        val saveWrapper = LinearLayout(this).apply { setPadding(0, dp(10), 0, 0) }
        saveWrapper.addView(saveBtn)
        engineCard.addView(saveWrapper)
        contentContainer.addView(engineCard)

        val debugCard = makeCardContainer()
        debugCard.addView(makeHeading("최근 감지된 카톡 알림 구조 (단톡방/1:1 확인용)"))
        debugCard.addView(
            makeBody("※ '서버 Nms'는 AI 분석·응답 생성 소요시간이며, 설정한 대답 텀(초)은 응답 후 남은 시간만 추가 대기합니다.")
        )
        val debugText = store.getNotifDebugLogs()
        debugCard.addView(makeBody(debugText))
        val debugBtns = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(6), 0, 0)
        }
        val copyDebugBtn = createStyledButton("로그 복사", isPrimary = false) {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("TalkRelayDebug", debugText))
            Toast.makeText(this@MainActivity, "알림 디버그 로그를 복사했습니다.", Toast.LENGTH_SHORT).show()
        }
        val clearDebugBtn = createStyledButton("로그 지우기", isPrimary = false) {
            store.clearNotifDebugLogs()
            Toast.makeText(this@MainActivity, "감지 로그를 지웠습니다.", Toast.LENGTH_SHORT).show()
            renderCurrentTab()
        }
        val clearRoomsHistBtn = createStyledButton("방 감지 기록 지우기", isPrimary = false) {
            store.clearRecentNotifRooms()
            Toast.makeText(this@MainActivity, "최근 감지된 방 기록을 지웠습니다.", Toast.LENGTH_SHORT).show()
            renderCurrentTab()
        }
        debugBtns.addView(copyDebugBtn, buttonGapParams())
        debugBtns.addView(clearDebugBtn, buttonGapParams())
        debugBtns.addView(clearRoomsHistBtn)
        debugCard.addView(debugBtns)
        contentContainer.addView(debugCard)
    }

    private fun showBindRoomDialog(item: ApprovalItem) {
        val scroll = ScrollView(this)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(8))
        }
        scroll.addView(layout)

        val currentRoom = store.getRoomById(item.roomId)
        val allRooms = store.listRooms()

        layout.addView(
            makeBody(
                "수신 메시지(\"${item.incomingText.take(30)}\")를 보낸 카톡방을 지정합니다. " +
                    "한 번 연결하면 이후 같은 카톡방 알림은 자동으로 이 방 설정(페르소나·말투)을 따릅니다."
            )
        )

        val choiceGroup = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        val newRoomRadio = RadioButton(this).apply {
            id = View.generateViewId()
            text = "새 톡방 이름으로 직접 지정"
        }
        choiceGroup.addView(newRoomRadio)

        val roomIdByRadio = mutableMapOf<Int, String>()
        for (r in allRooms) {
            val rbId = View.generateViewId()
            roomIdByRadio[rbId] = r.id
            val typeTag = if (r.roomType == "group") "단톡" else "1:1"
            choiceGroup.addView(
                RadioButton(this).apply {
                    id = rbId
                    text = "기존 방 연결: ${r.displayName} [$typeTag]"
                }
            )
        }
        choiceGroup.check(newRoomRadio.id)

        val newNameInput = createStyledInput(
            "",
            "실제 카톡방 이름 입력 (예: 찐 내신 강사방)"
        )
        val groupCheck = CheckBox(this).apply {
            text = "단톡방으로 설정"
            isChecked = currentRoom?.roomType == "group" || item.roomDisplayName != item.senderName
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(6), 0, dp(4))
        }

        layout.addView(makeLabel("연결할 대화방 선택"))
        layout.addView(choiceGroup)
        layout.addView(makeLabel("새 톡방 이름 ('직접 지정' 선택 시)"))
        layout.addView(newNameInput)
        layout.addView(groupCheck)

        val dialog = AlertDialog.Builder(this)
            .setTitle("카톡방 이름 지정 / 연결")
            .setView(scroll)
            .setPositiveButton("연결 및 저장") { _, _ ->
                val checkedId = choiceGroup.checkedRadioButtonId
                val selectedExistingId = roomIdByRadio[checkedId]
                val typedName = newNameInput.text.toString().trim()
                if (selectedExistingId == null && typedName.isEmpty()) {
                    Toast.makeText(this, "기존 방을 선택하거나 새 톡방 이름을 입력하세요.", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val bound = store.bindApprovalToRoom(
                    approvalId = item.id,
                    targetRoomId = selectedExistingId,
                    newRoomName = typedName.ifEmpty { null },
                    isGroupChat = groupCheck.isChecked
                )
                if (bound != null) {
                    Toast.makeText(
                        this,
                        "'${bound.displayName}' 방에 연결되었습니다. 새 말투를 반영하려면 '재생성'을 누르세요.",
                        Toast.LENGTH_LONG
                    ).show()
                    renderCurrentTab()
                }
            }
            .setNegativeButton("취소", null)
            .create()

        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        dialog.show()
    }

    private fun showRoomEditorDialog(existing: RoomConfig?) {
        val scroll = ScrollView(this)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(12), dp(20), dp(8))
        }
        scroll.addView(layout)

        var selectedChannelKey: String? = existing?.channelKey

        val keyInput = createStyledInput(
            existing?.roomKey ?: "",
            "카톡 알림 제목 (단톡방이면 단톡방 이름, 1:1이면 상대 이름)"
        )
        val nameInput = createStyledInput(
            existing?.displayName ?: "",
            "표시 이름 (예: 찐 내신 강사방)"
        )
        val aliasesInput = createStyledInput(
            existing?.aliases?.joinToString(", ") ?: "",
            "추가 알림 이름/별칭 (쉼표로 구분, 예: 윤, 윤동환)"
        )
        val personaInput = createStyledInput(
            existing?.personaPrompt ?: "친근하고 자연스러운 말투로 1~2문장으로 답장해 줘.",
            "말투 페르소나 지침",
            minLines = 2
        )
        val contextInput = createStyledInput(
            (existing?.contextWindow ?: 30).toString(),
            "기억할 최근 대화 수 (2~200, 권장: 30~100)"
        ).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
        }
        val delayRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val delayMinInput = createStyledInput(
            (existing?.replyDelayMinSeconds ?: 2).toString(),
            "최소 대답 텀(초)"
        ).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val delayTilde = TextView(this).apply {
            text = " ~ "
            textSize = 14f
            setTextColor(Color.parseColor("#475569"))
        }
        val delayMaxInput = createStyledInput(
            (existing?.replyDelayMaxSeconds ?: 5).toString(),
            "최대 대답 텀(초)"
        ).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        delayRow.addView(delayMinInput)
        delayRow.addView(delayTilde)
        delayRow.addView(delayMaxInput)

        val splitCheck = CheckBox(this).apply {
            text = "한 줄씩 띄워서 여러 말풍선으로 연속 답장 (예: '?' -> '음... 그정둔가')"
            isChecked = existing?.splitReplyEnabled ?: true
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(6), 0, dp(4))
        }
        val bubbleIntervalInput = createStyledInput(
            (existing?.bubbleIntervalMs ?: 1200).toString(),
            "말풍선 간 간격 ms (300~5000, 예: 1200)"
        ).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
        }
        val keepNotifCheck = CheckBox(this).apply {
            text = "자동 답장 후에도 모바일 상단 알림창에 카톡 기록 남기기"
            isChecked = existing?.keepNotifRecord ?: true
            textSize = 13f
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(4), 0, dp(6))
        }
        val triggerKeywordsInput = createStyledInput(
            existing?.triggerKeywords?.joinToString(", ") ?: "",
            "단톡방 호출 키워드 (쉼표 구분, 비우면 모든 메시지에 반응)"
        )

        val modeGroup = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
        val rAuto = RadioButton(this).apply { id = View.generateViewId(); text = "자동" }
        val rApproval = RadioButton(this).apply { id = View.generateViewId(); text = "승인" }
        val rOff = RadioButton(this).apply { id = View.generateViewId(); text = "끄기" }
        modeGroup.addView(rAuto)
        modeGroup.addView(rApproval)
        modeGroup.addView(rOff)
        when (existing?.replyMode ?: "off") {
            "auto" -> modeGroup.check(rAuto.id)
            "approval" -> modeGroup.check(rApproval.id)
            else -> modeGroup.check(rOff.id)
        }

        val typeGroup = RadioGroup(this).apply { orientation = RadioGroup.HORIZONTAL }
        val rDirect = RadioButton(this).apply { id = View.generateViewId(); text = "1:1 대화" }
        val rGroup = RadioButton(this).apply { id = View.generateViewId(); text = "단톡방" }
        typeGroup.addView(rDirect)
        typeGroup.addView(rGroup)
        typeGroup.check(if (existing?.roomType == "group") rGroup.id else rDirect.id)

        val channelStatusText = makeBody(
            if (!selectedChannelKey.isNullOrBlank()) {
                "연결된 카톡 알림 채널: $selectedChannelKey"
            } else {
                "연결된 카톡 알림 채널 없음 (아래 버튼으로 최근 알림과 연결 가능)"
            }
        )

        val recentNotifs = store.listRecentNotifRooms()
        if (recentNotifs.isNotEmpty()) {
            val pickNotifBtn = createStyledButton("최근 감지된 카톡 알림에서 연결", isPrimary = false) {
                val labels = recentNotifs.map { rn ->
                    val tag = if (rn.isGroupChat) "단톡" else "1:1"
                    "[$tag] ${rn.detectedRoomKey} (보낸이: ${rn.senderName}) · \"${rn.sampleText}\""
                }.toTypedArray()
                AlertDialog.Builder(this)
                    .setTitle("최근 카톡 알림 선택")
                    .setItems(labels) { _, idx ->
                        val picked = recentNotifs[idx]
                        if (keyInput.text.toString().trim().isEmpty()) {
                            keyInput.setText(picked.detectedRoomKey)
                        }
                        if (nameInput.text.toString().trim().isEmpty()) {
                            nameInput.setText(picked.detectedRoomKey)
                        }
                        if (picked.channelKey.isNotBlank()) {
                            selectedChannelKey = picked.channelKey
                            channelStatusText.text = "연결된 카톡 알림 채널: ${picked.channelKey}"
                        }
                        typeGroup.check(if (picked.isGroupChat) rGroup.id else rDirect.id)
                    }
                    .setNegativeButton("닫기", null)
                    .show()
            }
            layout.addView(pickNotifBtn)
        }
        layout.addView(channelStatusText)

        val tones = store.listToneProfiles()
        val toneGroup = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        val tNone = RadioButton(this).apply {
            id = View.generateViewId()
            text = "적용 안 함 (대화방 페르소나만 사용)"
        }
        toneGroup.addView(tNone)
        val toneIdMap = mutableMapOf<Int, String>()
        val defaultToneId = existing?.toneProfileId ?: if (existing == null) store.getDefaultToneProfile()?.id else null
        var checkedToneBtnId = tNone.id
        for (tone in tones) {
            val btnId = View.generateViewId()
            toneIdMap[btnId] = tone.id
            val rb = RadioButton(this).apply {
                id = btnId
                text = "${tone.name} (예시 ${tone.sampleMessages.size}문장)"
            }
            toneGroup.addView(rb)
            if (defaultToneId == tone.id) {
                checkedToneBtnId = btnId
            }
        }
        toneGroup.check(checkedToneBtnId)

        val roomModelGroup = RadioGroup(this).apply { orientation = RadioGroup.VERTICAL }
        val mDefault = RadioButton(this).apply { id = View.generateViewId(); text = "전역 설정 따름" }
        val mLite = RadioButton(this).apply { id = View.generateViewId(); text = "Flash-Lite (일 500회)" }
        val mGemma = RadioButton(this).apply { id = View.generateViewId(); text = "Gemma 4 (대용량 무료)" }
        val mHydro = RadioButton(this).apply { id = View.generateViewId(); text = "Gemini 4 Hydrogen (고품질·일 20회)" }
        roomModelGroup.addView(mDefault)
        roomModelGroup.addView(mLite)
        roomModelGroup.addView(mGemma)
        roomModelGroup.addView(mHydro)
        when (existing?.modelOverride ?: "default") {
            GeminiReplyService.MODEL_FLASH_LITE -> roomModelGroup.check(mLite.id)
            GeminiReplyService.MODEL_GEMMA_4_26B -> roomModelGroup.check(mGemma.id)
            GeminiReplyService.MODEL_HYDROGEN -> roomModelGroup.check(mHydro.id)
            else -> roomModelGroup.check(mDefault.id)
        }

        layout.addView(makeLabel("카톡 알림 제목"))
        layout.addView(keyInput)
        layout.addView(makeLabel("표시 이름"))
        layout.addView(nameInput)
        layout.addView(makeLabel("추가 알림 키워드/별칭 (선택)"))
        layout.addView(aliasesInput)
        layout.addView(typeGroup)
        layout.addView(modeGroup)
        layout.addView(makeLabel("페르소나 지침"))
        layout.addView(personaInput)
        layout.addView(makeLabel("학습된 내 말투 연결"))
        layout.addView(toneGroup)
        layout.addView(makeLabel("기억할 최근 대화 수 (2~200)"))
        layout.addView(contextInput)
        layout.addView(makeLabel("대답 텀 설정 (최소 ~ 최대 초, 이 시간 동안 연속 카톡 묶기)"))
        layout.addView(delayRow)
        layout.addView(splitCheck)
        layout.addView(makeLabel("연속 말풍선 간 간격 (ms)"))
        layout.addView(bubbleIntervalInput)
        layout.addView(keepNotifCheck)
        layout.addView(makeLabel("호출 키워드 필터 (단톡방 등에서 특정 단어 포함 시만 답장)"))
        layout.addView(triggerKeywordsInput)
        layout.addView(makeLabel("이 방에서 사용할 AI 모델"))
        layout.addView(roomModelGroup)

        val dialog = AlertDialog.Builder(this)
            .setTitle(if (existing == null) "새 대화방 추가" else "대화방 설정 수정")
            .setView(scroll)
            .setPositiveButton("저장") { _, _ ->
                val rk = keyInput.text.toString().trim()
                val pp = personaInput.text.toString().trim()
                if (rk.isEmpty() || pp.isEmpty()) {
                    Toast.makeText(this, "알림 제목과 페르소나를 모두 입력하세요.", Toast.LENGTH_SHORT).show()
                    return@setPositiveButton
                }
                val selectedMode = when (modeGroup.checkedRadioButtonId) {
                    rAuto.id -> "auto"
                    rOff.id -> "off"
                    else -> "approval"
                }
                val selectedType = if (typeGroup.checkedRadioButtonId == rGroup.id) "group" else "direct"
                val selectedModel = when (roomModelGroup.checkedRadioButtonId) {
                    mLite.id -> GeminiReplyService.MODEL_FLASH_LITE
                    mGemma.id -> GeminiReplyService.MODEL_GEMMA_4_26B
                    mHydro.id -> GeminiReplyService.MODEL_HYDROGEN
                    else -> "default"
                }
                val selectedToneId = toneIdMap[toneGroup.checkedRadioButtonId]
                val ctxWin = contextInput.text.toString().toIntOrNull()?.coerceIn(2, 200) ?: 30
                val delayMin = delayMinInput.text.toString().toIntOrNull()?.coerceIn(0, 120) ?: 2
                val delayMax = delayMaxInput.text.toString().toIntOrNull()?.coerceIn(delayMin, 120) ?: maxOf(delayMin, 5)
                val bubbleMs = bubbleIntervalInput.text.toString().toIntOrNull()?.coerceIn(300, 5000) ?: 1200
                val parsedAliases = aliasesInput.text.toString()
                    .split(",")
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                    .distinct()
                val parsedTriggers = triggerKeywordsInput.text.toString()
                    .split(",")
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                    .distinct()
                store.saveRoom(
                    RoomConfig(
                        id = existing?.id ?: "room_${UUID.randomUUID().toString().take(8)}",
                        roomKey = rk,
                        displayName = nameInput.text.toString().trim().ifEmpty { rk },
                        roomType = selectedType,
                        replyMode = selectedMode,
                        personaPrompt = pp,
                        contextWindow = ctxWin,
                        cooldownSeconds = existing?.cooldownSeconds ?: 2,
                        modelOverride = selectedModel,
                        toneProfileId = selectedToneId,
                        channelKey = selectedChannelKey,
                        aliases = parsedAliases,
                        replyDelayMinSeconds = delayMin,
                        replyDelayMaxSeconds = delayMax,
                        splitReplyEnabled = splitCheck.isChecked,
                        bubbleIntervalMs = bubbleMs,
                        keepNotifRecord = keepNotifCheck.isChecked,
                        triggerKeywords = parsedTriggers
                    )
                )
                renderCurrentTab()
            }
            .setNegativeButton("취소", null)
            .create()

        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { view, insets ->
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(0, 0, 0, ime.bottom)
            insets
        }
        dialog.show()
    }

    private fun isNotificationListenerEnabled(): Boolean {
        val cn = ComponentName(this, KakaoNotificationListener::class.java)
        val flat = Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
        return flat != null && flat.contains(cn.flattenToString())
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun buttonGapParams(): LinearLayout.LayoutParams =
        LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { marginEnd = dp(8) }

    private fun createStyledButton(label: String, isPrimary: Boolean, onClick: () -> Unit): Button {
        return Button(this).apply {
            text = label
            textSize = 12f
            isAllCaps = false
            minHeight = dp(38)
            minimumHeight = dp(38)
            setPadding(dp(14), dp(8), dp(14), dp(8))
            setTextColor(if (isPrimary) Color.WHITE else Color.parseColor("#0F172A"))
            background = GradientDrawable().apply {
                cornerRadius = dp(8).toFloat()
                if (isPrimary) {
                    setColor(Color.parseColor("#0F172A"))
                } else {
                    setColor(Color.parseColor("#F1F5F9"))
                    setStroke(dp(1), Color.parseColor("#CBD5E1"))
                }
            }
            setOnClickListener { onClick() }
        }
    }

    private fun createStyledInput(initialText: String, hintText: String, minLines: Int = 1): EditText {
        return EditText(this).apply {
            setText(initialText)
            hint = hintText
            textSize = 13f
            setTextColor(Color.parseColor("#0F172A"))
            setHintTextColor(Color.parseColor("#94A3B8"))
            this.minLines = minLines
            if (minLines > 1) {
                isSingleLine = false
                maxLines = 8
                inputType = InputType.TYPE_CLASS_TEXT or
                    InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                    InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                isVerticalScrollBarEnabled = true
                overScrollMode = View.OVER_SCROLL_ALWAYS
                setOnTouchListener { v, event ->
                    if (v.hasFocus()) {
                        v.parent?.requestDisallowInterceptTouchEvent(true)
                        if ((event.action and MotionEvent.ACTION_MASK) == MotionEvent.ACTION_UP) {
                            v.parent?.requestDisallowInterceptTouchEvent(false)
                        }
                    }
                    false
                }
            }
            gravity = if (minLines > 1) Gravity.TOP or Gravity.START else Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = GradientDrawable().apply {
                cornerRadius = dp(8).toFloat()
                setColor(Color.parseColor("#F8FAFC"))
                setStroke(dp(1), Color.parseColor("#E2E8F0"))
            }
        }
    }

    private fun makeLabel(labelText: String): TextView = TextView(this).apply {
        text = labelText
        textSize = 12f
        setTypeface(typeface, Typeface.BOLD)
        setTextColor(Color.parseColor("#334155"))
        setPadding(0, dp(10), 0, dp(4))
    }

    private fun makeCardContainer(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(Color.WHITE)
            setStroke(dp(1), Color.parseColor("#E2E8F0"))
        }
        setPadding(dp(16), dp(16), dp(16), dp(16))
        layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(12) }
    }

    private fun makeHeading(textStr: String): TextView = TextView(this).apply {
        text = textStr
        textSize = 15f
        setTypeface(typeface, Typeface.BOLD)
        setTextColor(Color.parseColor("#0F172A"))
        setPadding(0, 0, 0, dp(6))
    }

    private fun makeBody(textStr: String): TextView = TextView(this).apply {
        text = textStr
        textSize = 13f
        setTextColor(Color.parseColor("#475569"))
        setPadding(0, 0, 0, dp(6))
    }

    private fun makeCard(title: String, body: String): LinearLayout {
        val card = makeCardContainer()
        card.addView(makeHeading(title))
        card.addView(makeBody(body))
        return card
    }
}
