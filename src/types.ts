export type RoomType = 'direct' | 'group';
export type ReplyMode = 'auto' | 'approval' | 'off';
export type MessageDirection = 'incoming' | 'outgoing';
export type MessageStatus =
  | 'auto_sent'
  | 'pending_dispatch'
  | 'dispatch_failed'
  | 'pending_approval'
  | 'approved_sent'
  | 'dismissed'
  | 'ignored';
export type QueueStatus = 'pending' | 'approved_queued' | 'dispatched' | 'dismissed';

export type ProfanityLevel = 'none' | 'mild' | 'moderate';
export type SplitLevel = 'single' | 'moderate' | 'frequent';
export type EmoticonCap = 'low' | 'normal' | 'frequent';
export type TypoLevel = 'none' | 'subtle' | 'natural';
export type RecencyWeightMode = 'recent_focus' | 'balanced' | 'uniform';

export interface ToneSettings {
  profanityLevel: ProfanityLevel;
  splitLevel: SplitLevel;
  emoticonCap: EmoticonCap;
  antiRepetition: boolean;
  typoLevel: TypoLevel;
}

export interface ToneConversationPair {
  id: string;
  incoming: string;
  reply: string;
  context?: string;
  chunkId?: string;
  rejectedReply?: string;
  note?: string;
  recencyScore?: number;
  sentDate?: string;
}

export const DEFAULT_TONE_SETTINGS: ToneSettings = {
  profanityLevel: 'mild',
  splitLevel: 'moderate',
  emoticonCap: 'low',
  antiRepetition: true,
  typoLevel: 'none',
};

export interface ToneProfile {
  id: string;
  name: string;
  description: string;
  sampleMessages: string[];
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  conversationPairs: ToneConversationPair[];
  styleSummary: string;
  settings: ToneSettings;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Room {
  id: string;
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
  channelKey?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
  pendingCount?: number;
  lastMessageAt?: string | null;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  roomDisplayName?: string;
  roomKey?: string;
  senderName: string;
  direction: MessageDirection;
  content: string;
  status: MessageStatus;
  source: 'simulator' | 'android' | 'dashboard';
  createdAt: string;
}

export interface QueueItem {
  id: string;
  roomId: string;
  roomKey: string;
  roomDisplayName: string;
  channelKey?: string | null;
  incomingMessageId: string;
  senderName: string;
  incomingText: string;
  aiDraft: string;
  finalReply: string;
  status: QueueStatus;
  createdAt: string;
  updatedAt: string;
  dispatchedAt: string | null;
}

export interface UncollectedDetection {
  id: string;
  roomKey: string;
  senderName: string;
  lastMessage: string;
  isGroupChat: boolean;
  hitCount: number;
  lastDetectedAt: string;
}

export interface BridgeSettings {
  hasToken: boolean;
  hasEnvToken: boolean;
  tokenPreview: string | null;
  tokenUpdatedAt: string | null;
  globalGuardrails: string;
  defaultUnknownRoomMode: 'approval' | 'off';
  defaultToneProfileId: string | null;
  collectUnknownRooms: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  myStatusNote: string;
  sensitiveKeywords: string;
  ignoreMediaOnlyNotifications: boolean;
  burstDebounceMs: number;
  appUrl: string;
}

export interface AuthStatusPayload {
  authenticated: boolean;
  setupRequired: boolean;
  usesEnvPasscode: boolean;
}

export type MemoryCategory =
  | 'identity'
  | 'hobby_game'
  | 'interest'
  | 'relationship'
  | 'preference'
  | 'life_event';

export type MemorySource = 'manual' | 'kakao_extract' | 'chat_learned';

export interface PersonaMemory {
  id: string;
  category: MemoryCategory;
  scope: string; // 'global' or roomId
  title: string;
  fact: string;
  keywords: string[];
  source: MemorySource;
  createdAt: string;
  updatedAt: string;
}

export interface BootstrapPayload {
  rooms: Room[];
  queue: QueueItem[];
  logs: ChatMessage[];
  bridge: BridgeSettings;
  tones: ToneProfile[];
  memories: PersonaMemory[];
  uncollected: UncollectedDetection[];
}

export interface ReplyInsights {
  situationAnalysis: string;
  replyIntent: string;
  coreMeaning?: string;
  memoryDecision: string;
  usedMemories: Array<{ id: string; title: string; scope: string }>;
  matchedPairsCount: number;
  usedAntiExamplesCount?: number;
  candidateCount?: number;
  selectedStyleScore?: number;
  pipelineMode?: 'two_stage_rerank' | 'single_pass';
  retrievalMethod: 'semantic' | 'lexical';
  webSearchQuery?: string | null;
  groupSkipReason?: string | null;
}

export interface IncomingSimulationResult {
  action:
    | 'reply'
    | 'queued'
    | 'ignore'
    | 'cooldown'
    | 'not_collected'
    | 'keyword_skipped'
    | 'group_skipped'
    | 'ignored_media';
  room: Room | null;
  incomingMessage: ChatMessage | null;
  replyMessage: ChatMessage | null;
  replyMessages: ChatMessage[];
  replyBubbles: string[];
  scheduledDelayMs: number;
  bubbleIntervalMs: number;
  keepNotifRecord: boolean;
  downgradeReason?: string | null;
  queueItem: QueueItem | null;
  contextMessages: ChatMessage[];
  modelUsed: string | null;
  latencyMs: number;
  replyInsights?: ReplyInsights | null;
  webhookRequestExample: Record<string, unknown>;
  webhookResponsePayload: Record<string, unknown>;
}

export interface PersonaPreset {
  id: string;
  label: string;
  summary: string;
  prompt: string;
}

export const PERSONA_PRESETS: PersonaPreset[] = [
  {
    id: 'friend',
    label: '친한 친구 · 반말',
    summary: '편안하고 자연스러운 구어체, 짧은 카톡 호흡',
    prompt:
      '오랜 친구처럼 자연스러운 반말(ㅋㅋ, ㅇㅇ 등 과하지 않은 선에서)로 답장해. 필요하면 짧은 리액션과 본론을 나눠서 답하고, 상대의 안부나 약속 제안에는 구체적으로 호응해 줘.',
  },
  {
    id: 'colleague',
    label: '직장 동료/상사 · 정중한 존댓말',
    summary: '명확하고 예의 바른 비즈니스 톤, 약속/수치 추정 금지',
    prompt:
      '직장 동료나 상사에게 보내는 정중하고 깔끔한 해요체 또는 합쇼체를 사용해. 확인이 필요한 일정·결정 사항은 임의로 확정하지 말고 확인 후 다시 회신드리겠다고 정중히 답해.',
  },
  {
    id: 'partner',
    label: '연인/가족 · 다정한 말투',
    summary: '따뜻하고 배려 깊은 어조, 일정 공유 및 공감 중심',
    prompt:
      '다정하고 따뜻한 어조로 상대의 기분과 상황에 공감하며 답장해. 지나치게 기계적인 문장 대신 다정하고 자연스러운 일상 대화체를 유지해 줘.',
  },
  {
    id: 'group_concise',
    label: '단톡방 · 핵심만 간결히',
    summary: '호출되거나 질문받았을 때만 짧게 핵심 전달',
    prompt:
      '단톡방 맥락에 맞게 불필요한 수식어 없이 핵심만 1문장 내외로 간결하게 답장해. 여러 사람이 대화 중이므로 흐름을 끊지 않는 자연스러운 존댓말이나 가벼운 호응을 사용해.',
  },
  {
    id: 'custom',
    label: '직접 작성 (커스텀)',
    summary: '원하는 말투, 호칭, 금지 주제를 직접 지정',
    prompt:
      '상대방의 메시지에 자연스럽고 친절한 한국어로 답장해. 문맥에 맞는 길이로 핵심만 전달하고 확실하지 않은 약속은 피해서 답해 줘.',
  },
];
