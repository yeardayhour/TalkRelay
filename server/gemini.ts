import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { getCachedEmbeddings, saveCachedEmbeddings } from './db.ts';
import {
  DEFAULT_TONE_SETTINGS,
  type ChatMessage,
  type MemoryCategory,
  type PersonaMemory,
  type RecencyWeightMode,
  type ReplyInsights,
  type Room,
  type SplitLevel,
  type ToneConversationPair,
  type ToneProfile,
  type ToneSettings,
  type TypoLevel,
} from '../src/types.ts';

const MODEL_NAME = 'gemini-4-hydrogen';
const FALLBACK_MODEL_NAME = 'gemini-3.5-flash-lite';
const EMBEDDING_MODEL_NAME = 'gemini-embedding-2';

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
  /쌉소리/,
  /개소리/,
  /닥쳐/,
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
  /쌉소리/,
  /개소리/,
  /닥쳐/,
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

const ROUGH_SLANG_PATTERNS = [
  /쌉소리/,
  /개소리/,
  /닥쳐/,
  /꺼져/,
  /지랄/,
  /자빠졌/,
  /자빠졋/,
  /미친/,
  /개웃/,
  /개빡/,
  /개처/,
  /개같/,
  /병맛/,
  /ㅈㄹ/,
  /존나/,
  /ㅈㄴ/,
  /ㅅㅂ/,
  /ㅂㅅ/,
  /새끼/,
  /새기/,
];

const EUMSEUM_ENDING_REGEX =
  /(?:[임함음됨봄감줌]|ㄹㅇ임|배신임|소리임|거임|건임)[ㅋㅎㅠㅜ?!.~;\s]*$/;

const AI_SLOP_PATTERNS = [
  /그렇구나[!.]?$/,
  /재밌어\s*보이네/,
  /좋은\s*생각이[야네]/,
  /언제든지\s*말해/,
  /도움이\s*되/,
  /응원할게/,
  /화이팅[!]+/,
  /무슨\s*일\s*있어\?$/,
  /무슨\s*뜻이야/,
  /누구\s*말하는\s*거/,
  /누구를\s*말하는/,
  /갑자기\s*누구/,
  /흥미롭네/,
  /궁금하네/,
  /어떻게\s*생각해/,
  /기분이\s*어때/,
  /힘들었겠/,
  /속상하겠/,
  /좋은\s*하루/,
  /그렇다면/,
  /대단한데/,
  /하는\s*편이야/,
  /일\s*것\s*같아/,
  /라고\s*할\s*수\s*있/,
  /알려\s*줘[!?.]*$/,
  /말해\s*봐[!?.]*$/,
  /이야기해\s*줘/,
];

const POLITE_ENDING_REGEX =
  /(?:입니다|습니다|세요|해요|드려요|할게요|이에요|예요|군요|네요|드릴게요|있어요|없어요|같아요|잖아요|거든요|인가요|할까요|볼까요)[.!?~\s]*$/;

const FOLLOWUP_ANAPHORA_REGEX =
  /^(?:그거|저거|이거|그게|저게|이게|그건|그때|거기|걔|쟤|왜|어때|어떰|진짜|레알|ㄹㅇ|ㅇㅇ|ㄴㄴ|헐|음|그래서|글고|그리고|아니|근데)\b|[?？]{1,3}$/;

let cachedAiClients = new Map<string, GoogleGenAI>();

function getAiClient(useBackup = false): GoogleGenAI {
  const primaryKey = (process.env.GEMINI_API_KEY ?? '').trim();
  const backupKey = (process.env.GEMINI_API_KEY_BACKUP ?? '').trim();
  const apiKey = useBackup && backupKey ? backupKey : primaryKey;
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY가 설정되지 않았습니다. Settings > Secrets 패널에서 API 키를 확인해 주세요.'
    ) as Error & { statusCode?: number };
    err.statusCode = 500;
    throw err;
  }

  const existing = cachedAiClients.get(apiKey);
  if (existing) return existing;

  const client = new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: 26000,
      retryOptions: {
        attempts: 1,
      },
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  cachedAiClients.set(apiKey, client);
  return client;
}

function getBackupAiClientIfConfigured(): GoogleGenAI | null {
  const primaryKey = (process.env.GEMINI_API_KEY ?? '').trim();
  const backupKey = (process.env.GEMINI_API_KEY_BACKUP ?? '').trim();
  if (!backupKey || backupKey === primaryKey) return null;
  return getAiClient(true);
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

function withTimeout<T>(promise: Promise<T>, ms: number, label = 'Timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} after ${ms}ms`);
      err.name = 'TimeoutError';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const modelCooldownUntil = new Map<string, number>();

function isModelInCooldown(model: string): boolean {
  const until = modelCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function recordModelTransientFailure(model: string, err: unknown): void {
  const status =
    (err as { status?: number; statusCode?: number } | null)?.status ??
    (err as { statusCode?: number } | null)?.statusCode;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (status === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    // Daily/RPM quota exhausted: cool down 30 minutes so subsequent chats skip straight to fast model
    modelCooldownUntil.set(model, Date.now() + 30 * 60 * 1000);
  } else {
    modelCooldownUntil.set(model, Date.now() + 45 * 1000);
  }
}

async function runInteractionWithFallback(
  ai: GoogleGenAI,
  params: {
    input: string;
    systemInstruction: string;
    schema?: Record<string, unknown>;
    primaryTimeoutMs?: number;
    fallbackTimeoutMs?: number;
    preferFastModel?: boolean;
    thinkingLevel?: 'low' | 'medium';
  }
): Promise<{ text: string; modelUsed: string }> {
  const primaryTimeoutMs = params.primaryTimeoutMs ?? 14000;
  const fallbackTimeoutMs = params.fallbackTimeoutMs ?? 17000;

  const responseFormat = params.schema
    ? {
        type: 'text' as const,
        mime_type: 'application/json',
        schema: params.schema,
      }
    : undefined;

  const callSingleModel = async (
    client: GoogleGenAI,
    model: string,
    timeoutMs: number,
    useThinking: boolean,
    label: string
  ): Promise<{ text: string; modelUsed: string }> => {
    const interaction = await withTimeout(
      client.interactions.create(
        {
          model,
          input: params.input,
          system_instruction: params.systemInstruction,
          ...(useThinking
            ? {
                generation_config: {
                  thinking_level: params.thinkingLevel ?? 'low',
                },
              }
            : {}),
          ...(responseFormat ? { response_format: responseFormat } : {}),
          store: false,
        },
        {
          retries: { strategy: 'none' },
          timeout_ms: timeoutMs,
        }
      ),
      timeoutMs + 500,
      label
    );
    return {
      text: (interaction.output_text ?? '').trim(),
      modelUsed: model,
    };
  };

  const callFastWithQuickRetry = async (): Promise<{ text: string; modelUsed: string }> => {
    const delays = [350, 800];
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const useBackup = attempt === 2;
        const client = (useBackup ? getBackupAiClientIfConfigured() : null) ?? ai;
        return await callSingleModel(
          client,
          FALLBACK_MODEL_NAME,
          fallbackTimeoutMs,
          false,
          attempt === 0 ? 'Fast model interaction' : `Fast model retry #${attempt}`
        );
      } catch (err) {
        lastErr = err;
        if (!isTransientHighDemandError(err) || attempt === 2) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, delays[attempt] ?? 600));
      }
    }
    throw lastErr;
  };

  if (params.preferFastModel || isModelInCooldown(MODEL_NAME)) {
    try {
      return await callFastWithQuickRetry();
    } catch (fastErr) {
      if (!isTransientHighDemandError(fastErr) || isModelInCooldown(MODEL_NAME)) {
        throw fastErr;
      }
      try {
        return await callSingleModel(
          ai,
          MODEL_NAME,
          primaryTimeoutMs,
          true,
          'Primary model interaction'
        );
      } catch (primaryErr) {
        if (isTransientHighDemandError(primaryErr)) {
          recordModelTransientFailure(MODEL_NAME, primaryErr);
          throw fastErr;
        }
        throw primaryErr;
      }
    }
  }

  try {
    return await callSingleModel(
      ai,
      MODEL_NAME,
      primaryTimeoutMs,
      true,
      'Primary model interaction'
    );
  } catch (err) {
    if (!isTransientHighDemandError(err)) {
      throw err;
    }
    recordModelTransientFailure(MODEL_NAME, err);
    return await callFastWithQuickRetry();
  }
}

function hashEmbeddingText(text: string): string {
  return crypto.createHash('sha256').update(text.trim()).digest('hex');
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

async function getOrComputeEmbeddings(
  ai: GoogleGenAI,
  texts: string[],
  maxUncachedToCompute = 64,
  timeoutMs = 3500
): Promise<Map<string, number[]>> {
  const cleanTexts = Array.from(new Set(texts.map((t) => t.trim()).filter(Boolean)));
  if (cleanTexts.length === 0) return new Map();

  const textByHash = new Map<string, string>();
  const hashes: string[] = [];
  for (const text of cleanTexts) {
    const h = hashEmbeddingText(text);
    if (!textByHash.has(h)) {
      textByHash.set(h, text);
      hashes.push(h);
    }
  }

  const cached = getCachedEmbeddings(hashes, EMBEDDING_MODEL_NAME);
  const missingHashes = hashes.filter((h) => !cached.has(h)).slice(0, maxUncachedToCompute);

  if (missingHashes.length > 0) {
    const missingTexts = missingHashes.map((h) => textByHash.get(h)!);
    const batchSize = 40;
    const toSave: Array<{ hash: string; model: string; vector: number[] }> = [];

    try {
      for (let i = 0; i < missingTexts.length; i += batchSize) {
        const batchTexts = missingTexts.slice(i, i + batchSize);
        const batchHashes = missingHashes.slice(i, i + batchSize);
        const res = await withTimeout(
          ai.models.embedContent({
            model: EMBEDDING_MODEL_NAME,
            contents: batchTexts,
          }),
          timeoutMs,
          'Embedding computation'
        );
        const embeddings = res.embeddings ?? [];
        for (let j = 0; j < batchHashes.length; j++) {
          const vec = embeddings[j]?.values;
          if (Array.isArray(vec) && vec.length > 0) {
            cached.set(batchHashes[j], vec);
            toSave.push({ hash: batchHashes[j], model: EMBEDDING_MODEL_NAME, vector: vec });
          }
        }
      }
      if (toSave.length > 0) {
        saveCachedEmbeddings(toSave);
      }
    } catch {
      // Fall back gracefully to whatever vectors we have + lexical matching
    }
  }

  const result = new Map<string, number[]>();
  for (const [h, text] of textByHash.entries()) {
    const vec = cached.get(h);
    if (vec) result.set(text, vec);
  }
  return result;
}

export async function warmToneEmbeddings(toneProfile: ToneProfile): Promise<void> {
  try {
    const ai = getAiClient();
    const pairTexts = (toneProfile.conversationPairs ?? [])
      .slice(0, 260)
      .flatMap((p) =>
        p.rejectedReply?.trim()
          ? [formatPairForEmbedding(p), p.reply.trim(), p.rejectedReply.trim()]
          : [formatPairForEmbedding(p), p.reply.trim()]
      );
    const sampleTexts = (toneProfile.sampleMessages ?? []).slice(0, 90).map((s) => s.trim());
    const allTexts = [...pairTexts, ...sampleTexts].filter(Boolean);
    if (allTexts.length > 0) {
      await getOrComputeEmbeddings(ai, allTexts, 200, 8000);
    }
  } catch {
    // Non-blocking background warmup
  }
}

export async function warmMemoryEmbeddings(memories: PersonaMemory[]): Promise<void> {
  try {
    const ai = getAiClient();
    const memTexts = memories.slice(0, 120).map((m) => formatMemoryForEmbedding(m));
    if (memTexts.length > 0) {
      await getOrComputeEmbeddings(ai, memTexts, 80, 6000);
    }
  } catch {
    // Non-blocking background warmup
  }
}

function formatPairForEmbedding(pair: ToneConversationPair): string {
  const inc = pair.incoming.replace(/\s+/g, ' ').trim();
  if (pair.context?.trim()) {
    const ctx = pair.context.replace(/\s+/g, ' ').trim().slice(-240);
    return `직전 흐름: ${ctx} | 상대: ${inc}`;
  }
  return `상대: ${inc}`;
}

function formatMemoryForEmbedding(memory: PersonaMemory): string {
  const kw = memory.keywords.length > 0 ? ` (${memory.keywords.join(', ')})` : '';
  return `${memory.title}: ${memory.fact}${kw}`;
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

const SIGNATURE_STOPWORDS = new Set([
  '나', '너', '우리', '내가', '니가', '이거', '그거', '저거', '이게', '그게',
  '오늘', '내일', '어제', '지금', '나중', '진짜', '그냥', '근데', '아니', '응',
  '어', '음', '뭐', '왜', '어디', '언제', '누구', '어떻게', '해서', '하고', '하는',
  '있는', '없는', '같은', '너무', '완전', '조금', '많이', '잘', '못', '안', '좀',
]);

function recencyToWeight(score: number | undefined, isCorrection = false): number {
  if (isCorrection) return 2.4;
  if (typeof score !== 'number' || !Number.isFinite(score)) return 1.0;
  const clamped = Math.max(0.05, Math.min(1, score));
  return 0.3 + 1.9 * clamped;
}

export interface StyleDna {
  sampleCount: number;
  recencyWeighted: boolean;
  isPredominantlyBanmal: boolean;
  isPredominantlyPolite: boolean;
  medianChars: number;
  p75Chars: number;
  multiBubbleRatePct: number;
  kkRatePct: number;
  preferredKk: string | null;
  exclaimRatePct: number;
  questionRatePct: number;
  periodEndRatePct: number;
  tildeRatePct: number;
  ellipsisRatePct: number;
  trailingConsonantRatePct: number;
  noSpaceRatePct: number;
  hurriedSpellingRatePct: number;
  hurriedSpellingExamples: string[];
  topEndings: string[];
  topShortReactions: string[];
  topSignatureTokens: string[];
}

export function computeStyleDna(
  sampleMessages: string[],
  conversationPairs: ToneConversationPair[],
  sampleWeights?: number[],
  recencyMode: RecencyWeightMode = 'balanced'
): StyleDna | null {
  const useRecency = recencyMode !== 'uniform';
  const weightedMap = new Map<string, number>();
  const rawWeightedUtterances: Array<{ text: string; weight: number }> = [];

  sampleMessages.forEach((s, idx) => {
    const rawW = useRecency && sampleWeights && sampleWeights[idx] !== undefined
      ? recencyToWeight(sampleWeights[idx])
      : 1.0;
    for (const line of s.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      rawWeightedUtterances.push({ text: clean, weight: rawW });
      const prevW = weightedMap.get(clean) ?? 0;
      if (rawW > prevW) weightedMap.set(clean, rawW);
    }
  });

  for (const p of conversationPairs) {
    const isCorr = p.note === '교정 학습' || p.note === '승인 수정 학습';
    const rawW = useRecency ? recencyToWeight(p.recencyScore, isCorr) : (isCorr ? 1.5 : 1.0);
    for (const line of p.reply.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      rawWeightedUtterances.push({ text: clean, weight: rawW });
      const prevW = weightedMap.get(clean) ?? 0;
      if (rawW > prevW) weightedMap.set(clean, rawW);
    }
  }

  const utterances = Array.from(weightedMap.entries()).map(([text, weight]) => ({ text, weight }));
  if (utterances.length < 3) return null;

  const hasVariedWeights =
    useRecency &&
    (conversationPairs.some((p) => typeof p.recencyScore === 'number' && p.recencyScore < 0.99) ||
      (sampleWeights?.some((w) => w < 0.99) ?? false));

  const totalWeight = utterances.reduce((acc, u) => acc + u.weight, 0) || 1;
  const weightedRatioPct = (predicate: (text: string) => boolean): number => {
    let hitW = 0;
    for (const u of utterances) {
      if (predicate(u.text)) hitW += u.weight;
    }
    return Math.round((hitW / totalWeight) * 100);
  };

  // Weighted quantile for character length
  const sortedByLen = [...utterances].sort((a, b) => a.text.length - b.text.length);
  const weightedQuantile = (q: number): number => {
    const target = totalWeight * q;
    let acc = 0;
    for (const item of sortedByLen) {
      acc += item.weight;
      if (acc >= target) return item.text.length;
    }
    return sortedByLen[sortedByLen.length - 1]?.text.length ?? 10;
  };
  const medianChars = weightedQuantile(0.5);
  const p75Chars = weightedQuantile(0.75);

  let pairTotalW = 0;
  let multiBubbleW = 0;
  for (const p of conversationPairs) {
    const trimmed = p.reply.trim();
    if (!trimmed) continue;
    const isCorr = p.note === '교정 학습' || p.note === '승인 수정 학습';
    const w = useRecency ? recencyToWeight(p.recencyScore, isCorr) : 1.0;
    pairTotalW += w;
    if (trimmed.includes('\n')) multiBubbleW += w;
  }
  const multiBubbleRatePct = pairTotalW > 0 ? Math.round((multiBubbleW / pairTotalW) * 100) : 0;

  let politeWeight = 0;
  for (const u of utterances) {
    if (POLITE_ENDING_REGEX.test(u.text)) politeWeight += u.weight;
  }
  const politeRatio = politeWeight / totalWeight;
  const isPredominantlyBanmal = politeRatio < 0.12;
  const isPredominantlyPolite = politeRatio >= 0.45;

  const kkRatePct = weightedRatioPct((u) => /ㅋ/.test(u));

  // Modal ㅋ cluster length weighted by recency
  const kkLenCounts = new Map<number, number>();
  for (const u of rawWeightedUtterances) {
    const matches = u.text.match(/ㅋ+/g);
    if (!matches) continue;
    for (const m of matches) {
      const bucket = Math.min(4, m.length);
      kkLenCounts.set(bucket, (kkLenCounts.get(bucket) ?? 0) + u.weight);
    }
  }
  let preferredKk: string | null = null;
  if (kkRatePct >= 8 && kkLenCounts.size > 0) {
    const topBucket = Array.from(kkLenCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 2;
    preferredKk = 'ㅋ'.repeat(topBucket);
  }

  const exclaimRatePct = weightedRatioPct((u) => u.includes('!'));
  const questionRatePct = weightedRatioPct((u) => u.includes('?'));
  const periodEndRatePct = weightedRatioPct((u) => /\.$/.test(u));
  const tildeRatePct = weightedRatioPct((u) => /~/.test(u));
  const ellipsisRatePct = weightedRatioPct((u) => /\.{2,}|…/.test(u));
  const trailingConsonantRatePct = weightedRatioPct((u) => /[ㅋㅎㅠㅜㅇㄴㄱ;]+$/.test(u));

  const longEnough = utterances.filter((u) => u.text.length >= 6);
  const longEnoughW = longEnough.reduce((acc, u) => acc + u.weight, 0);
  const noSpaceW = longEnough
    .filter((u) => !u.text.includes(' '))
    .reduce((acc, u) => acc + u.weight, 0);
  const noSpaceRatePct = longEnoughW > 0 ? Math.round((noSpaceW / longEnoughW) * 100) : 0;

  const endingPatterns: Array<{ label: string; regex: RegExp }> = [
    { label: '~임/~함/~음', regex: /[임함음됨봄감줌](?:[ㅋㅎ?!.]*)$/ },
    { label: '~냐/~니', regex: /[냐니](?:[ㅋㅎ?!.]*)$/ },
    { label: '~듯', regex: /듯(?:[ㅋㅎ?!.]*)$/ },
    { label: '~거든', regex: /거든(?:[ㅋㅎ?!.]*)$/ },
    { label: '~는데/~ㄴ데', regex: /(?:는데|ㄴ데|은데)(?:[ㅋㅎ?!.]*)$/ },
    { label: '~지/~쥬', regex: /[지쥬](?:[ㅋㅎ?!.]*)$/ },
    { label: '~잖아', regex: /잖아(?:[ㅋㅎ?!.]*)$/ },
    { label: '~가/~나', regex: /(?:인가|건가|뭔가|나)(?:[ㅋㅎ?!.]*)$/ },
    { label: '~어/~아', regex: /[어아여](?:[ㅋㅎ?!.]*)$/ },
    { label: '~요/~죠', regex: /[요죠](?:[ㅋㅎ?!.]*)$/ },
  ];

  const endingCounts = endingPatterns
    .map((ep) => {
      let score = 0;
      let count = 0;
      for (const u of utterances) {
        if (ep.regex.test(u.text)) {
          score += u.weight;
          count++;
        }
      }
      return { label: ep.label, score, count };
    })
    .filter((e) => e.count >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((e) => e.label);

  const shortMap = new Map<string, number>();
  const tokenMap = new Map<string, { score: number; count: number }>();
  for (const r of rawWeightedUtterances) {
    if (r.text.length <= 6) {
      shortMap.set(r.text, (shortMap.get(r.text) ?? 0) + r.weight);
    }
    const words = r.text
      .replace(/[.,!?~"']/g, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && w.length <= 8 && !SIGNATURE_STOPWORDS.has(w));
    for (const w of words) {
      if (!/^[ㅋㅎㅠㅜ]+$/.test(w)) {
        const prev = tokenMap.get(w) ?? { score: 0, count: 0 };
        tokenMap.set(w, { score: prev.score + r.weight, count: prev.count + 1 });
      }
    }
  }
  const topShortReactions = Array.from(shortMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([tok]) => tok);

  const minTokenFreq = rawWeightedUtterances.length >= 40 ? 3 : 2;
  const topSignatureTokens = Array.from(tokenMap.entries())
    .filter(([, meta]) => meta.count >= minTokenFreq)
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 12)
    .map(([tok]) => tok);

  const HURRIED_SPELLING_REGEX =
    /(?:[햇잇겟갓왓봣렷졌쳤혓](?:어|아|지|다|는데|나|을|네|야|ㅋ|$)|됏|어케|외않|않[랫래햇]|볂|햌|앟|뭫|걑)/;
  const hurriedMatches = utterances.filter((u) => HURRIED_SPELLING_REGEX.test(u.text));
  const hurriedSpellingRatePct = weightedRatioPct((u) => HURRIED_SPELLING_REGEX.test(u));
  const hurriedSpellingExamples = [...hurriedMatches]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4)
    .map((u) => u.text);

  return {
    sampleCount: utterances.length,
    recencyWeighted: hasVariedWeights,
    isPredominantlyBanmal,
    isPredominantlyPolite,
    medianChars,
    p75Chars,
    multiBubbleRatePct,
    kkRatePct,
    preferredKk,
    exclaimRatePct,
    questionRatePct,
    periodEndRatePct,
    tildeRatePct,
    ellipsisRatePct,
    trailingConsonantRatePct,
    noSpaceRatePct,
    hurriedSpellingRatePct,
    hurriedSpellingExamples,
    topEndings: endingCounts,
    topShortReactions,
    topSignatureTokens,
  };
}

function formatStyleDnaBlock(dna: StyleDna | null): string {
  if (!dna) return '';
  const register = dna.isPredominantlyBanmal
    ? '확실한 반말 위주 (존댓말·해요체 절대 금지)'
    : dna.isPredominantlyPolite
      ? '존댓말(해요체/합쇼체) 위주'
      : '반말/존댓말 혼합';

  const weightLabel = dna.recencyWeighted ? ' · 최신 대화 가중 반영' : '';
  const lines: string[] = [
    `[실측된 내 카톡 문체 지문 (${dna.sampleCount}개 발화 통계${weightLabel})]`,
    `- 기본 화법: ${register}`,
    `- 실제 말풍선 길이: 중앙값 ${dna.medianChars}자 / 상위 75% ${dna.p75Chars}자 (이 길이를 훨씬 넘기는 장문 설명 금지)`,
    `- 빈도 통계: 연속 말풍선 분할 ${dna.multiBubbleRatePct}%, ㅋㅋ 포함 ${dna.kkRatePct}%${dna.preferredKk ? `(주로 "${dna.preferredKk}" 길이)` : ''}, 느낌표(!) ${dna.exclaimRatePct}%, 물음표(?) ${dna.questionRatePct}%, 물결(~) ${dna.tildeRatePct}%, 마침표(.) 끝맺음 ${dna.periodEndRatePct}%, 초성/자음 끝맺음 ${dna.trailingConsonantRatePct}%`,
  ];
  if (dna.noSpaceRatePct >= 25) {
    lines.push(`- 띄어쓰기 습관: 짧은 구어체에서 띄어쓰기 생략 빈도 높음 (${dna.noSpaceRatePct}%)`);
  }
  if (dna.hurriedSpellingRatePct >= 5) {
    const exPreview =
      dna.hurriedSpellingExamples.length > 0
        ? ` (예: ${dna.hurriedSpellingExamples.map((e) => `"${e.slice(0, 18)}"`).join(', ')})`
        : '';
    lines.push(
      `- 급한 타자·약식 표기 습관 (${dna.hurriedSpellingRatePct}%): 맞춤법을 칼같이 고치지 않고 구어체 축약·받침 흘림을 자연스럽게 둠${exPreview}`
    );
  }
  if (dna.topEndings.length > 0) {
    lines.push(`- 실제 자주 쓰는 종결어미: ${dna.topEndings.join(', ')}`);
  }
  if (dna.topShortReactions.length > 0) {
    lines.push(`- 실제 자주 쓰는 짧은 반응어: ${dna.topShortReactions.map((t) => `"${t}"`).join(', ')}`);
  }
  if (dna.topSignatureTokens.length > 0) {
    lines.push(`- 자주 쓰는 고유 어휘/말버릇: ${dna.topSignatureTokens.map((t) => `"${t}"`).join(', ')}`);
  }
  if (dna.exclaimRatePct <= 5) {
    lines.push('- 금지 기호: 느낌표(!)는 평소 거의 안 쓰므로 감탄사 뒤에 !를 붙이지 말 것');
  }
  if (dna.periodEndRatePct <= 5) {
    lines.push('- 금지 기호: 문장 끝에 마침표(.)를 찍어 딱딱하게 끝내지 말 것');
  }
  if (dna.tildeRatePct <= 3) {
    lines.push('- 금지 기호: 물결(~)을 거의 안 쓰므로 억지 ~ 애교체 금지');
  }
  if (dna.ellipsisRatePct <= 3) {
    lines.push('- 금지 기호: 말줄임표(.. / ...)를 거의 안 쓰므로 문장 끝에 ... 남발 금지');
  }
  return lines.join('\n');
}

// =========================================================================
// Hangul 2-Bulsik Jamo Intentional Mobile Typo Simulator (Post-Rerank)
// =========================================================================
const HANGUL_BASE = 0xac00;
const HANGUL_END = 0xd7a3;

function decomposeHangul(ch: string): { l: number; v: number; t: number } | null {
  const code = ch.charCodeAt(0);
  if (code < HANGUL_BASE || code > HANGUL_END) return null;
  const idx = code - HANGUL_BASE;
  const l = Math.floor(idx / (21 * 28));
  const v = Math.floor((idx % (21 * 28)) / 28);
  const t = idx % 28;
  return { l, v, t };
}

function composeHangul(l: number, v: number, t: number): string {
  return String.fromCharCode(HANGUL_BASE + (l * 21 + v) * 28 + t);
}

// Compound jongseong merges when rapid typing bleeds next syllable's initial consonant into prev coda
// Map key: `${prevT}_${nextL}` -> [newPrevT, newNextL]
const CODA_BLEED_RULES: Record<string, [number, number]> = {
  '4_18': [6, 5],   // ㄴ + ㅎ -> ㄶ + ㄹ (e.g. 답변했어요 -> 답볂랫어요)
  '8_18': [15, 5],  // ㄹ + ㅎ -> ㅀ + ㄹ (e.g. 말했어 -> 맓랫어)
  '1_9': [3, 11],   // ㄱ + ㅅ -> ㄳ + ㅇ (e.g. 박수 -> 밖우 / 밗우)
  '17_9': [18, 11], // ㅂ + ㅅ -> ㅄ + ㅇ
  '4_12': [5, 11],  // ㄴ + ㅈ -> ㄵ + ㅇ
  '8_0': [9, 11],   // ㄹ + ㄱ -> ㄺ + ㅇ
  '8_6': [10, 11],  // ㄹ + ㅁ -> ㄻ + ㅇ
  '8_7': [11, 11],  // ㄹ + ㅂ -> ㄼ + ㅇ
};

const VOWEL_NEIGHBORS: Record<number, number> = {
  1: 5,  // ㅐ -> ㅔ
  5: 1,  // ㅔ -> ㅐ
  4: 0,  // ㅓ -> ㅏ
  6: 2,  // ㅕ -> ㅑ
  13: 17, // ㅜ -> ㅠ
  17: 13, // ㅠ -> ㅜ
};

const ONSET_NEIGHBORS: Record<number, number> = {
  0: 15, // ㄱ -> ㅋ
  15: 0, // ㅋ -> ㄱ
  3: 16, // ㄷ -> ㅌ
  16: 3, // ㅌ -> ㄷ
  7: 17, // ㅂ -> ㅍ
  12: 14, // ㅈ -> ㅊ
  18: 5, // ㅎ -> ㄹ
};

function applyTypoToHangulToken(token: string, rng: () => number): string | null {
  const chars = Array.from(token);
  const hangulCount = chars.filter((c) => decomposeHangul(c) !== null).length;
  if (hangulCount < 2) return null;

  // Priority 1: Rapid 2-bulsik coda bleed (e.g. 답변했어요 -> 답볂랫어요)
  const bleedCandidates: number[] = [];
  for (let i = 0; i < chars.length - 1; i++) {
    const a = decomposeHangul(chars[i]);
    const b = decomposeHangul(chars[i + 1]);
    if (!a || !b) continue;
    if (CODA_BLEED_RULES[`${a.t}_${b.l}`]) {
      bleedCandidates.push(i);
    }
  }
  if (bleedCandidates.length > 0 && rng() < 0.72) {
    const pos = bleedCandidates[Math.floor(rng() * bleedCandidates.length)];
    const a = decomposeHangul(chars[pos])!;
    const b = decomposeHangul(chars[pos + 1])!;
    const [newPrevT, newNextL] = CODA_BLEED_RULES[`${a.t}_${b.l}`];
    const nextT = b.t === 20 ? 19 : b.t; // ㅆ -> ㅅ simultaneously (했 -> 랫)
    const copy = [...chars];
    copy[pos] = composeHangul(a.l, a.v, newPrevT);
    copy[pos + 1] = composeHangul(newNextL, b.v, nextT);
    return copy.join('');
  }

  // Priority 2: Casual ㅆ -> ㅅ simplification (e.g. 했어 -> 햇어, 있어 -> 잇어)
  const ssIndices: number[] = [];
  for (let i = 0; i < chars.length; i++) {
    const d = decomposeHangul(chars[i]);
    if (d && d.t === 20) ssIndices.push(i);
  }
  if (ssIndices.length > 0 && rng() < 0.78) {
    const pos = ssIndices[Math.floor(rng() * ssIndices.length)];
    const d = decomposeHangul(chars[pos])!;
    const copy = [...chars];
    copy[pos] = composeHangul(d.l, d.v, 19);
    return copy.join('');
  }

  // Priority 3: Non-initial syllable neighbor vowel/onset thumb-slip (3+ Hangul syllable words only)
  if (hangulCount >= 3) {
    const slipIndices: number[] = [];
    for (let i = 1; i < chars.length; i++) {
      const d = decomposeHangul(chars[i]);
      if (!d) continue;
      if (VOWEL_NEIGHBORS[d.v] !== undefined || ONSET_NEIGHBORS[d.l] !== undefined) {
        slipIndices.push(i);
      }
    }
    if (slipIndices.length > 0) {
      const pos = slipIndices[Math.floor(rng() * slipIndices.length)];
      const d = decomposeHangul(chars[pos])!;
      const altV = VOWEL_NEIGHBORS[d.v];
      const altL = ONSET_NEIGHBORS[d.l];
      const useVowel = altV !== undefined && (altL === undefined || rng() < 0.6);
      const copy = [...chars];
      copy[pos] = useVowel
        ? composeHangul(d.l, altV!, d.t)
        : composeHangul(altL!, d.v, d.t);
      return copy.join('');
    }
  }

  return null;
}

export function applyIntentionalKoreanTypos(
  bubbles: string[],
  typoLevel: TypoLevel,
  options?: {
    isFormalRoom?: boolean;
    incomingSender?: string;
    forceApply?: boolean;
    rng?: () => number;
  }
): string[] {
  if (typoLevel === 'none' || options?.isFormalRoom || bubbles.length === 0) {
    return bubbles;
  }
  const rng = options?.rng ?? Math.random;
  const triggerProb = options?.forceApply ? 1 : typoLevel === 'natural' ? 0.62 : 0.30;
  if (rng() > triggerProb) {
    return bubbles;
  }

  const totalChars = bubbles.join(' ').trim().length;
  const maxEdits = typoLevel === 'natural' && totalChars >= 16 ? 2 : 1;
  const senderLower = (options?.incomingSender ?? '').trim().toLowerCase();

  let editsMade = 0;
  return bubbles.map((bubble) => {
    if (editsMade >= maxEdits) return bubble;
    const trimmed = bubble.trim();
    if (!trimmed || STANDALONE_SHORT_TOKENS.has(trimmed)) return bubble;

    const parts = bubble.split(/(\s+)/);
    const eligibleTokenIndices: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      const tok = parts[i];
      if (!tok || /^\s+$/.test(tok)) continue;
      if (STANDALONE_SHORT_TOKENS.has(tok)) continue;
      if (/\d|[a-zA-Z]|https?:|www\./.test(tok)) continue;
      if (senderLower && senderLower.length >= 2 && tok.toLowerCase().includes(senderLower)) {
        continue;
      }
      const hangulCount = Array.from(tok).filter((c) => decomposeHangul(c) !== null).length;
      if (hangulCount >= 2) {
        eligibleTokenIndices.push(i);
      }
    }
    if (eligibleTokenIndices.length === 0) return bubble;

    // Shuffle indices slightly and try first valid perturbation
    for (let attempt = 0; attempt < Math.min(3, eligibleTokenIndices.length); attempt++) {
      const pickPos =
        eligibleTokenIndices[Math.floor(rng() * eligibleTokenIndices.length)];
      const mutated = applyTypoToHangulToken(parts[pickPos], rng);
      if (mutated && mutated !== parts[pickPos]) {
        parts[pickPos] = mutated;
        editsMade++;
        if (editsMade >= maxEdits) break;
      }
    }
    return parts.join('');
  });
}

const QUESTION_CADENCE_REGEX = /[?？]$|(?:뭐|어디|언제|누구|왜|어떻|어때|어떰|몇|줄래|할래|갈래|가능|되냐|되니|돼요|나요|까요)/;

function selectRepresentativeSamples(params: {
  sampleMessages: string[];
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  incomingText: string;
  recentNorms: Set<string>;
  dna: StyleDna | null;
  limit?: number;
}): string[] {
  const limit = params.limit ?? 22;
  const useRecency = params.recencyMode !== 'uniform';
  const poolMap = new Map<string, number>();
  params.sampleMessages.forEach((s, idx) => {
    const clean = s.trim();
    if (!clean || params.recentNorms.has(normalizeForSimilarity(clean))) return;
    const w = useRecency && params.sampleWeights && params.sampleWeights[idx] !== undefined
      ? params.sampleWeights[idx]
      : 0.5;
    if (!poolMap.has(clean) || w > poolMap.get(clean)!) {
      poolMap.set(clean, w);
    }
  });

  // Sort highest recency first so representative picks naturally favor recent speech
  const cleanPool = Array.from(poolMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([text]) => text);
  if (cleanPool.length <= limit) return cleanPool;

  const picked: string[] = [];
  const pickedSet = new Set<string>();
  const addItem = (item: string) => {
    if (!pickedSet.has(item) && picked.length < limit) {
      pickedSet.add(item);
      picked.push(item);
    }
  };

  // 1. Short reactions anchored from Style DNA (preferring recent matches)
  if (params.dna) {
    for (const sr of params.dna.topShortReactions.slice(0, 4)) {
      const match = cleanPool.find((s) => s === sr || s.includes(sr));
      if (match) addItem(match);
    }
  }

  // 2. Lexically similar samples to the incoming topic/words (blended with recency)
  const lexSorted = cleanPool
    .map((s) => ({
      s,
      sim: jaccardSimilarity(s, params.incomingText) + (useRecency ? (poolMap.get(s) ?? 0.5) * 0.08 : 0),
    }))
    .filter((x) => x.sim > 0.08)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 6);
  for (const x of lexSorted) {
    addItem(x.s);
  }

  // 3. Signature-token-rich utterances weighted toward top/recent portion
  const sigTokens = params.dna?.topSignatureTokens ?? [];
  if (sigTokens.length > 0) {
    const sigSamples = cleanPool.filter((s) => sigTokens.some((tok) => s.includes(tok)));
    const sigStep = Math.max(1, Math.floor(sigSamples.length / 6));
    for (let i = 0; i < sigSamples.length && picked.length < limit - 6; i += sigStep) {
      addItem(sigSamples[i]);
    }
  }

  // 4. Fill ~75% of remaining slots from recent front half, ~25% from full spread
  const remainingSlots = limit - picked.length;
  const recentQuota = Math.ceil(remainingSlots * 0.75);
  for (const s of cleanPool) {
    if (picked.length >= limit || recentQuota <= 0) break;
    addItem(s);
    if (picked.length >= limit - (remainingSlots - recentQuota)) break;
  }

  const step = Math.max(1, Math.floor(cleanPool.length / Math.max(1, limit - picked.length)));
  for (let i = 0; i < cleanPool.length && picked.length < limit; i += step) {
    addItem(cleanPool[i]);
  }
  for (const s of cleanPool) {
    if (picked.length >= limit) break;
    addItem(s);
  }

  return picked;
}

async function selectRelevantPairsSemantic(params: {
  ai: GoogleGenAI;
  pairs: ToneConversationPair[];
  recencyMode?: RecencyWeightMode;
  incomingText: string;
  recentContextLines: string[];
  recentOutgoingTurns: string[];
  maxPairs?: number;
}): Promise<{
  selected: ToneConversationPair[];
  antiExamples: ToneConversationPair[];
  method: 'semantic' | 'lexical';
}> {
  const maxPairs = params.maxPairs ?? 14;
  if (params.pairs.length === 0) {
    return { selected: [], antiExamples: [], method: 'lexical' };
  }

  const useRecency = params.recencyMode !== 'uniform';
  const recentNorms = params.recentOutgoingTurns.map(normalizeForSimilarity).filter(Boolean);
  const queryContext =
    params.recentContextLines.length > 0
      ? `직전 흐름: ${params.recentContextLines.slice(-2).join(' / ')} | 상대: ${params.incomingText}`
      : `상대: ${params.incomingText}`;

  // Prioritize user-corrected & highest-recency pairs within the 260 embedding window
  const pairsForEmbedding = [...params.pairs]
    .sort((a, b) => {
      const aCorr = a.note === '교정 학습' || a.note === '승인 수정 학습' ? 2 : 0;
      const bCorr = b.note === '교정 학습' || b.note === '승인 수정 학습' ? 2 : 0;
      if (aCorr !== bCorr) return bCorr - aCorr;
      return (b.recencyScore ?? 0.5) - (a.recencyScore ?? 0.5);
    })
    .slice(0, 260);

  const pairEmbedTexts = pairsForEmbedding.map((p) => formatPairForEmbedding(p));
  const embeddings = await getOrComputeEmbeddings(
    params.ai,
    [queryContext, ...pairEmbedTexts],
    24,
    1800
  );
  const queryVec = embeddings.get(queryContext);
  const usedSemantic = Boolean(queryVec && embeddings.size > 1);
  const incomingIsQuestion = QUESTION_CADENCE_REGEX.test(params.incomingText.trim());
  const incomingIsShort = params.incomingText.trim().length <= 12;

  const scored = params.pairs.map((pair, idx) => {
    const replyNorm = normalizeForSimilarity(pair.reply);
    const repeatsRecent = recentNorms.some((r) => r && replyNorm && r === replyNorm);
    const lexSim = jaccardSimilarity(pair.incoming, params.incomingText);
    const pairText = formatPairForEmbedding(pair);
    const pairVec = embeddings.get(pairText);
    const cosSim = queryVec && pairVec ? cosineSimilarity(queryVec, pairVec) : 0;
    const isCorrectionLearned = pair.note === '교정 학습' || pair.note === '승인 수정 학습';

    const pairIsQuestion = QUESTION_CADENCE_REGEX.test(pair.incoming.trim());
    const pairIsShort = pair.incoming.trim().length <= 12;
    const cadenceBonus =
      (incomingIsQuestion === pairIsQuestion ? 0.05 : 0) +
      (incomingIsShort && pairIsShort ? 0.04 : 0);

    // Recency bonus: newer conversations win ties and get a meaningful boost (-0.08 .. +0.08)
    const recencyBoost =
      useRecency && typeof pair.recencyScore === 'number'
        ? (pair.recencyScore - 0.5) * 0.16
        : 0;

    const combinedScore = repeatsRecent
      ? -1
      : (usedSemantic ? cosSim * 0.78 + lexSim * 0.22 : lexSim) +
        cadenceBonus +
        recencyBoost +
        (isCorrectionLearned ? 0.16 : 0);

    return { pair, idx, score: combinedScore, isCorrectionLearned };
  });

  scored.sort((a, b) => b.score - a.score);

  // Guarantee top user-corrected pairs are represented alongside semantic top matches
  const correctedTop = scored
    .filter((s) => s.isCorrectionLearned && s.score >= 0)
    .slice(0, 3)
    .map((s) => s.pair);
  const selectedList: ToneConversationPair[] = [...correctedTop];
  const pickedIds = new Set(selectedList.map((p) => p.id));

  for (const s of scored) {
    if (selectedList.length >= Math.min(10, maxPairs)) break;
    if (s.score < 0 || pickedIds.has(s.pair.id)) continue;
    pickedIds.add(s.pair.id);
    selectedList.push(s.pair);
  }

  // Add diverse baseline examples, biased toward recent pairs when recency weighting is active
  const remaining = scored.filter((s) => !pickedIds.has(s.pair.id) && s.score >= 0);
  if (useRecency) {
    remaining.sort((a, b) => (b.pair.recencyScore ?? 0.5) - (a.pair.recencyScore ?? 0.5));
  }
  const poolSlice = useRecency ? remaining.slice(0, Math.max(8, Math.ceil(remaining.length * 0.55))) : remaining;
  const step = Math.max(1, Math.floor(poolSlice.length / Math.max(1, maxPairs - selectedList.length)));
  for (let i = 0; i < poolSlice.length && selectedList.length < maxPairs; i += step) {
    selectedList.push(poolSlice[i].pair);
  }

  // Extract DPO negative preference pairs (rejected AI output -> user-chosen output)
  const antiExamples = scored
    .filter(
      (s) =>
        Boolean(s.pair.rejectedReply?.trim()) &&
        s.pair.rejectedReply!.trim() !== s.pair.reply.trim()
    )
    .slice(0, 5)
    .map((s) => s.pair);

  return {
    selected: selectedList,
    antiExamples,
    method: usedSemantic ? 'semantic' : 'lexical',
  };
}

const styleCentroidCache = new Map<string, number[]>();

async function computeUserStyleCentroid(params: {
  ai: GoogleGenAI;
  sampleMessages: string[];
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  pairs: ToneConversationPair[];
}): Promise<number[] | null> {
  const useRecency = params.recencyMode !== 'uniform';
  const weightByText = new Map<string, number>();
  const addCandidate = (rawText: string, w: number) => {
    const clean = rawText.replace(/\n+/g, ' ').trim();
    if (clean.length < 2) return;
    const prev = weightByText.get(clean) ?? 0;
    if (w > prev) weightByText.set(clean, w);
  };

  for (const p of params.pairs) {
    const isCorr = p.note === '교정 학습' || p.note === '승인 수정 학습';
    if (isCorr) {
      addCandidate(p.reply, 2.4);
    }
  }
  params.sampleMessages.forEach((s, idx) => {
    const w =
      useRecency && params.sampleWeights && params.sampleWeights[idx] !== undefined
        ? recencyToWeight(params.sampleWeights[idx])
        : 1.0;
    addCandidate(s, w);
  });
  for (const p of params.pairs) {
    const isCorr = p.note === '교정 학습' || p.note === '승인 수정 학습';
    const w = useRecency ? recencyToWeight(p.recencyScore, isCorr) : isCorr ? 1.5 : 1.0;
    addCandidate(p.reply, w);
  }

  // Sort by weight desc so top 72 reflect user's newest & corrected utterances
  const ordered = Array.from(weightByText.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 72);
  if (ordered.length < 4) return null;

  const cacheSignature = ordered.map(([t, w]) => `${t}:${w.toFixed(2)}`).join('\n');
  const cacheKey = crypto.createHash('sha256').update(cacheSignature).digest('hex');
  const cachedCentroid = styleCentroidCache.get(cacheKey);
  if (cachedCentroid) return cachedCentroid;

  const embeddings = await getOrComputeEmbeddings(
    params.ai,
    ordered.map(([t]) => t),
    24,
    1800
  );
  if (embeddings.size < 3) return null;

  const firstVec = Array.from(embeddings.values())[0];
  const dim = firstVec.length;
  const avg = new Array<number>(dim).fill(0);
  let sumW = 0;
  let embeddedCount = 0;
  for (const [text, w] of ordered) {
    const vec = embeddings.get(text);
    if (!vec || vec.length !== dim) continue;
    for (let i = 0; i < dim; i++) {
      avg[i] += vec[i] * w;
    }
    sumW += w;
    embeddedCount++;
  }
  if (sumW === 0 || embeddedCount < 3) return null;

  let norm = 0;
  for (let i = 0; i < dim; i++) {
    avg[i] /= sumW;
    norm += avg[i] * avg[i];
  }
  norm = Math.sqrt(norm);
  if (norm === 0) return null;
  for (let i = 0; i < dim; i++) {
    avg[i] /= norm;
  }
  if (embeddedCount >= Math.min(ordered.length, 16)) {
    if (styleCentroidCache.size > 40) styleCentroidCache.clear();
    styleCentroidCache.set(cacheKey, avg);
  }
  return avg;
}

function isShortFollowUpMessage(text: string): boolean {
  const clean = text.trim();
  if (clean.length <= 12) return true;
  return FOLLOWUP_ANAPHORA_REGEX.test(clean);
}

async function selectRelevantMemoriesStrict(params: {
  ai: GoogleGenAI;
  memories: PersonaMemory[] | undefined;
  roomId: string | undefined;
  incomingText: string;
  contextMessages: ChatMessage[];
  incomingSender?: string;
  roomLabel?: string;
}): Promise<{
  memories: PersonaMemory[];
  method: 'semantic' | 'lexical';
}> {
  if (!params.memories || params.memories.length === 0) {
    return { memories: [], method: 'lexical' };
  }

  const eligible = params.memories.filter(
    (m) => m.scope === 'global' || (params.roomId && m.scope === params.roomId)
  );
  if (eligible.length === 0) return { memories: [], method: 'lexical' };

  const cleanIncoming = params.incomingText.trim();
  const isFollowUp = isShortFollowUpMessage(cleanIncoming);
  const immediatePrev = params.contextMessages
    .slice(-1)
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join(' ');

  // Strict topic query: ONLY current message (plus immediate 1 prior message if follow-up)
  const lexicalTarget = (isFollowUp && immediatePrev
    ? `${cleanIncoming} ${immediatePrev}`
    : cleanIncoming
  ).toLowerCase();

  const semanticQuery =
    isFollowUp && immediatePrev
      ? `이전 말: ${immediatePrev} | 현재 메시지: ${cleanIncoming}`
      : cleanIncoming;

  const memTexts = eligible.map((m) => formatMemoryForEmbedding(m));
  const embeddings = await getOrComputeEmbeddings(
    params.ai,
    [semanticQuery, ...memTexts],
    24,
    1800
  );
  const queryVec = embeddings.get(semanticQuery);
  const usedSemantic = Boolean(queryVec && embeddings.size > 1);

  const candidates: Array<{ memory: PersonaMemory; score: number; passed: boolean }> = [];

  for (const m of eligible) {
    let keywordHits = 0;
    for (const kw of m.keywords) {
      const cleanKw = kw.trim().toLowerCase();
      if (cleanKw.length >= 2 && lexicalTarget.includes(cleanKw)) {
        keywordHits++;
      }
    }
    // Also check if the memory title itself (when >= 2 chars) is directly mentioned
    const titleWords = m.title
      .toLowerCase()
      .split(/[\s,·/]+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2);
    for (const tw of titleWords) {
      if (lexicalTarget.includes(tw)) {
        keywordHits++;
      }
    }

    const memVec = embeddings.get(formatMemoryForEmbedding(m));
    const cosSim = queryVec && memVec ? cosineSimilarity(queryVec, memVec) : 0;
    const lexSim = jaccardSimilarity(lexicalTarget, `${m.title} ${m.fact}`);

    // Strict relevance gate: NEVER force irrelevant memories into casual chat
    const passed = usedSemantic
      ? keywordHits >= 1 || cosSim >= 0.56
      : keywordHits >= 1 || lexSim >= 0.2;

    const roomBoost = params.roomId && m.scope === params.roomId ? 0.04 : 0;
    const score = keywordHits * 0.6 + (usedSemantic ? cosSim : lexSim) + roomBoost;

    if (passed) {
      candidates.push({ memory: m, score, passed });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    memories: candidates.slice(0, 3).map((c) => c.memory),
    method: usedSemantic ? 'semantic' : 'lexical',
  };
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
  recentOutgoingTurns: string[],
  dna: StyleDna | null,
  isPartnerRoom = false
): string {
  const rules: string[] = [];

  if (isPartnerRoom) {
    rules.push(
      '- [연인/다정 대화방 절대 규칙] "쌉소리", "개소리", "닥쳐", "꺼져", "지랄", 욕설·거친 은어를 절대 쓰지 마세요. 또한 친구 단톡방식 "~임", "~함", "ㄹㅇ임", "배신임" 같은 딱딱한 음슴체로 끝내지 말고 부드럽고 다정한 구어체 반말(~해, ~야, ~네, ~다.., ㅎ;, ㅠㅠ)로 말하세요.'
    );
  } else if (settings.profanityLevel === 'none') {
    rules.push(
      '- [욕설·비속어 금지] 욕설·비속어("쌉소리", "개소리", "지랄" 등)·공격적 표현 없이 담백한 일상 표현만 사용하세요.'
    );
  } else if (settings.profanityLevel === 'mild') {
    rules.push(
      '- [욕설 절제] 거친 비속어/욕설(쌉소리, 개소리, 지랄, 꺼져, 미친, ㅅㅂ, ㅂㅅ 등)은 금지. 대부분 자연스러운 일상어로 쓰고 필요할 때만 아주 가벼운 구어체 감탄을 섞으세요.'
    );
  } else {
    rules.push(
      '- [비속어 비율 제한] 거친 비속어는 극히 드물게만 쓰고 매 턴 욕설로 응수하지 마세요.'
    );
  }

  if (settings.emoticonCap === 'low') {
    rules.push(
      '- [기호 절제] "ㄱ-" 같은 자음 이모티콘은 매번 붙이지 말고 직전 답장에 썼다면 절대 연속 금지. "ㅋㅋ"만 단독 도배 금지.'
    );
  } else if (settings.emoticonCap === 'normal') {
    rules.push('- [기호 균형] "ㄱ-", "ㅋㅋ", ";;" 등을 연속 두 턴 이상 똑같이 반복하지 마세요.');
  }

  if (settings.splitLevel === 'single') {
    rules.push('- [단일 말풍선] 줄바꿈 없이 한 번에 하나의 자연스러운 카톡으로만 답하세요.');
  } else if (settings.splitLevel === 'moderate') {
    rules.push(
      '- [자연스러운 말풍선 호흡] 보통 1~2줄 이내로 작성하고, 한 단어를 억지로 글자 단위로 쪼개지 마세요.'
    );
  } else {
    rules.push(
      '- [말풍선 호흡] 1~3줄 이내로 호흡에 맞게 나누되, 한 단어를 억지로 글자마다 쪼개지 마세요.'
    );
  }

  if (dna) {
    const maxRecommended = Math.max(18, Math.round(dna.p75Chars * 2));
    rules.push(
      `- [AI 말투 금지] "그렇구나!", "좋은 생각이다", "재밌어 보여!", "무슨 일 있어?", "언제든지 말해" 같은 AI 챗봇식 공감/설명조 금지. 보통 ${dna.medianChars}~${dna.p75Chars}자 안팎(최대 ${maxRecommended}자 내외)으로 실제 사람처럼 짧고 툭 던지듯 답하세요.`
    );
  } else {
    rules.push(
      '- [AI 말투 금지] "그렇구나!", "좋은 생각이야", "언제든지 말해" 같은 챗봇식 설명조·과잉 공감을 피하고 실제 카톡처럼 담백하게 답하세요.'
    );
  }

  if (settings.antiRepetition && recentOutgoingTurns.length > 0) {
    const bannedTokens = extractRepeatedBanTokens(recentOutgoingTurns);
    const lastUsedEmoticon = recentOutgoingTurns.slice(-2).some((t) => t.includes('ㄱ-'));
    rules.push(
      `- [직전 표현 반복 금지] 최근 내 답장(${recentOutgoingTurns
        .slice(-3)
        .map((t) => `"${t.replace(/\n+/g, ' / ')}"`)
        .join(', ')})과 같은 반응·어미·문장 구조를 반복하지 마세요.` +
        (bannedTokens.length > 0 ? ` 피할 표현: ${bannedTokens.join(', ')}.` : '') +
        (lastUsedEmoticon ? ' 직전 답장에 "ㄱ-"이 있으므로 이번에는 절대 쓰지 마세요.' : '')
    );
  }

  if (settings.typoLevel !== 'none') {
    rules.push(
      settings.typoLevel === 'natural'
        ? '- [자연스러운 구어체 표기] 격식 차리는 맞춤법 교정에 얽매이지 말고(예: 햇어, 잇어, 어케 등) 손 가는 대로 편하게 친 카톡 느낌을 살리세요.'
        : '- [부담 없는 구어체 표기] 지나치게 딱딱한 맞춤법 교정투를 피하고 실제 카톡 구어체 표기 리듬을 유지하세요.'
    );
  }

  return `[품질 및 자연스러움 규칙]\n${rules.join('\n')}`;
}

function detectReplyIssue(params: {
  replyBubbles: string[];
  recentOutgoingTurns: string[];
  settings: ToneSettings;
  dna: StyleDna | null;
  forceBanmalCheck: boolean;
  isPartnerRoom?: boolean;
}): string | null {
  const joined = params.replyBubbles.join(' ').trim();
  if (!joined) return '빈 응답';

  // 1. Profanity & Partner-room gentleness enforcement
  if (params.isPartnerRoom) {
    if (
      STRONG_PROFANITY_PATTERNS.some((re) => re.test(joined)) ||
      ROUGH_SLANG_PATTERNS.some((re) => re.test(joined))
    ) {
      return '연인/다정 대화방이므로 거친 표현이나 인터넷 비속어("쌉소리", "개소리", 욕설 등)를 빼고 다정하고 부드러운 말투로 다시 작성하세요.';
    }
    if (params.replyBubbles.some((b) => EUMSEUM_ENDING_REGEX.test(b.trim()))) {
      return '연인 대화방이므로 친구끼리 쓰는 딱딱한 음슴체("~임", "~함", "ㄹㅇ임") 대신 다정하고 부드러운 반말 어미(~해, ~야, ~네, ~다..)로 다시 작성하세요.';
    }
  } else if (params.settings.profanityLevel === 'none') {
    if (STRONG_PROFANITY_PATTERNS.some((re) => re.test(joined))) {
      return '비속어가 포함되었습니다. 욕설 없이 담백한 일상 말투로 다시 작성하세요.';
    }
  } else if (params.settings.profanityLevel === 'mild') {
    if (HARSH_PROFANITY_FOR_MILD.some((re) => re.test(joined))) {
      return '과한 욕설/비속어가 포함되었습니다. 거친 표현을 빼고 자연스러운 일상 말투로 다시 작성하세요.';
    }
  }

  // 2. AI-slop / chatbot-ism check
  if (AI_SLOP_PATTERNS.some((re) => re.test(joined))) {
    return 'AI 챗봇처럼 부자연스러운 상투구("그렇구나", "좋은 생각" 등)가 들어갔습니다. 실제 사람이 카톡하듯 짧고 자연스럽게 고치세요.';
  }

  // 3. Register mismatch check (polite leak into predominantly banmal tone)
  if (params.forceBanmalCheck && POLITE_ENDING_REGEX.test(joined)) {
    return '반말 말투 프로필인데 존댓말(-요/-습니다)이 섞였습니다. 사용자 본인의 실제 반말 어미로 다시 작성하세요.';
  }

  // 4. Exclamation / length mismatch against Style DNA
  if (params.dna) {
    if (params.dna.exclaimRatePct <= 3 && (joined.match(/!/g) ?? []).length >= 2) {
      return '평소 느낌표(!)를 거의 쓰지 않는 말투입니다. 느낌표를 빼고 담백하게 다시 작성하세요.';
    }
    const maxLenAllowed = Math.max(48, Math.round(params.dna.p75Chars * 3.2));
    if (joined.length > maxLenAllowed && params.dna.p75Chars <= 24) {
      return `사용자 평소 카톡(${params.dna.medianChars}~${params.dna.p75Chars}자)에 비해 답장이 너무 길고 설명조입니다. 절반 이하로 압축해 실제 카톡처럼 답하세요.`;
    }
  }

  // 5. Anti-repetition enforcement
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

const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  identity: '기본 정보·배경',
  hobby_game: '게임·취미',
  interest: '관심사·화제',
  relationship: '인물·관계',
  preference: '취향·성향',
  life_event: '최근 근황',
};

function buildStrictMemoryBlock(memories: PersonaMemory[]): string {
  if (memories.length === 0) return '';
  return (
    `[현재 대화 주제와 연관된 참고 기억 (${memories.length}건)]\n` +
    memories
      .map(
        (m) =>
          `- (id: ${m.id}, ${MEMORY_CATEGORY_LABELS[m.category] ?? '기억'}) ${m.title}: ${m.fact}`
      )
      .join('\n') +
    `\n(주의: 위 기억은 현재 대화 주제와 직접 맞닿아 있을 때만 자연스럽게 참고하고, 상대의 현재 질문이나 말 흐름에 굳이 쓸 필요가 없으면 usedMemoryIds를 빈 배열로 두고 언급하지 마세요.)`
  );
}

function isFormalHonorificRoomPrompt(personaPrompt: string, relationshipPreset: string): boolean {
  if (relationshipPreset === 'colleague') return true;
  return /(?:팀장|상사|직장|거래처|고객|교수|선배|존댓말|해요체|합쇼체|정중|비즈니스)/.test(
    personaPrompt
  );
}

function isAffectionatePartnerRoom(personaPrompt: string, relationshipPreset: string): boolean {
  if (relationshipPreset === 'partner') return true;
  return /(?:연인|애인|여친|남친|여자친구|남자친구|자기야|여보|다정|달달|사랑|커플|아내|남편)/.test(
    personaPrompt
  );
}

function isGenericDefaultRoomPrompt(personaPrompt: string): boolean {
  const clean = personaPrompt.trim();
  return (
    clean.includes('친절하고 자연스러운 한국어 해요체로 답장해 주세요') ||
    clean.includes('오랜 대학 동기처럼 편한 반말로 답장해') ||
    clean.includes('오랜 친구처럼 자연스러운 반말(') ||
    clean.includes('단톡방 맥락에 맞게 간결하고 공손하게') ||
    clean.includes('상대방의 메시지에 자연스럽고 친절한 한국어로 답장해')
  );
}

function isHarshOrEumseumLine(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    STRONG_PROFANITY_PATTERNS.some((re) => re.test(t)) ||
    ROUGH_SLANG_PATTERNS.some((re) => re.test(t)) ||
    EUMSEUM_ENDING_REGEX.test(t)
  );
}

function filterToneCorpusForRoom(params: {
  sampleMessages: string[];
  sampleWeights?: number[];
  conversationPairs: ToneConversationPair[];
  isPartnerRoom: boolean;
  isFormalRoom: boolean;
}): {
  sampleMessages: string[];
  sampleWeights?: number[];
  conversationPairs: ToneConversationPair[];
  sanitizeDna: boolean;
} {
  if (!params.isPartnerRoom && !params.isFormalRoom) {
    return {
      sampleMessages: params.sampleMessages,
      sampleWeights: params.sampleWeights,
      conversationPairs: params.conversationPairs,
      sanitizeDna: false,
    };
  }
  const cleanSamples: string[] = [];
  const cleanWeights: number[] = [];
  params.sampleMessages.forEach((s, idx) => {
    if (!isHarshOrEumseumLine(s)) {
      cleanSamples.push(s);
      if (params.sampleWeights && params.sampleWeights[idx] !== undefined) {
        cleanWeights.push(params.sampleWeights[idx]);
      }
    }
  });
  const cleanPairs = params.conversationPairs.filter((p) => !isHarshOrEumseumLine(p.reply));
  const useCleanSamples = cleanSamples.length >= 3;
  return {
    sampleMessages: useCleanSamples ? cleanSamples : params.sampleMessages,
    sampleWeights: useCleanSamples
      ? cleanWeights.length === cleanSamples.length
        ? cleanWeights
        : undefined
      : params.sampleWeights,
    conversationPairs: cleanPairs.length >= 2 ? cleanPairs : params.conversationPairs,
    sanitizeDna: true,
  };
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

  const merged: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const isBrokenSingleChar = line.length === 1 && !STANDALONE_SHORT_TOKENS.has(line);

    if (isBrokenSingleChar) {
      if (
        i + 1 < rawLines.length &&
        rawLines[i + 1].length <= 2 &&
        !STANDALONE_SHORT_TOKENS.has(rawLines[i + 1])
      ) {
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

  if (
    splitLevel === 'moderate' &&
    merged.length === 3 &&
    STANDALONE_SHORT_TOKENS.has(merged[0])
  ) {
    return merged;
  }

  const head = merged.slice(0, maxBubbles - 1);
  const tail = merged.slice(maxBubbles - 1).join(' ');
  return [...head, tail];
}

const STAGE1_CONTENT_PLANNER_SCHEMA = {
  type: 'object',
  properties: {
    shouldReply: {
      type: 'boolean',
      description:
        '답장 여부. 1:1 대화는 항상 true. 단톡방에서는 나에게 묻거나 부른 내용, 내가 낄 만한 주제면 true, 다른 사람들끼리 잡담/혼잣말/단순 추임새("ㅋㅋ","ㅇㅇ")라 안 껴도 되면 false',
    },
    replyTargetSender: {
      type: 'string',
      description:
        '단톡방에서 여러 사람이 말했을 때 내가 주로 답장할 대상 이름 (없거나 1:1이면 빈 문자열 "")',
    },
    groupSkipReason: {
      type: 'string',
      description: 'shouldReply가 false일 때 건너뛴 이유 1문장 (true이면 빈 문자열 "")',
    },
    situationAnalysis: {
      type: 'string',
      description: '상대방 메시지의 진짜 의도, 감정, 직전 대화와의 흐름 1문장 요약',
    },
    replyIntent: {
      type: 'string',
      description: '취할 대화 전략 (예: 공감 맞장구, 장난식 딴죽, 짧은 단답, 정중한 일정 확인)',
    },
    coreMeaning: {
      type: 'string',
      description:
        '말투·이모티콘을 배제하고 순수하게 전달해야 할 핵심 뜻 1문장 (예: "나도 그거 시간 가는 줄 모르고 봤다고 공감하기", "토요일 저녁은 선약 있어서 어렵고 일요일은 된다고 답하기")',
    },
    targetToneAngle: {
      type: 'string',
      description: '지금 상황에 어울리는 감정 온도 (예: 무심한 동의, 유쾌한 딴죽, 담백한 거절, 다정한 위로)',
    },
    mustMentionFacts: {
      type: 'array',
      items: { type: 'string' },
      description: '꼭 들어가야 할 팩트나 약속/상태 정보 (없으면 빈 배열 [])',
    },
    memoryDecision: {
      type: 'string',
      description: '참고 기억 중 지금 대화에 꼭 필요한 항목 여부와 이유',
    },
    usedMemoryIds: {
      type: 'array',
      items: { type: 'string' },
      description: '실제 내용 계획에 반영한 기억 ID 목록 (무관하면 빈 배열 [])',
    },
    needsWebSearch: {
      type: 'boolean',
      description:
        '외부 사실 웹 검색 필요 여부. 일상 수다·감정·약속·이미 대화나 기억에 나온 주제면 무조건 false. 대화 속 생소한 고유명사·신작·최신 이슈·실제 사실 정보에 대해 맥락상 가벼운 확인이 꼭 필요할 때만 보수적으로 true',
    },
    searchQuery: {
      type: 'string',
      description: 'needsWebSearch가 true일 때 짧은 한국어 Google 검색어 (false이면 빈 문자열 "")',
    },
  },
  required: [
    'shouldReply',
    'replyTargetSender',
    'groupSkipReason',
    'situationAnalysis',
    'replyIntent',
    'coreMeaning',
    'targetToneAngle',
    'mustMentionFacts',
    'memoryDecision',
    'usedMemoryIds',
    'needsWebSearch',
    'searchQuery',
  ],
};

const STAGE2_STYLE_CANDIDATES_SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          angle: {
            type: 'string',
            description: '후보 결 설명 (예: 초단문 리액션, 평소 리듬형, 티키타카 질문형, 무심담백형)',
          },
          bubbles: {
            type: 'array',
            items: { type: 'string' },
            description: '이 후보의 카카오톡 말풍선 문자열 배열',
          },
        },
        required: ['angle', 'bubbles'],
      },
      description: '서로 다른 어미와 호흡으로 번역한 내 말투 후보 4개',
    },
  },
  required: ['candidates'],
};

interface Stage1PlanResult {
  shouldReply: boolean;
  replyTargetSender: string;
  groupSkipReason: string;
  situationAnalysis: string;
  replyIntent: string;
  coreMeaning: string;
  targetToneAngle: string;
  mustMentionFacts: string[];
  memoryDecision: string;
  usedMemoryIds: string[];
  needsWebSearch: boolean;
  searchQuery: string;
}

function parseStage1Plan(
  rawText: string,
  fallbackIncoming: string,
  roomType: 'direct' | 'group'
): Stage1PlanResult {
  try {
    const parsed = JSON.parse(rawText) as Partial<Stage1PlanResult>;
    const shouldReply = roomType === 'group' ? parsed.shouldReply !== false : true;
    const needsWebSearch = Boolean(parsed.needsWebSearch) && Boolean(parsed.searchQuery?.trim());
    return {
      shouldReply,
      replyTargetSender: typeof parsed.replyTargetSender === 'string' ? parsed.replyTargetSender.trim() : '',
      groupSkipReason:
        !shouldReply && typeof parsed.groupSkipReason === 'string'
          ? parsed.groupSkipReason.trim()
          : '',
      situationAnalysis:
        (parsed.situationAnalysis ?? '').trim() || '상대 메시지에 자연스럽게 응대하는 상황',
      replyIntent: (parsed.replyIntent ?? '').trim() || '자연스러운 반응',
      coreMeaning:
        (parsed.coreMeaning ?? '').trim() ||
        `"${fallbackIncoming.slice(0, 80)}"에 자연스럽게 호응하기`,
      targetToneAngle: (parsed.targetToneAngle ?? '').trim() || '평소 말투',
      mustMentionFacts: Array.isArray(parsed.mustMentionFacts)
        ? parsed.mustMentionFacts.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [],
      memoryDecision: (parsed.memoryDecision ?? '').trim(),
      usedMemoryIds: Array.isArray(parsed.usedMemoryIds)
        ? parsed.usedMemoryIds.filter((x): x is string => typeof x === 'string')
        : [],
      needsWebSearch,
      searchQuery: needsWebSearch ? parsed.searchQuery!.trim().slice(0, 80) : '',
    };
  } catch {
    return {
      shouldReply: true,
      replyTargetSender: '',
      groupSkipReason: '',
      situationAnalysis: '상대 메시지에 자연스럽게 응대하는 상황',
      replyIntent: '자연스러운 반응',
      coreMeaning: `"${fallbackIncoming.slice(0, 80)}"에 자연스럽게 호응하기`,
      targetToneAngle: '평소 말투',
      mustMentionFacts: [],
      memoryDecision: '',
      usedMemoryIds: [],
      needsWebSearch: false,
      searchQuery: '',
    };
  }
}

async function runConservativeWebSearch(
  ai: GoogleGenAI,
  searchQuery: string,
  incomingText: string
): Promise<string | null> {
  const cleanQuery = searchQuery.trim();
  if (!cleanQuery) return null;
  try {
    const interaction = await withTimeout(
      ai.interactions.create(
        {
          model: FALLBACK_MODEL_NAME,
          input: `검색 키워드: "${cleanQuery}"\n원래 카톡 대화: "${incomingText.slice(0, 200)}"\n위 검색 키워드에 대한 정확한 최신/배경 사실만 1~2문장으로 간결하게 요약하세요.`,
          system_instruction:
            '당신은 사실 확인 보조원입니다. 검색 결과를 바탕으로 핵심 사실만 1~2문장(80자 이내)으로 요약하세요. 인사나 사족은 금지합니다.',
          tools: [{ type: 'google_search' }],
          store: false,
        },
        {
          retries: { strategy: 'none' },
          timeout_ms: 3000,
        }
      ),
      3200,
      'Web search interaction'
    );
    const text = (interaction.output_text ?? '').trim();
    return text ? text.slice(0, 280) : null;
  } catch {
    return null;
  }
}

function parseStyleCandidates(rawText: string): Array<{ angle: string; bubbles: string[] }> {
  try {
    const parsed = JSON.parse(rawText) as {
      candidates?: Array<{ angle?: string; bubbles?: string[] }>;
      finalBubbles?: string[];
    };
    if (Array.isArray(parsed.candidates) && parsed.candidates.length > 0) {
      return parsed.candidates
        .map((c, idx) => ({
          angle: (c.angle ?? `후보 ${idx + 1}`).trim(),
          bubbles: Array.isArray(c.bubbles)
            ? c.bubbles.map((b) => (typeof b === 'string' ? b.trim() : '')).filter(Boolean)
            : [],
        }))
        .filter((c) => c.bubbles.length > 0);
    }
    if (Array.isArray(parsed.finalBubbles) && parsed.finalBubbles.length > 0) {
      const clean = parsed.finalBubbles.map((b) => String(b).trim()).filter(Boolean);
      return clean.length > 0 ? [{ angle: '기본', bubbles: clean }] : [];
    }
    return [];
  } catch {
    const clean = rawText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    return clean.length > 0 ? [{ angle: '기본', bubbles: clean }] : [];
  }
}

const ENDING_MATCH_RULES: Record<string, RegExp> = {
  '~임/~함/~음': /[임함음됨봄감줌](?:[ㅋㅎ?!.]*)$/,
  '~냐/~니': /[냐니](?:[ㅋㅎ?!.]*)$/,
  '~듯': /듯(?:[ㅋㅎ?!.]*)$/,
  '~거든': /거든(?:[ㅋㅎ?!.]*)$/,
  '~는데/~ㄴ데': /(?:는데|ㄴ데|은데)(?:[ㅋㅎ?!.]*)$/,
  '~지/~쥬': /[지쥬](?:[ㅋㅎ?!.]*)$/,
  '~잖아': /잖아(?:[ㅋㅎ?!.]*)$/,
  '~가/~나': /(?:인가|건가|뭔가|나)(?:[ㅋㅎ?!.]*)$/,
  '~어/~아': /[어아여](?:[ㅋㅎ?!.]*)$/,
  '~요/~죠': /[요죠](?:[ㅋㅎ?!.]*)$/,
};

async function rerankStyleCandidates(params: {
  ai: GoogleGenAI;
  candidates: Array<{ angle: string; bubbles: string[] }>;
  styleCentroid: number[] | null;
  dna: StyleDna | null;
  settings: ToneSettings;
  recentOutgoingTurns: string[];
  antiExamples: ToneConversationPair[];
  forceBanmalCheck: boolean;
  isFormalRoom: boolean;
  isPartnerRoom: boolean;
  splitEnabled: boolean;
}): Promise<{
  bestBubbles: string[];
  bestScore: number;
  candidateCount: number;
  hardIssue: string | null;
}> {
  const normalized = params.candidates
    .map((c) => {
      const bubbles = parseReplyBubbles(
        c.bubbles.join('\n'),
        params.splitEnabled,
        params.settings.splitLevel
      );
      return {
        angle: c.angle,
        bubbles,
        joined: bubbles.join(' ').trim(),
        bubbleSingle: bubbles.join(' / ').trim(),
      };
    })
    .filter((c) => c.bubbles.length > 0 && c.joined.length > 0);

  if (normalized.length === 0) {
    return { bestBubbles: [], bestScore: 0, candidateCount: 0, hardIssue: '빈 응답' };
  }

  const rejectedStrings = params.antiExamples
    .map((p) => p.rejectedReply?.trim() ?? '')
    .filter(Boolean);
  const textsToEmbed = Array.from(
    new Set([...normalized.map((c) => c.joined), ...rejectedStrings])
  );
  const candEmbeddings =
    params.styleCentroid || rejectedStrings.length > 0
      ? await getOrComputeEmbeddings(params.ai, textsToEmbed, 12, 900)
      : new Map<string, number[]>();

  const UNSEEN_AI_FILLERS = ['혹시', '사실', '근데 말이야', '아무튼', '솔직히 말하면'];

  const scored = normalized.map((cand) => {
    let score = 52;
    const candVec = candEmbeddings.get(cand.joined);

    // 1. Semantic Style Centroid closeness (0 .. +32)
    if (params.styleCentroid && candVec) {
      const cos = cosineSimilarity(candVec, params.styleCentroid);
      const scaled = Math.max(0, Math.min(1, (cos - 0.34) / 0.46));
      score += Math.round(scaled * 32);
    }

    // 2. Register check & partner gentleness guard
    const hasPolite = POLITE_ENDING_REGEX.test(cand.joined);
    if (params.forceBanmalCheck) {
      score += hasPolite ? -48 : 14;
    } else if (params.isFormalRoom) {
      const politeOrSafe =
        hasPolite || /(?:감사|죄송|확인|알겠|네|넵|예|안녕|수고)/.test(cand.joined);
      score += politeOrSafe ? 14 : -30;
    }

    if (params.isPartnerRoom) {
      if (
        STRONG_PROFANITY_PATTERNS.some((re) => re.test(cand.joined)) ||
        ROUGH_SLANG_PATTERNS.some((re) => re.test(cand.joined))
      ) {
        score -= 65;
      }
      if (cand.bubbles.some((b) => EUMSEUM_ENDING_REGEX.test(b.trim()))) {
        score -= 45;
      }
    }

    // 3. Style DNA length, multi-bubble, punctuation, lexical habit, and ending habits
    if (params.dna) {
      const avgBubbleLen =
        cand.bubbles.reduce((acc, b) => acc + b.length, 0) / cand.bubbles.length;
      const targetMin = Math.max(2, Math.round(params.dna.medianChars * 0.45));
      const targetMax = Math.max(18, Math.round(params.dna.p75Chars * 1.85));

      if (avgBubbleLen >= targetMin && avgBubbleLen <= targetMax) {
        score += 12;
      } else if (cand.joined.length > Math.max(46, params.dna.p75Chars * 3.1)) {
        score -= 28;
      }

      if (params.dna.multiBubbleRatePct >= 25 && cand.bubbles.length === 2) {
        score += 5;
      }
      if (params.dna.exclaimRatePct <= 4) {
        score += cand.joined.includes('!') ? -18 : 4;
      }
      if (params.dna.periodEndRatePct <= 4 && /\.$/.test(cand.joined)) {
        score -= 14;
      }
      if (params.dna.tildeRatePct <= 3 && /~/.test(cand.joined)) {
        score -= 10;
      }
      if (params.dna.ellipsisRatePct <= 3 && /\.{2,}|…/.test(cand.joined)) {
        score -= 8;
      }
      if (
        params.dna.noSpaceRatePct >= 40 &&
        cand.joined.length >= 6 &&
        !cand.joined.includes(' ')
      ) {
        score += 5;
      }
      if (params.dna.preferredKk && /ㅋ+/.test(cand.joined)) {
        const kkMatches = cand.joined.match(/ㅋ+/g) ?? [];
        const targetLen = params.dna.preferredKk.length;
        const matchedLen = kkMatches.some((m) => Math.abs(Math.min(4, m.length) - targetLen) <= 1);
        score += matchedLen ? 4 : -4;
      }

      const lastBubble = cand.bubbles[cand.bubbles.length - 1] ?? cand.joined;
      const matchesTopEnding = params.dna.topEndings.some((label) => {
        const re = ENDING_MATCH_RULES[label];
        return re ? re.test(lastBubble) : false;
      });
      if (matchesTopEnding) {
        score += 8;
      }

      // Characteristic user vocabulary overlap (+3 per hit, max +9)
      let sigHits = 0;
      for (const tok of params.dna.topSignatureTokens) {
        if (cand.joined.includes(tok)) {
          sigHits++;
        }
      }
      if (sigHits > 0) {
        score += Math.min(9, sigHits * 3);
      }

      // Penalize textbook AI transition words if absent from user's signature style
      for (const filler of UNSEEN_AI_FILLERS) {
        if (
          cand.joined.includes(filler) &&
          !params.dna.topSignatureTokens.some((t) => t.includes(filler))
        ) {
          score -= 10;
          break;
        }
      }
    }

    // 4. DPO Negative Preference Penalty (avoid past rejected AI patterns)
    for (const rej of rejectedStrings) {
      const lexClose = jaccardSimilarity(cand.joined, rej) >= 0.45;
      const rejVec = candEmbeddings.get(rej);
      const semClose =
        candVec && rejVec ? cosineSimilarity(candVec, rejVec) >= 0.80 : false;
      if (lexClose || semClose) {
        score -= 32;
        break;
      }
    }

    // 5. Hard quality / anti-slop / anti-repetition gate
    const issue = detectReplyIssue({
      replyBubbles: cand.bubbles,
      recentOutgoingTurns: params.recentOutgoingTurns,
      settings: params.settings,
      dna: params.dna,
      forceBanmalCheck: params.forceBanmalCheck,
      isPartnerRoom: params.isPartnerRoom,
    });
    if (issue) {
      score -= 38;
    }

    const clamped = Math.max(0, Math.min(100, Math.round(score)));
    return { cand, score: clamped, issue };
  });

  scored.sort((a, b) => b.score - a.score);
  const winner = scored[0];
  return {
    bestBubbles: winner.cand.bubbles,
    bestScore: winner.score,
    candidateCount: scored.length,
    hardIssue: winner.issue,
  };
}

async function runTwoStageStyleReplyPipeline(params: {
  ai: GoogleGenAI;
  roomDisplayName: string;
  roomType: 'direct' | 'group';
  roomId?: string;
  personaPrompt: string;
  relationshipPreset: string;
  contextWindowLimit: number;
  splitReplyEnabled: boolean;
  contextMessages: ChatMessage[];
  incomingSender: string;
  incomingText: string;
  globalGuardrails?: string;
  myStatusNote?: string;
  situationHint?: string;
  toneName?: string;
  styleSummary?: string;
  sampleMessages: string[];
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  conversationPairs: ToneConversationPair[];
  settings: ToneSettings;
  memories?: PersonaMemory[];
  extraInstruction?: string;
}): Promise<{
  shouldReply: boolean;
  groupSkipReason: string | null;
  replyText: string;
  replyBubbles: string[];
  modelUsed: string;
  insights: ReplyInsights;
}> {
  const pipelineStartedAt = Date.now();
  const isFormalRoom = isFormalHonorificRoomPrompt(
    params.personaPrompt,
    params.relationshipPreset
  );
  const isPartnerRoom =
    !isFormalRoom &&
    isAffectionatePartnerRoom(params.personaPrompt, params.relationshipPreset);

  const sanitizedCorpus = filterToneCorpusForRoom({
    sampleMessages: params.sampleMessages,
    sampleWeights: params.sampleWeights,
    conversationPairs: params.conversationPairs,
    isPartnerRoom,
    isFormalRoom,
  });

  const recencyMode = params.recencyMode ?? 'balanced';
  const recentOutgoingTurns = extractRecentOutgoingTurns(params.contextMessages, 6);
  const rawDna = computeStyleDna(
    sanitizedCorpus.sampleMessages,
    sanitizedCorpus.conversationPairs,
    sanitizedCorpus.sampleWeights,
    recencyMode
  );
  const dna: StyleDna | null =
    rawDna && (isPartnerRoom || isFormalRoom)
      ? {
          ...rawDna,
          topEndings: rawDna.topEndings.filter((e) => e !== '~임/~함/~음'),
          topShortReactions: rawDna.topShortReactions.filter((t) => !isHarshOrEumseumLine(t)),
          topSignatureTokens: rawDna.topSignatureTokens.filter((t) => !isHarshOrEumseumLine(t)),
        }
      : rawDna;

  const recentContextLines = params.contextMessages
    .slice(-3)
    .map((m) => `${m.direction === 'outgoing' ? '나' : m.senderName}: ${m.content}`);

  // Start style pair retrieval & centroid in background while blocking Stage 1 on memory retrieval
  const pairSelectionPromise =
    sanitizedCorpus.conversationPairs.length > 0
      ? selectRelevantPairsSemantic({
          ai: params.ai,
          pairs: sanitizedCorpus.conversationPairs,
          recencyMode,
          incomingText: params.incomingText,
          recentContextLines,
          recentOutgoingTurns,
          maxPairs: 12,
        })
      : Promise.resolve({
          selected: [] as ToneConversationPair[],
          antiExamples: [] as ToneConversationPair[],
          method: 'lexical' as const,
        });

  const styleCentroidPromise = computeUserStyleCentroid({
    ai: params.ai,
    sampleMessages: sanitizedCorpus.sampleMessages,
    sampleWeights: sanitizedCorpus.sampleWeights,
    recencyMode,
    pairs: sanitizedCorpus.conversationPairs,
  });

  const memorySelection = await selectRelevantMemoriesStrict({
    ai: params.ai,
    memories: params.memories,
    roomId: params.roomId,
    incomingText: params.incomingText,
    contextMessages: params.contextMessages,
    incomingSender: params.incomingSender,
    roomLabel: params.roomDisplayName,
  });

  const hasTrainedTone =
    sanitizedCorpus.sampleMessages.length >= 2 ||
    sanitizedCorpus.conversationPairs.length >= 2 ||
    Boolean(params.styleSummary?.trim());
  const forceBanmalCheck =
    hasTrainedTone && Boolean(dna?.isPredominantlyBanmal) && !isFormalRoom;

  const memoryBlock = buildStrictMemoryBlock(memorySelection.memories);
  const contextSlice = params.contextMessages.slice(
    -Math.min(18, Math.max(1, params.contextWindowLimit))
  );
  const historyLines = contextSlice.map((m) => {
    const speaker = m.direction === 'outgoing' ? '나' : m.senderName;
    return `[${speaker}]: ${m.content}`;
  });

  const hasMultiLineBurst = params.incomingText.includes('\n');
  const relationshipGuide = isFormalRoom
    ? `[관계·어조 최우선] 정중한 예의가 필요한 상대입니다 (${params.personaPrompt}).`
    : isPartnerRoom
      ? `[관계·어조 최우선 — 연인/다정한 대화방] ${params.personaPrompt}\n- 상대는 다정하게 대해야 할 연인/소중한 사이입니다. 거친 비속어('쌉소리', '개소리' 등)나 친구 단톡방식 '~임/~함' 어투를 배제하고 따뜻하고 부드러운 의도로 답하세요.`
      : !isGenericDefaultRoomPrompt(params.personaPrompt)
        ? `[방 관계·페르소나 지침] ${params.personaPrompt}`
        : hasTrainedTone
          ? '[관계] 편안한 일반/지인 대화입니다.'
          : `[관계 지침] ${params.personaPrompt}`;

  // =========================================================================
  // STAGE 1: Content, Group-Selectivity & Web-Search Planner
  // =========================================================================
  const plannerSys = [
    '당신은 대화 맥락 분석가입니다. 답장의 말투를 꾸미지 말고, 오직 상대방 메시지의 의도와 지금 상황에서 전달해야 할 핵심 뜻(coreMeaning)만 정확하게 결정하세요.',
    params.roomType === 'group'
      ? `채팅방 유형: 여러 명이 있는 카카오톡 단톡방("${params.roomDisplayName}")\n` +
        '- [단톡방 취사선택 규칙] 1) 나에게 직접 묻거나 호출했거나, 직전 내 말에 대한 반응이거나, 내가 자연스럽게 대화에 낄 만한 질문/화제면 shouldReply=true로 답하고 replyTargetSender에 주된 대상 이름을 적으세요.\n' +
        '- 2) 누군가 가벼운 한탄·희망사항·넋두리(예: "아~ 뭐하고싶다", "개피곤하네", "집가고싶다")를 던졌을 때도 이 방의 페르소나 지침이나 평소 내 말투에 어울리는 아주 짧은 호응/한 마디(장황한 질문이나 설교 말고 1줄 공감·추임새 정도)를 얹는 편이 자연스럽다면 shouldReply=true로 두고 coreMeaning에 "방 성격과 내 말투에 맞게 아주 짧게 맞장구치거나 한 마디만 거들기"로 정리하세요.\n' +
        '- 3) 다른 사람 둘(예: A와 B)끼리 구체적인 사정/일정을 주고받거나, 굳이 반응할 필요 없는 단순 감탄("ㅋㅋ", "ㅇㅇ")만 오간 경우에는 shouldReply=false로 두고 groupSkipReason에 이유를 적으세요.\n' +
        '- 4) 여러 발신자나 여러 줄이 한 번에 들어와도 반드시 가장 핵심 대상·주제 하나에 맞춰 한 번만 답장 계획을 세우세요.'
      : `채팅방 유형: "${params.roomDisplayName}"님과의 1:1 대화 (shouldReply는 항상 true)`,
    '[주어 생략·무맥락 발화 추론 규칙]\n' +
      '- 한국어 카톡에서는 주어·목적어를 자주 생략합니다. 직전에 제3자나 다른 대상을 이야기하던 중이 아닌데도 칭찬·외모 평가·상태 표현(예: "개잘생김", "귀엽네", "보고싶다", "멋지네")이 불쑥 오면, 1:1/연인 방에서는 기본적으로 주어/대상을 **나(사용자 본인)** 또는 **방금 말한 상대/상황**으로 자연스럽게 추론해 받아치세요.\n' +
      '- 일상적인 칭찬·감탄·넋두리("아~ 뭐하고싶다", "개잘생김", "심심해")에 대해 "누구?", "누구 말하는 거야?", "갑자기 왜?", "무슨 뜻이야?"처럼 맥락을 못 알아듣고 기계적으로 되묻지 마세요.',
    hasMultiLineBurst
      ? '[연속 다중 줄 안내] 아래 메시지는 상대가 연속으로 띄어 보낸 한 턴의 발화입니다. 줄마다 따로 대꾸하지 말고 전체 문맥을 하나로 묶어 통합된 coreMeaning 1개만 세우세요.'
      : '',
    relationshipGuide,
    memoryBlock,
    params.myStatusNote?.trim()
      ? `[내 현재 상태 메모] ${params.myStatusNote.trim()} (상대가 지금 뭐 하냐거나 일정·연락 가능 여부를 물었을 때만 반영)`
      : '',
    params.situationHint?.trim() ? `[상황 힌트] ${params.situationHint.trim()}` : '',
    params.globalGuardrails?.trim() ? `[안전 경계] ${params.globalGuardrails.trim()}` : '',
    params.extraInstruction?.trim()
      ? `[사용자 추가 요청] ${params.extraInstruction.trim()}`
      : '',
    '규칙: 관련 없는 장기 기억이나 상태 메모는 억지로 끼워 넣지 말고 usedMemoryIds를 []로 두세요. 또한 needsWebSearch는 기본적으로 false로 두되, 대화에 나온 생소한 고유명사·최신 이슈·실제 사실 정보에 대해 맥락상 가벼운 확인이 꼭 필요할 때만 보수적으로 true로 두고 searchQuery를 짧게 적으세요.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const plannerInput = [
    historyLines.length > 0
      ? `[최근 대화 흐름 (${historyLines.length}건)]\n${historyLines.join('\n')}`
      : '[최근 대화 없음]',
    `[방금 도착한 메시지${hasMultiLineBurst ? ' (연속 발화 합본 — 한 턴으로 처리)' : ''}]\n[${params.incomingSender}]: ${params.incomingText}`,
  ].join('\n\n');

  const stage1Raw = await runInteractionWithFallback(params.ai, {
    input: plannerInput,
    systemInstruction: plannerSys,
    schema: STAGE1_CONTENT_PLANNER_SCHEMA,
    preferFastModel: true,
    primaryTimeoutMs: 13000,
    fallbackTimeoutMs: 16000,
  }).catch((err) => {
    if (!isTransientHighDemandError(err)) {
      throw err;
    }
    return { text: '', modelUsed: FALLBACK_MODEL_NAME };
  });

  const plan = parseStage1Plan(stage1Raw.text, params.incomingText, params.roomType);

  if (params.roomType === 'group' && !plan.shouldReply) {
    // Still await background tasks gracefully or skip Stage 2 immediately
    void pairSelectionPromise.catch(() => null);
    void styleCentroidPromise.catch(() => null);
    const usedMemSet = new Set(plan.usedMemoryIds);
    const usedMemories = memorySelection.memories
      .filter((m) => usedMemSet.has(m.id))
      .map((m) => ({ id: m.id, title: m.title, scope: m.scope }));

    return {
      shouldReply: false,
      groupSkipReason: plan.groupSkipReason || '단톡방 내 다른 참여자 간 대화 또는 단순 추임새로 판단해 생략',
      replyText: '',
      replyBubbles: [],
      modelUsed: stage1Raw.modelUsed || FALLBACK_MODEL_NAME,
      insights: {
        situationAnalysis: plan.situationAnalysis,
        replyIntent: plan.replyIntent || '단톡방 맥락상 침묵/생략',
        coreMeaning: plan.coreMeaning,
        memoryDecision:
          memorySelection.memories.length === 0
            ? '현재 대화와 무관해 장기 기억 0건 참조'
            : plan.memoryDecision || '사용 안 함',
        usedMemories,
        matchedPairsCount: 0,
        pipelineMode: 'two_stage_rerank',
        retrievalMethod: memorySelection.method,
        groupSkipReason:
          plan.groupSkipReason || '단톡방 내 다른 참여자 간 대화로 판단해 답장을 생략했습니다.',
      },
    };
  }

  // Run conservative Google Search (3.2s budget, fail-open) concurrently with Stage 2 prep
  const webSearchPromise =
    plan.needsWebSearch && plan.searchQuery
      ? runConservativeWebSearch(params.ai, plan.searchQuery, params.incomingText)
      : Promise.resolve(null);

  const [pairSelection, styleCentroid, webSearchSummary] = await Promise.all([
    pairSelectionPromise,
    styleCentroidPromise,
    webSearchPromise,
  ]);

  // =========================================================================
  // STAGE 2: Pure Style Translator & 4-Candidate Generator
  // =========================================================================
  const recentNorms = new Set(recentOutgoingTurns.map(normalizeForSimilarity));
  const rawSamples = selectRepresentativeSamples({
    sampleMessages: sanitizedCorpus.sampleMessages,
    sampleWeights: sanitizedCorpus.sampleWeights,
    recencyMode,
    incomingText: params.incomingText,
    recentNorms,
    dna,
    limit: 22,
  });

  const effectiveSplit = params.splitReplyEnabled && params.settings.splitLevel !== 'single';
  const maxBubbles = effectiveSplit ? (params.settings.splitLevel === 'frequent' ? 3 : 2) : 1;
  const splitRule = effectiveSplit
    ? `각 후보의 bubbles 배열은 호흡이 자연스러울 때 1~${maxBubbles}개 문자열로 나누세요. 한 단어를 글자 단위로 쪼개지 마세요.`
    : '각 후보의 bubbles 배열에는 반드시 1개 문자열만 넣으세요.';

  const antiExamplesBlock =
    pairSelection.antiExamples.length > 0
      ? `[DPO 교정 반례 (${pairSelection.antiExamples.length}건) — 과거에 AI가 어색하게 썼다가 사용자가 직접 고친 기록입니다. 왼쪽(피할 AI투)을 절대 따라하지 말고 오른쪽(실제 내 말투)처럼 쓰세요]\n` +
        pairSelection.antiExamples
          .map(
            (p, idx) =>
              `반례 ${idx + 1}) 상대: "${p.incoming.replace(/\n+/g, ' ')}"\n` +
              `  ❌ 피할 AI 말투: "${(p.rejectedReply ?? '').replace(/\n+/g, ' / ')}"\n` +
              `  ✅ 실제 내 말투: "${p.reply.replace(/\n+/g, ' / ')}"`
          )
          .join('\n\n')
      : '';

  const fewShotBlock =
    pairSelection.selected.length > 0
      ? `[상황별 내 실제 답장 레퍼런스 (${pairSelection.selected.length}쌍) — 말의 길이, 종결어미, 앞뒤 맥락 연결 방식과 반응 온도만 본떠 새 문장을 만드세요]\n` +
        pairSelection.selected
          .map((p, idx) => {
            const incomingLine = `상대: ${p.incoming.replace(/\n+/g, ' / ')}`;
            const replyLine = `나: ${p.reply.replace(/\n+/g, ' / ')}`;
            if (p.context?.trim()) {
              return `예시 ${idx + 1}) [이전 대화 흐름]\n${p.context.trim()}\n[이어진 티키타카]\n${incomingLine}\n${replyLine}`;
            }
            return `예시 ${idx + 1})\n${incomingLine}\n${replyLine}`;
          })
          .join('\n\n')
      : '';

  const roomStyleOverrideBlock = isFormalRoom
    ? `[방 관계 제약 — 말투 샘플보다 우선]\n직장/격식 대화방("${params.personaPrompt}")이므로 반드시 예의를 갖춘 존댓말(해요체/합쇼체)로 변환하세요.`
    : isPartnerRoom
      ? `[방 관계·호칭 최우선 규칙 — 말투 학습 샘플보다 우선]\n이 대화방은 연인/다정한 사이("${params.personaPrompt}")입니다.\n- 아래 학습 데이터에 다른 친구방에서 온 거친 비속어('쌉소리', '개소리' 등)나 무뚝뚝한 음슴체('~임', '~함', 'ㄹㅇ임', '배신임')가 있더라도 이 방에서는 절대 쓰지 마세요.\n- 띄어쓰기 생략이나 짧은 호흡 같은 기본 리듬만 살리고, 다정하고 부드러운 구어체 반말(~해, ~야, ~네, ~다.., ㅎ;, ㅠㅠ)로 답하세요.`
      : !isGenericDefaultRoomPrompt(params.personaPrompt)
        ? `[방 관계·페르소나 규칙]\n${params.personaPrompt}`
        : '';

  const buildStage2Sys = (retryHint?: string) =>
    [
      '당신은 AI 챗봇이 아니라, 아래 [핵심 전달 뜻]을 실제 한국인 사용자 본인의 카카오톡 말투로 번역해 내는 [말투 변환기]입니다.',
      'AI 비서 특유의 친절함, 설명조("그렇구나!", "재밌어 보여!", "좋은 생각이다"), 과한 감탄사(!)를 완전히 버리고, 실제 사람처럼 짧고 툭 던지듯 작성하세요.',
      roomStyleOverrideBlock,
      formatStyleDnaBlock(dna),
      params.styleSummary?.trim()
        ? `[말투 핵심 요약${params.toneName ? `: "${params.toneName}"` : ''}]\n${params.styleSummary.trim()}`
        : '',
      rawSamples.length > 0
        ? `[내 실제 카톡 발화 샘플 (${rawSamples.length}개)]\n${rawSamples.map((l) => `- ${l}`).join('\n')}`
        : '',
      buildToneModerationRules(params.settings, recentOutgoingTurns, dna, isPartnerRoom),
      `[후보 생성 규칙]\n서로 다른 결(1: 초단문/리액션형, 2: 평소 리듬형, 3: 티키타카 되묻기형, 4: 무심·담백형)로 4개의 후보를 만드세요. ${splitRule}`,
      retryHint ? `[재작성 필수 지침]\n${retryHint}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

  const shortContextTail = historyLines.slice(-4).join('\n');
  const stage2Input = [
    fewShotBlock,
    antiExamplesBlock,
    shortContextTail
      ? `[직전 대화 톤 참고 (내용 연결용 — 직전 내 어투가 어색했어도 무시하고 내 실제 말투만 쓰세요)]\n${shortContextTail}`
      : '',
    `[방금 받은 상대 메시지${hasMultiLineBurst ? ' (연속 줄 합본 — 한 턴으로 한 번만 답장)' : ''}]\n[${params.incomingSender}]: ${params.incomingText}`,
    webSearchSummary
      ? `[참고 배경 지식 (웹 검색 — 검색했다고 티 내지 말고 원래 아는 것처럼 내 말투로 1줄만 가볍게 녹이세요)]\n${webSearchSummary}`
      : '',
    `[1단계에서 확정된 답장 계획]\n- 상황 파악: ${plan.situationAnalysis}` +
      (plan.replyTargetSender ? `\n- 주된 답장 대상: ${plan.replyTargetSender}` : '') +
      `\n- 전달할 핵심 뜻(coreMeaning): ${plan.coreMeaning}\n- 반응 결: ${plan.targetToneAngle}` +
      (plan.mustMentionFacts.length > 0
        ? `\n- 반드시 포함할 팩트: ${plan.mustMentionFacts.join(', ')}`
        : ''),
    '위 [전달할 핵심 뜻]을 빠뜨리지 않으면서(여러 줄 메시지도 한 번의 통합 답장으로), 내 실제 카톡 말투로 번역한 4가지 후보(candidates)를 생성하세요.',
  ]
    .filter(Boolean)
    .join('\n\n');

  let stage2Raw: { text: string; modelUsed: string };
  try {
    stage2Raw = await runInteractionWithFallback(params.ai, {
      input: stage2Input,
      systemInstruction: buildStage2Sys(),
      schema: STAGE2_STYLE_CANDIDATES_SCHEMA,
      thinkingLevel: 'low',
      primaryTimeoutMs: 14000,
      fallbackTimeoutMs: 17000,
    });
  } catch (stage2Err) {
    if (!isTransientHighDemandError(stage2Err)) {
      throw stage2Err;
    }
    // Lightweight emergency rescue without heavy sample/pair payload so Android bridge doesn't 500
    stage2Raw = await runInteractionWithFallback(params.ai, {
      input: `상대 메시지: ${params.incomingText}\n전달 뜻: ${plan.coreMeaning}\n한국인 실제 카톡 말투로 짧은 후보 2개 생성`,
      systemInstruction: [
        roomStyleOverrideBlock || '자연스러운 한국어 카카오톡 말투로 답장하세요.',
        params.styleSummary?.trim() ? `말투: ${params.styleSummary.trim().slice(0, 400)}` : '',
        splitRule,
      ]
        .filter(Boolean)
        .join('\n\n'),
      schema: STAGE2_STYLE_CANDIDATES_SCHEMA,
      preferFastModel: true,
      fallbackTimeoutMs: 14000,
    });
  }

  if (!stage2Raw.text) {
    const err = new Error('AI가 빈 응답을 반환했습니다. 다시 시도해 주세요.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 502;
    throw err;
  }

  let modelUsed = stage2Raw.modelUsed;
  const parsedCandidates = parseStyleCandidates(stage2Raw.text);

  // =========================================================================
  // STAGE 3: Best-of-N Style Centroid + DPO Reranker (Fast OCI CPU scoring)
  // =========================================================================
  let ranked = await rerankStyleCandidates({
    ai: params.ai,
    candidates: parsedCandidates,
    styleCentroid,
    dna,
    settings: params.settings,
    recentOutgoingTurns,
    antiExamples: pairSelection.antiExamples,
    forceBanmalCheck,
    isFormalRoom,
    isPartnerRoom,
    splitEnabled: params.splitReplyEnabled,
  });

  let replyBubbles = ranked.bestBubbles;

  // Safety rescue if even the top-ranked candidate triggered a hard defect (time-budgeted)
  if (
    (replyBubbles.length === 0 || ranked.hardIssue) &&
    Date.now() - pipelineStartedAt < 25000
  ) {
    const rescueIssue = ranked.hardIssue || '더 자연스러운 내 카톡 말투로 4개 후보를 다시 생성하세요.';
    const rescueRaw = await runInteractionWithFallback(params.ai, {
      input:
        stage2Input +
        `\n\n(이전 최고 후보 "${replyBubbles.join(' / ')}" 이(가) 다음 이유로 반려되었습니다: ${rescueIssue})`,
      systemInstruction: buildStage2Sys(rescueIssue),
      schema: STAGE2_STYLE_CANDIDATES_SCHEMA,
      preferFastModel: true,
      fallbackTimeoutMs: 13000,
    }).catch(() => null);
    if (rescueRaw?.text) {
      const rescueCandidates = parseStyleCandidates(rescueRaw.text);
      if (rescueCandidates.length > 0) {
        const reRanked = await rerankStyleCandidates({
          ai: params.ai,
          candidates: rescueCandidates,
          styleCentroid,
          dna,
          settings: params.settings,
          recentOutgoingTurns,
          antiExamples: pairSelection.antiExamples,
          forceBanmalCheck,
          isFormalRoom,
          isPartnerRoom,
          splitEnabled: params.splitReplyEnabled,
        });
        if (reRanked.bestBubbles.length > 0) {
          replyBubbles = reRanked.bestBubbles;
          ranked = reRanked;
          modelUsed = rescueRaw.modelUsed;
        }
      }
    }
  }

  if (replyBubbles.length === 0) {
    replyBubbles = [plan.coreMeaning];
  }

  // Post-rerank intentional Korean 2-bulsik Jamo typo injection (when enabled & non-formal room)
  replyBubbles = applyIntentionalKoreanTypos(replyBubbles, params.settings.typoLevel, {
    isFormalRoom,
    incomingSender: params.incomingSender,
  });

  const usedMemSet = new Set(plan.usedMemoryIds);
  const usedMemories = memorySelection.memories
    .filter((m) => usedMemSet.has(m.id))
    .map((m) => ({ id: m.id, title: m.title, scope: m.scope }));

  return {
    shouldReply: true,
    groupSkipReason: null,
    replyText: replyBubbles.join('\n'),
    replyBubbles,
    modelUsed,
    insights: {
      situationAnalysis: plan.situationAnalysis,
      replyIntent: plan.replyIntent,
      coreMeaning: plan.coreMeaning,
      memoryDecision:
        memorySelection.memories.length === 0
          ? '현재 대화와 무관해 장기 기억 0건 참조'
          : plan.memoryDecision || (usedMemories.length > 0 ? '맥락 연관 기억 반영' : '사용 안 함'),
      usedMemories,
      matchedPairsCount: pairSelection.selected.length,
      usedAntiExamplesCount: pairSelection.antiExamples.length,
      candidateCount: ranked.candidateCount,
      selectedStyleScore: ranked.bestScore,
      pipelineMode: 'two_stage_rerank',
      retrievalMethod:
        pairSelection.method === 'semantic' || memorySelection.method === 'semantic'
          ? 'semantic'
          : 'lexical',
      webSearchQuery: webSearchSummary ? plan.searchQuery : null,
      groupSkipReason: null,
    },
  };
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
}): Promise<{
  shouldReply: boolean;
  groupSkipReason: string | null;
  replyText: string;
  replyBubbles: string[];
  modelUsed: string;
  insights: ReplyInsights;
}> {
  const ai = getAiClient();
  const toneSettings: ToneSettings = params.toneProfile?.settings ?? { ...DEFAULT_TONE_SETTINGS };

  return runTwoStageStyleReplyPipeline({
    ai,
    roomDisplayName: params.room.displayName,
    roomType: params.room.roomType,
    roomId: params.room.id,
    personaPrompt: params.room.personaPrompt,
    relationshipPreset: params.room.relationshipPreset,
    contextWindowLimit: params.room.contextWindow,
    splitReplyEnabled: params.room.splitReplyEnabled,
    contextMessages: params.contextMessages,
    incomingSender: params.incomingSender,
    incomingText: params.incomingText,
    globalGuardrails: params.globalGuardrails,
    myStatusNote: params.myStatusNote,
    toneName: params.toneProfile?.name,
    styleSummary: params.toneProfile?.styleSummary,
    sampleMessages: params.toneProfile?.sampleMessages ?? [],
    sampleWeights: params.toneProfile?.sampleWeights,
    recencyMode: params.toneProfile?.recencyMode,
    conversationPairs: params.toneProfile?.conversationPairs ?? [],
    settings: toneSettings,
    memories: params.memories,
    extraInstruction: params.extraInstruction,
  });
}

interface ConversationChunkGroup {
  key: string;
  turns: ToneConversationPair[];
  recencyScore: number;
  sentDate?: string;
}

function groupPairsIntoConversationChunks(
  pairs: ToneConversationPair[],
  useRecency: boolean
): ConversationChunkGroup[] {
  const chunksMap = new Map<string, ConversationChunkGroup>();
  const orderedKeys: string[] = [];

  pairs.forEach((p, idx) => {
    const key = p.chunkId?.trim() ? `chunk:${p.chunkId.trim()}` : `single:${p.id || idx}`;
    let group = chunksMap.get(key);
    const score = typeof p.recencyScore === 'number' ? p.recencyScore : 0.5;
    if (!group) {
      group = {
        key,
        turns: [],
        recencyScore: score,
        sentDate: p.sentDate,
      };
      chunksMap.set(key, group);
      orderedKeys.push(key);
    }
    group.turns.push(p);
    if (score > group.recencyScore) group.recencyScore = score;
    if (p.sentDate) group.sentDate = p.sentDate;
  });

  const chunks = orderedKeys.map((k) => chunksMap.get(k)!);
  if (useRecency) {
    chunks.sort((a, b) => b.recencyScore - a.recencyScore);
  }
  return chunks;
}

function formatRecencyBadge(score: number | undefined, sentDate?: string, useRecency = true): string {
  if (!useRecency && !sentDate) return '';
  const tier =
    useRecency && typeof score === 'number'
      ? score >= 0.72
        ? '최신'
        : score >= 0.42
          ? '최근'
          : '과거'
      : '';
  const parts = [sentDate, tier].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : '';
}

function formatConversationChunkForAnalysis(
  chunk: ConversationChunkGroup,
  idx: number,
  useRecency: boolean
): string {
  const badge = formatRecencyBadge(chunk.recencyScore, chunk.sentDate, useRecency);
  const badgeSuffix = badge ? ` (${badge})` : '';

  if (chunk.turns.length >= 2) {
    const otherBundle = chunk.turns
      .map((t) => t.incoming.replace(/\s+/g, ' ').trim())
      .join(' / ');
    const myBundle = chunk.turns
      .map((t) => t.reply.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim())
      .join(' / ');
    const flowLines = chunk.turns
      .map(
        (t) =>
          `상대: ${t.incoming.replace(/\n+/g, ' / ')}\n나: ${t.reply.replace(/\n+/g, ' / ')}`
      )
      .join('\n');
    return [
      `[대화 청크 ${idx + 1} · ${chunk.turns.length}턴 유기적 흐름${badgeSuffix}]`,
      `- 상대 발화 묶음: ${otherBundle.slice(0, 420)}`,
      `- 내 발화 묶음: ${myBundle.slice(0, 420)}`,
      flowLines,
    ].join('\n');
  }

  const single = chunk.turns[0];
  const prefix = badge ? `[${badge}] ` : '';
  if (single.context?.trim()) {
    return [
      `[대화 청크 ${idx + 1}${badgeSuffix}]`,
      `[앞선 맥락]\n${single.context.trim()}`,
      `상대: ${single.incoming.replace(/\n+/g, ' / ')}`,
      `나: ${single.reply.replace(/\n+/g, ' / ')}`,
    ].join('\n');
  }
  return `${idx + 1}. ${prefix}상대: "${single.incoming}" → 나: "${single.reply.replace(/\n+/g, ' / ')}"`;
}

export async function analyzeToneSamples(params: {
  name: string;
  sampleMessages: string[];
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  conversationPairs?: ToneConversationPair[];
  userNotes?: string;
}): Promise<{
  styleSummary: string;
  traits: {
    endingStyle: string;
    punctuationHabit: string;
    sentenceLength: string;
    vocabularyTone: string;
    conversationFrame: string;
  };
  modelUsed: string;
}> {
  const ai = getAiClient();
  const recencyMode = params.recencyMode ?? 'balanced';
  const useRecency = recencyMode !== 'uniform';
  const allSamples = params.sampleMessages.map((s) => s.trim()).filter(Boolean);
  const allPairs = params.conversationPairs ?? [];

  // Sort samples & conversation chunks by recency weight when weighting is enabled
  const indexedSamples = allSamples.map((s, idx) => ({
    text: s,
    weight: useRecency && params.sampleWeights?.[idx] !== undefined ? params.sampleWeights[idx] : 0.5,
  }));
  if (useRecency) {
    indexedSamples.sort((a, b) => b.weight - a.weight);
  }
  const samples = indexedSamples.slice(0, 70);

  const chunks = groupPairsIntoConversationChunks(allPairs, useRecency).slice(0, 26);

  if (samples.length < 2 && allPairs.length < 2) {
    const err = new Error(
      '말투를 정확히 분석하려면 최소 2개 이상의 본인 문장이나 대화 쌍을 입력해 주세요.'
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const dna = computeStyleDna(allSamples, allPairs, params.sampleWeights, recencyMode);
  const dnaText = formatStyleDnaBlock(dna);

  const formatSampleTag = (score: number | undefined) => {
    const badge = formatRecencyBadge(score, undefined, useRecency);
    return badge ? `[${badge}] ` : '';
  };

  const prompt = [
    `말투 프로필 이름: ${params.name}`,
    params.userNotes?.trim() ? `사용자 본인 설명: ${params.userNotes.trim()}` : '',
    dnaText,
    chunks.length > 0
      ? `[유기적 대화 청크별 맥락·발화 묶음 (${chunks.length}개 청크${useRecency ? ' — 최신순' : ''})]\n` +
        chunks
          .map((chunk, idx) => formatConversationChunkForAnalysis(chunk, idx, useRecency))
          .join('\n\n')
      : '',
    samples.length > 0
      ? `[사용자가 실제로 보낸 단독 문장 샘플 (${samples.length}개${useRecency ? ' — 최신순' : ''})]\n` +
        samples
          .map((item, i) => `${i + 1}. ${formatSampleTag(item.weight)}${item.text}`)
          .join('\n')
      : '',
    '',
    '위 실측 통계와 [대화 청크]·실제 발화를 분석해 AI가 챗봇 냄새 없이 이 사람의 카톡 리듬, 어미, 그리고 대화의 유기적 틀을 재현할 수 있는 특징과 모방 핵심 요약을 작성해 주세요.\n' +
      '- 단편 문장 하나만 떼어 보지 말고, 각 [대화 청크] 안에서 상대 발화 묶음과 내 발화 묶음이 여러 턴에 걸쳐 어떻게 이어지는지(앞선 말을 이어받아 토스를 넘기거나 한 줄씩 나누어 받아치는 티키타카 틀)를 통째로 인지해 분석하세요.\n' +
      (useRecency
        ? '- 특히 [최신]/[최근] 태그가 붙은 최근 대화 청크일수록 현재 실제 말투에 가까우므로, 과거와 최근 말투에 차이가 있다면 최신 대화의 종결어미·문장 길이·기호·전개 습관을 최우선으로 반영하세요.\n'
        : '') +
      '- 구어체 맞춤법 완화나 급한 타자 오타(예: 햇어, 받침 흘림 등) 습관이 실제 발화에 보이면 그대로 특징에 포함하고, 특정 욕설이나 "ㄱ-" 같은 기호를 매번 반복하라고 지시하지 마세요.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { text: rawJsonText, modelUsed } = await runInteractionWithFallback(ai, {
    input: prompt,
    primaryTimeoutMs: 14000,
    fallbackTimeoutMs: 16000,
    systemInstruction:
      '당신은 한국어 메신저 말투(종결어미, 구어체 리듬, 문장 길이, 띄어쓰기, 감정 온도)와 멀티턴 대화 청크의 티키타카 전개 틀을 실측 데이터 기반으로 정밀 요약하는 언어 분석가입니다.',
    schema: {
      type: 'object',
      properties: {
        endingStyle: {
          type: 'string',
          description: '자주 쓰는 종결어미와 높임말/반말 패턴 (예: ~임, ~함, ~듯, ~냐 등)',
        },
        punctuationHabit: {
          type: 'string',
          description: 'ㅋㅋ/ㅎㅎ, 물결(~), 느낌표, 마침표(..) 및 자음 이모티콘 사용 빈도',
        },
        sentenceLength: {
          type: 'string',
          description: '문장 길이와 호흡 (단문 위주, 1~2줄 호흡 등)',
        },
        vocabularyTone: {
          type: 'string',
          description: '어휘 분위기, 추임새, 띄어쓰기/표기 습관',
        },
        conversationFrame: {
          type: 'string',
          description:
            '멀티턴 대화 청크에서 드러나는 대화 전개 틀 (상대 발화를 묶어 앞선 맥락과 어떻게 연결해 받아치는지, 동의·부가·전환·되묻기 티키타카 패턴)',
        },
        styleSummary: {
          type: 'string',
          description:
            '답장 생성 시 참고할 4~6문장의 균형 잡힌 말투 및 대화 전개 요약 (AI식 과잉 친절 금지 및 과적합 방지 포함)',
        },
      },
      required: [
        'endingStyle',
        'punctuationHabit',
        'sentenceLength',
        'vocabularyTone',
        'conversationFrame',
        'styleSummary',
      ],
    },
  });

  const parsed = JSON.parse(rawJsonText || '{}') as {
    endingStyle?: string;
    punctuationHabit?: string;
    sentenceLength?: string;
    vocabularyTone?: string;
    conversationFrame?: string;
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
      conversationFrame: (parsed.conversationFrame ?? '').trim(),
    },
    modelUsed,
  };
}

export async function refineToneProfile(params: {
  name: string;
  styleSummary: string;
  sampleMessages: string[];
  sampleWeights?: number[];
  conversationPairs: ToneConversationPair[];
  settings: ToneSettings;
}): Promise<{
  refinedStyleSummary: string;
  suggestedPairs: ToneConversationPair[];
  modelUsed: string;
}> {
  const ai = getAiClient();
  const dna = computeStyleDna(params.sampleMessages, params.conversationPairs, params.sampleWeights);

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

  const typoDesc =
    params.settings.typoLevel === 'none'
      ? '표준 표기 유지 (오타 미적용)'
      : params.settings.typoLevel === 'subtle'
        ? '가끔 자연스러운 모바일 손가락 오타/구어체 약식 표기 허용'
        : '급하게 친 듯한 한글 손가락 오타·받침 흘림(예: 햇어, 답볂랫어요) 적극 허용';

  const refineChunks = groupPairsIntoConversationChunks(params.conversationPairs, true).slice(0, 10);

  const prompt = [
    `프로필 이름: ${params.name}`,
    formatStyleDnaBlock(dna),
    `[현재 말투 복제 지침 원문]\n${params.styleSummary || '(지침 없음)'}`,
    params.sampleMessages.length > 0
      ? `[기존 문장 샘플]\n${params.sampleMessages.slice(0, 20).join('\n')}`
      : '',
    refineChunks.length > 0
      ? `[기존 대화 청크/쌍]\n${refineChunks
          .map((chunk, idx) => formatConversationChunkForAnalysis(chunk, idx, true))
          .join('\n\n')}`
      : '',
    `[목표 튜닝 설정]
- 욕설 수준: ${profanityDesc}
- 줄바꿈 호흡: ${splitDesc}
- 기호 빈도: ${emoticonDesc}
- 오타/표기 습관: ${typoDesc}
- 반복 방지: ${params.settings.antiRepetition ? '매 턴 새로운 표현 사용, 직전 반응 재사용 금지' : '일반'}`,
    '',
    '위 원문 말투 지침의 개성(반말/존댓말 어미, 실제 문장 길이, 띄어쓰기/오타 습관, 구어체 말머리)은 살리되, AI가 특정 욕설이나 "ㄱ-"을 도배하거나 챗봇처럼 길고 친절하게 쓰는 부작용을 막도록 지침을 다듬어 주세요. 또한 이 말투를 학습시키기 좋은 현실적인 [상대 말 -> 내 답장] 대화 쌍 예시 8개도 함께 만들어 주세요.',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { text: rawJsonText, modelUsed } = await runInteractionWithFallback(ai, {
    input: prompt,
    primaryTimeoutMs: 14000,
    fallbackTimeoutMs: 15000,
    systemInstruction:
      '당신은 카톡 말투 AI 페르소나를 튜닝하는 데이터 큐레이터입니다. 과적합과 챗봇 문체를 제거하고 실제 한국어 카톡 대화 예시(Few-Shot 쌍)를 구성합니다.',
    schema: {
      type: 'object',
      properties: {
        refinedStyleSummary: {
          type: 'string',
          description:
            '부작용(욕설 과다, ㄱ- 도배, AI 챗봇 문체, 동일 문구 반복)이 제거되고 실제 말투 개성만 정리된 한국어 말투 지침',
        },
        suggestedPairs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              incoming: { type: 'string', description: '친구가 보낸 카톡 메시지' },
              reply: {
                type: 'string',
                description:
                  '이 말투로 작성한 자연스러운 답장 (줄바꿈이 필요하면 \\n으로 구분, 1~2줄 위주)',
              },
            },
            required: ['incoming', 'reply'],
          },
        },
      },
      required: ['refinedStyleSummary', 'suggestedPairs'],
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
  sampleWeights?: number[];
  recencyMode?: RecencyWeightMode;
  conversationPairs?: ToneConversationPair[];
  settings?: ToneSettings;
  memories?: PersonaMemory[];
  recentTurns?: Array<{ incoming: string; reply: string }>;
  incomingText: string;
  situationHint?: string;
  splitReplyEnabled?: boolean;
}): Promise<{
  replyText: string;
  replyBubbles: string[];
  modelUsed: string;
  insights: ReplyInsights;
}> {
  const ai = getAiClient();
  const settings = params.settings ?? { ...DEFAULT_TONE_SETTINGS };
  const pairs = params.conversationPairs ?? [];

  const syntheticContextMessages: ChatMessage[] = [];
  (params.recentTurns ?? []).slice(-6).forEach((t, idx) => {
    syntheticContextMessages.push({
      id: `prev_in_${idx}`,
      roomId: 'preview',
      senderName: '상대',
      direction: 'incoming',
      content: t.incoming,
      status: 'auto_sent',
      source: 'simulator',
      createdAt: new Date().toISOString(),
    });
    syntheticContextMessages.push({
      id: `prev_out_${idx}`,
      roomId: 'preview',
      senderName: '나',
      direction: 'outgoing',
      content: t.reply,
      status: 'auto_sent',
      source: 'simulator',
      createdAt: new Date().toISOString(),
    });
  });

  return runTwoStageStyleReplyPipeline({
    ai,
    roomDisplayName: params.name || '내 말투 미리보기',
    roomType: 'direct',
    roomId: undefined,
    personaPrompt: '친한 친구/일반 지인과의 카톡 대화',
    relationshipPreset: 'friend',
    contextWindowLimit: 12,
    splitReplyEnabled: Boolean(params.splitReplyEnabled),
    contextMessages: syntheticContextMessages,
    incomingSender: '상대',
    incomingText: params.incomingText,
    situationHint: params.situationHint,
    toneName: params.name,
    styleSummary: params.styleSummary,
    sampleMessages: params.sampleMessages,
    sampleWeights: params.sampleWeights,
    recencyMode: params.recencyMode,
    conversationPairs: pairs,
    settings,
    memories: params.memories,
  });
}

export async function extractSelfMemoryFromKakao(params: {
  speakerName: string;
  excerpts: string[];
  existingMemories?: PersonaMemory[];
  recencyMode?: RecencyWeightMode;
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
  const useRecency = (params.recencyMode ?? 'balanced') !== 'uniform';
  const excerpts = params.excerpts.map((e) => e.trim()).filter(Boolean).slice(0, 140);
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
    `[실제 카카오톡 대화 청크 (${excerpts.length}개 청크${useRecency ? ' — 최신 대화 중심 가중 선별' : ''})]\n${excerpts.join('\n\n')}`,
    '',
    '위 각 대화 청크는 같은 시간대에 주고받은 [상대 발화 묶음]과 [내 발화 묶음] 및 전체 티키타카 순서를 통째로 묶어 둔 것입니다. 단편 한 줄만 보지 말고 청크 전체 맥락으로 대화의 틀과 화제를 이해한 뒤 다음 3가지를 추출하세요:\n' +
      '1) memories: 화자("' +
      params.speakerName +
      '") 본인에 대한 장기 기억 10~18건 (기본정보·거주지·생일/복무, 주 게임·포지션·캐릭터·서버, 스포츠 응원팀/투자/개발 관심사, 방 친구들의 이름과 별명/관계, 음식/음악 취향, 최근 겪은 주요 사건·근황). 대화에 없는 내용은 절대 추측하지 마세요.' +
      (useRecency
        ? ' 과거 대화와 [최신] 대화의 사실/근황이 다를 경우 반드시 [최신] 대화의 현재 상태·취향·근황을 우선 반영하세요.'
        : '') +
      '\n2) styleSummary: 이 사람의 실제 카톡 말투(어미, 호흡, 띄어쓰기/오타 습관, 추임새, 기호 비율)뿐 아니라 앞선 대화 맥락을 이어받아 티키타카를 주고받는 대화 전개 습관까지 균형 있게 모방하는 5~7문장 프롬프트 지침 (특정 욕설이나 "ㄱ-"을 매번 반복하지 않도록 실제 사용 빈도 반영).' +
      (useRecency
        ? ' 특히 [최신] 구간의 현재 말투와 리듬을 가장 높은 비중으로 반영하세요.'
        : '') +
      '\n3) curatedPairs: 위 청크 기반의 자연스러운 [상대 말 -> 내 답장] Few-Shot 예시 12~16쌍 (단조로운 욕설/반복 답장 제외, 질문·잡담·게임·근황·반응 골고루 포함, 최신 대화 위주).',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { text: rawJson, modelUsed } = await runInteractionWithFallback(ai, {
    input: prompt,
    primaryTimeoutMs: 16000,
    fallbackTimeoutMs: 18000,
    systemInstruction:
      '당신은 한국어 메신저 로그에서 화자의 정체성·취미·인간관계·취향을 사실 기반으로 구조화하고, 과적합 없는 자연스러운 말투 복제 지침과 Few-Shot 예시를 추출하는 전문가입니다.',
    schema: {
      type: 'object',
      properties: {
        memories: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              category: {
                type: 'string',
                description:
                  'identity | hobby_game | interest | relationship | preference | life_event 중 하나',
              },
              title: {
                type: 'string',
                description: '기억 항목의 짧은 제목 (예: 롤 주 포지션, 응원 야구팀, 단톡방 별명)',
              },
              fact: {
                type: 'string',
                description: '대화에서 확인된 간결하고 정확한 사실 서술 1문장',
              },
              keywords: {
                type: 'array',
                items: { type: 'string' },
                description: '이 기억을 불러올 연관 키워드 2~5개',
              },
            },
            required: ['category', 'title', 'fact', 'keywords'],
          },
        },
        styleSummary: {
          type: 'string',
          description: '욕설/기호 도배를 방지하고 실제 말투의 리듬·어미·습관을 반영한 말투 복제 지침',
        },
        curatedPairs: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              incoming: { type: 'string', description: '상대방이 보낸 말' },
              reply: {
                type: 'string',
                description: '이 화자의 실제 말투로 작성한 답장 (여러 줄이면 \\n으로 구분)',
              },
            },
            required: ['incoming', 'reply'],
          },
        },
      },
      required: ['memories', 'styleSummary', 'curatedPairs'],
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
    .slice(0, 18)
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

  const { text: rawJson, modelUsed } = await runInteractionWithFallback(ai, {
    input: prompt,
    primaryTimeoutMs: 12000,
    fallbackTimeoutMs: 13000,
    systemInstruction:
      '당신은 메신저 대화에서 일회성 수다를 걸러내고 장기 기억으로 저장할 가치가 있는 사용자 정보·약속·관계 사실만 추출하는 메모리 관리자입니다. 특정 방 인물/약속 기억이 다른 방(global)으로 새지 않도록 scope를 엄격히 분리하세요.',
    schema: {
      type: 'object',
      properties: {
        newMemories: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              category: {
                type: 'string',
                description:
                  'identity | hobby_game | interest | relationship | preference | life_event 중 하나',
              },
              scope: {
                type: 'string',
                description: '"global" 또는 해당 roomId',
              },
              title: { type: 'string', description: '짧은 제목' },
              fact: { type: 'string', description: '핵심 사실 1문장' },
              keywords: {
                type: 'array',
                items: { type: 'string' },
                description: '검색 연관 키워드 2~4개',
              },
            },
            required: ['category', 'scope', 'title', 'fact', 'keywords'],
          },
        },
      },
      required: ['newMemories'],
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
        ...recent.filter((m) => m.direction === 'incoming').map((m) => m.senderName),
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
        m.scope === 'global' && selfGlobalCats.has(category) && !mentionsRoomParticipant;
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
