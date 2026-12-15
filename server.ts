import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  ackBridgeDispatch,
  applyToneToAllRooms,
  approveQueueItem,
  clearPersonaMemories,
  clearRoomMessages,
  clearUncollectedDetections,
  createBridgeDispatch,
  createPersonaMemory,
  createQueueItem,
  createRoom,
  createToneProfile,
  deletePersonaMemory,
  deleteRoom,
  deleteSingleMessage,
  deleteToneProfile,
  deleteUncollectedDetection,
  dismissQueueItem,
  findIncomingRoom,
  getBridgeSettings,
  getDefaultToneProfile,
  getLastOutgoingMessageAt,
  getPersonaMemoryById,
  getQueueItemById,
  getRoomById,
  getRoomByKey,
  getRoomContextMessages,
  getRoomMessageById,
  getToneProfileById,
  getUncollectedDetectionById,
  insertMessage,
  listFallbackOutboxDispatches,
  listOutboxQueue,
  listPersonaMemories,
  listQueue,
  listRecentLogs,
  listRoomMessages,
  listRooms,
  listToneProfiles,
  listUncollectedDetections,
  markBridgeDispatchQueuedFallback,
  markQueueDispatched,
  prependToneConversationPair,
  recordUncollectedDetection,
  rotateBridgeToken,
  updateBridgeSettings,
  updatePersonaMemory,
  updateQueueDraft,
  updateRoom,
  updateRoomMessageContent,
  updateToneProfile,
  upsertPersonaMemories,
  verifyBridgeBearerToken,
} from './server/db.ts';
import {
  analyzeToneSamples,
  consolidateChatMemories,
  extractSelfMemoryFromKakao,
  generateKakaoReply,
  previewToneReply,
  refineToneProfile,
  warmMemoryEmbeddings,
  warmToneEmbeddings,
} from './server/gemini.ts';
import {
  DEFAULT_TONE_SETTINGS,
  type ChatMessage,
  type MemoryCategory,
  type ReplyMode,
  type Room,
  type RoomType,
  type ToneConversationPair,
  type ToneSettings,
} from './src/types.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const MEDIA_PLACEHOLDER_SET = new Set([
  '사진',
  '동영상',
  '이모티콘',
  '음성메시지',
  '파일',
  '연락처',
  '위치',
  '사진을 보냈습니다.',
  '동영상을 보냈습니다.',
  '이모티콘을 보냈습니다.',
  '음성메시지를 보냈습니다.',
  '삭제된 메시지입니다.',
]);

function isMediaOnlyMessage(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (MEDIA_PLACEHOLDER_SET.has(t)) return true;
  if (/^사진\s*\d+장을\s*보냈습니다\.?$/.test(t)) return true;
  return false;
}

function isWithinQuietHoursKst(enabled: boolean, startHHMM: string, endHHMM: string): boolean {
  if (!enabled) return false;
  const parseMinutes = (hhmm: string): number | null => {
    const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const startMin = parseMinutes(startHHMM);
  const endMin = parseMinutes(endHHMM);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const kstNow = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' })
  );
  const nowMin = kstNow.getHours() * 60 + kstNow.getMinutes();

  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight window e.g. 23:30 ~ 07:30
  return nowMin >= startMin || nowMin < endMin;
}

function findMatchedKeyword(text: string, keywordsCsvOrArr: string | string[]): string | null {
  const list = Array.isArray(keywordsCsvOrArr)
    ? keywordsCsvOrArr
    : keywordsCsvOrArr
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  if (list.length === 0) return null;
  const lower = text.toLowerCase();
  for (const kw of list) {
    if (kw && lower.includes(kw.toLowerCase())) {
      return kw;
    }
  }
  return null;
}

function computeRandomDelayMs(minSec: number, maxSec: number): number {
  const min = Math.max(0, minSec) * 1000;
  const max = Math.max(min, maxSec * 1000);
  if (max === min) return min;
  return Math.round(min + Math.random() * (max - min));
}

function resolveAppUrl(req?: express.Request): string {
  const envUrl = (process.env.APP_URL ?? '').trim();
  if (envUrl && envUrl !== 'MY_APP_URL') {
    return envUrl.replace(/\/$/, '');
  }
  if (req) {
    const proto = (req.headers['x-forwarded-proto'] as string | undefined) || req.protocol || 'https';
    const host = (req.headers['x-forwarded-host'] as string | undefined) || req.get('host');
    if (host) {
      return `${proto}://${host}`;
    }
  }
  return `http://localhost:${PORT}`;
}

function sanitizeString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function sanitizeKeywords(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((x) => sanitizeString(x, 40))
      .filter(Boolean)
      .slice(0, 20);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((x) => x.trim().slice(0, 40))
      .filter(Boolean)
      .slice(0, 20);
  }
  return [];
}

function parseRoomType(value: unknown): RoomType {
  return value === 'group' ? 'group' : 'direct';
}

function parseReplyMode(value: unknown): ReplyMode {
  if (value === 'auto' || value === 'approval' || value === 'off') {
    return value;
  }
  return 'approval';
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeHHMM(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const e = err as Error & { statusCode?: number; status?: number };
  const rawMessage = e?.message || 'AI 답장 생성 중 오류가 발생했습니다.';
  if (
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED') ||
    rawMessage.includes('GEMINI_API_KEY')
  ) {
    return {
      status: 400,
      message:
        'Gemini API 키가 유효하지 않거나 설정되지 않았습니다. Settings > Secrets 패널에서 GEMINI_API_KEY를 확인해 주세요.',
    };
  }
  if (rawMessage.includes('RESOURCE_EXHAUSTED') || e?.status === 429) {
    return {
      status: 429,
      message: 'Gemini API 할당량 제한에 도달했습니다. 잠시 후 다시 시도해 주세요.',
    };
  }
  return {
    status: e?.statusCode || e?.status || 500,
    message: rawMessage,
  };
}

async function processIncomingMessage(params: {
  roomKey: string;
  channelKey?: string | null;
  senderName: string;
  messageText: string;
  isGroupChat: boolean;
  source: 'simulator' | 'android';
  bypassCooldown?: boolean;
}) {
  const startedAt = Date.now();
  const bridge = getBridgeSettings('');

  const resolvedIncoming = findIncomingRoom({
    roomKey: params.roomKey,
    channelKey: params.channelKey,
    isGroupChat: params.isGroupChat,
  });

  if (bridge.ignoreMediaOnlyNotifications && isMediaOnlyMessage(params.messageText)) {
    return {
      action: 'ignored_media' as const,
      room: resolvedIncoming.room,
      incomingMessage: null,
      replyMessage: null,
      replyMessages: [] as ChatMessage[],
      replyBubbles: [] as string[],
      scheduledDelayMs: 0,
      bubbleIntervalMs: 1200,
      keepNotifRecord: false,
      downgradeReason: null,
      queueItem: null,
      contextMessages: [] as ChatMessage[],
      modelUsed: null,
      latencyMs: Date.now() - startedAt,
      replyInsights: null,
    };
  }

  let room: Room | null = resolvedIncoming.room;
  const effectiveNewRoomKey = resolvedIncoming.resolvedRoomKey || params.roomKey;

  if (!room) {
    if (!bridge.collectUnknownRooms) {
      recordUncollectedDetection({
        roomKey: effectiveNewRoomKey,
        senderName: params.senderName,
        messageText: params.messageText,
        isGroupChat: params.isGroupChat,
      });
      return {
        action: 'not_collected' as const,
        room: null,
        incomingMessage: null,
        replyMessage: null,
        replyMessages: [] as ChatMessage[],
        replyBubbles: [] as string[],
        scheduledDelayMs: 0,
        bubbleIntervalMs: 1200,
        keepNotifRecord: false,
        downgradeReason: null,
        queueItem: null,
        contextMessages: [] as ChatMessage[],
        modelUsed: null,
        latencyMs: Date.now() - startedAt,
        replyInsights: null,
      };
    }

    room = createRoom({
      roomKey: effectiveNewRoomKey,
      displayName: params.roomKey || effectiveNewRoomKey,
      roomType: params.isGroupChat ? 'group' : 'direct',
      replyMode: bridge.defaultUnknownRoomMode,
      relationshipPreset: params.isGroupChat ? 'group_concise' : 'custom',
      personaPrompt: params.isGroupChat
        ? '단톡방 맥락에 맞게 간결하고 공손하게 필요한 내용만 답장해 주세요.'
        : '상대방의 메시지에 친절하고 자연스러운 한국어 해요체로 답장해 주세요.',
      toneProfileId: bridge.defaultToneProfileId ?? null,
      contextWindow: 30,
      cooldownSeconds: 3,
      replyDelayMinSeconds: 2,
      replyDelayMaxSeconds: 5,
      splitReplyEnabled: true,
      bubbleIntervalMs: 1200,
      keepNotifRecord: true,
      triggerKeywords: [],
      channelKey: params.channelKey ?? null,
    });
  } else if (params.isGroupChat && room.roomType !== 'group') {
    room = updateRoom(room.id, { roomType: 'group' }) ?? room;
  }

  // Load recent conversation context BEFORE inserting the new incoming message
  const contextMessages = getRoomContextMessages(room.id, room.contextWindow);

  if (!room.isActive || room.replyMode === 'off') {
    const incomingMessage = insertMessage({
      roomId: room.id,
      senderName: params.senderName,
      direction: 'incoming',
      content: params.messageText,
      status: 'ignored',
      source: params.source,
    });
    return {
      action: 'ignore' as const,
      room: getRoomById(room.id)!,
      incomingMessage,
      replyMessage: null,
      replyMessages: [] as ChatMessage[],
      replyBubbles: [] as string[],
      scheduledDelayMs: 0,
      bubbleIntervalMs: room.bubbleIntervalMs,
      keepNotifRecord: room.keepNotifRecord,
      downgradeReason: null,
      queueItem: null,
      contextMessages,
      modelUsed: null,
      latencyMs: Date.now() - startedAt,
      replyInsights: null,
    };
  }

  // Group/Room trigger keyword filter: record message into memory, skip reply if no keyword matched
  if (room.triggerKeywords.length > 0) {
    const matched = findMatchedKeyword(params.messageText, room.triggerKeywords);
    if (!matched) {
      const incomingMessage = insertMessage({
        roomId: room.id,
        senderName: params.senderName,
        direction: 'incoming',
        content: params.messageText,
        status: 'ignored',
        source: params.source,
      });
      return {
        action: 'keyword_skipped' as const,
        room: getRoomById(room.id)!,
        incomingMessage,
        replyMessage: null,
        replyMessages: [] as ChatMessage[],
        replyBubbles: [] as string[],
        scheduledDelayMs: 0,
        bubbleIntervalMs: room.bubbleIntervalMs,
        keepNotifRecord: room.keepNotifRecord,
        downgradeReason: null,
        queueItem: null,
        contextMessages,
        modelUsed: null,
        latencyMs: Date.now() - startedAt,
      };
    }
  }

  if (room.replyMode === 'auto' && !params.bypassCooldown && room.cooldownSeconds > 0) {
    const lastSentAt = getLastOutgoingMessageAt(room.id);
    if (lastSentAt && Date.now() - lastSentAt < room.cooldownSeconds * 1000) {
      const incomingMessage = insertMessage({
        roomId: room.id,
        senderName: params.senderName,
        direction: 'incoming',
        content: params.messageText,
        status: 'ignored',
        source: params.source,
      });
      return {
        action: 'cooldown' as const,
        room: getRoomById(room.id)!,
        incomingMessage,
        replyMessage: null,
        replyMessages: [] as ChatMessage[],
        replyBubbles: [] as string[],
        scheduledDelayMs: 0,
        bubbleIntervalMs: room.bubbleIntervalMs,
        keepNotifRecord: room.keepNotifRecord,
        downgradeReason: null,
        queueItem: null,
        contextMessages,
        modelUsed: null,
        latencyMs: Date.now() - startedAt,
        replyInsights: null,
      };
    }
  }

  const activeTone = room.toneProfileId ? getToneProfileById(room.toneProfileId) : null;
  const activeMemories = listPersonaMemories(room.id);

  const aiResult = await generateKakaoReply({
    room,
    contextMessages,
    incomingSender: params.senderName,
    incomingText: params.messageText,
    globalGuardrails: bridge.globalGuardrails,
    myStatusNote: bridge.myStatusNote,
    toneProfile: activeTone,
    memories: activeMemories,
  });

  // Safety checks: downgrade auto -> approval if quiet hours or sensitive keyword detected
  let effectiveMode: ReplyMode = room.replyMode;
  let downgradeReason: string | null = null;
  if (effectiveMode === 'auto') {
    const matchedSensitive = findMatchedKeyword(params.messageText, bridge.sensitiveKeywords);
    if (matchedSensitive) {
      effectiveMode = 'approval';
      downgradeReason = `민감 키워드("${matchedSensitive}") 감지로 승인 대기 전환`;
    } else if (
      isWithinQuietHoursKst(
        bridge.quietHoursEnabled,
        bridge.quietHoursStart,
        bridge.quietHoursEnd
      )
    ) {
      effectiveMode = 'approval';
      downgradeReason = `방해 금지 시간(${bridge.quietHoursStart}~${bridge.quietHoursEnd})으로 승인 대기 전환`;
    }
  }

  if (effectiveMode === 'auto') {
    const scheduledDelayMs = computeRandomDelayMs(
      room.replyDelayMinSeconds,
      room.replyDelayMaxSeconds
    );
    const initialStatus = params.source === 'android' ? 'pending_dispatch' : 'auto_sent';
    const incomingMessage = insertMessage({
      roomId: room.id,
      senderName: params.senderName,
      direction: 'incoming',
      content: params.messageText,
      status: initialStatus,
      source: params.source,
    });

    const replyMessages: ChatMessage[] = aiResult.replyBubbles.map((bubble, idx) =>
      insertMessage({
        roomId: room!.id,
        senderName: '나 (AI 자동)',
        direction: 'outgoing',
        content: bubble,
        status: initialStatus,
        source: params.source,
        offsetMs: (idx + 1) * 20,
      })
    );

    const dispatch =
      params.source === 'android'
        ? createBridgeDispatch({
            roomId: room.id,
            roomKey: room.roomKey,
            channelKey: room.channelKey ?? params.channelKey ?? null,
            incomingMessageId: incomingMessage.id,
            outgoingMessageIds: replyMessages.map((m) => m.id),
            replyBubbles: aiResult.replyBubbles,
            bubbleIntervalMs: room.bubbleIntervalMs,
            keepNotifRecord: room.keepNotifRecord,
            status: 'in_flight',
            availableDelayMs: Math.max(15_000, scheduledDelayMs + 15_000),
          })
        : null;

    return {
      action: 'reply' as const,
      dispatchId: dispatch?.id ?? null,
      room: getRoomById(room.id)!,
      incomingMessage,
      replyMessage: replyMessages[0] ?? null,
      replyMessages,
      replyBubbles: aiResult.replyBubbles,
      scheduledDelayMs,
      bubbleIntervalMs: room.bubbleIntervalMs,
      keepNotifRecord: room.keepNotifRecord,
      downgradeReason: null,
      queueItem: null,
      contextMessages,
      modelUsed: aiResult.modelUsed,
      latencyMs: Date.now() - startedAt,
      replyInsights: aiResult.insights,
    };
  }

  // Approval mode (or safety-downgraded auto mode)
  const incomingMessage = insertMessage({
    roomId: room.id,
    senderName: params.senderName,
    direction: 'incoming',
    content: params.messageText,
    status: 'pending_approval',
    source: params.source,
  });

  const queueItem = createQueueItem({
    roomId: room.id,
    roomKey: room.roomKey,
    roomDisplayName: room.displayName,
    channelKey: room.channelKey ?? params.channelKey ?? null,
    incomingMessageId: incomingMessage.id,
    senderName: params.senderName,
    incomingText: params.messageText,
    aiDraft: aiResult.replyText,
  });

  return {
    action: 'queued' as const,
    room: getRoomById(room.id)!,
    incomingMessage,
    replyMessage: null,
    replyMessages: [] as ChatMessage[],
    replyBubbles: aiResult.replyBubbles,
    scheduledDelayMs: 0,
    bubbleIntervalMs: room.bubbleIntervalMs,
    keepNotifRecord: room.keepNotifRecord,
    downgradeReason,
    queueItem,
    contextMessages,
    modelUsed: aiResult.modelUsed,
    latencyMs: Date.now() - startedAt,
    replyInsights: aiResult.insights,
  };
}

function requireAndroidBridgeAuth(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1] ?? '';

  if (!token || !verifyBridgeBearerToken(token)) {
    res.status(401).json({
      error: '유효하지 않은 브릿지 토큰입니다. 웹 대시보드의 [안드로이드 연동] 탭에서 토큰을 발급해 주세요.',
    });
    return;
  }
  next();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'talkrelay-studio' });
  });

  app.get('/api/bootstrap', (req, res) => {
    res.json({
      rooms: listRooms(),
      queue: listQueue(),
      logs: listRecentLogs(),
      bridge: getBridgeSettings(resolveAppUrl(req)),
      tones: listToneProfiles(),
      memories: listPersonaMemories(),
      uncollected: listUncollectedDetections(),
    });
  });

  app.get('/api/android/files', (req, res) => {
    const androidRoot = path.resolve(process.cwd(), 'android-app');
    if (!fs.existsSync(androidRoot)) {
      res.status(404).json({ error: '안드로이드 프로젝트 디렉터리를 찾을 수 없습니다.' });
      return;
    }

    const collected: Array<{ path: string; filename: string; content: string }> = [];
    const walk = (dir: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name === '.gradle' || entry.name === 'build' || entry.name === '.idea') {
          continue;
        }
        const fullPath = path.resolve(dir, entry.name);
        if (!fullPath.startsWith(androidRoot + path.sep)) {
          continue;
        }
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (entry.isFile()) {
          const relPath = path.relative(androidRoot, fullPath).replace(/\\/g, '/');
          collected.push({
            path: relPath,
            filename: entry.name,
            content: fs.readFileSync(fullPath, 'utf8'),
          });
        }
      }
    };

    walk(androidRoot);

    const priorityOrder = [
      'KakaoNotificationListener.kt',
      'GeminiReplyService.kt',
      'LocalStore.kt',
      'MainActivity.kt',
      'ApprovalNotificationHelper.kt',
      'RemoteInputCache.kt',
      'AndroidManifest.xml',
      'build.gradle.kts',
      'settings.gradle.kts',
      'local.properties.example',
      'README_SETUP.md',
    ];
    collected.sort((a, b) => {
      const ia = priorityOrder.indexOf(a.filename);
      const ib = priorityOrder.indexOf(b.filename);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.path.localeCompare(b.path);
    });

    res.json({
      projectName: 'TalkRelayAndroid',
      appUrl: resolveAppUrl(req),
      files: collected,
    });
  });

  // Rooms CRUD
  app.post('/api/rooms', (req, res) => {
    const roomKey = sanitizeString(req.body?.roomKey, 80);
    const displayName = sanitizeString(req.body?.displayName, 80) || roomKey;
    const personaPrompt = sanitizeString(req.body?.personaPrompt, 1200);

    if (!roomKey || !personaPrompt) {
      res.status(400).json({ error: '대화방 알림 제목과 페르소나 지침을 모두 입력해 주세요.' });
      return;
    }

    if (getRoomByKey(roomKey)) {
      res.status(409).json({ error: '이미 동일한 알림 제목의 대화방이 등록되어 있습니다.' });
      return;
    }

    const rawToneId = sanitizeString(req.body?.toneProfileId, 64);
    const toneProfileId = rawToneId && getToneProfileById(rawToneId) ? rawToneId : null;
    const minDelay = clampInt(req.body?.replyDelayMinSeconds, 0, 120, 2);
    const maxDelay = clampInt(req.body?.replyDelayMaxSeconds, minDelay, 120, Math.max(minDelay, 5));

    const room = createRoom({
      roomKey,
      displayName,
      roomType: parseRoomType(req.body?.roomType),
      replyMode: parseReplyMode(req.body?.replyMode),
      relationshipPreset: sanitizeString(req.body?.relationshipPreset, 40) || 'custom',
      personaPrompt,
      toneProfileId,
      contextWindow: clampInt(req.body?.contextWindow, 2, 200, 30),
      cooldownSeconds: clampInt(req.body?.cooldownSeconds, 0, 300, 2),
      replyDelayMinSeconds: minDelay,
      replyDelayMaxSeconds: maxDelay,
      splitReplyEnabled: req.body?.splitReplyEnabled !== undefined ? Boolean(req.body.splitReplyEnabled) : true,
      bubbleIntervalMs: clampInt(req.body?.bubbleIntervalMs, 300, 5000, 1200),
      keepNotifRecord: req.body?.keepNotifRecord !== undefined ? Boolean(req.body.keepNotifRecord) : true,
      triggerKeywords: sanitizeKeywords(req.body?.triggerKeywords),
    });

    res.status(201).json({ room });
  });

  app.patch('/api/rooms/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const existing = getRoomById(id);
    if (!existing) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }

    const patch: Record<string, unknown> = {};
    if (req.body?.roomKey !== undefined) {
      const rk = sanitizeString(req.body.roomKey, 80);
      if (!rk) {
        res.status(400).json({ error: '대화방 알림 제목은 비워둘 수 없습니다.' });
        return;
      }
      const conflict = getRoomByKey(rk);
      if (conflict && conflict.id !== id) {
        res.status(409).json({ error: '이미 동일한 알림 제목을 쓰는 대화방이 있습니다.' });
        return;
      }
      patch.roomKey = rk;
    }
    if (req.body?.displayName !== undefined) {
      patch.displayName = sanitizeString(req.body.displayName, 80) || existing.displayName;
    }
    if (req.body?.roomType !== undefined) {
      patch.roomType = parseRoomType(req.body.roomType);
    }
    if (req.body?.replyMode !== undefined) {
      patch.replyMode = parseReplyMode(req.body.replyMode);
    }
    if (req.body?.relationshipPreset !== undefined) {
      patch.relationshipPreset = sanitizeString(req.body.relationshipPreset, 40) || 'custom';
    }
    if (req.body?.personaPrompt !== undefined) {
      const pp = sanitizeString(req.body.personaPrompt, 1200);
      if (!pp) {
        res.status(400).json({ error: '페르소나 지침을 입력해 주세요.' });
        return;
      }
      patch.personaPrompt = pp;
    }
    if (req.body?.toneProfileId !== undefined) {
      if (req.body.toneProfileId === null || req.body.toneProfileId === '') {
        patch.toneProfileId = null;
      } else {
        const tid = sanitizeString(req.body.toneProfileId, 64);
        patch.toneProfileId = tid && getToneProfileById(tid) ? tid : null;
      }
    }
    if (req.body?.contextWindow !== undefined) {
      patch.contextWindow = clampInt(req.body.contextWindow, 2, 200, existing.contextWindow);
    }
    if (req.body?.cooldownSeconds !== undefined) {
      patch.cooldownSeconds = clampInt(req.body.cooldownSeconds, 0, 300, existing.cooldownSeconds);
    }
    if (req.body?.replyDelayMinSeconds !== undefined) {
      patch.replyDelayMinSeconds = clampInt(
        req.body.replyDelayMinSeconds,
        0,
        120,
        existing.replyDelayMinSeconds
      );
    }
    if (req.body?.replyDelayMaxSeconds !== undefined) {
      const minFloor =
        typeof patch.replyDelayMinSeconds === 'number'
          ? patch.replyDelayMinSeconds
          : existing.replyDelayMinSeconds;
      patch.replyDelayMaxSeconds = clampInt(
        req.body.replyDelayMaxSeconds,
        minFloor,
        120,
        Math.max(minFloor, existing.replyDelayMaxSeconds)
      );
    }
    if (req.body?.splitReplyEnabled !== undefined) {
      patch.splitReplyEnabled = Boolean(req.body.splitReplyEnabled);
    }
    if (req.body?.bubbleIntervalMs !== undefined) {
      patch.bubbleIntervalMs = clampInt(
        req.body.bubbleIntervalMs,
        300,
        5000,
        existing.bubbleIntervalMs
      );
    }
    if (req.body?.keepNotifRecord !== undefined) {
      patch.keepNotifRecord = Boolean(req.body.keepNotifRecord);
    }
    if (req.body?.triggerKeywords !== undefined) {
      patch.triggerKeywords = sanitizeKeywords(req.body.triggerKeywords);
    }
    if (req.body?.channelKey !== undefined) {
      patch.channelKey = req.body.channelKey ? sanitizeString(req.body.channelKey, 160) || null : null;
    }
    if (req.body?.isActive !== undefined) {
      patch.isActive = Boolean(req.body.isActive);
    }

    const updated = updateRoom(id, patch);
    res.json({ room: updated });
  });

  app.delete('/api/rooms/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const deleted = deleteRoom(id);
    if (!deleted) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/rooms/:id/messages', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const room = getRoomById(id);
    if (!room) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }
    res.json({ messages: listRoomMessages(id, 250) });
  });

  app.delete('/api/rooms/:id/messages', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const room = getRoomById(id);
    if (!room) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }
    const deletedCount = clearRoomMessages(id);
    res.json({ ok: true, deletedCount });
  });

  app.delete('/api/rooms/:id/messages/:messageId', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const messageId = sanitizeString(req.params.messageId, 64);
    const room = getRoomById(id);
    if (!room) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }
    const ok = deleteSingleMessage(id, messageId);
    res.json({ ok });
  });

  app.post('/api/rooms/:id/messages/:messageId/correct', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const messageId = sanitizeString(req.params.messageId, 64);
    const correctedReply = sanitizeString(req.body?.correctedReply, 1000);
    const incomingTextBody = sanitizeString(req.body?.incomingText, 1000);
    const room = getRoomById(id);
    if (!room) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }
    if (!correctedReply) {
      res.status(400).json({ error: '교정할 답장 내용을 입력해 주세요.' });
      return;
    }

    const existingMsg = getRoomMessageById(id, messageId);
    if (!existingMsg) {
      res.status(404).json({ error: '수정할 메시지를 찾을 수 없습니다.' });
      return;
    }

    const updatedMessage = updateRoomMessageContent(id, messageId, correctedReply);
    if (!updatedMessage) {
      res.status(404).json({ error: '수정할 메시지를 찾을 수 없습니다.' });
      return;
    }

    let pairedIncoming = incomingTextBody;
    if (!pairedIncoming) {
      const msgs = listRoomMessages(id, 60);
      const idx = msgs.findIndex((m) => m.id === messageId);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i--) {
          if (msgs[i].direction === 'incoming') {
            pairedIncoming = msgs[i].content;
            break;
          }
        }
      }
    }

    let learnedToneName: string | null = null;
    const targetTone =
      (room.toneProfileId ? getToneProfileById(room.toneProfileId) : null) ||
      getDefaultToneProfile();
    if (targetTone && pairedIncoming) {
      const updatedTone = prependToneConversationPair(targetTone.id, {
        incoming: pairedIncoming,
        reply: correctedReply,
        rejectedReply: existingMsg.content,
        note: '교정 학습',
      });
      if (updatedTone) {
        learnedToneName = updatedTone.name;
        void warmToneEmbeddings(updatedTone);
      }
    }

    res.json({
      message: updatedMessage,
      learnedToneName,
    });
  });

  // Uncollected detections (when 수집 모드 is OFF)
  app.post('/api/uncollected/:id/collect', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const item = getUncollectedDetectionById(id);
    if (!item) {
      res.status(404).json({ error: '감지된 미등록 방 기록을 찾을 수 없습니다.' });
      return;
    }
    const existing = getRoomByKey(item.roomKey);
    if (existing) {
      deleteUncollectedDetection(id);
      res.json({ room: existing });
      return;
    }
    const bridge = getBridgeSettings('');
    const room = createRoom({
      roomKey: item.roomKey,
      displayName: item.roomKey,
      roomType: item.isGroupChat ? 'group' : 'direct',
      replyMode: parseReplyMode(req.body?.replyMode || bridge.defaultUnknownRoomMode),
      relationshipPreset: item.isGroupChat ? 'group_concise' : 'custom',
      personaPrompt: item.isGroupChat
        ? '단톡방 맥락에 맞게 간결하고 공손하게 필요한 내용만 답장해 주세요.'
        : '상대방의 메시지에 친절하고 자연스러운 한국어 해요체로 답장해 주세요.',
      toneProfileId: bridge.defaultToneProfileId ?? null,
      contextWindow: 30,
      cooldownSeconds: 3,
      replyDelayMinSeconds: 2,
      replyDelayMaxSeconds: 5,
      splitReplyEnabled: true,
      bubbleIntervalMs: 1200,
      keepNotifRecord: true,
      triggerKeywords: [],
    });
    deleteUncollectedDetection(id);
    res.status(201).json({ room });
  });

  app.delete('/api/uncollected/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    deleteUncollectedDetection(id);
    res.json({ ok: true });
  });

  app.delete('/api/uncollected', (_req, res) => {
    clearUncollectedDetections();
    res.json({ ok: true });
  });

  // Web Simulator Endpoint
  app.post('/api/simulator/incoming', async (req, res) => {
    const roomKey = sanitizeString(req.body?.roomKey, 80);
    const senderName = sanitizeString(req.body?.senderName, 60) || roomKey;
    const messageText = sanitizeString(req.body?.messageText, 2000);
    const isGroupChat = Boolean(req.body?.isGroupChat);
    const bypassCooldown = Boolean(req.body?.bypassCooldown);

    if (!roomKey || !messageText) {
      res.status(400).json({ error: '대화방 제목과 수신 메시지 내용을 입력해 주세요.' });
      return;
    }

    const webhookRequestExample = {
      packageName: 'com.kakao.talk',
      roomKey,
      senderName,
      messageText,
      isGroupChat,
      receivedAt: new Date().toISOString(),
    };

    try {
      const outcome = await processIncomingMessage({
        roomKey,
        senderName,
        messageText,
        isGroupChat,
        source: 'simulator',
        bypassCooldown,
      });

      const webhookResponsePayload =
        outcome.action === 'reply'
          ? {
              action: 'reply',
              roomKey: outcome.room?.roomKey ?? roomKey,
              replyText: outcome.replyBubbles.join('\n'),
              replyBubbles: outcome.replyBubbles,
              replyDelayMs: outcome.scheduledDelayMs,
              bubbleIntervalMs: outcome.bubbleIntervalMs,
              keepNotifRecord: outcome.keepNotifRecord,
              model: outcome.modelUsed,
              latencyMs: outcome.latencyMs,
            }
          : outcome.action === 'queued'
            ? {
                action: 'queued',
                roomKey: outcome.room?.roomKey ?? roomKey,
                queueId: outcome.queueItem?.id ?? null,
                draftPreview: outcome.queueItem?.aiDraft ?? '',
                downgradeReason: outcome.downgradeReason,
                latencyMs: outcome.latencyMs,
              }
            : {
                action: outcome.action,
                roomKey: outcome.room?.roomKey ?? roomKey,
                latencyMs: outcome.latencyMs,
              };

      res.json({
        ...outcome,
        webhookRequestExample,
        webhookResponsePayload,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  interface BridgeJobEntry {
    id: string;
    status: 'processing' | 'done' | 'error';
    createdAt: number;
    completedAt: number | null;
    polledAfterDone: boolean;
    dispatchId: string | null;
    payload: Record<string, unknown> | null;
    errorStatus?: number;
    errorMessage?: string;
  }

  const bridgeJobs = new Map<string, BridgeJobEntry>();

  const pruneBridgeJobs = () => {
    const cutoff = Date.now() - 5 * 60 * 1000;
    for (const [jid, job] of bridgeJobs.entries()) {
      if (job.createdAt < cutoff) {
        bridgeJobs.delete(jid);
      }
    }
  };

  const formatAndroidBridgeOutcome = (
    outcome: Awaited<ReturnType<typeof processIncomingMessage>>,
    fallbackRoomKey: string,
    fallbackChannelKey: string | null
  ): Record<string, unknown> => {
    if (outcome.action === 'reply') {
      return {
        action: 'reply',
        dispatchId: outcome.dispatchId,
        roomId: outcome.room?.id ?? null,
        roomKey: outcome.room?.roomKey ?? fallbackRoomKey,
        channelKey: outcome.room?.channelKey ?? fallbackChannelKey,
        replyText: outcome.replyBubbles.join('\n'),
        replyBubbles: outcome.replyBubbles,
        replyDelayMs: outcome.scheduledDelayMs,
        bubbleIntervalMs: outcome.bubbleIntervalMs,
        keepNotifRecord: outcome.keepNotifRecord,
      };
    }
    if (outcome.action === 'queued') {
      return {
        action: 'queued',
        roomId: outcome.room?.id ?? null,
        roomKey: outcome.room?.roomKey ?? fallbackRoomKey,
        channelKey: outcome.room?.channelKey ?? fallbackChannelKey,
        queueId: outcome.queueItem?.id ?? null,
        downgradeReason: outcome.downgradeReason,
      };
    }
    return {
      action: outcome.action,
      roomId: outcome.room?.id ?? null,
      roomKey: outcome.room?.roomKey ?? fallbackRoomKey,
      channelKey: outcome.room?.channelKey ?? fallbackChannelKey,
    };
  };

  // Android NotificationListenerService Webhook Endpoints
  app.post('/api/kakao/incoming', requireAndroidBridgeAuth, async (req, res) => {
    const roomKey = sanitizeString(req.body?.roomKey, 80);
    const channelKey = sanitizeString(req.body?.channelKey, 160) || null;
    const senderName = sanitizeString(req.body?.senderName, 60) || roomKey;
    const messageText = sanitizeString(req.body?.messageText, 2000);
    const isGroupChat = Boolean(req.body?.isGroupChat);
    const asyncMode =
      Boolean(req.body?.asyncMode) || req.headers['x-talkrelay-async'] === '1';

    if (!roomKey || !messageText) {
      res.status(400).json({ error: 'roomKey and messageText are required.' });
      return;
    }

    if (asyncMode) {
      pruneBridgeJobs();
      const jobId = `job_${crypto.randomUUID().slice(0, 12)}`;
      const job: BridgeJobEntry = {
        id: jobId,
        status: 'processing',
        createdAt: Date.now(),
        completedAt: null,
        polledAfterDone: false,
        dispatchId: null,
        payload: null,
      };
      bridgeJobs.set(jobId, job);

      res.status(202).json({
        action: 'processing',
        status: 'processing',
        jobId,
        pollAfterMs: 650,
      });

      void processIncomingMessage({
        roomKey,
        channelKey,
        senderName,
        messageText,
        isGroupChat,
        source: 'android',
      })
        .then((outcome) => {
          job.status = 'done';
          job.completedAt = Date.now();
          job.dispatchId = outcome.action === 'reply' ? (outcome.dispatchId ?? null) : null;
          job.payload = formatAndroidBridgeOutcome(outcome, roomKey, channelKey);

          if (job.dispatchId && !job.polledAfterDone) {
            const targetDispatchId = job.dispatchId;
            setTimeout(() => {
              if (!job.polledAfterDone) {
                markBridgeDispatchQueuedFallback(targetDispatchId);
              }
            }, 6000);
          }
        })
        .catch((err) => {
          const formatted = formatGeminiError(err);
          job.status = 'error';
          job.completedAt = Date.now();
          job.errorStatus = formatted.status;
          job.errorMessage = formatted.message;
        });
      return;
    }

    let clientDisconnected = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
      }
    });

    try {
      const outcome = await processIncomingMessage({
        roomKey,
        channelKey,
        senderName,
        messageText,
        isGroupChat,
        source: 'android',
      });

      if (outcome.action === 'reply') {
        if ((clientDisconnected || req.destroyed || res.closed) && outcome.dispatchId) {
          markBridgeDispatchQueuedFallback(outcome.dispatchId);
          return;
        }
        res.json(formatAndroidBridgeOutcome(outcome, roomKey, channelKey));
        return;
      }

      if (clientDisconnected || req.destroyed || res.closed) {
        return;
      }

      res.json(formatAndroidBridgeOutcome(outcome, roomKey, channelKey));
    } catch (err) {
      if (clientDisconnected || req.destroyed || res.closed) {
        return;
      }
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.get('/api/kakao/jobs/:jobId', requireAndroidBridgeAuth, (req, res) => {
    const jobId = sanitizeString(req.params.jobId, 64);
    const job = bridgeJobs.get(jobId);
    if (!job) {
      res.status(404).json({ error: '처리 작업을 찾을 수 없습니다.' });
      return;
    }
    if (job.status === 'processing') {
      res.json({
        status: 'processing',
        action: 'processing',
        jobId: job.id,
        pollAfterMs: 650,
      });
      return;
    }
    if (job.status === 'error') {
      res.status(job.errorStatus || 500).json({
        status: 'error',
        error: job.errorMessage || '브릿지 답장 생성 중 오류가 발생했습니다.',
      });
      return;
    }
    job.polledAfterDone = true;
    res.json({
      status: 'done',
      ...(job.payload || { action: 'ignore' }),
    });
  });

  app.post('/api/kakao/dispatch/:id/ack', requireAndroidBridgeAuth, (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const sentCount =
      req.body?.sentCount !== undefined ? clampInt(req.body.sentCount, 0, 20, 0) : 1;
    const errorReason = sanitizeString(req.body?.errorReason, 300) || undefined;
    const updated = ackBridgeDispatch(id, sentCount, errorReason);
    if (!updated) {
      res.status(404).json({ error: '전송 추적 항목을 찾을 수 없습니다.' });
      return;
    }
    res.json({ ok: true, dispatch: updated });
  });

  app.get('/api/kakao/outbox', requireAndroidBridgeAuth, (_req, res) => {
    const queueItems = listOutboxQueue().map((item) => {
      const room = getRoomById(item.roomId);
      const replyBubbles = item.finalReply
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        id: item.id,
        roomId: item.roomId,
        roomKey: item.roomKey,
        channelKey: item.channelKey ?? room?.channelKey ?? null,
        replyText: item.finalReply,
        replyBubbles,
        bubbleIntervalMs: room?.bubbleIntervalMs ?? 1200,
        keepNotifRecord: room?.keepNotifRecord ?? true,
        updatedAt: item.updatedAt,
      };
    });

    const fallbackItems = listFallbackOutboxDispatches().map((item) => {
      const room = getRoomById(item.roomId);
      return {
        id: item.id,
        roomId: item.roomId,
        roomKey: item.roomKey,
        channelKey: item.channelKey ?? room?.channelKey ?? null,
        replyText: item.replyBubbles.join('\n'),
        replyBubbles: item.replyBubbles,
        bubbleIntervalMs: item.bubbleIntervalMs ?? 1200,
        keepNotifRecord: item.keepNotifRecord ?? true,
        updatedAt: item.updatedAt,
      };
    });

    res.json({ items: [...queueItems, ...fallbackItems] });
  });

  app.post('/api/kakao/outbox/:id/ack', requireAndroidBridgeAuth, (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const sentCount =
      req.body?.sentCount !== undefined ? clampInt(req.body.sentCount, 0, 20, 0) : 1;
    const errorReason = sanitizeString(req.body?.errorReason, 300) || undefined;

    if (id.startsWith('dsp_')) {
      const updated = ackBridgeDispatch(id, sentCount, errorReason);
      if (!updated) {
        res.status(404).json({ error: '대기 항목을 찾을 수 없습니다.' });
        return;
      }
      res.json({ ok: true, item: updated });
      return;
    }

    const updated = markQueueDispatched(id, sentCount, errorReason);
    if (!updated) {
      res.status(404).json({ error: '대기 항목을 찾을 수 없습니다.' });
      return;
    }
    res.json({ ok: true, item: updated });
  });

  // Approval Queue Dashboard Endpoints
  app.post('/api/queue/:id/approve', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const existing = getQueueItemById(id);
    if (!existing) {
      res.status(404).json({ error: '승인 대기 항목을 찾을 수 없습니다.' });
      return;
    }
    const finalReply = sanitizeString(req.body?.finalReply, 1000) || existing.aiDraft;
    const learnFromEdit = req.body?.learnFromEdit !== false;
    const item = approveQueueItem(id, finalReply);

    let learnedToneName: string | null = null;
    if (learnFromEdit && finalReply.trim() !== existing.aiDraft.trim()) {
      const room = getRoomById(existing.roomId);
      const targetTone =
        (room?.toneProfileId ? getToneProfileById(room.toneProfileId) : null) ||
        getDefaultToneProfile();
      if (targetTone) {
        const updatedTone = prependToneConversationPair(targetTone.id, {
          incoming: existing.incomingText,
          reply: finalReply.trim(),
          rejectedReply: existing.aiDraft,
          note: '승인 수정 학습',
        });
        if (updatedTone) {
          learnedToneName = updatedTone.name;
          void warmToneEmbeddings(updatedTone);
        }
      }
    }

    res.json({ item, learnedToneName });
  });

  app.post('/api/queue/:id/simulate-dispatch', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const item = markQueueDispatched(id);
    if (!item) {
      res.status(404).json({ error: '승인 대기 항목을 찾을 수 없습니다.' });
      return;
    }
    res.json({ item });
  });

  app.post('/api/queue/:id/regenerate', async (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const item = getQueueItemById(id);
    if (!item) {
      res.status(404).json({ error: '승인 대기 항목을 찾을 수 없습니다.' });
      return;
    }
    const room = getRoomById(item.roomId);
    if (!room) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }

    const extraInstruction = sanitizeString(req.body?.extraInstruction, 300);
    const bridge = getBridgeSettings(resolveAppUrl(req));
    const contextMessages = getRoomContextMessages(room.id, room.contextWindow).filter(
      (m) => m.id !== item.incomingMessageId
    );

    const activeTone = room.toneProfileId ? getToneProfileById(room.toneProfileId) : null;
    const activeMemories = listPersonaMemories(room.id);

    try {
      const aiResult = await generateKakaoReply({
        room,
        contextMessages,
        incomingSender: item.senderName,
        incomingText: item.incomingText,
        globalGuardrails: bridge.globalGuardrails,
        myStatusNote: bridge.myStatusNote,
        toneProfile: activeTone,
        memories: activeMemories,
        extraInstruction,
      });
      const updated = updateQueueDraft(id, aiResult.replyText);
      res.json({ item: updated });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/queue/:id/dismiss', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const item = dismissQueueItem(id);
    if (!item) {
      res.status(404).json({ error: '승인 대기 항목을 찾을 수 없습니다.' });
      return;
    }
    res.json({ item });
  });

  // Tone Profile (My Tone Learning) Endpoints
  const parseToneSettingsInput = (raw: unknown): ToneSettings => {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_TONE_SETTINGS };
    const obj = raw as Record<string, unknown>;
    return {
      profanityLevel:
        obj.profanityLevel === 'none' ||
        obj.profanityLevel === 'mild' ||
        obj.profanityLevel === 'moderate'
          ? obj.profanityLevel
          : DEFAULT_TONE_SETTINGS.profanityLevel,
      splitLevel:
        obj.splitLevel === 'single' ||
        obj.splitLevel === 'moderate' ||
        obj.splitLevel === 'frequent'
          ? obj.splitLevel
          : DEFAULT_TONE_SETTINGS.splitLevel,
      emoticonCap:
        obj.emoticonCap === 'low' ||
        obj.emoticonCap === 'normal' ||
        obj.emoticonCap === 'frequent'
          ? obj.emoticonCap
          : DEFAULT_TONE_SETTINGS.emoticonCap,
      antiRepetition:
        typeof obj.antiRepetition === 'boolean'
          ? obj.antiRepetition
          : DEFAULT_TONE_SETTINGS.antiRepetition,
    };
  };

  const parseConversationPairsInput = (raw: unknown): ToneConversationPair[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item, idx) => {
        const rejected = sanitizeString(item.rejectedReply, 500);
        return {
          id: sanitizeString(item.id, 64) || `pair_${Date.now()}_${idx}`,
          incoming: sanitizeString(item.incoming, 500),
          reply: sanitizeString(item.reply, 500),
          ...(rejected ? { rejectedReply: rejected } : {}),
          note: sanitizeString(item.note, 120) || undefined,
        };
      })
      .filter((p) => p.incoming.length > 0 && p.reply.length > 0)
      .slice(0, 1000);
  };

  app.get('/api/tones', (_req, res) => {
    res.json({ tones: listToneProfiles() });
  });

  app.post('/api/tones/analyze', async (req, res) => {
    const name = sanitizeString(req.body?.name, 60) || '내 말투';
    const userNotes = sanitizeString(req.body?.userNotes, 500);
    const rawSamples = Array.isArray(req.body?.sampleMessages)
      ? (req.body.sampleMessages as unknown[])
          .map((s) => sanitizeString(s, 300))
          .filter(Boolean)
          .slice(0, 80)
      : [];
    const conversationPairs = parseConversationPairsInput(req.body?.conversationPairs);

    if (rawSamples.length < 2 && conversationPairs.length < 2) {
      res.status(400).json({ error: '최소 2개 이상의 본인 카톡 문장 또는 대화 쌍을 입력해 주세요.' });
      return;
    }

    try {
      const result = await analyzeToneSamples({
        name,
        sampleMessages: rawSamples,
        conversationPairs,
        userNotes,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/tones/refine', async (req, res) => {
    const name = sanitizeString(req.body?.name, 60) || '내 말투';
    const styleSummary = sanitizeString(req.body?.styleSummary, 2500);
    const rawSamples = Array.isArray(req.body?.sampleMessages)
      ? (req.body.sampleMessages as unknown[])
          .map((s) => sanitizeString(s, 300))
          .filter(Boolean)
          .slice(0, 50)
      : [];
    const conversationPairs = parseConversationPairsInput(req.body?.conversationPairs);
    const settings = parseToneSettingsInput(req.body?.settings);

    if (!styleSummary && rawSamples.length === 0 && conversationPairs.length === 0) {
      res.status(400).json({ error: '다듬을 말투 지침이나 문장 예시를 먼저 입력해 주세요.' });
      return;
    }

    try {
      const result = await refineToneProfile({
        name,
        styleSummary,
        sampleMessages: rawSamples,
        conversationPairs,
        settings,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/tones/preview', async (req, res) => {
    const name = sanitizeString(req.body?.name, 60) || '내 말투';
    const styleSummary = sanitizeString(req.body?.styleSummary, 2500);
    const incomingText = sanitizeString(req.body?.incomingText, 500);
    const situationHint = sanitizeString(req.body?.situationHint, 300);
    const splitReplyEnabled = Boolean(req.body?.splitReplyEnabled);
    const sampleMessages = Array.isArray(req.body?.sampleMessages)
      ? (req.body.sampleMessages as unknown[])
          .map((s) => sanitizeString(s, 300))
          .filter(Boolean)
          .slice(0, 150)
      : [];
    const conversationPairs = parseConversationPairsInput(req.body?.conversationPairs);
    const settings = parseToneSettingsInput(req.body?.settings);
    const recentTurns = Array.isArray(req.body?.recentTurns)
      ? (req.body.recentTurns as unknown[])
          .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object')
          .map((t) => ({
            incoming: sanitizeString(t.incoming, 500),
            reply: sanitizeString(t.reply, 500),
          }))
          .filter((t) => t.incoming && t.reply)
          .slice(-6)
      : [];

    if (!incomingText) {
      res.status(400).json({ error: '테스트할 상대방 메시지를 입력해 주세요.' });
      return;
    }
    if (!styleSummary && sampleMessages.length === 0 && conversationPairs.length === 0) {
      res.status(400).json({ error: '먼저 말투 예시를 입력하거나 AI 분석을 실행해 주세요.' });
      return;
    }

    try {
      const result = await previewToneReply({
        name,
        styleSummary,
        sampleMessages,
        conversationPairs,
        settings,
        memories: listPersonaMemories(),
        recentTurns,
        incomingText,
        situationHint,
        splitReplyEnabled,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/tones', (req, res) => {
    const name = sanitizeString(req.body?.name, 60);
    const description = sanitizeString(req.body?.description, 300);
    const styleSummary = sanitizeString(req.body?.styleSummary, 2500);
    const isDefault = Boolean(req.body?.isDefault);
    const sampleMessages = Array.isArray(req.body?.sampleMessages)
      ? (req.body.sampleMessages as unknown[])
          .map((s) => sanitizeString(s, 300))
          .filter(Boolean)
          .slice(0, 150)
      : [];
    const conversationPairs = parseConversationPairsInput(req.body?.conversationPairs);
    const settings = parseToneSettingsInput(req.body?.settings);

    if (!name) {
      res.status(400).json({ error: '말투 프로필 이름을 입력해 주세요.' });
      return;
    }
    if (sampleMessages.length === 0 && conversationPairs.length === 0 && !styleSummary) {
      res.status(400).json({ error: '본인 카톡 예시 문장, 대화 쌍, 또는 말투 지침을 입력해 주세요.' });
      return;
    }

    const tone = createToneProfile({
      name,
      description,
      sampleMessages,
      conversationPairs,
      styleSummary,
      settings,
      isDefault,
    });
    void warmToneEmbeddings(tone);

    res.status(201).json({ tone });
  });

  app.patch('/api/tones/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const existing = getToneProfileById(id);
    if (!existing) {
      res.status(404).json({ error: '말투 프로필을 찾을 수 없습니다.' });
      return;
    }

    const patch: Partial<{
      name: string;
      description: string;
      sampleMessages: string[];
      conversationPairs: ToneConversationPair[];
      styleSummary: string;
      settings: ToneSettings;
      isDefault: boolean;
    }> = {};

    if (req.body?.name !== undefined) {
      const nm = sanitizeString(req.body.name, 60);
      if (!nm) {
        res.status(400).json({ error: '말투 프로필 이름은 비워둘 수 없습니다.' });
        return;
      }
      patch.name = nm;
    }
    if (req.body?.description !== undefined) {
      patch.description = sanitizeString(req.body.description, 300);
    }
    if (req.body?.styleSummary !== undefined) {
      patch.styleSummary = sanitizeString(req.body.styleSummary, 2500);
    }
    if (req.body?.isDefault !== undefined) {
      patch.isDefault = Boolean(req.body.isDefault);
    }
    if (Array.isArray(req.body?.sampleMessages)) {
      patch.sampleMessages = (req.body.sampleMessages as unknown[])
        .map((s) => sanitizeString(s, 300))
        .filter(Boolean)
        .slice(0, 150);
    }
    if (Array.isArray(req.body?.conversationPairs)) {
      patch.conversationPairs = parseConversationPairsInput(req.body.conversationPairs);
    }
    if (req.body?.settings && typeof req.body.settings === 'object') {
      patch.settings = parseToneSettingsInput(req.body.settings);
    }

    const updated = updateToneProfile(id, patch);
    if (updated) {
      void warmToneEmbeddings(updated);
    }
    res.json({ tone: updated });
  });

  app.post('/api/tones/:id/apply-all', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const tone = getToneProfileById(id);
    if (!tone) {
      res.status(404).json({ error: '말투 프로필을 찾을 수 없습니다.' });
      return;
    }
    updateToneProfile(id, { isDefault: true });
    const updatedCount = applyToneToAllRooms(id);
    res.json({ ok: true, updatedCount });
  });

  app.delete('/api/tones/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const deleted = deleteToneProfile(id);
    if (!deleted) {
      res.status(404).json({ error: '말투 프로필을 찾을 수 없습니다.' });
      return;
    }
    res.json({ ok: true });
  });

  // Persistent Self & Relationship Memory Endpoints
  const parseMemoryCategory = (raw: unknown): MemoryCategory => {
    const valid: MemoryCategory[] = [
      'identity',
      'hobby_game',
      'interest',
      'relationship',
      'preference',
      'life_event',
    ];
    return valid.includes(raw as MemoryCategory) ? (raw as MemoryCategory) : 'identity';
  };

  app.get('/api/memories', (req, res) => {
    const scope = sanitizeString(req.query?.scope, 64) || undefined;
    res.json({ memories: listPersonaMemories(scope) });
  });

  app.post('/api/memories', (req, res) => {
    const title = sanitizeString(req.body?.title, 80);
    const fact = sanitizeString(req.body?.fact, 400);
    if (!title || !fact) {
      res.status(400).json({ error: '기억 제목과 사실 내용을 모두 입력해 주세요.' });
      return;
    }
    const category = parseMemoryCategory(req.body?.category);
    const scope = sanitizeString(req.body?.scope, 64) || 'global';
    const keywords = sanitizeKeywords(req.body?.keywords);
    const memory = createPersonaMemory({
      category,
      scope,
      title,
      fact,
      keywords,
      source: 'manual',
    });
    void warmMemoryEmbeddings([memory]);
    res.status(201).json({ memory });
  });

  app.patch('/api/memories/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    if (!getPersonaMemoryById(id)) {
      res.status(404).json({ error: '기억 항목을 찾을 수 없습니다.' });
      return;
    }
    const patch: Record<string, unknown> = {};
    if (req.body?.category !== undefined) patch.category = parseMemoryCategory(req.body.category);
    if (req.body?.scope !== undefined) patch.scope = sanitizeString(req.body.scope, 64) || 'global';
    if (req.body?.title !== undefined) {
      const t = sanitizeString(req.body.title, 80);
      if (t) patch.title = t;
    }
    if (req.body?.fact !== undefined) {
      const f = sanitizeString(req.body.fact, 400);
      if (f) patch.fact = f;
    }
    if (req.body?.keywords !== undefined) {
      patch.keywords = sanitizeKeywords(req.body.keywords);
    }
    const memory = updatePersonaMemory(id, patch);
    if (memory) {
      void warmMemoryEmbeddings([memory]);
    }
    res.json({ memory });
  });

  app.delete('/api/memories/:id', (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const deleted = deletePersonaMemory(id);
    if (!deleted) {
      res.status(404).json({ error: '기억 항목을 찾을 수 없습니다.' });
      return;
    }
    res.json({ ok: true });
  });

  app.delete('/api/memories', (req, res) => {
    const scope = sanitizeString(req.query?.scope, 64) || undefined;
    const deletedCount = clearPersonaMemories(scope);
    res.json({ ok: true, deletedCount });
  });

  app.post('/api/memories/extract-kakao', async (req, res) => {
    const speakerName = sanitizeString(req.body?.speakerName, 60);
    const styleHint = sanitizeString(req.body?.styleHint, 500);
    const rawScope = sanitizeString(req.body?.scope, 64) || 'global';
    const targetRoom = rawScope !== 'global' ? getRoomById(rawScope) : null;
    const scope = targetRoom ? targetRoom.id : 'global';
    const scopeMode =
      req.body?.scopeMode === 'room_only' ? 'room_only' : 'split_relationship';
    const excerpts = Array.isArray(req.body?.excerpts)
      ? (req.body.excerpts as unknown[])
          .map((e) => sanitizeString(e, 450))
          .filter(Boolean)
          .slice(0, 240)
      : [];

    if (!speakerName || excerpts.length < 3) {
      res.status(400).json({ error: '내 카톡 이름과 충분한 대화 발췌가 필요합니다.' });
      return;
    }

    try {
      const existingMemories = listPersonaMemories(scope === 'global' ? undefined : scope);
      const extracted = await extractSelfMemoryFromKakao({
        speakerName,
        excerpts,
        existingMemories,
        styleHint: targetRoom
          ? `${styleHint ? `${styleHint} · ` : ''}대화방 대상: ${targetRoom.displayName}`
          : styleHint,
      });

      const savedResult = upsertPersonaMemories(
        extracted.memories.map((m) => {
          let resolvedScope = 'global';
          if (scope !== 'global') {
            if (scopeMode === 'room_only') {
              resolvedScope = scope;
            } else if (m.category === 'relationship' || m.category === 'life_event') {
              resolvedScope = scope;
            }
          }
          return {
            ...m,
            scope: resolvedScope,
            source: 'kakao_extract',
          };
        })
      );

      void warmMemoryEmbeddings(savedResult.memories);

      res.json({
        inserted: savedResult.inserted,
        updated: savedResult.updated,
        savedMemories: savedResult.memories,
        allMemories: listPersonaMemories(),
        styleSummary: extracted.styleSummary,
        curatedPairs: extracted.curatedPairs,
        modelUsed: extracted.modelUsed,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/rooms/:id/learn-memory', async (req, res) => {
    const id = sanitizeString(req.params.id, 64);
    const room = getRoomById(id);
    if (!room) {
      res.status(404).json({ error: '대화방을 찾을 수 없습니다.' });
      return;
    }
    const messages = listRoomMessages(id, 60);
    if (messages.length < 2) {
      res.status(400).json({ error: '기억으로 추출할 대화가 아직 충분하지 않습니다 (최소 2건).' });
      return;
    }

    try {
      const existingMemories = listPersonaMemories(room.id);
      const result = await consolidateChatMemories({
        room,
        messages,
        existingMemories,
      });
      const saved = upsertPersonaMemories(
        result.newMemories.map((m) => ({
          ...m,
          source: 'chat_learned',
        }))
      );
      void warmMemoryEmbeddings(saved.memories);
      res.json({
        inserted: saved.inserted,
        updated: saved.updated,
        savedMemories: saved.memories,
        allMemories: listPersonaMemories(),
        modelUsed: result.modelUsed,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Bridge Configuration Endpoints
  app.post('/api/bridge/token', (req, res) => {
    const rotated = rotateBridgeToken();
    res.json({
      ...rotated,
      bridge: getBridgeSettings(resolveAppUrl(req)),
    });
  });

  app.patch('/api/bridge/settings', (req, res) => {
    const globalGuardrails =
      req.body?.globalGuardrails !== undefined
        ? sanitizeString(req.body.globalGuardrails, 1500)
        : undefined;
    const defaultUnknownRoomMode =
      req.body?.defaultUnknownRoomMode === 'off'
        ? 'off'
        : req.body?.defaultUnknownRoomMode === 'approval'
          ? 'approval'
          : undefined;
    let defaultToneProfileId: string | null | undefined = undefined;
    if (req.body?.defaultToneProfileId !== undefined) {
      if (req.body.defaultToneProfileId === null || req.body.defaultToneProfileId === '') {
        defaultToneProfileId = null;
      } else {
        const tid = sanitizeString(req.body.defaultToneProfileId, 64);
        defaultToneProfileId = tid && getToneProfileById(tid) ? tid : null;
      }
    }
    const collectUnknownRooms =
      req.body?.collectUnknownRooms !== undefined
        ? Boolean(req.body.collectUnknownRooms)
        : undefined;
    const quietHoursEnabled =
      req.body?.quietHoursEnabled !== undefined
        ? Boolean(req.body.quietHoursEnabled)
        : undefined;
    const quietHoursStart =
      req.body?.quietHoursStart !== undefined
        ? sanitizeHHMM(req.body.quietHoursStart, '00:00')
        : undefined;
    const quietHoursEnd =
      req.body?.quietHoursEnd !== undefined
        ? sanitizeHHMM(req.body.quietHoursEnd, '07:30')
        : undefined;
    const myStatusNote =
      req.body?.myStatusNote !== undefined
        ? sanitizeString(req.body.myStatusNote, 300)
        : undefined;
    const sensitiveKeywords =
      req.body?.sensitiveKeywords !== undefined
        ? sanitizeString(req.body.sensitiveKeywords, 500)
        : undefined;
    const ignoreMediaOnlyNotifications =
      req.body?.ignoreMediaOnlyNotifications !== undefined
        ? Boolean(req.body.ignoreMediaOnlyNotifications)
        : undefined;

    updateBridgeSettings({
      globalGuardrails,
      defaultUnknownRoomMode,
      defaultToneProfileId,
      collectUnknownRooms,
      quietHoursEnabled,
      quietHoursStart,
      quietHoursEnd,
      myStatusNote,
      sensitiveKeywords,
      ignoreMediaOnlyNotifications,
    });
    res.json({ bridge: getBridgeSettings(resolveAppUrl(req)) });
  });

  // Frontend Serving (Vite dev middleware in dev, dist/ in production)
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TalkRelay Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
