import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_TONE_SETTINGS,
  type BridgeSettings,
  type ChatMessage,
  type MemoryCategory,
  type MemorySource,
  type MessageDirection,
  type MessageStatus,
  type PersonaMemory,
  type QueueItem,
  type QueueStatus,
  type RecencyWeightMode,
  type ReplyMode,
  type Room,
  type RoomType,
  type ToneConversationPair,
  type ToneProfile,
  type ToneSettings,
  type UncollectedDetection,
} from '../src/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'talkrelay.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    room_key TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    room_type TEXT NOT NULL DEFAULT 'direct',
    reply_mode TEXT NOT NULL DEFAULT 'off',
    relationship_preset TEXT NOT NULL DEFAULT 'friend',
    persona_prompt TEXT NOT NULL,
    context_window INTEGER NOT NULL DEFAULT 20,
    cooldown_seconds INTEGER NOT NULL DEFAULT 2,
    reply_delay_min_seconds INTEGER NOT NULL DEFAULT 2,
    reply_delay_max_seconds INTEGER NOT NULL DEFAULT 5,
    split_reply_enabled INTEGER NOT NULL DEFAULT 1,
    bubble_interval_ms INTEGER NOT NULL DEFAULT 1200,
    keep_notif_record INTEGER NOT NULL DEFAULT 1,
    trigger_keywords_json TEXT NOT NULL DEFAULT '[]',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    direction TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'simulator',
    created_at TEXT NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_room_created
    ON messages(room_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS reply_queue (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    room_key TEXT NOT NULL,
    room_display_name TEXT NOT NULL,
    incoming_message_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    incoming_text TEXT NOT NULL,
    ai_draft TEXT NOT NULL,
    final_reply TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    dispatched_at TEXT,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS bridge_settings (
    id TEXT PRIMARY KEY,
    token_hash TEXT,
    token_preview TEXT,
    token_updated_at TEXT,
    global_guardrails TEXT NOT NULL,
    default_unknown_room_mode TEXT NOT NULL DEFAULT 'off',
    default_tone_profile_id TEXT,
    collect_unknown_rooms INTEGER NOT NULL DEFAULT 1,
    quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_hours_start TEXT NOT NULL DEFAULT '00:00',
    quiet_hours_end TEXT NOT NULL DEFAULT '07:30',
    my_status_note TEXT NOT NULL DEFAULT '',
    sensitive_keywords TEXT NOT NULL DEFAULT '계좌,송금,이체,비밀번호,인증번호,신분증,급해',
    ignore_media_only_notifications INTEGER NOT NULL DEFAULT 1,
    burst_debounce_ms INTEGER NOT NULL DEFAULT 3200
  );

  CREATE TABLE IF NOT EXISTS tone_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    sample_messages_json TEXT NOT NULL DEFAULT '[]',
    style_summary TEXT NOT NULL DEFAULT '',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS uncollected_detections (
    id TEXT PRIMARY KEY,
    room_key TEXT UNIQUE NOT NULL,
    sender_name TEXT NOT NULL,
    last_message TEXT NOT NULL,
    is_group_chat INTEGER NOT NULL DEFAULT 0,
    hit_count INTEGER NOT NULL DEFAULT 1,
    last_detected_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS persona_memories (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL DEFAULT 'identity',
    scope TEXT NOT NULL DEFAULT 'global',
    title TEXT NOT NULL,
    fact TEXT NOT NULL,
    keywords_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_persona_memories_scope
    ON persona_memories(scope, updated_at DESC);

  CREATE TABLE IF NOT EXISTS bridge_dispatches (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    room_key TEXT NOT NULL,
    incoming_message_id TEXT NOT NULL,
    outgoing_message_ids_json TEXT NOT NULL,
    reply_bubbles_json TEXT NOT NULL,
    bubble_interval_ms INTEGER NOT NULL DEFAULT 1200,
    keep_notif_record INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'in_flight',
    available_at TEXT NOT NULL,
    error_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_bridge_dispatches_status_avail
    ON bridge_dispatches(status, available_at);

  CREATE TABLE IF NOT EXISTS embedding_cache (
    text_hash TEXT PRIMARY KEY,
    model TEXT NOT NULL,
    vector_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

function ensureColumn(tableName: string, columnName: string, definition: string): void {
  const cols = db
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

ensureColumn('rooms', 'tone_profile_id', 'TEXT');
ensureColumn('rooms', 'reply_delay_min_seconds', 'INTEGER NOT NULL DEFAULT 2');
ensureColumn('rooms', 'reply_delay_max_seconds', 'INTEGER NOT NULL DEFAULT 5');
ensureColumn('rooms', 'split_reply_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('rooms', 'bubble_interval_ms', 'INTEGER NOT NULL DEFAULT 1200');
ensureColumn('rooms', 'keep_notif_record', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('rooms', 'trigger_keywords_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('rooms', 'channel_key', 'TEXT');
ensureColumn('reply_queue', 'channel_key', 'TEXT');
ensureColumn('bridge_dispatches', 'channel_key', 'TEXT');

ensureColumn('bridge_settings', 'default_tone_profile_id', 'TEXT');
ensureColumn('bridge_settings', 'collect_unknown_rooms', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('bridge_settings', 'quiet_hours_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('bridge_settings', 'quiet_hours_start', "TEXT NOT NULL DEFAULT '00:00'");
ensureColumn('bridge_settings', 'quiet_hours_end', "TEXT NOT NULL DEFAULT '07:30'");
ensureColumn('bridge_settings', 'my_status_note', "TEXT NOT NULL DEFAULT ''");
ensureColumn(
  'bridge_settings',
  'sensitive_keywords',
  "TEXT NOT NULL DEFAULT '계좌,송금,이체,비밀번호,인증번호,신분증,급해'"
);
ensureColumn('bridge_settings', 'ignore_media_only_notifications', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('bridge_settings', 'burst_debounce_ms', 'INTEGER NOT NULL DEFAULT 3200');
ensureColumn('tone_profiles', 'conversation_pairs_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tone_profiles', 'tone_settings_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('tone_profiles', 'sample_weights_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tone_profiles', 'recency_mode', "TEXT NOT NULL DEFAULT 'balanced'");

function nowIso(offsetMs = 0): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function verifyTimingSafeHash(rawToken: string, expectedHexHash: string): boolean {
  const actualHex = hashToken(rawToken);
  const a = Buffer.from(actualHex, 'hex');
  const b = Buffer.from(expectedHexHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function hashOwnerPassword(rawPassword: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(rawPassword, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyOwnerPassword(rawPassword: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex || expectedHex.length !== 128) return false;
  const derived = crypto.scryptSync(rawPassword, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hasAdminPasswordHash(): boolean {
  const row = db
    .prepare('SELECT value FROM schema_meta WHERE key = ?')
    .get('owner_password_hash') as { value: string } | undefined;
  return Boolean(row?.value);
}

export function verifyStoredAdminPassword(rawPassword: string): boolean {
  const row = db
    .prepare('SELECT value FROM schema_meta WHERE key = ?')
    .get('owner_password_hash') as { value: string } | undefined;
  if (!row?.value) return false;
  return verifyOwnerPassword(rawPassword, row.value);
}

export function claimAdminPasswordIfUnset(rawPassword: string): boolean {
  const passwordHash = hashOwnerPassword(rawPassword);
  const now = nowIso();
  const res = db
    .prepare('INSERT OR IGNORE INTO schema_meta (key, value, updated_at) VALUES (?, ?, ?)')
    .run('owner_password_hash', passwordHash, now);
  return Number(res.changes) > 0;
}

export function updateAdminPasswordHash(rawPassword: string): number {
  const passwordHash = hashOwnerPassword(rawPassword);
  db.prepare(
    'INSERT OR REPLACE INTO schema_meta (key, value, updated_at) VALUES (?, ?, ?)'
  ).run('owner_password_hash', passwordHash, nowIso());
  return bumpOwnerAuthVersion();
}

export function getOwnerAuthVersion(): number {
  const row = db
    .prepare('SELECT value FROM schema_meta WHERE key = ?')
    .get('owner_auth_version') as { value: string } | undefined;
  const parsed = Number(row?.value ?? '1');
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 1;
}

export function bumpOwnerAuthVersion(): number {
  const next = getOwnerAuthVersion() + 1;
  db.prepare(
    'INSERT OR REPLACE INTO schema_meta (key, value, updated_at) VALUES (?, ?, ?)'
  ).run('owner_auth_version', String(next), nowIso());
  return next;
}

function seedInitialData(): void {
  const existingSettings = db
    .prepare('SELECT id FROM bridge_settings WHERE id = ?')
    .get('default');

  if (!existingSettings) {
    db.prepare(
      `INSERT INTO bridge_settings (
        id, token_hash, token_preview, token_updated_at, global_guardrails,
        default_unknown_room_mode, collect_unknown_rooms, quiet_hours_enabled,
        quiet_hours_start, quiet_hours_end, my_status_note, sensitive_keywords,
        ignore_media_only_notifications
      ) VALUES (?, NULL, NULL, NULL, ?, ?, 1, 0, '00:00', '07:30', '', '계좌,송금,이체,비밀번호,인증번호,신분증,급해', 1)`
    ).run(
      'default',
      '금전 거래, 비밀번호, 인증번호 요청에는 절대 응하지 마세요. 확정되지 않은 일정은 "확인 후 답장할게" 또는 "확인 후 말씀드리겠습니다"로 답하고, 실제 카카오톡 메신저처럼 자연스럽고 간결하게 작성하세요.',
      'off'
    );
  }

  // One-time migration: unify unknown room handling straight into Persona list with default 'off'
  const migratedOffFlag = db
    .prepare('SELECT value FROM schema_meta WHERE key = ?')
    .get('default_unknown_room_mode_off_v1') as { value: string } | undefined;
  if (!migratedOffFlag) {
    db.prepare(
      `UPDATE bridge_settings
       SET default_unknown_room_mode = 'off', collect_unknown_rooms = 1
       WHERE id = 'default'`
    ).run();
    db.prepare('DELETE FROM uncollected_detections').run();
    db.prepare(
      'INSERT OR REPLACE INTO schema_meta (key, value, updated_at) VALUES (?, ?, ?)'
    ).run('default_unknown_room_mode_off_v1', '1', nowIso());
  }

  const roomCountRow = db.prepare('SELECT COUNT(*) as cnt FROM rooms').get() as { cnt: number };
  if (roomCountRow.cnt > 0) {
    return;
  }

  const room1Id = 'room_minsu';
  const room2Id = 'room_teamlead';
  const room3Id = 'room_family';

  const insertRoom = db.prepare(
    `INSERT INTO rooms (
      id, room_key, display_name, room_type, reply_mode, relationship_preset,
      persona_prompt, context_window, cooldown_seconds,
      reply_delay_min_seconds, reply_delay_max_seconds,
      split_reply_enabled, bubble_interval_ms, keep_notif_record, trigger_keywords_json,
      is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  );

  insertRoom.run(
    room1Id,
    '김민수',
    '김민수 (대학 동기)',
    'direct',
    'auto',
    'friend',
    '오랜 대학 동기처럼 편한 반말로 답장해. 리액션이 필요하면 짧은 반응 한 줄 먼저 보내고 이어서 한 줄 더 보내는 식으로 자연스럽게 대답해 줘.',
    30,
    2,
    2,
    5,
    1,
    1100,
    1,
    '[]',
    nowIso(-3600_000),
    nowIso(-600_000)
  );

  insertRoom.run(
    room2Id,
    '박팀장님',
    '박지훈 팀장님',
    'direct',
    'approval',
    'colleague',
    '직장 상사에게 보내는 정중하고 군더더기 없는 해요체를 사용해. 보고서나 회의 일정 관련 질문에는 내가 직접 확인 전까지 임의로 확답하지 말고 "확인 후 바로 공유드리겠습니다" 형태로 초안을 작성해.',
    30,
    3,
    3,
    7,
    0,
    1200,
    1,
    '[]',
    nowIso(-7200_000),
    nowIso(-300_000)
  );

  insertRoom.run(
    room3Id,
    '우리집 단톡방',
    '우리집 단톡방',
    'group',
    'approval',
    'partner',
    '가족 단톡방이야. 다정하고 공손한 반말/존댓말 섞인 편한 말투로 짧게 답장해. 식사 여부나 귀가 시간 관련 질문에 부드럽게 응답 초안을 만들어 줘.',
    20,
    5,
    2,
    6,
    1,
    1200,
    1,
    '[]',
    nowIso(-8600_000),
    nowIso(-900_000)
  );

  const insertMessage = db.prepare(
    `INSERT INTO messages (id, room_id, sender_name, direction, content, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertMessage.run(
    'msg_seed_1',
    room1Id,
    '김민수',
    'incoming',
    '야 이번 주 토요일 저녁에 강남역 쪽에서 볼래?',
    'auto_sent',
    'simulator',
    nowIso(-1800_000)
  );
  insertMessage.run(
    'msg_seed_2',
    room1Id,
    '나 (AI)',
    'outgoing',
    '오 좋지! 토요일 6시 반쯤 강남역 11번 출구 쪽 어때?',
    'auto_sent',
    'simulator',
    nowIso(-1750_000)
  );
  insertMessage.run(
    'msg_seed_3',
    room1Id,
    '김민수',
    'incoming',
    '완전 좋지 ㅋㅋ 그때 보자!',
    'auto_sent',
    'simulator',
    nowIso(-1700_000)
  );

  const teamleadMsgId = 'msg_seed_4';
  insertMessage.run(
    teamleadMsgId,
    room2Id,
    '박팀장님',
    'incoming',
    '혹시 지난주 진행한 A사 미팅 요약본 오늘 오후 3시 전까지 공유 가능할까요?',
    'pending_approval',
    'android',
    nowIso(-420_000)
  );

  db.prepare(
    `INSERT INTO reply_queue (
      id, room_id, room_key, room_display_name, incoming_message_id, sender_name,
      incoming_text, ai_draft, final_reply, status, created_at, updated_at, dispatched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    'queue_seed_1',
    room2Id,
    '박팀장님',
    '박지훈 팀장님',
    teamleadMsgId,
    '박팀장님',
    '혹시 지난주 진행한 A사 미팅 요약본 오늘 오후 3시 전까지 공유 가능할까요?',
    '네 팀장님! 현재 확인 중이며, 정리 마무리해서 오후 3시 전까지 공유드리겠습니다.',
    '네 팀장님! 현재 확인 중이며, 정리 마무리해서 오후 3시 전까지 공유드리겠습니다.',
    'pending',
    nowIso(-415_000),
    nowIso(-415_000)
  );
}

seedInitialData();

interface RoomRow {
  id: string;
  room_key: string;
  display_name: string;
  room_type: string;
  reply_mode: string;
  relationship_preset: string;
  persona_prompt: string;
  tone_profile_id: string | null;
  context_window: number;
  cooldown_seconds: number;
  reply_delay_min_seconds: number;
  reply_delay_max_seconds: number;
  split_reply_enabled: number;
  bubble_interval_ms: number;
  keep_notif_record: number;
  trigger_keywords_json: string;
  channel_key?: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
  message_count?: number;
  pending_count?: number;
  last_message_at?: string | null;
}

function parseKeywordsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    }
  } catch {
    // ignore
  }
  return [];
}

function mapRoom(row: RoomRow): Room {
  return {
    id: row.id,
    roomKey: row.room_key,
    displayName: row.display_name,
    roomType: row.room_type as RoomType,
    replyMode: row.reply_mode as ReplyMode,
    relationshipPreset: row.relationship_preset,
    personaPrompt: row.persona_prompt,
    toneProfileId: row.tone_profile_id ?? null,
    contextWindow: row.context_window,
    cooldownSeconds: row.cooldown_seconds,
    replyDelayMinSeconds: row.reply_delay_min_seconds ?? 2,
    replyDelayMaxSeconds: row.reply_delay_max_seconds ?? 5,
    splitReplyEnabled: (row.split_reply_enabled ?? 1) === 1,
    bubbleIntervalMs: row.bubble_interval_ms ?? 1200,
    keepNotifRecord: (row.keep_notif_record ?? 1) === 1,
    triggerKeywords: parseKeywordsJson(row.trigger_keywords_json),
    channelKey: row.channel_key ?? null,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: row.message_count ?? 0,
    pendingCount: row.pending_count ?? 0,
    lastMessageAt: row.last_message_at ?? null,
  };
}

interface ToneProfileRow {
  id: string;
  name: string;
  description: string;
  sample_messages_json: string;
  sample_weights_json?: string;
  recency_mode?: string;
  conversation_pairs_json?: string;
  style_summary: string;
  tone_settings_json?: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

function parseToneSettings(raw: string | null | undefined): ToneSettings {
  if (!raw) return { ...DEFAULT_TONE_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<ToneSettings>;
    return {
      profanityLevel:
        parsed.profanityLevel === 'none' ||
        parsed.profanityLevel === 'mild' ||
        parsed.profanityLevel === 'moderate'
          ? parsed.profanityLevel
          : DEFAULT_TONE_SETTINGS.profanityLevel,
      splitLevel:
        parsed.splitLevel === 'single' ||
        parsed.splitLevel === 'moderate' ||
        parsed.splitLevel === 'frequent'
          ? parsed.splitLevel
          : DEFAULT_TONE_SETTINGS.splitLevel,
      emoticonCap:
        parsed.emoticonCap === 'low' ||
        parsed.emoticonCap === 'normal' ||
        parsed.emoticonCap === 'frequent'
          ? parsed.emoticonCap
          : DEFAULT_TONE_SETTINGS.emoticonCap,
      antiRepetition:
        typeof parsed.antiRepetition === 'boolean'
          ? parsed.antiRepetition
          : DEFAULT_TONE_SETTINGS.antiRepetition,
      typoLevel:
        parsed.typoLevel === 'none' ||
        parsed.typoLevel === 'subtle' ||
        parsed.typoLevel === 'natural'
          ? parsed.typoLevel
          : DEFAULT_TONE_SETTINGS.typoLevel,
    };
  } catch {
    return { ...DEFAULT_TONE_SETTINGS };
  }
}

function parseConversationPairs(raw: string | null | undefined): ToneConversationPair[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is ToneConversationPair =>
          Boolean(x) &&
          typeof x.incoming === 'string' &&
          typeof x.reply === 'string' &&
          x.incoming.trim().length > 0 &&
          x.reply.trim().length > 0
      )
      .map((x, idx) => {
        const recency =
          typeof x.recencyScore === 'number' && Number.isFinite(x.recencyScore)
            ? Math.max(0.05, Math.min(1, Number(x.recencyScore.toFixed(3))))
            : undefined;
        const sentDate =
          typeof x.sentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.sentDate.trim())
            ? x.sentDate.trim()
            : undefined;
        const context =
          typeof x.context === 'string' && x.context.trim() ? x.context.trim() : undefined;
        const chunkId =
          typeof x.chunkId === 'string' && x.chunkId.trim() ? x.chunkId.trim() : undefined;
        return {
          id: typeof x.id === 'string' && x.id.trim() ? x.id : `pair_${idx}_${crypto.randomUUID().slice(0, 6)}`,
          incoming: x.incoming.trim(),
          reply: x.reply.trim(),
          ...(context ? { context } : {}),
          ...(chunkId ? { chunkId } : {}),
          rejectedReply:
            typeof x.rejectedReply === 'string' && x.rejectedReply.trim()
              ? x.rejectedReply.trim()
              : undefined,
          note: typeof x.note === 'string' ? x.note.trim() : undefined,
          ...(recency !== undefined ? { recencyScore: recency } : {}),
          ...(sentDate ? { sentDate } : {}),
        };
      });
  } catch {
    return [];
  }
}

function parseRecencyMode(raw: string | null | undefined): RecencyWeightMode {
  if (raw === 'recent_focus' || raw === 'uniform') return raw;
  return 'balanced';
}

function parseSampleWeights(raw: string | null | undefined, expectedLen: number): number[] {
  if (!raw || expectedLen <= 0) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return [];
    return parsed
      .slice(0, expectedLen)
      .map((v) =>
        typeof v === 'number' && Number.isFinite(v)
          ? Math.max(0.05, Math.min(1, Number(v.toFixed(3))))
          : 1
      );
  } catch {
    return [];
  }
}

function mapToneProfile(row: ToneProfileRow): ToneProfile {
  let sampleMessages: string[] = [];
  try {
    const parsed = JSON.parse(row.sample_messages_json);
    if (Array.isArray(parsed)) {
      sampleMessages = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
    }
  } catch {
    sampleMessages = [];
  }
  const sampleWeights = parseSampleWeights(row.sample_weights_json, sampleMessages.length);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    sampleMessages,
    ...(sampleWeights.length > 0 ? { sampleWeights } : {}),
    recencyMode: parseRecencyMode(row.recency_mode),
    conversationPairs: parseConversationPairs(row.conversation_pairs_json),
    styleSummary: row.style_summary,
    settings: parseToneSettings(row.tone_settings_json),
    isDefault: row.is_default === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface MessageRow {
  id: string;
  room_id: string;
  room_display_name?: string;
  room_key?: string;
  sender_name: string;
  direction: string;
  content: string;
  status: string;
  source: string;
  created_at: string;
}

function mapMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    roomId: row.room_id,
    roomDisplayName: row.room_display_name,
    roomKey: row.room_key,
    senderName: row.sender_name,
    direction: row.direction as MessageDirection,
    content: row.content,
    status: row.status as MessageStatus,
    source: row.source as 'simulator' | 'android' | 'dashboard',
    createdAt: row.created_at,
  };
}

interface QueueRow {
  id: string;
  room_id: string;
  room_key: string;
  room_display_name: string;
  channel_key?: string | null;
  incoming_message_id: string;
  sender_name: string;
  incoming_text: string;
  ai_draft: string;
  final_reply: string;
  status: string;
  created_at: string;
  updated_at: string;
  dispatched_at: string | null;
}

function mapQueue(row: QueueRow): QueueItem {
  return {
    id: row.id,
    roomId: row.room_id,
    roomKey: row.room_key,
    roomDisplayName: row.room_display_name,
    channelKey: row.channel_key ?? null,
    incomingMessageId: row.incoming_message_id,
    senderName: row.sender_name,
    incomingText: row.incoming_text,
    aiDraft: row.ai_draft,
    finalReply: row.final_reply,
    status: row.status as QueueStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    dispatchedAt: row.dispatched_at,
  };
}

export function listRooms(): Room[] {
  const rows = db
    .prepare(
      `SELECT r.*,
        (SELECT COUNT(*) FROM messages m WHERE m.room_id = r.id) AS message_count,
        (SELECT COUNT(*) FROM reply_queue q WHERE q.room_id = r.id AND q.status = 'pending') AS pending_count,
        (SELECT MAX(m.created_at) FROM messages m WHERE m.room_id = r.id) AS last_message_at
      FROM rooms r
      ORDER BY COALESCE(last_message_at, r.updated_at) DESC`
    )
    .all() as unknown as RoomRow[];
  return rows.map(mapRoom);
}

export function getRoomById(id: string): Room | null {
  const row = db
    .prepare(
      `SELECT r.*,
        (SELECT COUNT(*) FROM messages m WHERE m.room_id = r.id) AS message_count,
        (SELECT COUNT(*) FROM reply_queue q WHERE q.room_id = r.id AND q.status = 'pending') AS pending_count,
        (SELECT MAX(m.created_at) FROM messages m WHERE m.room_id = r.id) AS last_message_at
      FROM rooms r WHERE r.id = ?`
    )
    .get(id) as unknown as RoomRow | undefined;
  return row ? mapRoom(row) : null;
}

export function getRoomByKey(roomKey: string): Room | null {
  const row = db
    .prepare('SELECT * FROM rooms WHERE room_key = ?')
    .get(roomKey) as unknown as RoomRow | undefined;
  return row ? mapRoom(row) : null;
}

export function getRoomByChannelKey(channelKey: string): Room | null {
  const clean = channelKey.trim();
  if (!clean) return null;
  const row = db
    .prepare('SELECT * FROM rooms WHERE channel_key = ? LIMIT 1')
    .get(clean) as unknown as RoomRow | undefined;
  return row ? mapRoom(row) : null;
}

export function findIncomingRoom(params: {
  roomKey: string;
  channelKey?: string | null;
  isGroupChat: boolean;
}): { room: Room | null; resolvedRoomKey: string } {
  const cleanChannel = params.channelKey?.trim() || null;
  const cleanRoomKey = params.roomKey.trim();

  if (cleanChannel) {
    const byChannel = getRoomByChannelKey(cleanChannel);
    if (byChannel) {
      if (params.isGroupChat && byChannel.roomType !== 'group') {
        return {
          room: updateRoom(byChannel.id, { roomType: 'group' }) ?? byChannel,
          resolvedRoomKey: byChannel.roomKey,
        };
      }
      return { room: byChannel, resolvedRoomKey: byChannel.roomKey };
    }
  }

  const byKey = getRoomByKey(cleanRoomKey);
  if (byKey) {
    const hasChannelConflict =
      Boolean(cleanChannel) && Boolean(byKey.channelKey) && byKey.channelKey !== cleanChannel;
    const expectedType: RoomType = params.isGroupChat ? 'group' : 'direct';
    const hasTypeConflict =
      Boolean(cleanChannel) && byKey.roomType !== expectedType;

    if (!hasChannelConflict && !hasTypeConflict) {
      if (cleanChannel && !byKey.channelKey) {
        return {
          room: updateRoom(byKey.id, { channelKey: cleanChannel }) ?? byKey,
          resolvedRoomKey: byKey.roomKey,
        };
      }
      return { room: byKey, resolvedRoomKey: byKey.roomKey };
    }

    // Disambiguate colliding roomKey when channelKey or roomType differs
    const suffix = cleanChannel
      ? cleanChannel.split(':').pop()?.slice(-6) || crypto.randomUUID().slice(0, 4)
      : crypto.randomUUID().slice(0, 4);
    const typeTag = params.isGroupChat ? '단톡' : '별도방';
    return {
      room: null,
      resolvedRoomKey: `${cleanRoomKey} (${typeTag}·${suffix})`.slice(0, 80),
    };
  }

  return { room: null, resolvedRoomKey: cleanRoomKey };
}

export function createRoom(input: {
  roomKey: string;
  displayName: string;
  roomType: RoomType;
  replyMode: ReplyMode;
  relationshipPreset: string;
  personaPrompt: string;
  toneProfileId?: string | null;
  contextWindow: number;
  cooldownSeconds: number;
  replyDelayMinSeconds?: number;
  replyDelayMaxSeconds?: number;
  splitReplyEnabled?: boolean;
  bubbleIntervalMs?: number;
  keepNotifRecord?: boolean;
  triggerKeywords?: string[];
  channelKey?: string | null;
}): Room {
  const id = `room_${crypto.randomUUID().slice(0, 8)}`;
  const now = nowIso();
  const minDelay = input.replyDelayMinSeconds ?? 2;
  const maxDelay = Math.max(minDelay, input.replyDelayMaxSeconds ?? 5);
  const cleanChannel = input.channelKey?.trim() || null;
  db.prepare(
    `INSERT INTO rooms (
      id, room_key, display_name, room_type, reply_mode, relationship_preset,
      persona_prompt, tone_profile_id, context_window, cooldown_seconds,
      reply_delay_min_seconds, reply_delay_max_seconds,
      split_reply_enabled, bubble_interval_ms, keep_notif_record, trigger_keywords_json,
      channel_key, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    id,
    input.roomKey,
    input.displayName,
    input.roomType,
    input.replyMode,
    input.relationshipPreset,
    input.personaPrompt,
    input.toneProfileId ?? null,
    input.contextWindow,
    input.cooldownSeconds,
    minDelay,
    maxDelay,
    (input.splitReplyEnabled ?? true) ? 1 : 0,
    input.bubbleIntervalMs ?? 1200,
    (input.keepNotifRecord ?? true) ? 1 : 0,
    JSON.stringify(input.triggerKeywords ?? []),
    cleanChannel,
    now,
    now
  );
  return getRoomById(id)!;
}

export function updateRoom(
  id: string,
  patch: Partial<{
    roomKey: string;
    displayName: string;
    roomType: RoomType;
    replyMode: ReplyMode;
    relationshipPreset: string;
    personaPrompt: string;
    toneProfileId: string | null;
    contextWindow: number;
    cooldownSeconds: number;
    replyDelayMinSeconds: number;
    replyDelayMaxSeconds: number;
    splitReplyEnabled: boolean;
    bubbleIntervalMs: number;
    keepNotifRecord: boolean;
    triggerKeywords: string[];
    channelKey: string | null;
    isActive: boolean;
  }>
): Room | null {
  const existing = getRoomById(id);
  if (!existing) return null;

  const minDelay = patch.replyDelayMinSeconds ?? existing.replyDelayMinSeconds;
  const rawMaxDelay = patch.replyDelayMaxSeconds ?? existing.replyDelayMaxSeconds;

  const next = {
    roomKey: patch.roomKey ?? existing.roomKey,
    displayName: patch.displayName ?? existing.displayName,
    roomType: patch.roomType ?? existing.roomType,
    replyMode: patch.replyMode ?? existing.replyMode,
    relationshipPreset: patch.relationshipPreset ?? existing.relationshipPreset,
    personaPrompt: patch.personaPrompt ?? existing.personaPrompt,
    toneProfileId: patch.toneProfileId !== undefined ? patch.toneProfileId : existing.toneProfileId,
    contextWindow: patch.contextWindow ?? existing.contextWindow,
    cooldownSeconds: patch.cooldownSeconds ?? existing.cooldownSeconds,
    replyDelayMinSeconds: minDelay,
    replyDelayMaxSeconds: Math.max(minDelay, rawMaxDelay),
    splitReplyEnabled: patch.splitReplyEnabled ?? existing.splitReplyEnabled,
    bubbleIntervalMs: patch.bubbleIntervalMs ?? existing.bubbleIntervalMs,
    keepNotifRecord: patch.keepNotifRecord ?? existing.keepNotifRecord,
    triggerKeywords: patch.triggerKeywords ?? existing.triggerKeywords,
    channelKey: patch.channelKey !== undefined ? (patch.channelKey?.trim() || null) : (existing.channelKey ?? null),
    isActive: patch.isActive ?? existing.isActive,
  };

  db.prepare(
    `UPDATE rooms
     SET room_key = ?, display_name = ?, room_type = ?, reply_mode = ?,
         relationship_preset = ?, persona_prompt = ?, tone_profile_id = ?, context_window = ?,
         cooldown_seconds = ?, reply_delay_min_seconds = ?, reply_delay_max_seconds = ?,
         split_reply_enabled = ?, bubble_interval_ms = ?, keep_notif_record = ?,
         trigger_keywords_json = ?, channel_key = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    next.roomKey,
    next.displayName,
    next.roomType,
    next.replyMode,
    next.relationshipPreset,
    next.personaPrompt,
    next.toneProfileId,
    next.contextWindow,
    next.cooldownSeconds,
    next.replyDelayMinSeconds,
    next.replyDelayMaxSeconds,
    next.splitReplyEnabled ? 1 : 0,
    next.bubbleIntervalMs,
    next.keepNotifRecord ? 1 : 0,
    JSON.stringify(next.triggerKeywords),
    next.channelKey,
    next.isActive ? 1 : 0,
    nowIso(),
    id
  );
  return getRoomById(id);
}

export function deleteRoom(id: string): boolean {
  const result = db.prepare('DELETE FROM rooms WHERE id = ?').run(id);
  return result.changes > 0;
}

export function getRoomContextMessages(roomId: string, limit: number): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT * FROM messages
       WHERE room_id = ? AND status NOT IN ('dismissed', 'dispatch_failed')
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(roomId, limit) as unknown as MessageRow[];
  return rows.reverse().map(mapMessage);
}

export function listRoomMessages(roomId: string, limit = 250): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT m.*, r.display_name AS room_display_name, r.room_key AS room_key
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       WHERE m.room_id = ?
       ORDER BY m.created_at DESC
       LIMIT ?`
    )
    .all(roomId, limit) as unknown as MessageRow[];
  return rows.reverse().map(mapMessage);
}

export function clearRoomMessages(roomId: string): number {
  const result = db.prepare('DELETE FROM messages WHERE room_id = ?').run(roomId);
  db.prepare('DELETE FROM reply_queue WHERE room_id = ?').run(roomId);
  db.prepare('DELETE FROM bridge_dispatches WHERE room_id = ?').run(roomId);
  return Number(result.changes);
}

export function deleteSingleMessage(roomId: string, messageId: string): boolean {
  const res = db.prepare('DELETE FROM messages WHERE id = ? AND room_id = ?').run(messageId, roomId);
  return res.changes > 0;
}

export function getRoomMessageById(roomId: string, messageId: string): ChatMessage | null {
  const row = db
    .prepare(
      `SELECT m.*, r.display_name AS room_display_name, r.room_key AS room_key
       FROM messages m JOIN rooms r ON r.id = m.room_id
       WHERE m.id = ? AND m.room_id = ?`
    )
    .get(messageId, roomId) as unknown as MessageRow | undefined;
  return row ? mapMessage(row) : null;
}

export function updateRoomMessageContent(
  roomId: string,
  messageId: string,
  content: string
): ChatMessage | null {
  const clean = content.trim();
  if (!clean) return null;
  const res = db
    .prepare('UPDATE messages SET content = ? WHERE id = ? AND room_id = ?')
    .run(clean, messageId, roomId);
  if (res.changes === 0) return null;
  const row = db
    .prepare(
      `SELECT m.*, r.display_name AS room_display_name, r.room_key AS room_key
       FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?`
    )
    .get(messageId) as unknown as MessageRow | undefined;
  return row ? mapMessage(row) : null;
}

export function insertMessage(input: {
  roomId: string;
  senderName: string;
  direction: MessageDirection;
  content: string;
  status: MessageStatus;
  source: 'simulator' | 'android' | 'dashboard';
  offsetMs?: number;
}): ChatMessage {
  const id = `msg_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso(input.offsetMs ?? 0);
  db.prepare(
    `INSERT INTO messages (id, room_id, sender_name, direction, content, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.roomId,
    input.senderName,
    input.direction,
    input.content,
    input.status,
    input.source,
    now
  );
  const row = db
    .prepare(
      `SELECT m.*, r.display_name AS room_display_name, r.room_key AS room_key
       FROM messages m JOIN rooms r ON r.id = m.room_id WHERE m.id = ?`
    )
    .get(id) as unknown as MessageRow;
  return mapMessage(row);
}

export function updateMessageStatus(id: string, status: MessageStatus): void {
  db.prepare('UPDATE messages SET status = ? WHERE id = ?').run(status, id);
}

export function getLastOutgoingMessageAt(roomId: string): number | null {
  const row = db
    .prepare(
      `SELECT created_at FROM messages
       WHERE room_id = ? AND direction = 'outgoing' AND status NOT IN ('dismissed', 'dispatch_failed')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(roomId) as { created_at: string } | undefined;
  return row ? new Date(row.created_at).getTime() : null;
}

export function listRecentLogs(limit = 120): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT m.*, r.display_name AS room_display_name, r.room_key AS room_key
       FROM messages m
       JOIN rooms r ON r.id = m.room_id
       ORDER BY m.created_at DESC
       LIMIT ?`
    )
    .all(limit) as unknown as MessageRow[];
  return rows.map(mapMessage);
}

export function deleteSingleLogMessage(id: string): boolean {
  const res = db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function clearAllMessageLogs(): number {
  const res = db.prepare('DELETE FROM messages').run();
  db.prepare(`DELETE FROM bridge_dispatches WHERE status IN ('dispatched', 'failed')`).run();
  return Number(res.changes);
}

export function clearQueueHistory(): number {
  const res = db
    .prepare(`DELETE FROM reply_queue WHERE status IN ('dispatched', 'dismissed')`)
    .run();
  return Number(res.changes);
}

export function listQueue(limit = 60): QueueItem[] {
  const rows = db
    .prepare(
      `SELECT * FROM reply_queue
       ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved_queued' THEN 1 ELSE 2 END, created_at DESC
       LIMIT ?`
    )
    .all(limit) as unknown as QueueRow[];
  return rows.map(mapQueue);
}

export function listOutboxQueue(): QueueItem[] {
  const rows = db
    .prepare(
      `SELECT * FROM reply_queue
       WHERE status = 'approved_queued'
       ORDER BY updated_at ASC
       LIMIT 20`
    )
    .all() as unknown as QueueRow[];
  return rows.map(mapQueue);
}

export function getQueueItemById(id: string): QueueItem | null {
  const row = db
    .prepare('SELECT * FROM reply_queue WHERE id = ?')
    .get(id) as unknown as QueueRow | undefined;
  return row ? mapQueue(row) : null;
}

export function createQueueItem(input: {
  roomId: string;
  roomKey: string;
  roomDisplayName: string;
  channelKey?: string | null;
  incomingMessageId: string;
  senderName: string;
  incomingText: string;
  aiDraft: string;
}): QueueItem {
  const id = `q_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso();
  const cleanChannel = input.channelKey?.trim() || null;
  db.prepare(
    `INSERT INTO reply_queue (
      id, room_id, room_key, room_display_name, channel_key, incoming_message_id, sender_name,
      incoming_text, ai_draft, final_reply, status, created_at, updated_at, dispatched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, NULL)`
  ).run(
    id,
    input.roomId,
    input.roomKey,
    input.roomDisplayName,
    cleanChannel,
    input.incomingMessageId,
    input.senderName,
    input.incomingText,
    input.aiDraft,
    input.aiDraft,
    now,
    now
  );
  return getQueueItemById(id)!;
}

export function updateQueueDraft(id: string, aiDraft: string): QueueItem | null {
  db.prepare(
    `UPDATE reply_queue SET ai_draft = ?, final_reply = ?, updated_at = ? WHERE id = ?`
  ).run(aiDraft, aiDraft, nowIso(), id);
  return getQueueItemById(id);
}

export function approveQueueItem(id: string, finalReply: string): QueueItem | null {
  const item = getQueueItemById(id);
  if (!item) return null;

  const now = nowIso();
  db.prepare(
    `UPDATE reply_queue SET final_reply = ?, status = 'approved_queued', updated_at = ? WHERE id = ?`
  ).run(finalReply, now, id);

  db.prepare(`UPDATE messages SET status = 'pending_dispatch' WHERE id = ?`).run(
    item.incomingMessageId
  );

  const lines = finalReply
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const bubbles = lines.length > 0 ? lines : [finalReply.trim()];
  bubbles.forEach((line, idx) => {
    insertMessage({
      roomId: item.roomId,
      senderName: '나 (승인됨)',
      direction: 'outgoing',
      content: line,
      status: 'pending_dispatch',
      source: 'dashboard',
      offsetMs: idx * 20,
    });
  });

  return getQueueItemById(id);
}

export function markQueueDispatched(
  id: string,
  sentCount = 1,
  _errorReason?: string
): QueueItem | null {
  const item = getQueueItemById(id);
  if (!item) return null;
  const now = nowIso();
  if (sentCount > 0) {
    db.prepare(
      `UPDATE reply_queue SET status = 'dispatched', dispatched_at = ?, updated_at = ? WHERE id = ?`
    ).run(now, now, id);
    db.prepare(`UPDATE messages SET status = 'approved_sent' WHERE id = ?`).run(
      item.incomingMessageId
    );
    db.prepare(
      `UPDATE messages SET status = 'approved_sent'
       WHERE room_id = ? AND direction = 'outgoing' AND status = 'pending_dispatch' AND created_at >= ?`
    ).run(item.roomId, item.updatedAt);
  } else {
    db.prepare(
      `UPDATE reply_queue SET status = 'dismissed', updated_at = ? WHERE id = ?`
    ).run(now, id);
    db.prepare(`UPDATE messages SET status = 'dispatch_failed' WHERE id = ?`).run(
      item.incomingMessageId
    );
    db.prepare(
      `UPDATE messages SET status = 'dispatch_failed'
       WHERE room_id = ? AND direction = 'outgoing' AND status = 'pending_dispatch' AND created_at >= ?`
    ).run(item.roomId, item.updatedAt);
  }
  return getQueueItemById(id);
}

export interface BridgeDispatchRecord {
  id: string;
  roomId: string;
  roomKey: string;
  channelKey: string | null;
  incomingMessageId: string;
  outgoingMessageIds: string[];
  replyBubbles: string[];
  bubbleIntervalMs: number;
  keepNotifRecord: boolean;
  status: 'in_flight' | 'queued_fallback' | 'dispatched' | 'failed';
  availableAt: string;
  errorReason: string | null;
  createdAt: string;
  updatedAt: string;
}

interface BridgeDispatchRow {
  id: string;
  room_id: string;
  room_key: string;
  channel_key?: string | null;
  incoming_message_id: string;
  outgoing_message_ids_json: string;
  reply_bubbles_json: string;
  bubble_interval_ms: number;
  keep_notif_record: number;
  status: string;
  available_at: string;
  error_reason: string | null;
  created_at: string;
  updated_at: string;
}

function mapBridgeDispatch(row: BridgeDispatchRow): BridgeDispatchRecord {
  return {
    id: row.id,
    roomId: row.room_id,
    roomKey: row.room_key,
    channelKey: row.channel_key ?? null,
    incomingMessageId: row.incoming_message_id,
    outgoingMessageIds: parseKeywordsJson(row.outgoing_message_ids_json),
    replyBubbles: parseKeywordsJson(row.reply_bubbles_json),
    bubbleIntervalMs: row.bubble_interval_ms ?? 1200,
    keepNotifRecord: (row.keep_notif_record ?? 1) === 1,
    status: (row.status as BridgeDispatchRecord['status']) ?? 'in_flight',
    availableAt: row.available_at,
    errorReason: row.error_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createBridgeDispatch(input: {
  roomId: string;
  roomKey: string;
  channelKey?: string | null;
  incomingMessageId: string;
  outgoingMessageIds: string[];
  replyBubbles: string[];
  bubbleIntervalMs: number;
  keepNotifRecord: boolean;
  status?: 'in_flight' | 'queued_fallback';
  availableDelayMs?: number;
}): BridgeDispatchRecord {
  const id = `dsp_${crypto.randomUUID().slice(0, 10)}`;
  const now = nowIso();
  const availableAt = nowIso(Math.max(0, input.availableDelayMs ?? 0));
  const status = input.status ?? 'in_flight';
  const cleanChannel = input.channelKey?.trim() || null;
  db.prepare(
    `INSERT INTO bridge_dispatches (
      id, room_id, room_key, channel_key, incoming_message_id, outgoing_message_ids_json,
      reply_bubbles_json, bubble_interval_ms, keep_notif_record, status,
      available_at, error_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
  ).run(
    id,
    input.roomId,
    input.roomKey,
    cleanChannel,
    input.incomingMessageId,
    JSON.stringify(input.outgoingMessageIds),
    JSON.stringify(input.replyBubbles),
    input.bubbleIntervalMs,
    input.keepNotifRecord ? 1 : 0,
    status,
    availableAt,
    now,
    now
  );
  const row = db
    .prepare('SELECT * FROM bridge_dispatches WHERE id = ?')
    .get(id) as unknown as BridgeDispatchRow;
  return mapBridgeDispatch(row);
}

export function markBridgeDispatchQueuedFallback(id: string): void {
  const now = nowIso();
  db.prepare(
    `UPDATE bridge_dispatches
     SET status = 'queued_fallback', available_at = ?, updated_at = ?
     WHERE id = ? AND status = 'in_flight'`
  ).run(now, now, id);
}

export function listFallbackOutboxDispatches(): BridgeDispatchRecord[] {
  const now = nowIso();
  const cutoff = nowIso(-10 * 60 * 1000);
  const rows = db
    .prepare(
      `SELECT * FROM bridge_dispatches
       WHERE (status = 'queued_fallback' OR (status = 'in_flight' AND available_at <= ?))
         AND created_at >= ?
       ORDER BY created_at ASC
       LIMIT 20`
    )
    .all(now, cutoff) as unknown as BridgeDispatchRow[];

  const mapped = rows.map(mapBridgeDispatch);
  const nextLease = nowIso(10_000);
  for (const item of mapped) {
    db.prepare(
      `UPDATE bridge_dispatches
       SET status = 'queued_fallback', available_at = ?, updated_at = ?
       WHERE id = ? AND status IN ('in_flight', 'queued_fallback')`
    ).run(nextLease, now, item.id);
  }
  return mapped;
}

export function ackBridgeDispatch(
  id: string,
  sentCount: number,
  errorReason?: string
): BridgeDispatchRecord | null {
  const row = db
    .prepare('SELECT * FROM bridge_dispatches WHERE id = ?')
    .get(id) as unknown as BridgeDispatchRow | undefined;
  if (!row) return null;

  const item = mapBridgeDispatch(row);
  const now = nowIso();
  const nextStatus = sentCount > 0 ? 'dispatched' : 'failed';
  const msgStatus: MessageStatus = sentCount > 0 ? 'auto_sent' : 'dispatch_failed';

  db.prepare(
    `UPDATE bridge_dispatches
     SET status = ?, error_reason = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextStatus, sentCount > 0 ? null : errorReason || '모바일 전송 실패', now, id);

  db.prepare(`UPDATE messages SET status = ? WHERE id = ?`).run(
    msgStatus,
    item.incomingMessageId
  );
  for (const outId of item.outgoingMessageIds) {
    db.prepare(`UPDATE messages SET status = ? WHERE id = ?`).run(msgStatus, outId);
  }

  const updated = db
    .prepare('SELECT * FROM bridge_dispatches WHERE id = ?')
    .get(id) as unknown as BridgeDispatchRow;
  return mapBridgeDispatch(updated);
}

export function dismissQueueItem(id: string): QueueItem | null {
  const item = getQueueItemById(id);
  if (!item) return null;
  const now = nowIso();
  db.prepare(
    `UPDATE reply_queue SET status = 'dismissed', updated_at = ? WHERE id = ?`
  ).run(now, id);
  db.prepare(`UPDATE messages SET status = 'dismissed' WHERE id = ?`).run(item.incomingMessageId);
  return getQueueItemById(id);
}

interface UncollectedRow {
  id: string;
  room_key: string;
  sender_name: string;
  last_message: string;
  is_group_chat: number;
  hit_count: number;
  last_detected_at: string;
}

export function recordUncollectedDetection(input: {
  roomKey: string;
  senderName: string;
  messageText: string;
  isGroupChat: boolean;
}): UncollectedDetection {
  const existing = db
    .prepare('SELECT * FROM uncollected_detections WHERE room_key = ?')
    .get(input.roomKey) as unknown as UncollectedRow | undefined;

  const now = nowIso();
  if (existing) {
    db.prepare(
      `UPDATE uncollected_detections
       SET sender_name = ?, last_message = ?, is_group_chat = ?, hit_count = hit_count + 1, last_detected_at = ?
       WHERE id = ?`
    ).run(input.senderName, input.messageText, input.isGroupChat ? 1 : 0, now, existing.id);
    return {
      id: existing.id,
      roomKey: input.roomKey,
      senderName: input.senderName,
      lastMessage: input.messageText,
      isGroupChat: input.isGroupChat,
      hitCount: existing.hit_count + 1,
      lastDetectedAt: now,
    };
  }

  const id = `unc_${crypto.randomUUID().slice(0, 8)}`;
  db.prepare(
    `INSERT INTO uncollected_detections (id, room_key, sender_name, last_message, is_group_chat, hit_count, last_detected_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  ).run(id, input.roomKey, input.senderName, input.messageText, input.isGroupChat ? 1 : 0, now);

  return {
    id,
    roomKey: input.roomKey,
    senderName: input.senderName,
    lastMessage: input.messageText,
    isGroupChat: input.isGroupChat,
    hitCount: 1,
    lastDetectedAt: now,
  };
}

export function listUncollectedDetections(limit = 30): UncollectedDetection[] {
  const rows = db
    .prepare('SELECT * FROM uncollected_detections ORDER BY last_detected_at DESC LIMIT ?')
    .all(limit) as unknown as UncollectedRow[];
  return rows.map((r) => ({
    id: r.id,
    roomKey: r.room_key,
    senderName: r.sender_name,
    lastMessage: r.last_message,
    isGroupChat: r.is_group_chat === 1,
    hitCount: r.hit_count,
    lastDetectedAt: r.last_detected_at,
  }));
}

export function getUncollectedDetectionById(id: string): UncollectedDetection | null {
  const r = db
    .prepare('SELECT * FROM uncollected_detections WHERE id = ?')
    .get(id) as unknown as UncollectedRow | undefined;
  if (!r) return null;
  return {
    id: r.id,
    roomKey: r.room_key,
    senderName: r.sender_name,
    lastMessage: r.last_message,
    isGroupChat: r.is_group_chat === 1,
    hitCount: r.hit_count,
    lastDetectedAt: r.last_detected_at,
  };
}

export function deleteUncollectedDetection(id: string): void {
  db.prepare('DELETE FROM uncollected_detections WHERE id = ?').run(id);
}

export function clearUncollectedDetections(): void {
  db.prepare('DELETE FROM uncollected_detections').run();
}

interface BridgeSettingsRow {
  id: string;
  token_hash: string | null;
  token_preview: string | null;
  token_updated_at: string | null;
  global_guardrails: string;
  default_unknown_room_mode: string;
  default_tone_profile_id: string | null;
  collect_unknown_rooms: number;
  quiet_hours_enabled: number;
  quiet_hours_start: string;
  quiet_hours_end: string;
  my_status_note: string;
  sensitive_keywords: string;
  ignore_media_only_notifications: number;
  burst_debounce_ms: number;
}

export function getBridgeSettings(appUrl: string): BridgeSettings {
  const row = db
    .prepare('SELECT * FROM bridge_settings WHERE id = ?')
    .get('default') as unknown as BridgeSettingsRow;

  const envToken = (process.env.BRIDGE_ACCESS_TOKEN ?? '').trim();

  return {
    hasToken: Boolean(row.token_hash) || envToken.length > 0,
    hasEnvToken: envToken.length > 0,
    tokenPreview: row.token_preview,
    tokenUpdatedAt: row.token_updated_at,
    globalGuardrails: row.global_guardrails,
    defaultUnknownRoomMode:
      row.default_unknown_room_mode === 'approval' ? 'approval' : 'off',
    defaultToneProfileId: row.default_tone_profile_id ?? null,
    collectUnknownRooms: (row.collect_unknown_rooms ?? 1) === 1,
    quietHoursEnabled: (row.quiet_hours_enabled ?? 0) === 1,
    quietHoursStart: row.quiet_hours_start || '00:00',
    quietHoursEnd: row.quiet_hours_end || '07:30',
    myStatusNote: row.my_status_note || '',
    sensitiveKeywords:
      row.sensitive_keywords ?? '계좌,송금,이체,비밀번호,인증번호,신분증,급해',
    ignoreMediaOnlyNotifications: (row.ignore_media_only_notifications ?? 1) === 1,
    burstDebounceMs:
      typeof row.burst_debounce_ms === 'number' && Number.isFinite(row.burst_debounce_ms)
        ? Math.max(0, Math.min(15000, Math.round(row.burst_debounce_ms)))
        : 3200,
    appUrl,
  };
}

export function updateBridgeSettings(patch: {
  globalGuardrails?: string;
  defaultUnknownRoomMode?: 'approval' | 'off';
  defaultToneProfileId?: string | null;
  collectUnknownRooms?: boolean;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  myStatusNote?: string;
  sensitiveKeywords?: string;
  ignoreMediaOnlyNotifications?: boolean;
  burstDebounceMs?: number;
}): void {
  const row = db
    .prepare('SELECT * FROM bridge_settings WHERE id = ?')
    .get('default') as unknown as BridgeSettingsRow;

  const guardrails = patch.globalGuardrails ?? row.global_guardrails;
  const unknownMode = patch.defaultUnknownRoomMode ?? row.default_unknown_room_mode;
  const defaultToneId =
    patch.defaultToneProfileId !== undefined
      ? patch.defaultToneProfileId
      : row.default_tone_profile_id;
  const collectUnknownRooms =
    patch.collectUnknownRooms !== undefined
      ? patch.collectUnknownRooms
        ? 1
        : 0
      : (row.collect_unknown_rooms ?? 1);
  const quietHoursEnabled =
    patch.quietHoursEnabled !== undefined
      ? patch.quietHoursEnabled
        ? 1
        : 0
      : (row.quiet_hours_enabled ?? 0);
  const quietHoursStart = patch.quietHoursStart ?? row.quiet_hours_start ?? '00:00';
  const quietHoursEnd = patch.quietHoursEnd ?? row.quiet_hours_end ?? '07:30';
  const myStatusNote = patch.myStatusNote ?? row.my_status_note ?? '';
  const sensitiveKeywords =
    patch.sensitiveKeywords ??
    row.sensitive_keywords ??
    '계좌,송금,이체,비밀번호,인증번호,신분증,급해';
  const ignoreMediaOnly =
    patch.ignoreMediaOnlyNotifications !== undefined
      ? patch.ignoreMediaOnlyNotifications
        ? 1
        : 0
      : (row.ignore_media_only_notifications ?? 1);
  const burstDebounceMs =
    patch.burstDebounceMs !== undefined
      ? Math.max(0, Math.min(15000, Math.round(patch.burstDebounceMs)))
      : (row.burst_debounce_ms ?? 3200);

  db.prepare(
    `UPDATE bridge_settings
     SET global_guardrails = ?, default_unknown_room_mode = ?, default_tone_profile_id = ?,
         collect_unknown_rooms = ?, quiet_hours_enabled = ?, quiet_hours_start = ?,
         quiet_hours_end = ?, my_status_note = ?, sensitive_keywords = ?,
         ignore_media_only_notifications = ?, burst_debounce_ms = ?
     WHERE id = ?`
  ).run(
    guardrails,
    unknownMode,
    defaultToneId,
    collectUnknownRooms,
    quietHoursEnabled,
    quietHoursStart,
    quietHoursEnd,
    myStatusNote,
    sensitiveKeywords,
    ignoreMediaOnly,
    burstDebounceMs,
    'default'
  );
}

export function listToneProfiles(): ToneProfile[] {
  const rows = db
    .prepare('SELECT * FROM tone_profiles ORDER BY is_default DESC, updated_at DESC')
    .all() as unknown as ToneProfileRow[];
  return rows.map(mapToneProfile);
}

export function getToneProfileById(id: string): ToneProfile | null {
  const row = db
    .prepare('SELECT * FROM tone_profiles WHERE id = ?')
    .get(id) as unknown as ToneProfileRow | undefined;
  return row ? mapToneProfile(row) : null;
}

export function getDefaultToneProfile(): ToneProfile | null {
  const row = db
    .prepare('SELECT * FROM tone_profiles WHERE is_default = 1 LIMIT 1')
    .get() as unknown as ToneProfileRow | undefined;
  return row ? mapToneProfile(row) : null;
}

export function createToneProfile(input: {
  name: string;
  description: string;
  sampleMessages: string[];
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  conversationPairs?: ToneConversationPair[];
  styleSummary: string;
  settings?: ToneSettings;
  isDefault?: boolean;
}): ToneProfile {
  const id = `tone_${crypto.randomUUID().slice(0, 8)}`;
  const now = nowIso();
  const isDefault = Boolean(input.isDefault);
  if (isDefault) {
    db.prepare('UPDATE tone_profiles SET is_default = 0').run();
    db.prepare('UPDATE bridge_settings SET default_tone_profile_id = ? WHERE id = ?').run(id, 'default');
  }
  const settings = input.settings ?? { ...DEFAULT_TONE_SETTINGS };
  const conversationPairs = input.conversationPairs ?? [];
  const sampleWeights = input.sampleWeights ?? [];
  const recencyMode = parseRecencyMode(input.recencyMode);
  db.prepare(
    `INSERT INTO tone_profiles (
      id, name, description, sample_messages_json, sample_weights_json, recency_mode, conversation_pairs_json, style_summary, tone_settings_json, is_default, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.name,
    input.description,
    JSON.stringify(input.sampleMessages),
    JSON.stringify(sampleWeights),
    recencyMode,
    JSON.stringify(conversationPairs),
    input.styleSummary,
    JSON.stringify(settings),
    isDefault ? 1 : 0,
    now,
    now
  );
  return getToneProfileById(id)!;
}

export function updateToneProfile(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    sampleMessages: string[];
    sampleWeights: number[];
    recencyMode: RecencyWeightMode;
    conversationPairs: ToneConversationPair[];
    styleSummary: string;
    settings: ToneSettings;
    isDefault: boolean;
  }>
): ToneProfile | null {
  const existing = getToneProfileById(id);
  if (!existing) return null;

  const isDefault = patch.isDefault !== undefined ? patch.isDefault : existing.isDefault;
  if (patch.isDefault === true) {
    db.prepare('UPDATE tone_profiles SET is_default = 0').run();
    db.prepare('UPDATE bridge_settings SET default_tone_profile_id = ? WHERE id = ?').run(id, 'default');
  } else if (patch.isDefault === false && existing.isDefault) {
    db.prepare('UPDATE bridge_settings SET default_tone_profile_id = NULL WHERE id = ? AND default_tone_profile_id = ?').run('default', id);
  }

  const nextWeights =
    patch.sampleWeights !== undefined ? patch.sampleWeights : (existing.sampleWeights ?? []);
  const nextRecencyMode =
    patch.recencyMode !== undefined
      ? parseRecencyMode(patch.recencyMode)
      : (existing.recencyMode ?? 'balanced');

  db.prepare(
    `UPDATE tone_profiles
     SET name = ?, description = ?, sample_messages_json = ?, sample_weights_json = ?, recency_mode = ?, conversation_pairs_json = ?, style_summary = ?, tone_settings_json = ?, is_default = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.name ?? existing.name,
    patch.description ?? existing.description,
    JSON.stringify(patch.sampleMessages ?? existing.sampleMessages),
    JSON.stringify(nextWeights),
    nextRecencyMode,
    JSON.stringify(patch.conversationPairs ?? existing.conversationPairs),
    patch.styleSummary ?? existing.styleSummary,
    JSON.stringify(patch.settings ?? existing.settings),
    isDefault ? 1 : 0,
    nowIso(),
    id
  );
  return getToneProfileById(id);
}

export function applyToneToAllRooms(toneProfileId: string | null): number {
  const res = db
    .prepare('UPDATE rooms SET tone_profile_id = ?, updated_at = ?')
    .run(toneProfileId, nowIso());
  return Number(res.changes);
}

export function deleteToneProfile(id: string): boolean {
  db.prepare('UPDATE rooms SET tone_profile_id = NULL WHERE tone_profile_id = ?').run(id);
  db.prepare('UPDATE bridge_settings SET default_tone_profile_id = NULL WHERE default_tone_profile_id = ?').run(id);
  const res = db.prepare('DELETE FROM tone_profiles WHERE id = ?').run(id);
  return res.changes > 0;
}

export function prependToneConversationPair(
  toneProfileId: string,
  pair: { incoming: string; reply: string; rejectedReply?: string; note?: string }
): ToneProfile | null {
  const existing = getToneProfileById(toneProfileId);
  if (!existing) return null;
  const incoming = pair.incoming.trim();
  const reply = pair.reply.trim();
  const rejectedReply = pair.rejectedReply?.trim();
  if (!incoming || !reply) return existing;

  const deduped = existing.conversationPairs.filter(
    (p) => !(p.incoming.trim() === incoming && p.reply.trim() === reply)
  );
  const todayIso = new Date().toISOString().slice(0, 10);
  const nextPairs: ToneConversationPair[] = [
    {
      id: `pair_learn_${Date.now()}_${crypto.randomUUID().slice(0, 4)}`,
      incoming,
      reply,
      ...(rejectedReply && rejectedReply !== reply ? { rejectedReply } : {}),
      note: pair.note || '교정 학습',
      recencyScore: 1,
      sentDate: todayIso,
    },
    ...deduped,
  ].slice(0, 1000);

  return updateToneProfile(toneProfileId, { conversationPairs: nextPairs });
}

export function getCachedEmbeddings(
  hashes: string[],
  model: string
): Map<string, number[]> {
  const result = new Map<string, number[]>();
  if (hashes.length === 0) return result;
  const unique = Array.from(new Set(hashes));
  const chunkSize = 200;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT text_hash, vector_json FROM embedding_cache
         WHERE model = ? AND text_hash IN (${placeholders})`
      )
      .all(model, ...chunk) as Array<{ text_hash: string; vector_json: string }>;
    for (const row of rows) {
      try {
        const vec = JSON.parse(row.vector_json);
        if (Array.isArray(vec) && vec.length > 0) {
          result.set(row.text_hash, vec);
        }
      } catch {
        // ignore corrupt entry
      }
    }
  }
  return result;
}

export function saveCachedEmbeddings(
  entries: Array<{ hash: string; model: string; vector: number[] }>
): void {
  if (entries.length === 0) return;
  const now = nowIso();
  const stmt = db.prepare(
    `INSERT INTO embedding_cache (text_hash, model, vector_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(text_hash) DO UPDATE SET
       model = excluded.model,
       vector_json = excluded.vector_json,
       updated_at = excluded.updated_at`
  );
  for (const entry of entries) {
    if (!entry.hash || !Array.isArray(entry.vector) || entry.vector.length === 0) continue;
    stmt.run(entry.hash, entry.model, JSON.stringify(entry.vector), now);
  }
}

export function rotateBridgeToken(): {
  token: string;
  tokenPreview: string;
  tokenUpdatedAt: string;
} {
  const token = `tr_live_${crypto.randomBytes(20).toString('hex')}`;
  const tokenHash = hashToken(token);
  const tokenPreview = `${token.slice(0, 11)}••••${token.slice(-4)}`;
  const tokenUpdatedAt = nowIso();

  db.prepare(
    `UPDATE bridge_settings
     SET token_hash = ?, token_preview = ?, token_updated_at = ?
     WHERE id = ?`
  ).run(tokenHash, tokenPreview, tokenUpdatedAt, 'default');

  return { token, tokenPreview, tokenUpdatedAt };
}

export function verifyBridgeBearerToken(bearerToken: string): boolean {
  const trimmed = bearerToken.trim();
  if (!trimmed) return false;

  const envToken = (process.env.BRIDGE_ACCESS_TOKEN ?? '').trim();
  if (envToken && verifyTimingSafeHash(trimmed, hashToken(envToken))) {
    return true;
  }

  const row = db
    .prepare('SELECT token_hash FROM bridge_settings WHERE id = ?')
    .get('default') as { token_hash: string | null } | undefined;

  if (!row?.token_hash) return false;
  return verifyTimingSafeHash(trimmed, row.token_hash);
}

interface PersonaMemoryRow {
  id: string;
  category: string;
  scope: string;
  title: string;
  fact: string;
  keywords_json: string;
  source: string;
  created_at: string;
  updated_at: string;
}

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  'identity',
  'hobby_game',
  'interest',
  'relationship',
  'preference',
  'life_event',
]);

function normalizeMemoryCategory(value: string): MemoryCategory {
  return VALID_MEMORY_CATEGORIES.has(value as MemoryCategory)
    ? (value as MemoryCategory)
    : 'identity';
}

function normalizeMemorySource(value: string): MemorySource {
  if (value === 'kakao_extract' || value === 'chat_learned') return value;
  return 'manual';
}

function mapPersonaMemory(row: PersonaMemoryRow): PersonaMemory {
  return {
    id: row.id,
    category: normalizeMemoryCategory(row.category),
    scope: row.scope || 'global',
    title: row.title,
    fact: row.fact,
    keywords: parseKeywordsJson(row.keywords_json),
    source: normalizeMemorySource(row.source),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listPersonaMemories(scope?: string): PersonaMemory[] {
  const rows = scope
    ? (db
        .prepare(
          `SELECT * FROM persona_memories
           WHERE scope = ? OR scope = 'global'
           ORDER BY CASE WHEN scope = 'global' THEN 1 ELSE 0 END, updated_at DESC`
        )
        .all(scope) as unknown as PersonaMemoryRow[])
    : (db
        .prepare('SELECT * FROM persona_memories ORDER BY updated_at DESC')
        .all() as unknown as PersonaMemoryRow[]);
  return rows.map(mapPersonaMemory);
}

export function getPersonaMemoryById(id: string): PersonaMemory | null {
  const row = db
    .prepare('SELECT * FROM persona_memories WHERE id = ?')
    .get(id) as unknown as PersonaMemoryRow | undefined;
  return row ? mapPersonaMemory(row) : null;
}

export function createPersonaMemory(input: {
  category: MemoryCategory;
  scope?: string;
  title: string;
  fact: string;
  keywords?: string[];
  source?: MemorySource;
}): PersonaMemory {
  const id = `mem_${crypto.randomUUID().slice(0, 8)}`;
  const now = nowIso();
  const scope = (input.scope ?? 'global').trim() || 'global';
  db.prepare(
    `INSERT INTO persona_memories (
      id, category, scope, title, fact, keywords_json, source, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    normalizeMemoryCategory(input.category),
    scope,
    input.title.trim(),
    input.fact.trim(),
    JSON.stringify(input.keywords ?? []),
    normalizeMemorySource(input.source ?? 'manual'),
    now,
    now
  );
  return getPersonaMemoryById(id)!;
}

export function upsertPersonaMemories(
  items: Array<{
    category: MemoryCategory;
    scope?: string;
    title: string;
    fact: string;
    keywords?: string[];
    source?: MemorySource;
  }>
): { inserted: number; updated: number; memories: PersonaMemory[] } {
  const existing = listPersonaMemories();
  let inserted = 0;
  let updated = 0;
  const saved: PersonaMemory[] = [];

  for (const item of items) {
    const cleanTitle = item.title.trim();
    const cleanFact = item.fact.trim();
    if (!cleanTitle || !cleanFact) continue;
    const scope = (item.scope ?? 'global').trim() || 'global';
    const normTitle = cleanTitle.replace(/\s+/g, '').toLowerCase();

    const matched = existing.find(
      (e) =>
        e.scope === scope &&
        (e.title.replace(/\s+/g, '').toLowerCase() === normTitle ||
          e.fact.replace(/\s+/g, '').toLowerCase() === cleanFact.replace(/\s+/g, '').toLowerCase())
    );

    if (matched) {
      const mergedKeywords = Array.from(
        new Set([...matched.keywords, ...(item.keywords ?? [])])
      ).slice(0, 12);
      const res = updatePersonaMemory(matched.id, {
        category: item.category,
        title: cleanTitle,
        fact: cleanFact,
        keywords: mergedKeywords,
        source: item.source,
      });
      if (res) {
        updated++;
        saved.push(res);
      }
    } else {
      const created = createPersonaMemory({
        category: item.category,
        scope,
        title: cleanTitle,
        fact: cleanFact,
        keywords: item.keywords ?? [],
        source: item.source ?? 'kakao_extract',
      });
      existing.push(created);
      inserted++;
      saved.push(created);
    }
  }

  return { inserted, updated, memories: saved };
}

export function updatePersonaMemory(
  id: string,
  patch: Partial<{
    category: MemoryCategory;
    scope: string;
    title: string;
    fact: string;
    keywords: string[];
    source: MemorySource;
  }>
): PersonaMemory | null {
  const existing = getPersonaMemoryById(id);
  if (!existing) return null;

  const nextCategory = patch.category ? normalizeMemoryCategory(patch.category) : existing.category;
  const nextScope = patch.scope !== undefined ? patch.scope.trim() || 'global' : existing.scope;
  const nextTitle = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const nextFact = patch.fact !== undefined ? patch.fact.trim() || existing.fact : existing.fact;
  const nextKeywords = patch.keywords !== undefined ? patch.keywords : existing.keywords;
  const nextSource = patch.source ? normalizeMemorySource(patch.source) : existing.source;

  db.prepare(
    `UPDATE persona_memories
     SET category = ?, scope = ?, title = ?, fact = ?, keywords_json = ?, source = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextCategory,
    nextScope,
    nextTitle,
    nextFact,
    JSON.stringify(nextKeywords),
    nextSource,
    nowIso(),
    id
  );
  return getPersonaMemoryById(id);
}

export function deletePersonaMemory(id: string): boolean {
  const res = db.prepare('DELETE FROM persona_memories WHERE id = ?').run(id);
  return res.changes > 0;
}

export function clearPersonaMemories(scope?: string): number {
  const res = scope
    ? db.prepare('DELETE FROM persona_memories WHERE scope = ?').run(scope)
    : db.prepare('DELETE FROM persona_memories').run();
  return Number(res.changes);
}

