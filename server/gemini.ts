import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  DEFAULT_TONE_SETTINGS,
  type ChatMessage,
  type MemoryCategory,
  type PersonaMemory,
  type Room,
  type SplitLevel,
  type ToneConversationPair,
  type ToneProfile,
  type ToneSettings,
} from '../src/types.ts';

const MODEL_NAME = 'gemini-4-hydrogen';
const FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';

const STANDALONE_SHORT_TOKENS = new Set([
  '?',
  '??',
  '!',
  'ㅋ',
  'ㅋㅋ',
  'ㅋㅋㅋ',
  'ㅎ',
  'ㅎㅎ',
  'ㅠ',
  'ㅠㅠ',
  'ㅇㅇ',
  'ㄴㄴ',
  'ㅇㅈ',
  'ㅇㅎ',
  'ㅇㅋ',
  'ㄹㅇ',
  'ㄱㄱ',
  'ㄱ-',
  ';;',
  '헐',
  '와',
  '아',
  '음',
  '하..',
  '응',
  '어',
]);

const STRONG_PROFANITY_PATTERNS = [
  /지랄/,
  /자빠졌/,
  /자빠졋/,
  /미친새/,
  /미친놈/,
  /꺼져/,
  /개맞을/,
  /씨발/,
  /시발/,
  /ㅅㅂ/,
  /병신/,
  /ㅂㅅ/,
  /좆/,
  /개새/,
  /존나/,
  /ㅈㄴ/,
  /새끼/,
  /새기/,
];

const HARSH_PROFANITY_FOR_MILD = [
  /지랄/,
  /자빠졌/,
  /자빠졋/,
  /미친새/,
  /미친놈/,
  /꺼져/,
  /개맞을/,
  /씨발/,
  /시발/,
  /ㅅㅂ/,
  /병신/,
  /ㅂㅅ/,
  /좆/,
  /개새/,
  /새끼/,
  /새기/,
];

let cachedAiClient: { apiKey: string; client: GoogleGenAI } | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY가 설정되지 않았습니다. Settings > Secrets 패널에서 API 키를 확인해 주세요.'
    ) as Error & { statusCode?: number };
    err.statusCode = 500;
    throw err;
  }

  if (cachedAiClient && cachedAiClient.apiKey === apiKey) {
    return cachedAiClient.client;
  }

  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 20000,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  cachedAiClient = { apiKey, client };
  return client;
}

function isTransientHighDemandError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const status =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { statusCode?: number } | null)?.statusCode;
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 429 ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('DEADLINE_EXCEEDED') ||
    msg.includes('high demand') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('timeout') ||
    msg.toLowerCase().includes('aborted')
  );
}

async function generateWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    config: Record<string, unknown>;
    primaryTimeoutMs?: number;
    fallbackTimeoutMs?: number;
    preferFastModel?: boolean;
  }
): Promise<{ text: string; modelUsed: string }> {
  const primaryTimeoutMs = params.primaryTimeoutMs ?? 7500;
  const fallbackTimeoutMs = params.fallbackTimeoutMs ?? 8500;

  if (params.preferFastModel) {
    try {
      const fastResponse = await ai.models.generateContent({
        model: FALLBACK_MODEL_NAME,
        contents: params.contents,
        config: {
          ...params.config,
          abortSignal: AbortSignal.timeout(Math.min(6500, fallbackTimeoutMs)),
        },
      });
      return { text: (fastResponse.text ?? '').trim(), modelUsed: FALLBACK_MODEL_NAME };
    } catch (err) {
      if (!isTransientHighDemandError(err)) {
        throw err;
      }
    }
  }

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: params.contents,
      config: {
        ...params.config,
        abortSignal: AbortSignal.timeout(primaryTimeoutMs),
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.LOW,
        },
      },
    });
    return { text: (response.text ?? '').trim(), modelUsed: MODEL_NAME };
  } catch (err) {
    if (!isTransientHighDemandError(err)) {
      throw err;
    }
    const fallbackResponse = await ai.models.generateContent({
      model: FALLBACK_MODEL_NAME,
      contents: params.contents,
      config: {
        ...params.config,
        abortSignal: AbortSignal.timeout(fallbackTimeoutMs),
      },
    });
    return {
      text: (fallbackResponse.text ?? '').trim(),
      modelUsed: FALLBACK_MODEL_NAME,
    };
  }
}

function normalizeForSimilarity(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\n\r.,!?~'"`\-ㄱ-ㅎㅏ-ㅣ]/g, '')
    .trim();
}

function toBigrams(text: string): Set<string> {
  const cleaned = text.toLowerCase().replace(/\s+/g, '');
  const grams = new Set<string>();
  if (cleaned.length <= 1) {
    if (cleaned) grams.add(cleaned);
    return grams;
  }
  for (let i = 0; i < cleaned.length - 1; i++) {
    grams.add(cleaned.slice(i, i + 2));
  }
  return grams;
}

function jaccardSimilarity(a: string, b: string): number {
  const ga = toBigrams(a);
  const gb = toBigrams(b);
  if (ga.size === 0 || gb.size === 0) return 0;
  let intersection = 0;
  for (const g of ga) {
    if (gb.has(g)) intersection++;
  }
  const union = ga.size + gb.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function selectRelevantPairs(
  pairs: ToneConversationPair[],
  incomingText: string,
  recentOutgoingTurns: string[],
  maxPairs = 8
): ToneConversationPair[] {
  if (pairs.length === 0) return [];
  const recentNorms = recentOutgoingTurns.map(normalizeForSimilarity).filter(Boolean);

  const scored = pairs.map((pair, idx) => {
    const replyNorm = normalizeForSimilarity(pair.reply);
    const repeatsRecent = recentNorms.some((r) => r && replyNorm && r === replyNorm);
    const sim = jaccardSimilarity(pair.incoming, incomingText);
    return { pair, idx, score: repeatsRecent ? -1 : sim };
  });

  scored.sort((a, b) => b.score - a.score);
  const topRelevant = scored.slice(0, Math.min(5, maxPairs)).map((s) => s.pair);
  const pickedIds = new Set(topRelevant.map((p) => p.id));

  // Add a few diverse baseline pairs from remaining items for broader style coverage
  const remaining = scored.filter((s) => !pickedIds.has(s.pair.id) && s.score >= 0);
  const step = Math.max(1, Math.floor(remaining.length / Math.max(1, maxPairs - topRelevant.length)));
  const diverse: ToneConversationPair[] = [];
  for (let i = 0; i < remaining.length && topRelevant.length + diverse.length < maxPairs; i += step) {
    diverse.push(remaining[i].pair);
  }

  return [...topRelevant, ...diverse];
}

function extractRecentOutgoingTurns(contextMessages: ChatMessage[], limit = 6): string[] {
  const turns: string[] = [];
  let currentTurnLines: string[] = [];

  for (const msg of contextMessages) {
    if (msg.direction === 'outgoing') {
      currentTurnLines.push(msg.content.trim());
    } else if (currentTurnLines.length > 0) {
      turns.push(currentTurnLines.join('\n'));
      currentTurnLines = [];
    }
  }
  if (currentTurnLines.length > 0) {
    turns.push(currentTurnLines.join('\n'));
  }

  return turns.slice(-limit);
}

function extractRepeatedBanTokens(recentTurns: string[]): string[] {
  const counts = new Map<string, number>();
  for (const turn of recentTurns) {
    const tokens = turn
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    const uniqueInTurn = new Set(tokens);
    for (const tok of uniqueInTurn) {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }
  const banned: string[] = [];
  for (const [tok, count] of counts.entries()) {
    if (count >= 2 || tok === 'ㄱ-') {
      banned.push(tok);
    }
  }
  // Always include the immediately previous turn's distinct key phrases if >= 2 chars
  const lastTurn = recentTurns[recentTurns.length - 1] ?? '';
  for (const tok of lastTurn.split(/\s+/)) {
    const clean = tok.trim();
    if (clean.length >= 2 && !banned.includes(clean)) {
      banned.push(clean);
    }
  }
  return banned.slice(0, 12);
}

function buildToneModerationRules(
  settings: ToneSettings,
  recentOutgoingTurns: string[]
): string {
  const rules: string[] = [];

  if (settings.profanityLevel === 'none') {
    rules.push(
      '- [욕설·비속어 절대 금지] 욕설, 비속어, 공격적 표현(지랄, ㅅㅂ, ㅈㄴ, 새끼, 꺼져, 미친, 개맞을래 등)은 절대 쓰지 말고 무심하고 담백한 반말/일상 표현만 사용하세요.'
    );
  } else if (settings.profanityLevel === 'mild') {
    rules.push(
      '- [욕설·비속어 절제] 심한 욕설이나 시비조 폭언(지랄, 꺼져, 미친새끼, 개맞을래, ㅅㅂ, ㅂㅅ 등)은 쓰지 마세요. 95% 이상의 답장은 욕설 없이 자연스러운 반말·가벼운 딴죽·일상어로 작성하고, 아주 가끔만 가벼운 감탄(ㅈㄴ, 개-, 임마 등) 정도만 섞으세요.'
    );
  } else {
    rules.push(
      '- [비속어 비율 제한] 거친 비속어는 전체 대화 중 5% 이하로만 아주 드물게 쓰고, 매 턴 욕설로 응수하지 마세요.'
    );
  }

  if (settings.emoticonCap === 'low') {
    rules.push(
      '- [기호·초성체 절제] "ㄱ-" 같은 자음 이모티콘은 매번 붙이지 마세요(10번 중 1번 이하, 직전 답장에 썼다면 절대 연속 사용 금지). "ㅋㅋ"만 단독으로 도배하지 말고 실제 말의 내용을 답하세요.'
    );
  } else if (settings.emoticonCap === 'normal') {
    rules.push(
      '- [기호 균형] "ㄱ-", "ㅋㅋ", ";;" 등을 연속 두 턴 이상 똑같이 반복하지 마세요.'
    );
  }

  if (settings.splitLevel === 'single') {
    rules.push(
      '- [줄바꿈 최소화] 한 번에 하나의 자연스러운 메시지로만 답장하세요. 여러 줄로 쪼개지 마세요.'
    );
  } else if (settings.splitLevel === 'moderate') {
    rules.push(
      '- [적당한 말풍선 호흡] 한 단어를 글자 단위로 쪼개지 마세요(예: "진/짜", "왜/또/뭐" 금지). 보통 1줄이나 자연스럽게 끊기는 2줄 이내로만 작성하세요.'
    );
  } else {
    rules.push(
      '- [말풍선 호흡] 최대 2~3줄 이내로 자연스럽게 나누되, 한 단어를 억지로 글자마다 쪼개지 마세요.'
    );
  }

  if (settings.antiRepetition && recentOutgoingTurns.length > 0) {
    const bannedTokens = extractRepeatedBanTokens(recentOutgoingTurns);
    const lastUsedEmoticon = recentOutgoingTurns
      .slice(-2)
      .some((t) => t.includes('ㄱ-'));
    rules.push(
      `- [반복 금지 — 최우선] 최근 내가 이미 보낸 답장들과 같은 패턴·어미·감탄사를 재탕하지 마세요.\n` +
        `  · 최근 내 답장: ${recentOutgoingTurns
          .slice(-4)
          .map((t) => `"${t.replace(/\n+/g, ' / ')}"`)
          .join(', ')}\n` +
        (bannedTokens.length > 0
          ? `  · 이번 답장에서 피해야 할 직전 표현: ${bannedTokens.join(', ')}\n`
          : '') +
        (lastUsedEmoticon
          ? '  · 직전 대화에서 "ㄱ-"을 이미 사용했으므로 이번 답장에는 "ㄱ-"을 절대 쓰지 마세요.'
          : '')
    );
  }

  return `[말투 밸런스 및 품질 가드레일]\n${rules.join('\n')}`;
}

function detectReplyIssue(params: {
  replyBubbles: string[];
  recentOutgoingTurns: string[];
  settings: ToneSettings;
}): string | null {
  const joined = params.replyBubbles.join(' ').trim();
  if (!joined) return '빈 응답';

  // 1. Profanity enforcement
  if (params.settings.profanityLevel === 'none') {
    const hit = STRONG_PROFANITY_PATTERNS.find((re) => re.test(joined));
    if (hit) {
      return '비속어가 포함되었습니다. 욕설이나 비속어 없이 담백한 반말로 다시 작성하세요.';
    }
  } else if (params.settings.profanityLevel === 'mild') {
    const hit = HARSH_PROFANITY_FOR_MILD.find((re) => re.test(joined));
    if (hit) {
      return '과한 욕설/폭언(지랄, 꺼져, 미친, 개맞을래 등)이 포함되었습니다. 거친 욕설을 빼고 자연스러운 일상 반말로 다시 작성하세요.';
    }
  }

  // 2. Anti-repetition enforcement
  if (params.settings.antiRepetition && params.recentOutgoingTurns.length > 0) {
    const recent4 = params.recentOutgoingTurns.slice(-4);
    const candNorm = normalizeForSimilarity(joined);

    for (const prev of recent4) {
      const prevNorm = normalizeForSimilarity(prev);
      if (candNorm && prevNorm && candNorm === prevNorm) {
        return `직전 답장("${prev.replace(/\n+/g, ' / ')}")과 똑같습니다. 완전히 다른 말과 반응으로 새로 답장하세요.`;
      }
      if (candNorm.length >= 3 && jaccardSimilarity(joined, prev) >= 0.55) {
        return `최근 답장("${prev.replace(/\n+/g, ' / ')}")과 표현이 너무 비슷합니다. 겹치는 단어를 피하고 새로운 내용으로 답장하세요.`;
      }
    }

    if (
      params.settings.emoticonCap !== 'frequent' &&
      joined.includes('ㄱ-') &&
      params.recentOutgoingTurns.slice(-2).some((t) => t.includes('ㄱ-'))
    ) {
      return '직전 답장에 이미 "ㄱ-"을 썼습니다. "ㄱ-"을 제거하고 다른 말투로 답장하세요.';
    }
  }

  return null;
}

function buildToneSection(
  toneProfile?: Pick<ToneProfile, 'name' | 'styleSummary' | 'sampleMessages' | 'conversationPairs' | 'settings'> | null,
  incomingText = '',
  recentOutgoingTurns: string[] = []
): string {
  if (!toneProfile) return '';
  const parts: string[] = [];

  if (toneProfile.styleSummary.trim()) {
    parts.push(`[학습된 내 실제 말투 스타일: "${toneProfile.name}"]\n${toneProfile.styleSummary.trim()}`);
  }

  const pairs = toneProfile.conversationPairs ?? [];
  if (pairs.length > 0) {
    const selectedPairs = selectRelevantPairs(pairs, incomingText, recentOutgoingTurns, 8);
    if (selectedPairs.length > 0) {
      parts.push(
        `[실제 대화 맥락별 내 답장 예시 (${selectedPairs.length}쌍) — 아래 예시들의 말투·호흡·반응 수위를 참고하되, 문구를 그대로 복붙하지 말고 현재 대화에 맞게 자연스럽게 변주하세요]\n` +
          selectedPairs
            .map(
              (p, i) =>
                `${i + 1}. 상대: "${p.incoming.replace(/\n+/g, ' ')}" → 나: "${p.reply.replace(/\n+/g, ' / ')}"`
            )
            .join('\n')
      );
    }
  }

  const recentNorms = new Set(recentOutgoingTurns.map(normalizeForSimilarity));
  const examples = (toneProfile.sampleMessages ?? [])
    .map((s) => s.trim())
    .filter((s) => s && !recentNorms.has(normalizeForSimilarity(s)))
    .slice(0, 15);
  if (examples.length > 0) {
    parts.push(
      `[내가 실제로 보낸 카톡 문장 샘플 (${examples.length}개) — 어미와 표기 습관만 참고하고 같은 문장을 반복하지 마세요]\n` +
        examples.map((line, i) => `${i + 1}. ${line}`).join('\n')
    );
  }

  return parts.join('\n\n');
}

const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  identity: '기본 정보·배경',
  hobby_game: '게임·취미',
  interest: '관심사·화제',
  relationship: '인물·관계',
  preference: '취향·성향',
  life_event: '최근 근황',
};

function selectRelevantMemories(
  memories: PersonaMemory[],
  roomId: string | undefined,
  incomingText: string,
  contextMessages: ChatMessage[],
  incomingSender = '',
  roomLabel = '',
  maxItems = 12
): PersonaMemory[] {
  const roomScoped = roomId ? memories.filter((m) => m.scope === roomId) : [];
  const globalScoped = memories.filter((m) => m.scope === 'global');
  if (roomScoped.length === 0 && globalScoped.length === 0) return [];

  const recentText = contextMessages
    .slice(-4)
    .map((m) => `${m.senderName} ${m.content}`)
    .join(' ');
  const haystack = `${roomLabel} ${incomingSender} ${incomingText} ${recentText}`.toLowerCase();

  const computeMatchScore = (m: PersonaMemory) => {
    let keywordHits = 0;
    for (const kw of m.keywords) {
      const clean = kw.trim().toLowerCase();
      if (clean && haystack.includes(clean)) {
        keywordHits++;
      }
    }
    const sim = jaccardSimilarity(haystack, `${m.title} ${m.fact}`);
    return { keywordHits, sim, relevance: keywordHits * 5 + sim * 8 };
  };

  // Room-scoped memories belong strictly to this conversation room
  const pickedRoom = roomScoped
    .map((m) => ({
      memory: m,
      score: 10 + computeMatchScore(m).relevance,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(8, maxItems))
    .map((s) => s.memory);

  const remainingSlots = Math.max(0, maxItems - pickedRoom.length);
  if (remainingSlots === 0 || globalScoped.length === 0) {
    return pickedRoom;
  }

  // Global memories: only inject non-identity memories (especially relationship / life_event)
  // when there is real contextual relevance to avoid leaking other rooms' facts.
  const pickedGlobal: Array<{ memory: PersonaMemory; score: number }> = [];
  let baselineIdentityCount = 0;

  const globalScored = globalScoped
    .map((m) => {
      const match = computeMatchScore(m);
      return { memory: m, match };
    })
    .sort((a, b) => b.match.relevance - a.match.relevance);

  for (const entry of globalScored) {
    if (pickedGlobal.length >= remainingSlots) break;
    const { memory, match } = entry;
    const hasContextRelevance = match.keywordHits > 0 || match.sim >= 0.08;

    if (memory.category === 'identity') {
      if (hasContextRelevance || baselineIdentityCount < 4) {
        if (!hasContextRelevance) baselineIdentityCount++;
        pickedGlobal.push({ memory, score: match.relevance + (hasContextRelevance ? 2 : 0.5) });
      }
    } else if (hasContextRelevance) {
      pickedGlobal.push({ memory, score: match.relevance });
    }
  }

  return [...pickedRoom, ...pickedGlobal.map((g) => g.memory)];
}

function buildMemorySection(
  memories: PersonaMemory[] | undefined,
  roomId: string | undefined,
  incomingText: string,
  contextMessages: ChatMessage[],
  incomingSender = '',
  roomLabel = ''
): string {
  if (!memories || memories.length === 0) return '';
  const picked = selectRelevantMemories(
    memories,
    roomId,
    incomingText,
    contextMessages,
    incomingSender,
    roomLabel,
    12
  );
  if (picked.length === 0) return '';

  const roomMemories = picked.filter((m) => roomId && m.scope === roomId);
  const globalMemories = picked.filter((m) => m.scope === 'global');

  const blocks: string[] = [];
  if (roomMemories.length > 0) {
    blocks.push(
      `[이 대화방 전용 장기 기억 (${roomMemories.length}건)]\n` +
        roomMemories
          .map((m) => `- [${MEMORY_CATEGORY_LABELS[m.category] ?? '기억'}] ${m.title}: ${m.fact}`)
          .join('\n')
    );
  }
  if (globalMemories.length > 0) {
    blocks.push(
      `[내 기본 프로필·관심사 (${globalMemories.length}건)]\n` +
        globalMemories
          .map((m) => `- [${MEMORY_CATEGORY_LABELS[m.category] ?? '기억'}] ${m.title}: ${m.fact}`)
          .join('\n')
    );
  }

  return (
    `${blocks.join('\n\n')}\n` +
    `(위 정보는 참고용 사실입니다. 현재 대화 맥락과 직접 관련된 항목만 자연스럽게 반영하고, 다른 대화방·다른 사람과 관련된 사실을 현재 방에 섞거나 무관한 기억을 억지로 꺼내지 마세요.)`
  );
}

export function parseReplyBubbles(
  rawText: string,
  splitEnabled: boolean,
  splitLevel: SplitLevel = 'moderate'
): string[] {
  const cleaned = rawText
    .replace(/^["'「『]|["'」』]$/g, '')
    .trim();
  if (!cleaned) return [];

  if (!splitEnabled || splitLevel === 'single') {
    const single = cleaned.replace(/\r?\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    return single ? [single] : [];
  }

  const rawLines = cleaned
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
        .replace(/^["'「『]|["'」』]$/g, '')
        .trim()
    )
    .filter(Boolean);

  if (rawLines.length === 0) return [cleaned];

  // Merge broken single-syllable fragments (e.g., "진" / "짜" -> "진짜")
  const merged: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const isBrokenSingleChar =
      line.length === 1 && !STANDALONE_SHORT_TOKENS.has(line);

    if (isBrokenSingleChar) {
      if (i + 1 < rawLines.length && rawLines[i + 1].length <= 2 && !STANDALONE_SHORT_TOKENS.has(rawLines[i + 1])) {
        rawLines[i + 1] = `${line}${rawLines[i + 1]}`;
        continue;
      }
      if (merged.length > 0) {
        merged[merged.length - 1] = `${merged[merged.length - 1]} ${line}`.trim();
        continue;
      }
    }
    merged.push(line);
  }

  const maxBubbles = splitLevel === 'frequent' ? 3 : 2;
  if (merged.length <= maxBubbles) {
    return merged;
  }

  // Allow 3 bubbles in moderate mode ONLY if the first bubble is a standalone reaction (e.g. "?", "ㅋㅋ", "헐")
  if (
    splitLevel === 'moderate' &&
    merged.length === 3 &&
    STANDALONE_SHORT_TOKENS.has(merged[0])
  ) {
    return merged;
  }

  // Merge excess lines cleanly into the allowed bubble count
  const head = merged.slice(0, maxBubbles - 1);
  const tail = merged.slice(maxBubbles - 1).join(' ');
  return [...head, tail];
}

export async function generateKakaoReply(params: {
  room: Room;
  contextMessages: ChatMessage[];
  incomingSender: string;
  incomingText: string;
  globalGuardrails: string;
  myStatusNote?: string;
  toneProfile?: ToneProfile | null;
  memories?: PersonaMemory[];
  extraInstruction?: string;
}): Promise<{ replyText: string; replyBubbles: string[]; modelUsed: string }> {
  const ai = getAiClient();
  const toneSettings: ToneSettings = params.toneProfile?.settings ?? { ...DEFAULT_TONE_SETTINGS };
  const recentOutgoingTurns = extractRecentOutgoingTurns(params.contextMessages, 6);

  const roomTypeGuide =
    params.room.roomType === 'group'
      ? `이 대화방은 여러 명이 참여하는 카카오톡 단톡방("${params.room.displayName}")입니다. 발신자("${params.incomingSender}")의 메시지에 자연스럽게 호응하되 흐름을 해치지 않도록 간결하게 답하세요.`
      : `이 대화방은 "${params.room.displayName}"님과의 1:1 카카오톡 대화입니다.`;

  const toneSection = buildToneSection(
    params.toneProfile,
    params.incomingText,
    recentOutgoingTurns
  );
  const memorySection = buildMemorySection(
    params.memories,
    params.room.id,
    params.incomingText,
    params.contextMessages,
    params.incomingSender,
    `${params.room.displayName} ${params.room.roomKey}`
  );
  const moderationSection = buildToneModerationRules(toneSettings, recentOutgoingTurns);

  const effectiveSplit = params.room.splitReplyEnabled && toneSettings.splitLevel !== 'single';
  const splitRuleSection = effectiveSplit
    ? `[연속 말풍선 나누기 규칙]
실제 카카오톡처럼 한 문단에 길게 쓰지 말고, 말의 호흡에 따라 1~${toneSettings.splitLevel === 'frequent' ? '3' : '2'}개의 짧은 말풍선으로 나눠 작성하세요.
- 예시 1) 상대: "이거 개재밌지않나?" →
?
음 그정둔가
- 예시 2) 상대: "오늘 7시에 강남역 어때?" →
오 좋지 ㅋㅋ
11번 출구 앞에서 볼까
- 예시 3) 단답이 자연스러운 경우("ㅇㅇ 알겠어") → 한 줄만 출력
각 말풍선은 반드시 줄바꿈(\\n)으로만 구분하고, 번호나 불릿(-, 1.)을 붙이지 마세요. 한 단어를 글자마다 쪼개지 마세요.`
    : `[답장 형식 규칙]
줄바꿈으로 여러 말풍선을 나누지 말고 하나의 자연스러운 카톡 메시지로만 작성하세요.`;

  const buildSystemInstruction = (retryHint?: string) =>
    [
      '당신은 사용자의 카카오톡 답장을 대신 작성하는 AI 비서입니다.',
      roomTypeGuide,
      `[대화방 페르소나 및 관계 지침]\n${params.room.personaPrompt}`,
      memorySection,
      toneSection,
      toneSection
        ? '[말투 적용 우선순위]\n대화의 내용 방향과 호칭·예의 수준은 대화방 페르소나를 따르되, 문장 끝맺음·어투·추임새·문장 길이·기호 습관은 [학습된 내 실제 말투 스타일]과 대화 예시를 참고해 자연스럽게 작성하세요.'
        : '',
      moderationSection,
      params.myStatusNote?.trim()
        ? `[현재 내 상태 및 일정 메모]\n${params.myStatusNote.trim()}\n(상대가 지금 뭐하냐거나 일정/연락 가능 여부를 물으면 위 상태를 자연스럽게 반영하세요.)`
        : '',
      `[전역 안전 규칙]\n${params.globalGuardrails}`,
      splitRuleSection,
      params.extraInstruction
        ? `[사용자 추가 수정 요청]\n${params.extraInstruction}`
        : '',
      retryHint ? `[재작성 필수 지침]\n${retryHint}` : '',
      '출력 형식 규칙: 인사말이나 따옴표, 부가 설명 없이 실제 카카오톡으로 바로 보낼 순수 답장 텍스트만 출력하세요.',
    ]
      .filter(Boolean)
      .join('\n\n');

  const historyLines = params.contextMessages
    .slice(-Math.max(1, params.room.contextWindow))
    .map((m) => {
      const speaker = m.direction === 'outgoing' ? '나' : m.senderName;
      return `[${speaker}]: ${m.content}`;
    });

  const promptContents = [
    historyLines.length > 0
      ? `[최근 대화 맥락 (${historyLines.length}건)]\n${historyLines.join('\n')}`
      : '[최근 대화 맥락 없음]',
    `[방금 도착한 새 메시지]\n[${params.incomingSender}]: ${params.incomingText}`,
    effectiveSplit
      ? `위 맥락과 새 메시지에 어울리게 1~${toneSettings.splitLevel === 'frequent' ? '3' : '2'}줄 이내의 자연스럽고 새로운 카톡 답장을 작성하세요. 직전 내 답장을 따라하거나 반복하지 마세요.`
      : '위 맥락과 새 메시지에 어울리는 가장 자연스럽고 새로운 답장 한 가지를 작성하세요.',
  ].join('\n\n');

  const firstAttempt = await generateWithModelFallback(ai, {
    contents: promptContents,
    config: {
      systemInstruction: buildSystemInstruction(),
    },
  });
  if (!firstAttempt.text) {
    const err = new Error('AI가 빈 응답을 반환했습니다. 다시 시도해 주세요.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 502;
    throw err;
  }

  let replyBubbles = parseReplyBubbles(
    firstAttempt.text,
    params.room.splitReplyEnabled,
    toneSettings.splitLevel
  );
  let modelUsed = firstAttempt.modelUsed;

  const issue = detectReplyIssue({
    replyBubbles,
    recentOutgoingTurns,
    settings: toneSettings,
  });

  if (issue) {
    const retryAttempt = await generateWithModelFallback(ai, {
      contents:
        promptContents +
        `\n\n(방금 초안 "${replyBubbles.join(' / ')}" 은(는) 다음 이유로 반려되었습니다: ${issue})`,
      config: {
        systemInstruction: buildSystemInstruction(issue),
      },
      preferFastModel: true,
      fallbackTimeoutMs: 6500,
    });
    if (retryAttempt.text) {
      const retriedBubbles = parseReplyBubbles(
        retryAttempt.text,
        params.room.splitReplyEnabled,
        toneSettings.splitLevel
      );
      if (retriedBubbles.length > 0) {
        replyBubbles = retriedBubbles;
        modelUsed = retryAttempt.modelUsed;
      }
    }
  }

  const replyText = replyBubbles.join('\n');

  return {
    replyText,
    replyBubbles,
    modelUsed,
  };
}

export async function analyzeToneSamples(params: {
  name: string;
  sampleMessages: string[];
  conversationPairs?: ToneConversationPair[];
  userNotes?: string;
}): Promise<{
  styleSummary: string;
  traits: {
    endingStyle: string;
    punctuationHabit: string;
    sentenceLength: string;
    vocabularyTone: string;
  };
  modelUsed: string;
}> {
  const ai = getAiClient();
  const samples = params.sampleMessages
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);
  const pairs = (params.conversationPairs ?? []).slice(0, 20);

  if (samples.length < 2 && pairs.length < 2) {
    const err = new Error('말투를 정확히 분석하려면 최소 2개 이상의 본인 문장이나 대화 쌍을 입력해 주세요.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const prompt = [
    `말투 프로필 이름: ${params.name}`,
    params.userNotes?.trim() ? `사용자 본인 설명: ${params.userNotes.trim()}` : '',
    pairs.length > 0
      ? `[실제 대화 맥락별 답장 예시 (${pairs.length}쌍)]\n` +
        pairs.map((p, i) => `${i + 1}. 상대: "${p.incoming}" → 나: "${p.reply.replace(/\n+/g, ' / ')}"`).join('\n')
      : '',
    samples.length > 0
      ? `[사용자가 실제로 보낸 카카오톡 문장 샘플 (${samples.length}개)]\n` +
        samples.map((line, i) => `${i + 1}. ${line}`).join('\n')
      : '',
    '',
    '위 데이터를 정밀 분석해 AI가 이 사람의 말투를 자연스럽게 재현할 수 있도록 특징과 균형 잡힌 모방 지침을 작성해 주세요. 주의: 특정 욕설이나 "ㄱ-" 같은 기호를 매번 반복하도록 유도하지 말고, 평소 빈도와 어미·호흡·띄어쓰기 중심으로 서술하세요.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { text: rawJsonText, modelUsed } = await generateWithModelFallback(ai, {
    contents: prompt,
    primaryTimeoutMs: 14000,
    fallbackTimeoutMs: 15000,
    config: {
      systemInstruction:
        '당신은 한국어 메신저 말투(어투, 종결어미, ㅋㅋ/ㅎㅎ 빈도, 띄어쓰기, 구어체, 호칭 습관)를 정밀 분석해 과장이나 반복 도배 없이 자연스러운 스타일 복제 지침을 생성하는 전문가입니다.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          endingStyle: {
            type: Type.STRING,
            description: '자주 쓰는 종결어미와 높임말/반말 패턴 (예: ~임, ~함, ~듯, ~냐 등)',
          },
          punctuationHabit: {
            type: Type.STRING,
            description: 'ㅋㅋ/ㅎㅎ, 물결(~), 느낌표, 마침표(..) 및 자음 이모티콘 사용 빈도',
          },
          sentenceLength: {
            type: Type.STRING,
            description: '문장 길이와 호흡 (단문 위주, 1~2줄 호흡 등)',
          },
          vocabularyTone: {
            type: Type.STRING,
            description: '어휘 분위기, 추임새, 띄어쓰기/표기 습관',
          },
          styleSummary: {
            type: Type.STRING,
            description:
              '답장 생성 AI에게 바로 전달할 수 있는 4~6문장의 균형 잡힌 말투 모방 지침 (욕설 남용 및 동일 표현 반복 금지 포함)',
          },
        },
        required: [
          'endingStyle',
          'punctuationHabit',
          'sentenceLength',
          'vocabularyTone',
          'styleSummary',
        ],
      },
    },
  });

  const rawJson = rawJsonText || '{}';
  const parsed = JSON.parse(rawJson) as {
    endingStyle?: string;
    punctuationHabit?: string;
    sentenceLength?: string;
    vocabularyTone?: string;
    styleSummary?: string;
  };

  if (!parsed.styleSummary?.trim()) {
    const err = new Error('말투 분석 결과를 생성하지 못했습니다. 다시 시도해 주세요.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 502;
    throw err;
  }

  return {
    styleSummary: parsed.styleSummary.trim(),
    traits: {
      endingStyle: (parsed.endingStyle ?? '').trim(),
      punctuationHabit: (parsed.punctuationHabit ?? '').trim(),
      sentenceLength: (parsed.sentenceLength ?? '').trim(),
      vocabularyTone: (parsed.vocabularyTone ?? '').trim(),
    },
    modelUsed,
  };
}

export async function refineToneProfile(params: {
  name: string;
  styleSummary: string;
  sampleMessages: string[];
  conversationPairs: ToneConversationPair[];
  settings: ToneSettings;
}): Promise<{
  refinedStyleSummary: string;
  suggestedPairs: ToneConversationPair[];
  modelUsed: string;
}> {
  const ai = getAiClient();

  const profanityDesc =
    params.settings.profanityLevel === 'none'
      ? '비속어·욕설 완전 금지'
      : params.settings.profanityLevel === 'mild'
        ? '심한 욕설 금지, 아주 가벼운 구어체만 가끔 허용'
        : '비속어는 5% 이하로 극히 드물게만';

  const splitDesc =
    params.settings.splitLevel === 'single'
      ? '줄바꿈 없이 1문장 답장'
      : params.settings.splitLevel === 'moderate'
        ? '보통 1~2줄의 적당한 호흡, 한 단어 쪼개기 금지'
        : '최대 2~3줄로 자연스럽게 나누기';

  const emoticonDesc =
    params.settings.emoticonCap === 'low'
      ? '"ㄱ-" 등 자음 이모티콘은 10번 중 1번 이하(연속 금지), "ㅋㅋ" 도배 금지'
      : '기호와 이모티콘을 연속으로 중복 사용하지 않음';

  const prompt = [
    `프로필 이름: ${params.name}`,
    `[현재 말투 복제 지침 원문]\n${params.styleSummary || '(지침 없음)'}`,
    params.sampleMessages.length > 0
      ? `[기존 문장 샘플]\n${params.sampleMessages.slice(0, 15).join('\n')}`
      : '',
    params.conversationPairs.length > 0
      ? `[기존 대화 쌍]\n${params.conversationPairs
          .slice(0, 10)
          .map((p) => `- ${p.incoming} -> ${p.reply.replace(/\n+/g, ' / ')}`)
          .join('\n')}`
      : '',
    `[목표 튜닝 설정]
- 욕설 수준: ${profanityDesc}
- 줄바꿈 호흡: ${splitDesc}
- 기호 빈도: ${emoticonDesc}
- 반복 방지: ${params.settings.antiRepetition ? '매 턴 새로운 표현 사용, 직전 반응 재사용 금지' : '일반'}`,
    '',
    '위 원문 말투 지침의 개성(반말 어미, ~임/~함/~듯/~냐, 무심한 친구 톤, 띄어쓰기/표기 습관, 구어체 말머리)은 살리되, AI가 특정 욕설("지랄하네", "ㅅㅂ", "꺼져")이나 "ㄱ-"을 도배하거나 한 단어를 여러 줄로 과도하게 쪼개는 부작용을 막도록 지침을 매끄럽게 다듬어 주세요. 또한 이 말투를 학습시키기 좋은 현실적인 [상대 말 -> 내 답장] 대화 쌍 예시 8개도 함께 만들어 주세요(친구 장난, 약속 잡기, 게임/근황, 질문, 칭찬/핀잔 등 다양한 상황 포함).',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { text: rawJsonText, modelUsed } = await generateWithModelFallback(ai, {
    contents: prompt,
    primaryTimeoutMs: 14000,
    fallbackTimeoutMs: 15000,
    config: {
      systemInstruction:
        '당신은 카톡 말투 AI 페르소나를 튜닝하는 프롬프트 엔지니어이자 데이터 큐레이터입니다. AI 모델이 욕설이나 특정 이모티콘("ㄱ-")에 과적합되어 같은 말만 반복하는 문제를 해결하고, 자연스럽고 다양한 대화 예시(Few-Shot 쌍)를 생성합니다.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          refinedStyleSummary: {
            type: Type.STRING,
            description:
              '부작용(욕설 과다, ㄱ- 도배, 단어 단위 줄바꿈, 동일 문구 반복)이 제거되고 실제 말투 개성만 정교하게 정리된 한국어 말투 지침',
          },
          suggestedPairs: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                incoming: { type: Type.STRING, description: '친구가 보낸 카톡 메시지' },
                reply: {
                  type: Type.STRING,
                  description:
                    '이 말투로 작성한 자연스러운 답장 (줄바꿈이 필요하면 \\n으로 구분, 1~2줄 위주, 욕설 배제/절제)',
                },
              },
              required: ['incoming', 'reply'],
            },
          },
        },
        required: ['refinedStyleSummary', 'suggestedPairs'],
      },
    },
  });

  const parsed = JSON.parse(rawJsonText || '{}') as {
    refinedStyleSummary?: string;
    suggestedPairs?: Array<{ incoming?: string; reply?: string }>;
  };

  const refinedStyleSummary = (parsed.refinedStyleSummary ?? '').trim();
  if (!refinedStyleSummary) {
    const err = new Error('말투 지침 최적화 결과를 생성하지 못했습니다.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 502;
    throw err;
  }

  const suggestedPairs: ToneConversationPair[] = (parsed.suggestedPairs ?? [])
    .filter((p) => p.incoming?.trim() && p.reply?.trim())
    .slice(0, 10)
    .map((p, idx) => ({
      id: `pair_ai_${Date.now()}_${idx}`,
      incoming: p.incoming!.trim(),
      reply: p.reply!.trim(),
    }));

  return {
    refinedStyleSummary,
    suggestedPairs,
    modelUsed,
  };
}

export async function previewToneReply(params: {
  name: string;
  styleSummary: string;
  sampleMessages: string[];
  conversationPairs?: ToneConversationPair[];
  settings?: ToneSettings;
  memories?: PersonaMemory[];
  recentTurns?: Array<{ incoming: string; reply: string }>;
  incomingText: string;
  situationHint?: string;
  splitReplyEnabled?: boolean;
}): Promise<{ replyText: string; replyBubbles: string[]; modelUsed: string }> {
  const ai = getAiClient();
  const settings = params.settings ?? { ...DEFAULT_TONE_SETTINGS };
  const recentOutgoingTurns = (params.recentTurns ?? []).map((t) => t.reply).filter(Boolean);

  const toneSection = buildToneSection(
    {
      name: params.name,
      styleSummary: params.styleSummary,
      sampleMessages: params.sampleMessages,
      conversationPairs: params.conversationPairs ?? [],
      settings,
    },
    params.incomingText,
    recentOutgoingTurns
  );
  const memorySection = buildMemorySection(
    params.memories,
    undefined,
    params.incomingText,
    []
  );
  const moderationSection = buildToneModerationRules(settings, recentOutgoingTurns);

  const splitEnabled = Boolean(params.splitReplyEnabled) && settings.splitLevel !== 'single';
  const splitHint = splitEnabled
    ? `말의 호흡에 따라 1~${settings.splitLevel === 'frequent' ? '3' : '2'}개의 짧은 카톡 말풍선으로 나눠 줄바꿈(\\n)으로 구분해 출력하세요. 한 단어를 글자 단위로 쪼개지 마세요.`
    : '따옴표나 설명 없이 실제 카톡으로 보낼 순수 답장 한 건만 출력하세요.';

  const buildSys = (retryHint?: string) =>
    [
      '당신은 사용자의 평소 카톡 말투를 자연스럽게 복제해 답장을 작성하는 AI입니다.',
      memorySection,
      toneSection,
      moderationSection,
      params.situationHint?.trim() ? `[상황 설정]\n${params.situationHint.trim()}` : '',
      `출력 형식: ${splitHint}`,
      retryHint ? `[재작성 필수 지침]\n${retryHint}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

  const recentHistoryBlock =
    params.recentTurns && params.recentTurns.length > 0
      ? `[방금 전까지 이어진 테스트 대화]\n` +
        params.recentTurns
          .slice(-6)
          .map((t) => `[상대]: ${t.incoming}\n[나]: ${t.reply.replace(/\n+/g, ' / ')}`)
          .join('\n') +
        '\n\n'
      : '';

  const userContents = `${recentHistoryBlock}[상대방이 보낸 카톡]\n${params.incomingText}\n\n학습된 내 말투로 자연스럽게 답장해 보세요. 직전 내 답장과 같은 표현을 반복하지 마세요.`;

  const firstAttempt = await generateWithModelFallback(ai, {
    contents: userContents,
    config: {
      systemInstruction: buildSys(),
    },
  });
  if (!firstAttempt.text) {
    const err = new Error('미리보기 답장을 생성하지 못했습니다.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 502;
    throw err;
  }

  let replyBubbles = parseReplyBubbles(
    firstAttempt.text,
    Boolean(params.splitReplyEnabled),
    settings.splitLevel
  );
  let modelUsed = firstAttempt.modelUsed;

  const issue = detectReplyIssue({
    replyBubbles,
    recentOutgoingTurns,
    settings,
  });

  if (issue) {
    const retryAttempt = await generateWithModelFallback(ai, {
      contents:
        userContents +
        `\n\n(방금 초안 "${replyBubbles.join(' / ')}" 은(는) 다음 이유로 반려됨: ${issue})`,
      config: {
        systemInstruction: buildSys(issue),
      },
      preferFastModel: true,
      fallbackTimeoutMs: 6500,
    });
    if (retryAttempt.text) {
      const retried = parseReplyBubbles(
        retryAttempt.text,
        Boolean(params.splitReplyEnabled),
        settings.splitLevel
      );
      if (retried.length > 0) {
        replyBubbles = retried;
        modelUsed = retryAttempt.modelUsed;
      }
    }
  }

  return {
    replyText: replyBubbles.join('\n'),
    replyBubbles,
    modelUsed,
  };
}

export async function extractSelfMemoryFromKakao(params: {
  speakerName: string;
  excerpts: string[];
  existingMemories?: PersonaMemory[];
  styleHint?: string;
}): Promise<{
  memories: Array<{
    category: MemoryCategory;
    title: string;
    fact: string;
    keywords: string[];
  }>;
  styleSummary: string;
  curatedPairs: ToneConversationPair[];
  modelUsed: string;
}> {
  const ai = getAiClient();
  const excerpts = params.excerpts.map((e) => e.trim()).filter(Boolean).slice(0, 240);
  if (excerpts.length < 3) {
    const err = new Error('분석할 카톡 대화 발췌가 너무 적습니다.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  const existingSummary =
    params.existingMemories && params.existingMemories.length > 0
      ? `[이미 저장된 장기 기억 (중복 피하기)]\n${params.existingMemories
          .slice(0, 25)
          .map((m) => `- ${m.title}: ${m.fact}`)
          .join('\n')}`
      : '';

  const prompt = [
    `분석 대상 화자(나): "${params.speakerName}"`,
    params.styleHint ? `[통계 참고]\n${params.styleHint}` : '',
    existingSummary,
    `[실제 카카오톡 대화 발췌 (${excerpts.length}개 구간)]\n${excerpts.join('\n')}`,
    '',
    '위 실제 대화 기록만 근거로 다음 3가지를 추출하세요:\n' +
      '1) memories: 화자("' +
      params.speakerName +
      '") 본인에 대한 장기 기억 10~18건 (기본정보·거주지·생일/복무, 주 게임·포지션·캐릭터·서버, 스포츠 응원팀/투자/개발 관심사, 방 친구들의 이름과 별명/관계, 음식/음악 취향, 최근 겪은 주요 사건·근황). 대화에 없는 내용은 절대 추측하지 마세요.\n' +
      '2) styleSummary: 이 사람의 실제 카톡 말투(어미, 호흡, 띄어쓰기/오타 습관, 추임새, 기호 비율)를 균형 있게 모방하는 5~7문장 프롬프트 지침 (특정 욕설이나 "ㄱ-"을 매번 반복하지 않도록 실제 사용 빈도 반영).\n' +
      '3) curatedPairs: 위 로그 기반의 자연스러운 [상대 말 -> 내 답장] Few-Shot 예시 10~14쌍 (단조로운 욕설/반복 답장 제외, 질문·잡담·게임·근황·반응 골고루 포함).',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { text: rawJson, modelUsed } = await generateWithModelFallback(ai, {
    contents: prompt,
    primaryTimeoutMs: 16000,
    fallbackTimeoutMs: 18000,
    config: {
      systemInstruction:
        '당신은 한국어 메신저 로그에서 화자의 정체성·취미·인간관계·취향을 사실 기반으로 구조화하고, 과적합 없는 자연스러운 말투 복제 지침과 Few-Shot 예시를 추출하는 전문가입니다.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          memories: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  description:
                    'identity | hobby_game | interest | relationship | preference | life_event 중 하나',
                },
                title: {
                  type: Type.STRING,
                  description: '기억 항목의 짧은 제목 (예: 롤 주 포지션, 응원 야구팀, 단톡방 별명)',
                },
                fact: {
                  type: Type.STRING,
                  description: '대화에서 확인된 간결하고 정확한 사실 서술 1문장',
                },
                keywords: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '이 기억을 불러올 연관 키워드 2~5개',
                },
              },
              required: ['category', 'title', 'fact', 'keywords'],
            },
          },
          styleSummary: {
            type: Type.STRING,
            description: '욕설/기호 도배를 방지하고 실제 말투의 리듬·어미·습관을 반영한 말투 복제 지침',
          },
          curatedPairs: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                incoming: { type: Type.STRING, description: '상대방이 보낸 말' },
                reply: {
                  type: Type.STRING,
                  description: '이 화자의 실제 말투로 작성한 답장 (여러 줄이면 \\n으로 구분)',
                },
              },
              required: ['incoming', 'reply'],
            },
          },
        },
        required: ['memories', 'styleSummary', 'curatedPairs'],
      },
    },
  });

  const parsed = JSON.parse(rawJson || '{}') as {
    memories?: Array<{
      category?: string;
      title?: string;
      fact?: string;
      keywords?: string[];
    }>;
    styleSummary?: string;
    curatedPairs?: Array<{ incoming?: string; reply?: string }>;
  };

  const validCats = new Set<MemoryCategory>([
    'identity',
    'hobby_game',
    'interest',
    'relationship',
    'preference',
    'life_event',
  ]);

  const memories = (parsed.memories ?? [])
    .filter((m) => m.title?.trim() && m.fact?.trim())
    .slice(0, 24)
    .map((m) => ({
      category: validCats.has(m.category as MemoryCategory)
        ? (m.category as MemoryCategory)
        : 'identity',
      title: m.title!.trim(),
      fact: m.fact!.trim(),
      keywords: Array.isArray(m.keywords)
        ? m.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 6)
        : [],
    }));

  const curatedPairs: ToneConversationPair[] = (parsed.curatedPairs ?? [])
    .filter((p) => p.incoming?.trim() && p.reply?.trim())
    .slice(0, 16)
    .map((p, idx) => ({
      id: `pair_kakaox_${Date.now()}_${idx}`,
      incoming: p.incoming!.trim(),
      reply: p.reply!.trim(),
    }));

  return {
    memories,
    styleSummary: (parsed.styleSummary ?? '').trim(),
    curatedPairs,
    modelUsed,
  };
}

export async function consolidateChatMemories(params: {
  room: Room;
  messages: ChatMessage[];
  existingMemories: PersonaMemory[];
}): Promise<{
  newMemories: Array<{
    category: MemoryCategory;
    scope: string;
    title: string;
    fact: string;
    keywords: string[];
  }>;
  modelUsed: string;
}> {
  const ai = getAiClient();
  const recent = params.messages.slice(-40);
  if (recent.length < 2) {
    return { newMemories: [], modelUsed: MODEL_NAME };
  }

  const transcript = recent
    .map((m) => `[${m.direction === 'outgoing' ? '나' : m.senderName}]: ${m.content}`)
    .join('\n');

  const existingBlock =
    params.existingMemories.length > 0
      ? params.existingMemories
          .slice(0, 30)
          .map((m) => `- (${m.scope === 'global' ? '전체' : '이 방'}) ${m.title}: ${m.fact}`)
          .join('\n')
      : '(없음)';

  const prompt = [
    `대화방 이름: ${params.room.displayName} (${params.room.roomType === 'group' ? '단톡방' : '1:1'})`,
    `[기존 장기 기억]\n${existingBlock}`,
    `[최근 대화 내역 (${recent.length}건)]\n${transcript}`,
    '',
    '위 대화에서 앞으로도 오래 기억해 두면 좋은 새로운 사실(나에 대한 정보/취향/근황, 또는 이 방 상대방과의 약속/관계/특징)만 최대 6건까지 뽑아 주세요. 단순 인사나 일회성 잡담, 이미 [기존 장기 기억]에 있는 내용은 제외하세요.\n' +
      '- 다른 방에 섞이면 안 되는 이 방 상대방·참여자·약속·관계·근황 정보는 반드시 scope="' +
      params.room.id +
      '"로 지정하세요.\n' +
      '- 모든 방에서 공통으로 사실인 본인(나)의 기본 정보·취미·취향만 scope="global"로 지정하세요.',
  ].join('\n\n');

  const { text: rawJson, modelUsed } = await generateWithModelFallback(ai, {
    contents: prompt,
    primaryTimeoutMs: 12000,
    fallbackTimeoutMs: 13000,
    config: {
      systemInstruction:
        '당신은 메신저 대화에서 일회성 수다를 걸러내고 장기 기억으로 저장할 가치가 있는 사용자 정보·약속·관계 사실만 추출하는 메모리 관리자입니다. 특정 방 인물/약속 기억이 다른 방(global)으로 새지 않도록 scope를 엄격히 분리하세요.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          newMemories: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  description:
                    'identity | hobby_game | interest | relationship | preference | life_event 중 하나',
                },
                scope: {
                  type: Type.STRING,
                  description: '"global" 또는 해당 roomId',
                },
                title: { type: Type.STRING, description: '짧은 제목' },
                fact: { type: Type.STRING, description: '핵심 사실 1문장' },
                keywords: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description: '검색 연관 키워드 2~4개',
                },
              },
              required: ['category', 'scope', 'title', 'fact', 'keywords'],
            },
          },
        },
        required: ['newMemories'],
      },
    },
  });

  const parsed = JSON.parse(rawJson || '{}') as {
    newMemories?: Array<{
      category?: string;
      scope?: string;
      title?: string;
      fact?: string;
      keywords?: string[];
    }>;
  };

  const validCats = new Set<MemoryCategory>([
    'identity',
    'hobby_game',
    'interest',
    'relationship',
    'preference',
    'life_event',
  ]);
  const selfGlobalCats = new Set<MemoryCategory>([
    'identity',
    'hobby_game',
    'interest',
    'preference',
  ]);
  const roomMarkers = Array.from(
    new Set(
      [
        params.room.displayName,
        params.room.roomKey,
        ...recent
          .filter((m) => m.direction === 'incoming')
          .map((m) => m.senderName),
      ]
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length >= 2)
    )
  );

  const newMemories = (parsed.newMemories ?? [])
    .filter((m) => m.title?.trim() && m.fact?.trim())
    .slice(0, 6)
    .map((m) => {
      const category = validCats.has(m.category as MemoryCategory)
        ? (m.category as MemoryCategory)
        : 'life_event';
      const title = m.title!.trim();
      const fact = m.fact!.trim();
      const textLower = `${title} ${fact}`.toLowerCase();
      const mentionsRoomParticipant = roomMarkers.some((marker) => textLower.includes(marker));
      const canBeGlobal =
        m.scope === 'global' &&
        selfGlobalCats.has(category) &&
        !mentionsRoomParticipant;
      return {
        category,
        scope: canBeGlobal ? 'global' : params.room.id,
        title,
        fact,
        keywords: Array.isArray(m.keywords)
          ? m.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 5)
          : [],
      };
    });

  return { newMemories, modelUsed };
}

