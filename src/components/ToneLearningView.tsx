import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  Edit3,
  FileText,
  Layers,
  MessageSquareText,
  Plus,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import {
  DEFAULT_TONE_SETTINGS,
  type EmoticonCap,
  type MemoryCategory,
  type PersonaMemory,
  type ProfanityLevel,
  type RecencyWeightMode,
  type ReplyInsights,
  type Room,
  type SplitLevel,
  type ToneConversationPair,
  type ToneProfile,
  type ToneSettings,
  type TypoLevel,
} from '../types.ts';

interface ToneLearningViewProps {
  tones: ToneProfile[];
  rooms: Room[];
  memories: PersonaMemory[];
  onSaveTone: (payload: {
    id?: string;
    name: string;
    description: string;
    sampleMessages: string[];
    sampleWeights?: number[];
    recencyMode?: RecencyWeightMode;
    conversationPairs: ToneConversationPair[];
    styleSummary: string;
    settings: ToneSettings;
    isDefault: boolean;
  }) => Promise<ToneProfile>;
  onDeleteTone: (id: string) => Promise<void>;
  onApplyAllRooms: (id: string) => Promise<number>;
  onCreateMemory: (payload: {
    category: MemoryCategory;
    scope: string;
    title: string;
    fact: string;
    keywords: string[];
  }) => Promise<void>;
  onUpdateMemory: (
    id: string,
    patch: Partial<{
      category: MemoryCategory;
      scope: string;
      title: string;
      fact: string;
      keywords: string[];
    }>
  ) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onMemoriesUpdated: (memories: PersonaMemory[]) => void;
}

interface AnalyzedTraits {
  endingStyle: string;
  punctuationHabit: string;
  sentenceLength: string;
  vocabularyTone: string;
  conversationFrame?: string;
}

interface ExtractedKakaoStats {
  totalMyMessages: number;
  chunkCount: number;
  avgLength: number;
  recentAvgLength: number;
  multiBubblePct: number;
  kkPct: number;
  gDashPct: number;
  skippedBotPoliteCount: number;
  dateRangeLabel: string | null;
  recentSharePct: number;
  recencyMode: RecencyWeightMode;
}

interface PreviewTurn {
  id: string;
  incoming: string;
  bubbles: string[];
  replyText: string;
  insights?: ReplyInsights | null;
}

const MEMORY_CATEGORY_META: Record<MemoryCategory, { label: string; hint: string }> = {
  identity: { label: '기본 정보·배경', hint: '이름, 별명, 나이, 거주지, 학교/직업/복무' },
  hobby_game: { label: '게임·취미', hint: '주 게임, 포지션, 캐릭터, 운동, 서버' },
  interest: { label: '관심사·화제', hint: '스포츠 응원팀, 투자, 개발, 음악' },
  relationship: { label: '인물·관계', hint: '친구 이름, 별명, 단톡방 내 역할' },
  preference: { label: '취향·성향', hint: '좋아하거나 싫어하는 음식, 말투 경계' },
  life_event: { label: '최근 근황', hint: '최근 겪은 일, 수술/휴가/일정 변화' },
};

const PREVIEW_SAMPLES = [
  '주말에 시간 돼? 밥 같이 먹을래?',
  '이거 개재밌지않나?',
  '너 하는게 ㄱ-말고 없냐?',
  '오늘 저녁에 뭐 함?',
];

const SKIP_MEDIA_SET = new Set([
  '사진',
  '동영상',
  '이모티콘',
  '음성메시지',
  '삭제된 메시지입니다.',
  '보이스톡',
  '페이스톡',
  '파일',
]);

const POLITE_BOT_REGEX =
  /(?:입니다|습니다|세요|해요|드려요|할게요|이에요|예요|군요|네요|드릴게요|있어요|없어요|같아요)[.!?~\s]*$|:\)\s*$/;

const RECENCY_MODE_OPTIONS: Array<{
  id: RecencyWeightMode;
  label: string;
  desc: string;
}> = [
  {
    id: 'recent_focus',
    label: '최신 집중',
    desc: '최근 구간 약 80% 집중 반영',
  },
  {
    id: 'balanced',
    label: '최신 가중 (권장)',
    desc: '최근 30% 구간에 65%+ 가중치',
  },
  {
    id: 'uniform',
    label: '전체 균등',
    desc: '과거와 최근 동일 비중',
  },
];

function parseDateTokensToIso(
  yearRaw: string,
  monthRaw: string,
  dayRaw: string
): { iso: string; ts: number } | null {
  const y = Number(yearRaw);
  const m = Number(monthRaw);
  const d = Number(dayRaw);
  if (y < 2010 || y > 2040 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const ts = Date.UTC(y, m - 1, d);
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { iso, ts };
}

function parseTimeTokensToMs(
  baseDateTs: number | undefined,
  meridiemRaw: string | undefined,
  hourRaw: string,
  minRaw: string
): number | undefined {
  if (baseDateTs === undefined) return undefined;
  let h = Number(hourRaw);
  const m = Number(minRaw);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return undefined;
  }
  const mer = (meridiemRaw ?? '').trim().toUpperCase();
  if (mer === '오후' || mer === 'PM') {
    if (h < 12) h += 12;
  } else if (mer === '오전' || mer === 'AM') {
    if (h === 12) h = 0;
  }
  return baseDateTs + (h * 60 + m) * 60_000;
}

function detectSpeakersFromKakaoText(rawText: string): Array<{ name: string; count: number }> {
  const lines = rawText.split(/\r?\n/);
  const pcRegex = /^\[([^\]]+)\]\s+\[(?:오전|오후|AM|PM)\s*\d{1,2}:\d{2}\]\s*(.+)$/;
  const mobileRegex =
    /^\d{4}년\s+\d{1,2}월\s+\d{1,2}일\s+(?:오전|오후)\s+\d{1,2}:\d{2},\s*([^:]+?)\s*:\s*(.+)$/;
  const mobileDotRegex =
    /^\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\s+(?:(?:오전|오후|AM|PM)\s+)?\d{1,2}:\d{2},\s*([^:]+?)\s*:\s*(.+)$/;
  const counts = new Map<string, number>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const pcMatch = line.match(pcRegex);
    const mobMatch = pcMatch ? null : line.match(mobileRegex) ?? line.match(mobileDotRegex);
    const sender = (pcMatch?.[1] ?? mobMatch?.[1] ?? '').trim();
    if (sender && sender.length <= 30) {
      counts.set(sender, (counts.get(sender) ?? 0) + 1);
    }
  }

  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

function sampleEvenly<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const step = items.length / limit;
  return Array.from({ length: limit }, (_, idx) => items[Math.floor(idx * step)]);
}

function computeRecencyScore(progress: number, mode: RecencyWeightMode): number {
  const p = Math.max(0, Math.min(1, progress));
  if (mode === 'uniform') return 1;
  if (mode === 'recent_focus') {
    return Number((0.1 + 0.9 * Math.pow(p, 3.5)).toFixed(3));
  }
  return Number((0.2 + 0.8 * Math.pow(p, 2.2)).toFixed(3));
}

function sampleWithRecencyBias<T extends { progress: number }>(
  items: T[],
  limit: number,
  mode: RecencyWeightMode
): T[] {
  if (items.length <= limit) return [...items];
  if (mode === 'uniform') return sampleEvenly(items, limit);

  const ordered = [...items].sort((a, b) => a.progress - b.progress);
  const recentThreshold = mode === 'recent_focus' ? 0.75 : 0.70;
  const midThreshold = mode === 'recent_focus' ? 0.35 : 0.30;

  const recentBucket = ordered.filter((it) => it.progress >= recentThreshold);
  const midBucket = ordered.filter(
    (it) => it.progress >= midThreshold && it.progress < recentThreshold
  );
  const oldBucket = ordered.filter((it) => it.progress < midThreshold);

  const recentRatio = mode === 'recent_focus' ? 0.82 : 0.65;
  const midRatio = mode === 'recent_focus' ? 0.13 : 0.23;

  const recentQuota = Math.round(limit * recentRatio);
  const midQuota = Math.round(limit * midRatio);
  const oldQuota = Math.max(0, limit - recentQuota - midQuota);

  const pickedSet = new Set<T>();
  const addItems = (list: T[]) => {
    for (const item of list) {
      if (pickedSet.size < limit) pickedSet.add(item);
    }
  };

  addItems(sampleEvenly(recentBucket, recentQuota));
  addItems(sampleEvenly(midBucket, midQuota));
  addItems(sampleEvenly(oldBucket, oldQuota));

  // If any tier was sparse, backfill from newest-first remaining items
  if (pickedSet.size < limit) {
    const remainingNewestFirst = [...ordered].reverse().filter((it) => !pickedSet.has(it));
    addItems(sampleEvenly(remainingNewestFirst, limit - pickedSet.size));
  }

  return Array.from(pickedSet);
}

function extractKakaoDataForSpeaker(
  rawText: string,
  speakerName: string,
  recencyMode: RecencyWeightMode = 'balanced'
): {
  samples: string[];
  sampleWeights: number[];
  pairs: ToneConversationPair[];
  excerpts: string[];
  stats: ExtractedKakaoStats | null;
} {
  const target = speakerName.trim();
  if (!target) {
    return { samples: [], sampleWeights: [], pairs: [], excerpts: [], stats: null };
  }

  const lines = rawText.split(/\r?\n/);

  const dateDividerKorRegex =
    /^-*\s*(\d{4})년\s+(\d{1,2})월\s+(\d{1,2})일(?:\s+[가-힣]+요일)?\s*-*$/;
  const dateDividerDotRegex = /^-*\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*-*$/;
  const pcRegex = /^\[([^\]]+)\]\s+\[(오전|오후|AM|PM)\s*(\d{1,2}):(\d{2})\]\s*(.+)$/;
  const mobileRegex =
    /^(\d{4})년\s+(\d{1,2})월\s+(\d{1,2})일\s+(오전|오후)\s+(\d{1,2}):(\d{2}),\s*([^:]+?)\s*:\s*(.+)$/;
  const mobileDotRegex =
    /^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s+(?:(오전|오후|AM|PM)\s+)?(\d{1,2}):(\d{2}),\s*([^:]+?)\s*:\s*(.+)$/;
  const simpleRegex = /^([^:\[\]]{1,24})\s*:\s*(.+)$/;
  const systemLineRegex =
    /^(?:저장한 날짜\s*:|.+님과 카카오톡 대화|.*님이 (?:들어왔습니다|나갔습니다|메시지를 삭제했습니다)\.?|채팅방 관리자가 메시지를 가렸습니다\.?)$/;

  interface ParsedMsg {
    sender: string;
    content: string;
    sentDate?: string;
    timestampMs?: number;
    exactTs?: number;
  }

  const rawParsed: ParsedMsg[] = [];
  let currentDateIso: string | undefined;
  let currentDateTs: number | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const divKor = line.match(dateDividerKorRegex);
    if (divKor) {
      const parsedDate = parseDateTokensToIso(divKor[1], divKor[2], divKor[3]);
      if (parsedDate) {
        currentDateIso = parsedDate.iso;
        currentDateTs = parsedDate.ts;
      }
      continue;
    }
    const divDot = line.match(dateDividerDotRegex);
    if (divDot) {
      const parsedDate = parseDateTokensToIso(divDot[1], divDot[2], divDot[3]);
      if (parsedDate) {
        currentDateIso = parsedDate.iso;
        currentDateTs = parsedDate.ts;
      }
      continue;
    }
    if (systemLineRegex.test(line)) {
      continue;
    }

    let sender = '';
    let content = '';
    let exactTs: number | undefined;

    const pcMatch = line.match(pcRegex);
    if (pcMatch) {
      sender = pcMatch[1].trim();
      exactTs = parseTimeTokensToMs(currentDateTs, pcMatch[2], pcMatch[3], pcMatch[4]);
      content = pcMatch[5].trim();
    } else {
      const mobMatch = line.match(mobileRegex);
      if (mobMatch) {
        const parsedDate = parseDateTokensToIso(mobMatch[1], mobMatch[2], mobMatch[3]);
        if (parsedDate) {
          currentDateIso = parsedDate.iso;
          currentDateTs = parsedDate.ts;
        }
        exactTs = parseTimeTokensToMs(currentDateTs, mobMatch[4], mobMatch[5], mobMatch[6]);
        sender = mobMatch[7].trim();
        content = mobMatch[8].trim();
      } else {
        const mobDotMatch = line.match(mobileDotRegex);
        if (mobDotMatch) {
          const parsedDate = parseDateTokensToIso(mobDotMatch[1], mobDotMatch[2], mobDotMatch[3]);
          if (parsedDate) {
            currentDateIso = parsedDate.iso;
            currentDateTs = parsedDate.ts;
          }
          exactTs = parseTimeTokensToMs(
            currentDateTs,
            mobDotMatch[4],
            mobDotMatch[5],
            mobDotMatch[6]
          );
          sender = mobDotMatch[7].trim();
          content = mobDotMatch[8].trim();
        } else {
          const simMatch = line.match(simpleRegex);
          if (simMatch) {
            sender = simMatch[1].trim();
            content = simMatch[2].trim();
          } else if (rawParsed.length > 0 && !line.startsWith('---')) {
            // Multi-line continuation of previous message
            const last = rawParsed[rawParsed.length - 1];
            if (last.content.length < 300) {
              last.content = `${last.content} ${line}`.trim();
            }
            continue;
          }
        }
      }
    }

    if (!sender || !content) continue;
    if (
      SKIP_MEDIA_SET.has(content) ||
      content.startsWith('http') ||
      /^사진\s*\d+장/.test(content) ||
      content === '샵검색'
    ) {
      continue;
    }
    rawParsed.push({
      sender,
      content,
      sentDate: currentDateIso,
      timestampMs: currentDateTs,
      exactTs: exactTs ?? currentDateTs,
    });
  }

  // Check if speaker's authentic style is predominantly informal; if so, filter polite AI-bot test outliers
  const targetRawMsgs = rawParsed.filter((m) => m.sender === target).map((m) => m.content);
  const politeCount = targetRawMsgs.filter((c) => POLITE_BOT_REGEX.test(c)).length;
  const isPredominantlyInformal =
    targetRawMsgs.length >= 15 && politeCount / targetRawMsgs.length < 0.15;

  let skippedBotPoliteCount = 0;
  const parsed = rawParsed.filter((m) => {
    if (m.sender === target && isPredominantlyInformal && POLITE_BOT_REGEX.test(m.content)) {
      skippedBotPoliteCount++;
      return false;
    }
    return true;
  });

  if (parsed.length === 0) {
    return { samples: [], sampleWeights: [], pairs: [], excerpts: [], stats: null };
  }

  // Compute timeline bounds (blend date timestamp + message index so same-day order stays monotonic)
  const datedMsgs = parsed.filter((m) => typeof m.timestampMs === 'number');
  const minTs = datedMsgs.length > 0 ? datedMsgs[0].timestampMs! : 0;
  const maxTs = datedMsgs.length > 0 ? datedMsgs[datedMsgs.length - 1].timestampMs! : 0;
  const hasDateSpan = datedMsgs.length >= 2 && maxTs > minTs;
  const minDateLabel = datedMsgs[0]?.sentDate?.replace(/-/g, '.') ?? null;
  const maxDateLabel = datedMsgs[datedMsgs.length - 1]?.sentDate?.replace(/-/g, '.') ?? null;
  const dateRangeLabel =
    minDateLabel && maxDateLabel
      ? minDateLabel === maxDateLabel
        ? minDateLabel
        : `${minDateLabel} ~ ${maxDateLabel}`
      : null;

  const parsedWithProgress = parsed.map((m, idx) => {
    const posProg = parsed.length > 1 ? idx / (parsed.length - 1) : 1;
    const dateProg =
      hasDateSpan && typeof m.timestampMs === 'number'
        ? Math.max(0, Math.min(1, (m.timestampMs - minTs) / (maxTs - minTs)))
        : posProg;
    const progress = hasDateSpan ? dateProg * 0.85 + posProg * 0.15 : posProg;
    return { ...m, progress };
  });

  // Group consecutive messages by the same speaker into bundled turns (splitting on >15 min silence)
  const TURN_GAP_MS = 15 * 60 * 1000;
  const SESSION_GAP_MS = 20 * 60 * 1000;

  interface SpeakerTurn {
    sender: string;
    isMe: boolean;
    lines: string[];
    progress: number;
    sentDate?: string;
    startExactTs?: number;
    endExactTs?: number;
  }

  const turns: SpeakerTurn[] = [];
  for (const msg of parsedWithProgress) {
    const prev = turns[turns.length - 1];
    const gapMs =
      prev?.endExactTs !== undefined && msg.exactTs !== undefined
        ? msg.exactTs - prev.endExactTs
        : 0;
    const sameBurst =
      prev &&
      prev.sender === msg.sender &&
      prev.lines.length < 8 &&
      (!prev.sentDate || !msg.sentDate || prev.sentDate === msg.sentDate) &&
      gapMs >= 0 &&
      gapMs <= TURN_GAP_MS;

    if (sameBurst) {
      prev.lines.push(msg.content);
      prev.progress = msg.progress;
      if (msg.sentDate) prev.sentDate = msg.sentDate;
      if (msg.exactTs !== undefined) prev.endExactTs = msg.exactTs;
    } else {
      turns.push({
        sender: msg.sender,
        isMe: msg.sender === target,
        lines: [msg.content],
        progress: msg.progress,
        sentDate: msg.sentDate,
        startExactTs: msg.exactTs,
        endExactTs: msg.exactTs,
      });
    }
  }

  const myMessagesWithMeta: Array<{ text: string; progress: number; sentDate?: string }> = [];
  let myTurnCount = 0;
  let multiBubbleTurns = 0;

  for (const turn of turns) {
    if (!turn.isMe) continue;
    myTurnCount++;
    if (turn.lines.length >= 2) {
      multiBubbleTurns++;
    }
    for (const l of turn.lines) {
      myMessagesWithMeta.push({ text: l, progress: turn.progress, sentDate: turn.sentDate });
    }
  }

  if (myMessagesWithMeta.length === 0) {
    return { samples: [], sampleWeights: [], pairs: [], excerpts: [], stats: null };
  }

  // Group alternating speaker turns into organic multi-turn Conversation Chunks
  const rawTurnChunks: SpeakerTurn[][] = [];
  let activeTurns: SpeakerTurn[] = [];
  let activeChars = 0;

  for (const turn of turns) {
    const turnLen = turn.lines.join(' ').length;
    if (activeTurns.length === 0) {
      activeTurns = [turn];
      activeChars = turnLen;
      continue;
    }

    const lastTurn = activeTurns[activeTurns.length - 1];
    const gapMs =
      lastTurn.endExactTs !== undefined && turn.startExactTs !== undefined
        ? turn.startExactTs - lastTurn.endExactTs
        : 0;
    const dateChanged =
      Boolean(lastTurn.sentDate && turn.sentDate && lastTurn.sentDate !== turn.sentDate) &&
      gapMs > 10 * 60 * 1000;
    const sessionExpired = gapMs > SESSION_GAP_MS || gapMs < -60_000;
    // Start a fresh chunk at natural turn boundaries (~8 turns or ~720 chars, preferring to break before an incoming turn)
    const sizeExceeded =
      (activeTurns.length >= 8 || activeChars >= 720) && (!turn.isMe || activeTurns.length >= 10);

    if (dateChanged || sessionExpired || sizeExceeded) {
      rawTurnChunks.push(activeTurns);
      activeTurns = [turn];
      activeChars = turnLen;
    } else {
      activeTurns.push(turn);
      activeChars += turnLen;
    }
  }
  if (activeTurns.length > 0) {
    rawTurnChunks.push(activeTurns);
  }

  interface BuiltChunk {
    chunkId: string;
    pairs: ToneConversationPair[];
    excerpt: string;
    progress: number;
    dedupKey: string;
  }

  const builtChunks: BuiltChunk[] = [];
  const standaloneExcerpts: Array<{ text: string; progress: number }> = [];
  const chunkSeed = Math.random().toString(36).slice(2, 6);

  rawTurnChunks.forEach((chunkTurns, cIdx) => {
    const chunkId = `chunk_${chunkSeed}_${cIdx}`;
    const lastTurn = chunkTurns[chunkTurns.length - 1];
    const chunkProgress = lastTurn.progress;
    const chunkSentDate =
      [...chunkTurns].reverse().find((t) => t.sentDate)?.sentDate ?? undefined;
    const chunkRecency = computeRecencyScore(chunkProgress, recencyMode);

    // Count distinct non-target speakers inside this chunk to clarify multi-person group threads
    const otherSenders = new Set(chunkTurns.filter((t) => !t.isMe).map((t) => t.sender));
    const isMultiOther = otherSenders.size > 1;

    // Bundle consecutive non-target turns (e.g. two friends talking before me) cleanly before each of my turns
    const exchanges: Array<{
      incoming: string;
      reply: string;
      turnProgress: number;
      sentDate?: string;
      recencyScore: number;
    }> = [];

    let pendingIncomingParts: string[] = [];
    for (const turn of chunkTurns) {
      if (!turn.isMe) {
        const bundled = turn.lines.slice(-6).join(' / ').trim().slice(0, 240);
        if (bundled) {
          pendingIncomingParts.push(isMultiOther ? `[${turn.sender}] ${bundled}` : bundled);
        }
        continue;
      }

      const reply = turn.lines.slice(0, 5).join('\n').trim().slice(0, 380);
      const replyCompact = reply.replace(/\s+/g, '');
      const incoming = pendingIncomingParts.slice(-3).join(' / ').trim().slice(0, 320);
      pendingIncomingParts = [];

      if (incoming.length >= 2 && replyCompact.length >= 2) {
        exchanges.push({
          incoming,
          reply,
          turnProgress: turn.progress,
          sentDate: turn.sentDate ?? chunkSentDate,
          recencyScore: computeRecencyScore(turn.progress, recencyMode),
        });
      }
    }

    const tierTag =
      recencyMode === 'uniform'
        ? chunkSentDate || ''
        : [
            chunkSentDate,
            chunkProgress >= 0.7 ? '최신' : chunkProgress >= 0.35 ? '최근' : '과거',
          ]
            .filter(Boolean)
            .join(' · ');

    if (exchanges.length === 0) {
      // Pure monologue/standalone my turn inside chunk
      const myOnly = chunkTurns
        .filter((t) => t.isMe)
        .map((t) => t.lines.slice(0, 4).join(' / ').trim())
        .filter(Boolean)
        .join(' / ');
      if (myOnly.length >= 10) {
        const prefix = tierTag ? `[${tierTag}] ` : '';
        standaloneExcerpts.push({
          text: `${prefix}[${target}]: ${myOnly.slice(0, 240)}`,
          progress: chunkProgress,
        });
      }
      return;
    }

    const pairsInChunk: ToneConversationPair[] = exchanges.map((ex, eIdx) => {
      // Carry preceding turns inside this chunk so AI sees the organic multi-turn flow
      const prevSlice = exchanges.slice(Math.max(0, eIdx - 3), eIdx);
      const contextStr =
        prevSlice.length > 0
          ? prevSlice
              .map(
                (prevEx) =>
                  `상대: ${prevEx.incoming}\n나: ${prevEx.reply.replace(/\n+/g, ' / ')}`
              )
              .join('\n')
              .slice(-650)
          : undefined;

      return {
        id: `pair_imp_${cIdx}_${eIdx}_${chunkSeed}`,
        incoming: ex.incoming,
        reply: ex.reply,
        ...(contextStr ? { context: contextStr } : {}),
        ...(exchanges.length >= 2 ? { chunkId } : {}),
        recencyScore: ex.recencyScore,
        ...(ex.sentDate ? { sentDate: ex.sentDate } : {}),
      };
    });

    // Build holistic Conversation Chunk excerpt for AI Memory + Style extraction
    let excerptText = '';
    if (exchanges.length >= 2) {
      const header = `[${tierTag ? `${tierTag} | ` : ''}${exchanges.length}턴 유기적 대화 청크]`;
      const otherBundle = exchanges.map((ex) => ex.incoming).join(' / ').slice(0, 380);
      const myBundle = exchanges
        .map((ex) => ex.reply.replace(/\n+/g, ' '))
        .join(' / ')
        .slice(0, 380);
      const turnThread = exchanges
        .map(
          (ex) => `상대: ${ex.incoming}\n나: ${ex.reply.replace(/\n+/g, ' / ')}`
        )
        .join('\n')
        .slice(0, 720);
      excerptText = `${header}\n상대 발화 묶음: ${otherBundle}\n내 발화 묶음: ${myBundle}\n${turnThread}`;
    } else {
      const only = exchanges[0];
      const prefix = tierTag ? `[${tierTag}] ` : '';
      excerptText = `${prefix}상대: ${only.incoming.slice(0, 180)} → [${target}]: ${only.reply
        .replace(/\n+/g, ' / ')
        .slice(0, 220)}`;
    }

    const dedupKey = exchanges.map((ex) => `${ex.incoming}::${ex.reply}`).join('||');
    builtChunks.push({
      chunkId,
      pairs: pairsInChunk,
      excerpt: excerptText.slice(0, 1150),
      progress: chunkProgress,
      dedupKey,
    });
  });

  const totalChars = myMessagesWithMeta.reduce((acc, m) => acc + m.text.length, 0);
  const recentMsgs = myMessagesWithMeta.filter((m) => m.progress >= 0.7);
  const recentAvgLength =
    recentMsgs.length > 0
      ? Math.round(
          (recentMsgs.reduce((acc, m) => acc + m.text.length, 0) / recentMsgs.length) * 10
        ) / 10
      : Math.round((totalChars / myMessagesWithMeta.length) * 10) / 10;
  const kkCount = myMessagesWithMeta.filter((m) => /ㅋ{1,}/.test(m.text)).length;
  const gDashCount = myMessagesWithMeta.filter((m) => m.text.includes('ㄱ-')).length;

  // Deduplicate sample messages keeping the latest occurrence's progress/weight
  const sampleLatestMap = new Map<string, { text: string; progress: number }>();
  const filteredSamplesAll = myMessagesWithMeta.filter(
    (m) => m.text.length >= 3 && m.text.length <= 80
  );
  const sampleSource = filteredSamplesAll.length >= 10 ? filteredSamplesAll : myMessagesWithMeta;
  for (const m of sampleSource) {
    sampleLatestMap.set(m.text, { text: m.text, progress: m.progress });
  }
  const sampledSamplesMeta = sampleWithRecencyBias(
    Array.from(sampleLatestMap.values()),
    150,
    recencyMode
  ).sort((a, b) => b.progress - a.progress);

  const uniqueSamples = sampledSamplesMeta.map((s) => s.text);
  const sampleWeights = sampledSamplesMeta.map((s) =>
    computeRecencyScore(s.progress, recencyMode)
  );

  // Deduplicate whole chunks keeping the latest occurrence
  const chunkDedupMap = new Map<string, BuiltChunk>();
  for (const ch of builtChunks) {
    chunkDedupMap.set(ch.dedupKey, ch);
  }
  const uniqueChunks = Array.from(chunkDedupMap.values());

  // Sample whole chunks with recency bias, then unpack in newest-chunk-first order (keeping intra-chunk turn order!)
  const sampledChunks = sampleWithRecencyBias(uniqueChunks, 500, recencyMode).sort(
    (a, b) => b.progress - a.progress
  );

  const finalPairs: ToneConversationPair[] = [];
  let pickedRecentPairs = 0;
  let pickedChunkCount = 0;
  for (const ch of sampledChunks) {
    if (finalPairs.length + ch.pairs.length > 800 && finalPairs.length > 0) {
      continue;
    }
    pickedChunkCount++;
    for (const p of ch.pairs) {
      finalPairs.push(p);
    }
    if (ch.progress >= 0.7) {
      pickedRecentPairs += ch.pairs.length;
    }
    if (finalPairs.length >= 800) break;
  }

  const recentSharePct =
    finalPairs.length > 0 ? Math.round((pickedRecentPairs / finalPairs.length) * 100) : 0;

  // Build holistic excerpts prioritizing multi-turn chunks
  const allExcerptItems = [
    ...uniqueChunks.map((ch) => ({ text: ch.excerpt, progress: ch.progress })),
    ...standaloneExcerpts,
  ];
  const finalExcerpts = sampleWithRecencyBias(allExcerptItems, 140, recencyMode)
    .sort((a, b) => b.progress - a.progress)
    .map((e) => e.text);

  const stats: ExtractedKakaoStats = {
    totalMyMessages: myMessagesWithMeta.length,
    chunkCount: pickedChunkCount,
    avgLength: Math.round((totalChars / myMessagesWithMeta.length) * 10) / 10,
    recentAvgLength,
    multiBubblePct: myTurnCount > 0 ? Math.round((multiBubbleTurns / myTurnCount) * 100) : 0,
    kkPct: Math.round((kkCount / myMessagesWithMeta.length) * 100),
    gDashPct: Math.round((gDashCount / myMessagesWithMeta.length) * 100),
    skippedBotPoliteCount,
    dateRangeLabel,
    recentSharePct,
    recencyMode,
  };

  return {
    samples: uniqueSamples,
    sampleWeights,
    pairs: finalPairs,
    excerpts: finalExcerpts,
    stats,
  };
}

export const ToneLearningView: React.FC<ToneLearningViewProps> = ({
  tones,
  rooms,
  memories,
  onSaveTone,
  onDeleteTone,
  onApplyAllRooms,
  onCreateMemory,
  onUpdateMemory,
  onDeleteMemory,
  onMemoriesUpdated,
}) => {
  const [subView, setSubView] = useState<'tone' | 'memory'>('tone');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('내 평소 말투');
  const [description, setDescription] = useState('');
  const [samplesText, setSamplesText] = useState('');
  const [sampleWeights, setSampleWeights] = useState<number[]>([]);
  const [recencyMode, setRecencyMode] = useState<RecencyWeightMode>('balanced');
  const [conversationPairs, setConversationPairs] = useState<ToneConversationPair[]>([]);
  const [styleSummary, setStyleSummary] = useState('');
  const [suggestedStyleFromTxt, setSuggestedStyleFromTxt] = useState<string | null>(null);
  const [settings, setSettings] = useState<ToneSettings>({ ...DEFAULT_TONE_SETTINGS });
  const [isDefault, setIsDefault] = useState(true);
  const [traits, setTraits] = useState<AnalyzedTraits | null>(null);

  const [newPairIncoming, setNewPairIncoming] = useState('');
  const [newPairReply, setNewPairReply] = useState('');

  const [showImportHelper, setShowImportHelper] = useState(false);
  const [importSpeaker, setImportSpeaker] = useState('');
  const [importRawText, setImportRawText] = useState('');
  const [detectedSpeakers, setDetectedSpeakers] = useState<Array<{ name: string; count: number }>>(
    []
  );
  const [uploadedFileMeta, setUploadedFileMeta] = useState<{
    name: string;
    chars: number;
  } | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [extractedStats, setExtractedStats] = useState<ExtractedKakaoStats | null>(null);
  const [extractingMemory, setExtractingMemory] = useState(false);
  const [importMemoryScope, setImportMemoryScope] = useState<string>('global');
  const [importScopeMode, setImportScopeMode] = useState<'split_relationship' | 'room_only'>(
    'split_relationship'
  );

  const [analyzing, setAnalyzing] = useState(false);
  const [refining, setRefining] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [previewIncoming, setPreviewIncoming] = useState('이거 개재밌지않나?');
  const [previewSituation, setPreviewSituation] = useState('');
  const [previewSplit, setPreviewSplit] = useState(true);
  const [previewTurns, setPreviewTurns] = useState<PreviewTurn[]>([]);
  const [previewing, setPreviewing] = useState(false);

  const [correctingTurnId, setCorrectingTurnId] = useState<string | null>(null);
  const [correctionText, setCorrectionText] = useState('');

  // Long-term memory management state
  const [memFilterCategory, setMemFilterCategory] = useState<'all' | MemoryCategory>('all');
  const [memFilterScope, setMemFilterScope] = useState<string>('all');
  const [memCategory, setMemCategory] = useState<MemoryCategory>('identity');
  const [memScope, setMemScope] = useState<string>('global');
  const [memTitle, setMemTitle] = useState('');
  const [memFact, setMemFact] = useState('');
  const [memKeywords, setMemKeywords] = useState('');
  const [savingMem, setSavingMem] = useState(false);
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editMemTitle, setEditMemTitle] = useState('');
  const [editMemFact, setEditMemFact] = useState('');
  const [editMemKeywords, setEditMemKeywords] = useState('');
  const [editMemCategory, setEditMemCategory] = useState<MemoryCategory>('identity');
  const [editMemScope, setEditMemScope] = useState<string>('global');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fullImportTextRef = useRef<string>('');

  useEffect(() => {
    if (tones.length > 0 && editingId === null) {
      const first = tones.find((t) => t.isDefault) || tones[0];
      loadProfileIntoForm(first);
    }
  }, [tones.length]);

  const loadProfileIntoForm = (profile: ToneProfile) => {
    setEditingId(profile.id);
    setName(profile.name);
    setDescription(profile.description);
    setSamplesText(profile.sampleMessages.join('\n'));
    setSampleWeights(profile.sampleWeights ?? []);
    setRecencyMode(profile.recencyMode ?? 'balanced');
    setConversationPairs(profile.conversationPairs || []);
    setStyleSummary(profile.styleSummary);
    setSettings({ ...DEFAULT_TONE_SETTINGS, ...(profile.settings ?? {}) });
    setIsDefault(profile.isDefault);
    setTraits(null);
    setExtractedStats(null);
    setError(null);
    setNotice(null);
    setPreviewTurns([]);
    setCorrectingTurnId(null);
  };

  const resetToNewProfile = () => {
    setEditingId('__new__');
    setName('');
    setDescription('');
    setSamplesText('');
    setSampleWeights([]);
    setRecencyMode('balanced');
    setConversationPairs([]);
    setStyleSummary('');
    setSettings({ ...DEFAULT_TONE_SETTINGS });
    setIsDefault(tones.length === 0);
    setTraits(null);
    setExtractedStats(null);
    setError(null);
    setNotice(null);
    setPreviewTurns([]);
    setCorrectingTurnId(null);
  };

  const sampleList = useMemo(
    () =>
      samplesText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 150),
    [samplesText]
  );

  const effectiveSampleWeights = useMemo(() => {
    if (sampleWeights.length === sampleList.length && sampleList.length > 0) {
      return sampleWeights;
    }
    return undefined;
  }, [sampleWeights, sampleList.length]);

  const groupedDisplayPairs = useMemo(() => {
    type DisplayItem =
      | { type: 'chunk'; key: string; chunkId: string; pairs: ToneConversationPair[] }
      | { type: 'single'; key: string; pair: ToneConversationPair };

    const items: DisplayItem[] = [];
    const chunkIndexMap = new Map<string, number>();

    for (const pair of conversationPairs) {
      const cid = pair.chunkId?.trim();
      if (cid) {
        const existingIdx = chunkIndexMap.get(cid);
        if (existingIdx !== undefined) {
          const item = items[existingIdx];
          if (item.type === 'chunk') {
            item.pairs.push(pair);
            continue;
          }
        }
        chunkIndexMap.set(cid, items.length);
        items.push({ type: 'chunk', key: `chunk_${cid}`, chunkId: cid, pairs: [pair] });
      } else {
        items.push({ type: 'single', key: pair.id, pair });
      }
    }

    return items.map((it) => {
      if (it.type === 'chunk' && it.pairs.length === 1) {
        return { type: 'single' as const, key: it.pairs[0].id, pair: it.pairs[0] };
      }
      return it;
    });
  }, [conversationPairs]);

  const handleAnalyze = async () => {
    if (sampleList.length < 2 && conversationPairs.length < 2) {
      setError('말투를 분석하려면 본인 카톡 문장 또는 대화 쌍을 최소 2개 이상 입력해 주세요.');
      return;
    }
    setAnalyzing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch('api/tones/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || '내 말투',
          sampleMessages: sampleList,
          sampleWeights: effectiveSampleWeights,
          recencyMode,
          conversationPairs,
          userNotes: description.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '말투 분석에 실패했습니다.');
      }
      setStyleSummary(data.styleSummary || '');
      setTraits(data.traits || null);
      setNotice(
        recencyMode === 'uniform'
          ? 'AI가 실제 문장과 대화 맥락을 분석해 균형 잡힌 말투 지침을 생성했습니다.'
          : 'AI가 최신 대화 가중치를 우선 반영해 현재 말투에 가까운 지침을 생성했습니다.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '분석 중 오류가 발생했습니다.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleRefineProfile = async () => {
    if (!styleSummary.trim() && sampleList.length === 0 && conversationPairs.length === 0) {
      setError('다듬을 말투 지침이나 문장 예시를 먼저 입력해 주세요.');
      return;
    }
    setRefining(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch('api/tones/refine', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || '내 말투',
          styleSummary: styleSummary.trim(),
          sampleMessages: sampleList,
          sampleWeights: effectiveSampleWeights,
          conversationPairs,
          settings,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '말투 지침 다듬기에 실패했습니다.');
      }
      setStyleSummary(data.refinedStyleSummary || styleSummary);
      const suggested = Array.isArray(data.suggestedPairs)
        ? (data.suggestedPairs as ToneConversationPair[])
        : [];
      if (suggested.length > 0) {
        setConversationPairs((prev) => {
          const existingKeys = new Set(prev.map((p) => `${p.incoming}::${p.reply}`));
          const additions = suggested.filter(
            (p) => !existingKeys.has(`${p.incoming}::${p.reply}`)
          );
          return [...prev, ...additions].slice(0, 1000);
        });
      }
      setNotice(
        `반복·욕설·줄바꿈 과적을 완화해 지침을 최적화하고, 상황별 대화 쌍 예시 ${suggested.length}개를 추가했습니다. 저장 후 아래에서 연속 대화를 테스트해 보세요.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '지침 다듬기 중 오류가 발생했습니다.');
    } finally {
      setRefining(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('말투 프로필 이름을 입력해 주세요.');
      return;
    }
    if (sampleList.length === 0 && conversationPairs.length === 0 && !styleSummary.trim()) {
      setError('본인 카톡 예시 문장, 대화 쌍, 또는 AI 말투 지침을 입력해 주세요.');
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await onSaveTone({
        id: editingId && editingId !== '__new__' ? editingId : undefined,
        name: trimmedName,
        description: description.trim(),
        sampleMessages: sampleList,
        sampleWeights: effectiveSampleWeights ?? [],
        recencyMode,
        conversationPairs,
        styleSummary: styleSummary.trim(),
        settings,
        isDefault,
      });
      setEditingId(saved.id);
      setNotice(`"${saved.name}" 말투와 밸런스 설정이 저장되었습니다.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = async () => {
    const incoming = previewIncoming.trim();
    if (!incoming) return;
    if (sampleList.length === 0 && conversationPairs.length === 0 && !styleSummary.trim()) {
      setError('먼저 내 카톡 문장, 대화 쌍, 또는 말투 지침을 입력해 주세요.');
      return;
    }
    setPreviewing(true);
    setError(null);
    try {
      const recentTurns = previewTurns.slice(-6).map((t) => ({
        incoming: t.incoming,
        reply: t.replyText,
      }));
      const res = await apiFetch('api/tones/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim() || '내 말투',
          styleSummary: styleSummary.trim(),
          sampleMessages: sampleList,
          sampleWeights: effectiveSampleWeights,
          recencyMode,
          conversationPairs,
          settings,
          recentTurns,
          incomingText: incoming,
          situationHint: previewSituation.trim(),
          splitReplyEnabled: previewSplit,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '미리보기 생성에 실패했습니다.');
      const bubbles =
        Array.isArray(data.replyBubbles) && data.replyBubbles.length > 0
          ? (data.replyBubbles as string[])
          : [data.replyText || ''];
      const turn: PreviewTurn = {
        id: `turn_${Date.now()}`,
        incoming,
        bubbles,
        replyText: bubbles.join('\n'),
        insights: (data.insights as ReplyInsights | undefined) ?? null,
      };
      setPreviewTurns((prev) => [...prev, turn]);
      setPreviewIncoming('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '미리보기 중 오류가 발생했습니다.');
    } finally {
      setPreviewing(false);
    }
  };

  const handleAddManualPair = () => {
    const inc = newPairIncoming.trim();
    const rep = newPairReply.trim();
    if (!inc || !rep) return;
    setConversationPairs((prev) =>
      [
        {
          id: `pair_manual_${Date.now()}`,
          incoming: inc,
          reply: rep,
          recencyScore: 1,
          sentDate: new Date().toISOString().slice(0, 10),
        },
        ...prev,
      ].slice(0, 1000)
    );
    setNewPairIncoming('');
    setNewPairReply('');
  };

  const handleSaveCorrectionAsPair = (turn: PreviewTurn) => {
    const corrected = correctionText.trim();
    if (!corrected) return;
    setConversationPairs((prev) =>
      [
        {
          id: `pair_fix_${Date.now()}`,
          incoming: turn.incoming,
          reply: corrected,
          ...(turn.replyText.trim() && turn.replyText.trim() !== corrected
            ? { rejectedReply: turn.replyText.trim() }
            : {}),
          note: '교정 학습',
          recencyScore: 1,
          sentDate: new Date().toISOString().slice(0, 10),
        },
        ...prev,
      ].slice(0, 1000)
    );
    setPreviewTurns((prev) =>
      prev.map((t) =>
        t.id === turn.id
          ? {
              ...t,
              bubbles: corrected.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
              replyText: corrected,
            }
          : t
      )
    );
    setCorrectingTurnId(null);
    setCorrectionText('');
    setNotice('교정한 답장을 대화 예시 쌍에 추가했습니다. 저장 버튼을 누르면 프로필에 영구 반영됩니다.');
  };

  const getActiveKakaoSourceText = () => {
    if (uploadedFileMeta && fullImportTextRef.current) {
      return fullImportTextRef.current;
    }
    return importRawText;
  };

  const handleExtractFromKakaoExport = (includeMemoryWithAi = false) => {
    setImportStatus(null);
    setError(null);
    if (!importSpeaker.trim()) {
      setImportStatus('내 카카오톡 이름(예: 윤동환)을 입력하거나 아래 후보에서 선택해 주세요.');
      return;
    }
    const sourceText = getActiveKakaoSourceText();
    const { samples, sampleWeights: nextWeights, pairs, excerpts, stats } =
      extractKakaoDataForSpeaker(sourceText, importSpeaker, recencyMode);
    if (samples.length === 0 && pairs.length === 0) {
      setImportStatus(
        `"${importSpeaker.trim()}" 이름으로 보낸 메시지를 찾지 못했습니다. 이름 철자를 확인해 주세요.`
      );
      return;
    }

    // Prioritize newly extracted (recency-weighted) samples ahead of older manual lines while keeping unique
    const weightMap = new Map<string, number>();
    samples.forEach((s, idx) => {
      weightMap.set(s, nextWeights[idx] ?? 1);
    });
    sampleList.forEach((s, idx) => {
      if (!weightMap.has(s)) {
        weightMap.set(s, effectiveSampleWeights?.[idx] ?? 0.65);
      }
    });
    const mergedEntries = Array.from(weightMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 150);
    setSamplesText(mergedEntries.map(([text]) => text).join('\n'));
    setSampleWeights(mergedEntries.map(([, w]) => w));

    setConversationPairs((prev) => {
      // Keep user-edited/manual pairs intact, merge imported chunks preserving chronological order inside each chunk
      const preservedManual = prev.filter(
        (p) => p.note === '교정 학습' || p.note === '승인 수정 학습' || p.id.startsWith('pair_manual_')
      );
      const previousImported = prev.filter(
        (p) =>
          p.note !== '교정 학습' &&
          p.note !== '승인 수정 학습' &&
          !p.id.startsWith('pair_manual_') &&
          !p.id.startsWith('pair_imp_')
      );
      const map = new Map<string, ToneConversationPair>();
      for (const p of [...preservedManual, ...pairs, ...previousImported]) {
        const key = `${p.incoming}::${p.reply}`;
        if (!map.has(key)) {
          map.set(key, p);
        }
      }
      const combined = Array.from(map.values());
      const chunkMaxScore = new Map<string, number>();
      combined.forEach((p, idx) => {
        const gid = p.chunkId?.trim() || `single_${idx}`;
        const cur = chunkMaxScore.get(gid) ?? 0;
        const sc = p.recencyScore ?? 0.5;
        if (sc > cur) chunkMaxScore.set(gid, sc);
      });

      return combined
        .map((p, idx) => ({
          p,
          idx,
          pin:
            p.note === '교정 학습' || p.note === '승인 수정 학습' || p.id.startsWith('pair_manual_')
              ? 1
              : 0,
          groupScore: chunkMaxScore.get(p.chunkId?.trim() || `single_${idx}`) ?? 0.5,
        }))
        .sort((a, b) => {
          if (a.pin !== b.pin) return b.pin - a.pin;
          if (b.groupScore !== a.groupScore) return b.groupScore - a.groupScore;
          return a.idx - b.idx;
        })
        .map((x) => x.p)
        .slice(0, 1000);
    });

    setExtractedStats(stats);
    const botNote =
      stats && stats.skippedBotPoliteCount > 0
        ? ` (초기 봇 테스트성 존댓말 ${stats.skippedBotPoliteCount}건 자동 제외)`
        : '';
    const recencyLabel =
      recencyMode === 'recent_focus'
        ? `최신 집중 (${stats?.recentSharePct ?? 0}% 최신 구간)`
        : recencyMode === 'balanced'
          ? `최신 가중 (${stats?.recentSharePct ?? 0}% 최신 구간)`
          : '전체 균등';
    setImportStatus(
      `[${recencyLabel}] ${stats?.chunkCount ?? 0}개 유기적 대화 청크(대화쌍 ${pairs.length}턴)와 내 문장 ${samples.length}개를 추출했습니다${botNote}.`
    );

    if (includeMemoryWithAi && excerpts.length >= 3) {
      void runMemoryAndCuratedExtraction(importSpeaker.trim(), excerpts, stats);
    }
  };

  const runMemoryAndCuratedExtraction = async (
    speakerName: string,
    excerpts: string[],
    stats: ExtractedKakaoStats | null
  ) => {
    setExtractingMemory(true);
    setError(null);
    setNotice(null);
    try {
      const styleHint = stats
        ? `총 ${stats.totalMyMessages}건 분석${stats.dateRangeLabel ? ` (${stats.dateRangeLabel})` : ''}: 전체 평균 ${stats.avgLength}자 / 최신 구간 평균 ${stats.recentAvgLength}자, 연속 말풍선 ${stats.multiBubblePct}%, ㅋㅋ 비율 ${stats.kkPct}%, ㄱ- 비율 ${stats.gDashPct}%`
        : '';
      const res = await apiFetch('api/memories/extract-kakao', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          speakerName,
          excerpts,
          styleHint,
          recencyMode,
          scope: importMemoryScope,
          scopeMode: importScopeMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '카톡 대화에서 내 정보 추출에 실패했습니다.');
      }

      if (Array.isArray(data.allMemories)) {
        onMemoriesUpdated(data.allMemories as PersonaMemory[]);
      }

      const curated = Array.isArray(data.curatedPairs)
        ? (data.curatedPairs as ToneConversationPair[])
        : [];
      if (curated.length > 0) {
        const todayIso = new Date().toISOString().slice(0, 10);
        setConversationPairs((prev) => {
          const existingKeys = new Set(prev.map((p) => `${p.incoming}::${p.reply}`));
          const additions = curated
            .filter((p) => !existingKeys.has(`${p.incoming}::${p.reply}`))
            .map((p) => ({
              ...p,
              recencyScore: 0.95,
              sentDate: todayIso,
            }));
          return [...additions, ...prev].slice(0, 1000);
        });
      }

      if (typeof data.styleSummary === 'string' && data.styleSummary.trim()) {
        if (!styleSummary.trim()) {
          setStyleSummary(data.styleSummary.trim());
        } else {
          setSuggestedStyleFromTxt(data.styleSummary.trim());
        }
      }

      setNotice(
        `카톡 전체 내역에서 최신 대화 가중을 반영해 장기 기억 ${data.inserted ?? 0}건 추가(업데이트 ${data.updated ?? 0}건) 및 AI 정제 대화 쌍 ${curated.length}개를 반영했습니다.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '내 정보 추출 중 오류가 발생했습니다.');
    } finally {
      setExtractingMemory(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    fullImportTextRef.current = text;
    setUploadedFileMeta({ name: file.name, chars: text.length });
    if (text.length <= 60_000) {
      setImportRawText(text);
    } else {
      setImportRawText(
        `${text.slice(0, 8_000)}\n\n... (전체 ${text.length.toLocaleString()}자 메모리에 로드 완료 — 위 화자 이름 선택 후 추출 버튼을 누르면 파일 전체에서 학습합니다)`
      );
    }
    const speakers = detectSpeakersFromKakaoText(text);
    setDetectedSpeakers(speakers);
    if (!importSpeaker.trim() && speakers.length > 0) {
      setImportSpeaker(speakers[0].name);
    }
    setShowImportHelper(true);
    setImportStatus(
      `"${file.name}" (${text.length.toLocaleString()}자) 불러오기 완료. 본인 카톡 이름을 고른 뒤 추출 버튼을 누르세요.`
    );
    e.target.value = '';
  };

  const handleAddMemorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memTitle.trim() || !memFact.trim()) return;
    setSavingMem(true);
    setError(null);
    try {
      const keywords = memKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
      await onCreateMemory({
        category: memCategory,
        scope: memScope,
        title: memTitle.trim(),
        fact: memFact.trim(),
        keywords,
      });
      setMemTitle('');
      setMemFact('');
      setMemKeywords('');
      setNotice('새 장기 기억이 영구 저장되었습니다.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '기억 저장에 실패했습니다.');
    } finally {
      setSavingMem(false);
    }
  };

  const handleSaveEditMemory = async (id: string) => {
    if (!editMemTitle.trim() || !editMemFact.trim()) return;
    setError(null);
    try {
      await onUpdateMemory(id, {
        category: editMemCategory,
        scope: editMemScope,
        title: editMemTitle.trim(),
        fact: editMemFact.trim(),
        keywords: editMemKeywords
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
      });
      setEditingMemId(null);
      setNotice('장기 기억이 수정되었습니다.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '기억 수정에 실패했습니다.');
    }
  };

  const filteredMemories = useMemo(
    () =>
      memories.filter((m) => {
        const catOk = memFilterCategory === 'all' || m.category === memFilterCategory;
        const scopeOk = memFilterScope === 'all' || m.scope === memFilterScope;
        return catOk && scopeOk;
      }),
    [memories, memFilterCategory, memFilterScope]
  );

  const handleApplyAll = async (profile: ToneProfile) => {
    setApplyingId(profile.id);
    setError(null);
    setNotice(null);
    try {
      const count = await onApplyAllRooms(profile.id);
      setNotice(
        `"${profile.name}" 말투를 기본 말투로 설정하고 기존 대화방 ${count}개에 모두 적용했습니다.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '일괄 적용에 실패했습니다.');
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header + Sub-View Switcher */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            내 말투 &amp; 나에 대한 장기 기억 학습
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            카톡 대화 쌍(Few-Shot)으로 말투를 복제하고, 나에 대한 사실·취향·관계를 DB에 영구 저장해 대화마다 자동 반영합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setSubView('tone')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                subView === 'tone'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              말투 복제 · 대화쌍 ({tones.length})
            </button>
            <button
              type="button"
              onClick={() => setSubView('memory')}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                subView === 'memory'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Brain className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
              <span>나에 대한 장기 기억 ({memories.length})</span>
            </button>
          </div>

          {subView === 'tone' && (
            <button
              type="button"
              onClick={resetToNewProfile}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>새 말투 추가</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {subView === 'memory' ? (
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Left: Add New Persistent Self Memory */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 lg:col-span-5">
            <div className="border-b border-slate-200 pb-4">
              <div className="flex items-center gap-2">
                <Brain className="h-4 w-4 text-amber-700" aria-hidden="true" />
                <h2 className="text-base font-bold text-slate-900">
                  나에 대한 장기 기억 등록
                </h2>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                최근 대화 기억 윈도우(단기 기억)가 초기화되거나 넘어가도 여기에 저장된 내 정보·취미·친구 관계는 SQLite DB에 남아 답장 시 자동으로 꺼내 씁니다.
              </p>
            </div>

            <form onSubmit={handleAddMemorySubmit} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    분류
                  </label>
                  <select
                    value={memCategory}
                    onChange={(e) => setMemCategory(e.target.value as MemoryCategory)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    {Object.entries(MEMORY_CATEGORY_META).map(([k, meta]) => (
                      <option key={k} value={k}>
                        {meta.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    적용 범위
                  </label>
                  <select
                    value={memScope}
                    onChange={(e) => setMemScope(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="global">모든 대화방 공통</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.displayName} 전용
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  기억 제목
                </label>
                <input
                  type="text"
                  value={memTitle}
                  onChange={(e) => setMemTitle(e.target.value)}
                  placeholder="예: 롤 주 포지션, 응원 야구팀, 최근 근황"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  실제 사실 (AI가 참고할 1~2문장)
                </label>
                <textarea
                  rows={3}
                  value={memFact}
                  onChange={(e) => setMemFact(e.target.value)}
                  placeholder="예: 롤 정글 유저(렝가, 니달리, 카직스, 키아나 위주)이며 야구는 삼성 라이온즈 팬임."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs leading-relaxed text-slate-900 focus:border-slate-900 focus:outline-none"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  호출 키워드 (쉼표 구분, 선택)
                </label>
                <input
                  type="text"
                  value={memKeywords}
                  onChange={(e) => setMemKeywords(e.target.value)}
                  placeholder="예: 롤, 정글, 렝가, 티어"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={savingMem || !memTitle.trim() || !memFact.trim()}
                className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingMem ? '저장 중...' : '장기 기억에 영구 저장'}
              </button>
            </form>

            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3.5 text-xs leading-relaxed text-amber-950">
              <strong>자동 학습 팁:</strong> 말투 학습 탭에서 카톡 내보내기 <span className="font-mono">.txt</span> 파일을 올려 <strong>&lsquo;말투 + 장기 기억 함께 추출&rsquo;</strong>을 누르거나, 웹 시뮬레이터 오른쪽 패널의 <strong>&lsquo;장기 기억 저장&rsquo;</strong>을 누르면 Gemini가 대화에서 내 정보를 자동으로 뽑아 여기에 쌓아 줍니다.
            </div>
          </section>

          {/* Right: Stored Persistent Memories List */}
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  저장된 나에 대한 장기 기억 ({filteredMemories.length})
                </h2>
                <p className="text-xs text-slate-500">
                  현재 대화와 의미·키워드가 직접 맞닿은 기억만 최대 3건까지 엄격히 주입하며, 무관한 일상 대화엔 0건으로 건너뜁니다.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={memFilterScope}
                  onChange={(e) => setMemFilterScope(e.target.value)}
                  aria-label="대화방 범위 필터"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800"
                >
                  <option value="all">모든 방 범위 ({memories.length})</option>
                  <option value="global">
                    전체 공통 ({memories.filter((m) => m.scope === 'global').length})
                  </option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.displayName} 전용 ({memories.filter((m) => m.scope === r.id).length})
                    </option>
                  ))}
                </select>
                <select
                  value={memFilterCategory}
                  onChange={(e) =>
                    setMemFilterCategory(e.target.value as 'all' | MemoryCategory)
                  }
                  aria-label="기억 분류 필터"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800"
                >
                  <option value="all">전체 분류 ({memories.length})</option>
                  {Object.entries(MEMORY_CATEGORY_META).map(([k, meta]) => (
                    <option key={k} value={k}>
                      {meta.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {filteredMemories.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 px-6 py-12 text-center">
                <p className="text-sm font-semibold text-slate-900">
                  아직 저장된 장기 기억이 없습니다.
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  말투 학습 화면에서 카톡 내보내기(.txt)를 업로드해 &lsquo;말투 + 장기 기억 함께 추출&rsquo;을 눌러 보세요.
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {filteredMemories.map((mem) => {
                  const catMeta = MEMORY_CATEGORY_META[mem.category];
                  const roomLabel =
                    mem.scope === 'global'
                      ? '전체 공통'
                      : rooms.find((r) => r.id === mem.scope)?.displayName || '특정 방';
                  const sourceLabel =
                    mem.source === 'kakao_extract'
                      ? '카톡 .txt 추출'
                      : mem.source === 'chat_learned'
                        ? '대화 자동 학습'
                        : '직접 입력';

                  return (
                    <li
                      key={mem.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/50 p-4"
                    >
                      {editingMemId === mem.id ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <select
                              value={editMemCategory}
                              onChange={(e) =>
                                setEditMemCategory(e.target.value as MemoryCategory)
                              }
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                            >
                              {Object.entries(MEMORY_CATEGORY_META).map(([k, meta]) => (
                                <option key={k} value={k}>
                                  {meta.label}
                                </option>
                              ))}
                            </select>
                            <select
                              value={editMemScope}
                              onChange={(e) => setEditMemScope(e.target.value)}
                              aria-label="기억 적용 범위"
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                            >
                              <option value="global">모든 대화방 공통</option>
                              {rooms.map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.displayName} 전용
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={editMemTitle}
                              onChange={(e) => setEditMemTitle(e.target.value)}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold"
                            />
                          </div>
                          <textarea
                            rows={2}
                            value={editMemFact}
                            onChange={(e) => setEditMemFact(e.target.value)}
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                          />
                          <input
                            type="text"
                            value={editMemKeywords}
                            onChange={(e) => setEditMemKeywords(e.target.value)}
                            placeholder="키워드 (쉼표 구분)"
                            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingMemId(null)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700"
                            >
                              <X className="h-3 w-3" />
                              <span>취소</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEditMemory(mem.id)}
                              className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold text-white"
                            >
                              <Save className="h-3 w-3" />
                              <span>저장</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                              <span className="font-semibold text-amber-800">
                                {catMeta.label}
                              </span>
                              <span>·</span>
                              <span>{roomLabel}</span>
                              <span>·</span>
                              <span>{sourceLabel}</span>
                            </div>
                            <h3 className="text-sm font-bold text-slate-900">
                              {mem.title}
                            </h3>
                            <p className="text-xs leading-relaxed text-slate-700">
                              {mem.fact}
                            </p>
                            {mem.keywords.length > 0 && (
                              <p className="pt-0.5 text-[11px] text-slate-500">
                                키워드: {mem.keywords.join(', ')}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMemId(mem.id);
                                setEditMemCategory(mem.category);
                                setEditMemScope(mem.scope || 'global');
                                setEditMemTitle(mem.title);
                                setEditMemFact(mem.fact);
                                setEditMemKeywords(mem.keywords.join(', '));
                              }}
                              title="수정"
                              className="rounded p-1.5 text-slate-400 hover:bg-white hover:text-slate-800"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteMemory(mem.id)}
                              title="삭제"
                              className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      ) : (
        <>

      {/* Saved Tone Profiles Strip */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            저장된 말투 프로필 ({tones.length})
          </h2>
          <span className="text-xs text-slate-500">
            대화방 설정에서 방마다 다른 말투를 연결하거나 전체 대화방에 일괄 적용할 수 있습니다.
          </span>
        </div>

        {tones.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-8 text-center">
            <p className="text-sm font-semibold text-slate-900">
              아직 학습된 내 말투 프로필이 없습니다.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              카톡 대화 내보내기(.txt)에서 [상대 말 → 내 답장] 대화 쌍을 추출하거나, 아래에서 말투 지침을 입력해 보세요.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {tones.map((tone) => {
              const isSelected = editingId === tone.id;
              const pairCount = tone.conversationPairs?.length ?? 0;
              return (
                <article
                  key={tone.id}
                  className={`flex flex-col justify-between rounded-xl border bg-white p-5 transition-colors ${
                    isSelected ? 'border-slate-900' : 'border-slate-200'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => loadProfileIntoForm(tone)}
                        className="text-left min-w-0 flex-1"
                      >
                        <h3 className="text-sm font-bold text-slate-900 truncate">
                          {tone.name}
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                          {tone.isDefault ? '기본 · ' : ''}
                          대화쌍 {pairCount}개 · 문장 {tone.sampleMessages.length}개
                          {tone.recencyMode === 'recent_focus'
                            ? ' · 최신 집중'
                            : tone.recencyMode === 'uniform'
                              ? ' · 전체 균등'
                              : ' · 최신 가중'}
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeleteTone(tone.id)}
                        title="말투 삭제"
                        className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <p className="line-clamp-2 text-xs leading-relaxed text-slate-600">
                      {tone.styleSummary || tone.sampleMessages.slice(0, 2).join(' / ')}
                    </p>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs">
                    <button
                      type="button"
                      onClick={() => loadProfileIntoForm(tone)}
                      className="font-semibold text-slate-700 hover:text-slate-900 hover:underline underline-offset-2"
                    >
                      {isSelected ? '편집 중' : '불러와서 수정'}
                    </button>

                    <button
                      type="button"
                      disabled={applyingId === tone.id || rooms.length === 0}
                      onClick={() => handleApplyAll(tone)}
                      className="inline-flex items-center gap-1 font-semibold text-slate-900 hover:underline underline-offset-2 disabled:opacity-40"
                    >
                      <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {applyingId === tone.id ? '적용 중...' : `모든 방(${rooms.length})에 적용`}
                      </span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* 2-Column Tone Training Studio */}
      <form onSubmit={handleSave} className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {/* Left: Sample Collection, Conversation Pairs & KakaoTalk Import */}
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
            <div className="flex items-center gap-2">
              <MessageSquareText className="h-4 w-4 text-slate-700" aria-hidden="true" />
              <h2 className="text-base font-bold text-slate-900">
                1단계 · 실제 카톡 대화 쌍 &amp; 문장 학습
              </h2>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,text/plain"
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>카톡 .txt 불러오기</span>
              </button>
              <button
                type="button"
                onClick={() => setShowImportHelper((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{showImportHelper ? '추출기 닫기' : '대화 내역에서 대화쌍 추출'}</span>
              </button>
            </div>
          </div>

          {showImportHelper && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800">
                  카톡 내보내기(.txt)에서 내 말투(대화쌍) + 나에 대한 장기 기억 추출
                </div>
                {uploadedFileMeta && (
                  <span className="font-mono text-[11px] text-slate-500">
                    {uploadedFileMeta.name} ({uploadedFileMeta.chars.toLocaleString()}자 전체 로드됨)
                  </span>
                )}
              </div>

              {detectedSpeakers.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-medium text-slate-500">대화 참여자 선택:</span>
                  {detectedSpeakers.map((sp) => (
                    <button
                      key={sp.name}
                      type="button"
                      onClick={() => setImportSpeaker(sp.name)}
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        importSpeaker.trim() === sp.name
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {sp.name} ({sp.count.toLocaleString()})
                    </button>
                  ))}
                </div>
              )}

              {/* Recency Weighting Selector */}
              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">
                    최신 대화 가중치 설정
                  </span>
                  <span className="text-[11px] text-slate-500">
                    최신 대화일수록 문장·대화쌍 추출 비중과 문체 지문·답장 우선순위를 높게 반영
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                  {RECENCY_MODE_OPTIONS.map((opt) => {
                    const active = recencyMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setRecencyMode(opt.id)}
                        className={`rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                          active
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <div className="text-[11px] font-semibold">{opt.label}</div>
                        <div
                          className={`text-[10px] ${
                            active ? 'text-slate-300' : 'text-slate-500'
                          }`}
                        >
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <div className="sm:col-span-6">
                  <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                    장기 기억 저장 방 범위
                  </label>
                  <select
                    value={importMemoryScope}
                    onChange={(e) => setImportMemoryScope(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                  >
                    <option value="global">모든 방 공통 (내 개인 정보로 저장)</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.displayName} 방에 연결
                      </option>
                    ))}
                  </select>
                </div>
                {importMemoryScope !== 'global' && (
                  <div className="sm:col-span-6">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      분리 방식
                    </label>
                    <select
                      value={importScopeMode}
                      onChange={(e) =>
                        setImportScopeMode(
                          e.target.value as 'split_relationship' | 'room_only'
                        )
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                    >
                      <option value="split_relationship">
                        개인 취향만 공통 · 관계/근황은 이 방 전용
                      </option>
                      <option value="room_only">
                        추출된 기억 모두 이 방 전용으로 분리 저장
                      </option>
                    </select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  value={importSpeaker}
                  onChange={(e) => setImportSpeaker(e.target.value)}
                  placeholder="내 카톡 이름 (예: 윤동환)"
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none sm:col-span-4"
                />
                <button
                  type="button"
                  disabled={extractingMemory}
                  onClick={() => handleExtractFromKakaoExport(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 sm:col-span-3 whitespace-nowrap"
                >
                  대화쌍만 추출
                </button>
                <button
                  type="button"
                  disabled={extractingMemory}
                  onClick={() => handleExtractFromKakaoExport(true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 sm:col-span-5 whitespace-nowrap"
                >
                  <Brain className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {extractingMemory ? 'AI 장기 기억 학습 중...' : '말투 + 장기 기억 함께 추출'}
                  </span>
                </button>
              </div>
              <textarea
                rows={3}
                value={importRawText}
                onChange={(e) => {
                  fullImportTextRef.current = '';
                  setUploadedFileMeta(null);
                  setImportRawText(e.target.value);
                }}
                placeholder="카톡 [대화 내용 내보내기] 텍스트를 그대로 붙여넣거나 위에서 .txt 파일을 올리세요."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              {importStatus && (
                <p className="text-xs font-medium text-slate-700">{importStatus}</p>
              )}
              {extractedStats && (
                <div className="space-y-2 pt-1">
                  {extractedStats.dateRangeLabel && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11px] text-slate-600">
                      <span>
                        감지된 대화 기간:{' '}
                        <strong className="font-mono text-slate-900">
                          {extractedStats.dateRangeLabel}
                        </strong>
                      </span>
                      <span className="font-mono text-slate-700">
                        최신 30% 구간 반영 비중: <strong>{extractedStats.recentSharePct}%</strong>
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500">추출 메시지 / 청크</div>
                      <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                        {extractedStats.totalMyMessages.toLocaleString()}건 · {extractedStats.chunkCount}청크
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500">전체 / 최신 평균 길이</div>
                      <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                        {extractedStats.avgLength}자 / {extractedStats.recentAvgLength}자
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500">연속 말풍선</div>
                      <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                        {extractedStats.multiBubblePct}%
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                      <div className="text-[10px] text-slate-500">ㅋㅋ / ㄱ- 비율</div>
                      <div className="font-mono text-xs font-bold text-slate-900 tabular-nums">
                        {extractedStats.kkPct}% / {extractedStats.gDashPct}%
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="tone-name" className="mb-1.5 block text-xs font-semibold text-slate-700">
                말투 프로필 이름
              </label>
              <input
                id="tone-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="예: 동환 평소 말투"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                required
              />
            </div>

            <div>
              <label htmlFor="tone-desc" className="mb-1.5 block text-xs font-semibold text-slate-700">
                말투 특징 메모 (선택)
              </label>
              <input
                id="tone-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="예: 무심한 친구 반말, 1~2줄 호흡"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Few-Shot Conversation Pairs */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-xs font-bold text-slate-900">
                  상황별 실제 대화 쌍 (상대 말 → 내 답장, Few-Shot 학습)
                </h3>
                <p className="text-[11px] text-slate-500">
                  프롬프트 규칙보다 훨씬 정확하게 말투를 재현합니다. 답장 시 현재 상황과 비슷한 대화 쌍을 자동으로 골라 참고합니다.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {conversationPairs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setConversationPairs([]);
                      setNotice('대화 쌍을 비웠습니다. 새로 추출하거나 변경 사항 저장을 눌러 주세요.');
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-red-50 hover:text-red-700 hover:border-red-200"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>대화쌍 비우기</span>
                  </button>
                )}
                <span className="font-mono text-xs tabular-nums text-slate-600">
                  {conversationPairs.length} / 1000쌍
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="text"
                value={newPairIncoming}
                onChange={(e) => setNewPairIncoming(e.target.value)}
                placeholder="상대방 말 (예: 오늘 저녁에 뭐 함?)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none sm:col-span-5"
              />
              <input
                type="text"
                value={newPairReply}
                onChange={(e) => setNewPairReply(e.target.value)}
                placeholder="내 실제 답장 (줄바꿈은 / 또는 \n)"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none sm:col-span-5"
              />
              <button
                type="button"
                onClick={handleAddManualPair}
                disabled={!newPairIncoming.trim() || !newPairReply.trim()}
                className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 sm:col-span-2 whitespace-nowrap"
              >
                쌍 추가
              </button>
            </div>

            {conversationPairs.length > 0 && (
              <ul className="max-h-64 space-y-2.5 overflow-y-auto pr-1">
                {groupedDisplayPairs.map((item) => {
                  if (item.type === 'chunk') {
                    const newestScore = Math.max(
                      ...item.pairs.map((p) => p.recencyScore ?? 0.5)
                    );
                    const chunkDate = item.pairs.find((p) => p.sentDate)?.sentDate;
                    const chunkBadge = chunkDate
                      ? `${chunkDate}${newestScore >= 0.7 ? ' · 최신' : ''}`
                      : newestScore >= 0.7
                        ? '최신 대화'
                        : null;

                    return (
                      <li
                        key={item.key}
                        className="rounded-lg border border-slate-300/80 bg-white px-3 py-2.5 text-xs space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-semibold text-slate-800">
                              대화 청크 · {item.pairs.length}턴 유기적 흐름
                            </span>
                            {chunkBadge && (
                              <span className="font-mono text-[10px] text-slate-400">
                                {chunkBadge}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setConversationPairs((prev) =>
                                prev.filter((p) => p.chunkId !== item.chunkId)
                              )
                            }
                            title="이 대화 청크 전체 삭제"
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-400 hover:bg-red-50 hover:text-red-600 shrink-0"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>청크 삭제</span>
                          </button>
                        </div>

                        <div className="space-y-1.5">
                          {item.pairs.map((turn) => (
                            <div
                              key={turn.id}
                              className="group flex items-start justify-between gap-2 rounded-md bg-slate-50/70 px-2.5 py-1.5"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="text-slate-600">
                                  <span className="font-semibold text-slate-700">상대:</span>{' '}
                                  {turn.incoming}
                                </div>
                                <div className="text-slate-900 whitespace-pre-wrap">
                                  <span className="font-semibold text-amber-700">나:</span>{' '}
                                  {turn.reply.replace(/\n+/g, ' / ')}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setConversationPairs((prev) =>
                                    prev.filter((p) => p.id !== turn.id)
                                  )
                                }
                                title="이 턴만 삭제"
                                className="rounded p-1 text-slate-300 opacity-60 hover:opacity-100 hover:bg-red-50 hover:text-red-600 shrink-0"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </li>
                    );
                  }

                  const pair = item.pair;
                  const weightLabel =
                    pair.note === '교정 학습' || pair.note === '승인 수정 학습'
                      ? `${pair.note} · 최우선`
                      : pair.sentDate
                        ? `${pair.sentDate}${
                            typeof pair.recencyScore === 'number' && pair.recencyScore >= 0.7
                              ? ' · 최신'
                              : ''
                          }`
                        : typeof pair.recencyScore === 'number' && pair.recencyScore >= 0.7
                          ? '최신 대화'
                          : null;
                  return (
                    <li
                      key={pair.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 text-slate-500">
                          <span className="truncate">
                            <span className="font-semibold text-slate-700">상대:</span> {pair.incoming}
                          </span>
                          {weightLabel && (
                            <span className="font-mono text-[10px] text-slate-400 shrink-0">
                              {weightLabel}
                            </span>
                          )}
                        </div>
                        <div className="text-slate-900 whitespace-pre-wrap">
                          <span className="font-semibold text-amber-700">나:</span>{' '}
                          {pair.reply.replace(/\n+/g, ' / ')}
                        </div>
                        {pair.rejectedReply && (
                          <div className="text-[11px] text-slate-400 line-through truncate">
                            피할 AI 표현: {pair.rejectedReply.replace(/\n+/g, ' / ')}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setConversationPairs((prev) => prev.filter((p) => p.id !== pair.id))
                        }
                        title="대화 쌍 삭제"
                        className="rounded p-1 text-slate-300 hover:bg-red-50 hover:text-red-600 shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label htmlFor="tone-samples" className="text-xs font-semibold text-slate-700">
                내가 실제로 보낸 카톡 문장 샘플 (한 줄에 하나씩)
              </label>
              <div className="flex items-center gap-2 shrink-0">
                {sampleList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSamplesText('');
                      setSampleWeights([]);
                      setExtractedStats(null);
                      setNotice('문장 샘플을 비웠습니다.');
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-red-50 hover:text-red-700 hover:border-red-200"
                  >
                    <span>샘플 비우기</span>
                  </button>
                )}
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {sampleList.length} / 150문장
                </span>
              </div>
            </div>
            <textarea
              id="tone-samples"
              rows={5}
              value={samplesText}
              onChange={(e) => {
                setSamplesText(e.target.value);
              }}
              placeholder={`카톡 .txt를 불러오거나 자주 쓰는 말투 문장을 적어주세요.\n예:\n근데 그건좀 아닌듯\nㅇㅇ 나 지금 나가는중\n하.. 이걸또해야되나`}
              className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-slate-900"
              />
              <span>새 대화방이 자동 등록될 때 이 말투를 기본 적용</span>
            </label>

            <button
              type="button"
              disabled={analyzing || (sampleList.length < 2 && conversationPairs.length < 2)}
              onClick={handleAnalyze}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-amber-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{analyzing ? 'AI 분석 중...' : 'AI로 내 말투 분석하기'}</span>
            </button>
          </div>
        </section>

        {/* Right: Tone Balance Guardrails, Style Guide & Multi-Turn Stress Test */}
        <aside className="space-y-6 lg:col-span-5">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-slate-700" aria-hidden="true" />
                <h2 className="text-base font-bold text-slate-900">
                  2단계 · 말투 밸런스 제어 &amp; 지침 최적화
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                같은 말 반복, 과한 욕설, 글자 쪼개기 줄바꿈을 제어합니다.
              </p>
            </div>

            {/* Balance Controls */}
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    욕설·비속어 강도
                  </label>
                  <select
                    value={settings.profanityLevel}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        profanityLevel: e.target.value as ProfanityLevel,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="none">사용 안 함</option>
                    <option value="mild">순하게 가끔 (권장)</option>
                    <option value="moderate">보통 (5% 이하)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    줄바꿈 호흡
                  </label>
                  <select
                    value={settings.splitLevel}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        splitLevel: e.target.value as SplitLevel,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="single">1줄로 답장</option>
                    <option value="moderate">적당히 1~2줄 (권장)</option>
                    <option value="frequent">자주 쪼개기 (2~3줄)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    ㄱ- · ㅋㅋ 빈도
                  </label>
                  <select
                    value={settings.emoticonCap}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        emoticonCap: e.target.value as EmoticonCap,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="low">절제 · 연속금지 (권장)</option>
                    <option value="normal">보통</option>
                    <option value="frequent">자주</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-slate-700">
                    손가락 오타·실수 허용
                  </label>
                  <select
                    value={settings.typoLevel}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        typoLevel: e.target.value as TypoLevel,
                      }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="none">사용 안 함</option>
                    <option value="subtle">가끔 손가락 오타 (권장)</option>
                    <option value="natural">자주 급한 타자 오타</option>
                  </select>
                </div>
              </div>

              {settings.typoLevel !== 'none' && (
                <p className="text-[11px] leading-relaxed text-slate-500">
                  모바일 2벌식 받침 흘림·쌍시옷 생략(예: &ldquo;답변했어요&rdquo; → &ldquo;답볂랫어요&rdquo;, &ldquo;했어&rdquo; → &ldquo;햇어&rdquo;)을 자연스럽게 섞습니다. 직장·격식 방이나 숫자·짧은 추임새에는 자동 제외됩니다.
                </p>
              )}

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={settings.antiRepetition}
                  onChange={(e) =>
                    setSettings((s) => ({ ...s, antiRepetition: e.target.checked }))
                  }
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                />
                <span>반복 방지 가드 켜기 (직전 답장 표현·&lsquo;ㄱ-&rsquo; 재사용 시 자동 재작성)</span>
              </label>
            </div>

            {traits && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-semibold text-slate-500">종결어미 패턴</div>
                  <div className="mt-1 text-xs text-slate-800">{traits.endingStyle}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-semibold text-slate-500">부호·추임새 습관</div>
                  <div className="mt-1 text-xs text-slate-800">{traits.punctuationHabit}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-semibold text-slate-500">문장 길이·호흡</div>
                  <div className="mt-1 text-xs text-slate-800">{traits.sentenceLength}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-semibold text-slate-500">어휘 분위기</div>
                  <div className="mt-1 text-xs text-slate-800">{traits.vocabularyTone}</div>
                </div>
                {traits.conversationFrame && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-3 sm:col-span-2">
                    <div className="text-[11px] font-semibold text-amber-800">
                      대화 전개 · 티키타카 틀 (청크 분석)
                    </div>
                    <div className="mt-1 text-xs leading-relaxed text-slate-800">
                      {traits.conversationFrame}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="style-summary" className="text-xs font-semibold text-slate-700">
                  AI 말투 복제 지침
                </label>
                <button
                  type="button"
                  disabled={refining}
                  onClick={handleRefineProfile}
                  className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-50"
                >
                  <Wand2 className="h-3 w-3" aria-hidden="true" />
                  <span>{refining ? '다듬는 중...' : '지침 다듬기 + 예시쌍 생성'}</span>
                </button>
              </div>
              {suggestedStyleFromTxt && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                  <span>방금 카톡 내역에서 분석한 새 말투 지침이 준비되었습니다.</span>
                  <button
                    type="button"
                    onClick={() => {
                      setStyleSummary(suggestedStyleFromTxt);
                      setSuggestedStyleFromTxt(null);
                    }}
                    className="rounded bg-amber-700 px-2 py-1 font-semibold text-white hover:bg-amber-800 shrink-0"
                  >
                    이 지침으로 덮어쓰기
                  </button>
                </div>
              )}
              <textarea
                id="style-summary"
                rows={6}
                value={styleSummary}
                onChange={(e) => setStyleSummary(e.target.value)}
                placeholder="말투 지침을 직접 적거나, 기존 지침을 붙여넣고 위 '지침 다듬기 + 예시쌍 생성'을 눌러 욕설·반복·줄바꿈 과적을 자동 교정하세요."
                className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
            >
              {saving
                ? '저장 중...'
                : editingId && editingId !== '__new__'
                  ? '변경된 내 말투 저장'
                  : '새 말투 프로필 저장'}
            </button>
          </div>

          {/* Multi-turn Stress Test & Correction Learning Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  연속 대화 테스트 &amp; 답장 교정 학습
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  여러 번 연달아 말 걸어도 같은 답장(&lsquo;지랄하네 ㄱ-&rsquo; 등)을 반복하지 않는지 테스트하고, 어색한 답장은 직접 고쳐 학습시키세요.
                </p>
              </div>
              {previewTurns.length > 0 && (
                <button
                  type="button"
                  onClick={() => setPreviewTurns([])}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 shrink-0"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>대화 비우기</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {PREVIEW_SAMPLES.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => setPreviewIncoming(sample)}
                  className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  {sample}
                </button>
              ))}
            </div>

            <div className="space-y-2">
              <input
                type="text"
                value={previewIncoming}
                onChange={(e) => setPreviewIncoming(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handlePreview();
                  }
                }}
                placeholder="상대방이 보낸 카톡 메시지"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <input
                type="text"
                value={previewSituation}
                onChange={(e) => setPreviewSituation(e.target.value)}
                placeholder="상황 힌트 (선택: 예 - 친구들이 단톡에서 장난칠 때)"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
              <label className="inline-flex cursor-pointer items-center gap-2 py-1 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={previewSplit}
                  onChange={(e) => setPreviewSplit(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                />
                <span>한 줄씩 나눠 연속 말풍선으로 테스트</span>
              </label>
              <button
                type="button"
                disabled={previewing || !previewIncoming.trim()}
                onClick={handlePreview}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-900 transition-colors hover:bg-slate-100 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{previewing ? '생성 중...' : '내 말투로 답장 테스트'}</span>
              </button>
            </div>

            {previewTurns.length > 0 && (
              <div className="max-h-96 space-y-3 overflow-y-auto rounded-xl bg-[#BACEE0]/35 p-4">
                {previewTurns.map((turn) => (
                  <div key={turn.id} className="space-y-1.5">
                    <div className="flex justify-start">
                      <div className="max-w-[85%] rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900">
                        {turn.incoming}
                      </div>
                    </div>
                    {turn.bubbles.map((bubble, idx) => (
                      <div key={idx} className="flex justify-end">
                        <div className="max-w-[85%] rounded-xl border border-amber-300/60 bg-[#FEE500] px-3 py-2 text-xs font-medium text-slate-900">
                          {bubble}
                        </div>
                      </div>
                    ))}

                    {turn.insights && (
                      <div className="rounded-lg border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-[11px] leading-snug text-slate-600">
                        <span className="font-semibold text-slate-800">뜻:</span>{' '}
                        {turn.insights.coreMeaning || turn.insights.situationAnalysis}
                        {turn.insights.candidateCount ? (
                          <>
                            {' '}
                            · <span className="font-semibold text-slate-800">채점:</span>{' '}
                            {turn.insights.candidateCount}후보 중{' '}
                            {turn.insights.selectedStyleScore ?? 0}점
                          </>
                        ) : null}{' '}
                        · <span className="font-semibold text-slate-800">기억:</span>{' '}
                        {turn.insights.usedMemories.length > 0
                          ? turn.insights.usedMemories.map((m) => m.title).join(', ')
                          : '0건'}
                        {turn.insights.usedAntiExamplesCount
                          ? ` · 반례 ${turn.insights.usedAntiExamplesCount}건`
                          : ''}
                        {turn.insights.webSearchQuery
                          ? ` · 검색 "${turn.insights.webSearchQuery}"`
                          : ''}
                      </div>
                    )}

                    {correctingTurnId === turn.id ? (
                      <div className="mt-1 space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5">
                        <textarea
                          rows={2}
                          value={correctionText}
                          onChange={(e) => setCorrectionText(e.target.value)}
                          placeholder="내가 실제로 보낼 답장으로 수정 (줄바꿈으로 말풍선 구분)"
                          className="w-full rounded border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setCorrectingTurnId(null)}
                            className="rounded px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100"
                          >
                            취소
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveCorrectionAsPair(turn)}
                            className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                          >
                            <Check className="h-3 w-3" />
                            <span>이 대답 학습에 추가</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setCorrectingTurnId(turn.id);
                            setCorrectionText(turn.replyText);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                        >
                          <Edit3 className="h-3 w-3" />
                          <span>다르게 말할래요 (교정 학습)</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </form>
        </>
      )}
    </div>
  );
};
