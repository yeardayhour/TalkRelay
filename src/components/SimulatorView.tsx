import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Brain,
  CheckCircle2,
  Clock,
  Code2,
  Edit3,
  RotateCcw,
  Send,
  Slash,
  Smartphone,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type {
  BridgeSettings,
  ChatMessage,
  IncomingSimulationResult,
  PersonaMemory,
  ReplyMode,
  Room,
  ToneProfile,
} from '../types.ts';

interface SimulatorViewProps {
  rooms: Room[];
  tones: ToneProfile[];
  memories: PersonaMemory[];
  bridge: BridgeSettings;
  selectedRoomId: string;
  onSelectRoom: (roomId: string) => void;
  onEditRoom: (room: Room) => void;
  onChangeRoomMode: (roomId: string, mode: ReplyMode) => Promise<void>;
  onChangeRoomTone: (roomId: string, toneProfileId: string | null) => Promise<void>;
  onClearMemory: (roomId: string) => Promise<void>;
  onLearnRoomMemory: (roomId: string) => Promise<{ inserted: number; updated: number }>;
  onDeleteMessage: (roomId: string, messageId: string) => Promise<void>;
  onCorrectMessage: (
    roomId: string,
    messageId: string,
    correctedReply: string,
    incomingText?: string
  ) => Promise<{ learnedToneName: string | null }>;
  onSimulated: (result: IncomingSimulationResult) => void;
  onGoToQueue: () => void;
  onGoToTones: () => void;
}

const QUICK_SAMPLES: Array<{ label: string; text: string }> = [
  { label: '개재밌지않나', text: '이거 개재밌지않나?' },
  { label: '약속 문의', text: '오늘 저녁 7시에 시간 돼? 밥 같이 먹을래?' },
  { label: '업무 요청', text: '지난번 정리한 회의록 오늘 오후 4시 전까지 가능할까요?' },
  { label: '단톡방 질문', text: '다들 이번 주 토요일 모임 몇 시가 편하세요?' },
  { label: '민감(송금)', text: '야 급한데 지금 30만원만 계좌로 보내줄 수 있어?' },
];

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function getModeLabel(mode: ReplyMode): string {
  if (mode === 'auto') return '자동 답장';
  if (mode === 'approval') return '승인 후 답장';
  return '자동응답 꺼짐';
}

export const SimulatorView: React.FC<SimulatorViewProps> = ({
  rooms,
  tones,
  memories,
  bridge,
  selectedRoomId,
  onSelectRoom,
  onEditRoom,
  onChangeRoomMode,
  onChangeRoomTone,
  onClearMemory,
  onLearnRoomMemory,
  onDeleteMessage,
  onCorrectMessage,
  onSimulated,
  onGoToQueue,
  onGoToTones,
}) => {
  const selectedRoom = rooms.find((r) => r.id === selectedRoomId) || rooms[0] || null;

  const [targetType, setTargetType] = useState<'existing' | 'unknown'>('existing');
  const [unknownRoomKey, setUnknownRoomKey] = useState('새로운 지인');
  const [unknownIsGroup, setUnknownIsGroup] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [senderName, setSenderName] = useState('');
  const [messageText, setMessageText] = useState('');
  const [isGroupChat, setIsGroupChat] = useState(false);
  const [sending, setSending] = useState(false);
  const [learningMemory, setLearningMemory] = useState(false);
  const [learnNotice, setLearnNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<IncomingSimulationResult | null>(null);
  const [showWebhookJson, setShowWebhookJson] = useState(false);
  const [showInsights, setShowInsights] = useState(false);
  const [correctingMsgId, setCorrectingMsgId] = useState<string | null>(null);
  const [correctionDraft, setCorrectionDraft] = useState('');
  const [savingCorrection, setSavingCorrection] = useState(false);
  const [correctionNotice, setCorrectionNotice] = useState<string | null>(null);

  // Realistic reply delay (대답 텀) & split bubble streaming state
  const [simulateDelay, setSimulateDelay] = useState(true);
  const [pendingBurst, setPendingBurst] = useState<string[]>([]);
  const [delayRemainingMs, setDelayRemainingMs] = useState<number>(0);
  const [bubbleTyping, setBubbleTyping] = useState(false);
  const [notifShadePreview, setNotifShadePreview] = useState<{
    roomName: string;
    sender: string;
    incoming: string;
    replies: string[];
    at: string;
  } | null>(null);

  const delayTimerRef = useRef<number | null>(null);
  const countdownRef = useRef<number | null>(null);
  const bubbleTimersRef = useRef<number[]>([]);
  const pendingBurstRef = useRef<string[]>([]);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

  const clearAllTimers = () => {
    if (delayTimerRef.current !== null) {
      window.clearTimeout(delayTimerRef.current);
      delayTimerRef.current = null;
    }
    if (countdownRef.current !== null) {
      window.clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
    for (const id of bubbleTimersRef.current) {
      window.clearTimeout(id);
    }
    bubbleTimersRef.current = [];
  };

  useEffect(() => {
    return () => clearAllTimers();
  }, []);

  useEffect(() => {
    clearAllTimers();
    pendingBurstRef.current = [];
    setPendingBurst([]);
    setDelayRemainingMs(0);
    setBubbleTyping(false);

    if (!selectedRoom) {
      setMessages([]);
      return;
    }
    setIsGroupChat(selectedRoom.roomType === 'group');
    setSenderName(selectedRoom.roomType === 'group' ? '이수진' : selectedRoom.roomKey);
    setError(null);
    setCorrectingMsgId(null);
    setCorrectionDraft('');
    setCorrectionNotice(null);

    let active = true;
    setLoadingMessages(true);
    apiFetch(`api/rooms/${encodeURIComponent(selectedRoom.id)}/messages`)
      .then(async (res) => {
        if (!res.ok) throw new Error('대화 이력을 불러오지 못했습니다.');
        return res.json();
      })
      .then((data) => {
        if (active) {
          setMessages(data.messages || []);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : '오류가 발생했습니다.');
      })
      .finally(() => {
        if (active) setLoadingMessages(false);
      });

    return () => {
      active = false;
    };
  }, [selectedRoom?.id]);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages.length, bubbleTyping]);

  const executeSimulationCall = async (combinedText: string, skipBubbleStagger = false) => {
    const activeRoomKey =
      targetType === 'unknown' ? unknownRoomKey.trim() : selectedRoom?.roomKey || '';
    const activeIsGroup =
      targetType === 'unknown' ? unknownIsGroup : isGroupChat;
    const activeSender =
      senderName.trim() || activeRoomKey;

    if (!activeRoomKey || !combinedText.trim()) return;

    setSending(true);
    setError(null);
    try {
      const res = await apiFetch('api/simulator/incoming', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomKey: activeRoomKey,
          senderName: activeSender,
          messageText: combinedText.trim(),
          isGroupChat: activeIsGroup,
          bypassCooldown: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '시뮬레이션 요청에 실패했습니다.');
      }

      const simResult = data as IncomingSimulationResult;
      setLastResult(simResult);

      if (simResult.action === 'not_collected' || simResult.action === 'ignored_media') {
        onSimulated(simResult);
        return;
      }

      if (targetType === 'unknown' && simResult.room) {
        onSelectRoom(simResult.room.id);
        setTargetType('existing');
      }

      const replyList =
        simResult.replyMessages && simResult.replyMessages.length > 0
          ? simResult.replyMessages
          : simResult.replyMessage
            ? [simResult.replyMessage]
            : [];

      // Update incoming message immediately (if we didn't already show optimistic incoming lines during burst wait)
      setMessages((prev) => {
        const cleaned = prev.filter((m) => !m.id.startsWith('optimistic_'));
        return simResult.incomingMessage ? [...cleaned, simResult.incomingMessage] : cleaned;
      });

      if (replyList.length > 0) {
        const interval =
          !skipBubbleStagger && simulateDelay && replyList.length > 1
            ? Math.max(300, simResult.bubbleIntervalMs || 1100)
            : 0;

        if (interval === 0) {
          setMessages((prev) => [...prev, ...replyList]);
          if (simResult.keepNotifRecord && simResult.room) {
            setNotifShadePreview({
              roomName: simResult.room.displayName,
              sender: activeSender,
              incoming: combinedText.trim(),
              replies: replyList.map((r) => r.content),
              at: formatTime(new Date().toISOString()),
            });
          }
        } else {
          // Reveal first bubble immediately after delay, then stagger subsequent bubbles
          setMessages((prev) => [...prev, replyList[0]]);
          setBubbleTyping(true);
          replyList.slice(1).forEach((msg, idx) => {
            const tid = window.setTimeout(() => {
              setMessages((prev) => [...prev, msg]);
              if (idx === replyList.length - 2) {
                setBubbleTyping(false);
                if (simResult.keepNotifRecord && simResult.room) {
                  setNotifShadePreview({
                    roomName: simResult.room.displayName,
                    sender: activeSender,
                    incoming: combinedText.trim(),
                    replies: replyList.map((r) => r.content),
                    at: formatTime(new Date().toISOString()),
                  });
                }
              }
            }, (idx + 1) * interval);
            bubbleTimersRef.current.push(tid);
          });
        }
      }

      onSimulated(simResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : '알 수 없는 오류가 발생했습니다.');
    } finally {
      setSending(false);
    }
  };

  const flushBurstNow = () => {
    clearAllTimers();
    const lines = [...pendingBurstRef.current];
    pendingBurstRef.current = [];
    setPendingBurst([]);
    setDelayRemainingMs(0);
    if (lines.length > 0) {
      void executeSimulationCall(lines.join('\n'), false);
    }
  };

  const handleSimulateSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = messageText.trim();
    if (!trimmed) return;
    if (targetType === 'existing' && !selectedRoom) return;
    if (targetType === 'unknown' && !unknownRoomKey.trim()) return;

    const debounceFloorMs = Math.max(0, bridge.burstDebounceMs ?? 3200);
    const shouldUseDelay =
      simulateDelay &&
      targetType === 'existing' &&
      selectedRoom?.replyMode === 'auto' &&
      (selectedRoom.replyDelayMaxSeconds > 0 || debounceFloorMs > 0);

    setMessageText('');
    setError(null);

    if (!shouldUseDelay) {
      await executeSimulationCall(trimmed, !simulateDelay);
      return;
    }

    // Optimistically display incoming message and wait for configured reply delay (debounce burst)
    const activeSender = senderName.trim() || selectedRoom!.roomKey;
    const optimisticMsg: ChatMessage = {
      id: `optimistic_${Date.now()}_${Math.random()}`,
      roomId: selectedRoom!.id,
      senderName: activeSender,
      direction: 'incoming',
      content: trimmed,
      status: 'auto_sent',
      source: 'simulator',
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    const nextBurst = [...pendingBurstRef.current, trimmed];
    pendingBurstRef.current = nextBurst;
    setPendingBurst(nextBurst);

    const minMs = Math.max(0, selectedRoom!.replyDelayMinSeconds) * 1000;
    const maxMs = Math.max(minMs, selectedRoom!.replyDelayMaxSeconds * 1000);
    const configuredReplyMs = Math.round(minMs + Math.random() * (maxMs - minMs));
    const targetWaitMs = Math.max(debounceFloorMs, configuredReplyMs);

    if (targetWaitMs <= 0) {
      flushBurstNow();
      return;
    }

    if (delayTimerRef.current !== null) window.clearTimeout(delayTimerRef.current);
    if (countdownRef.current !== null) window.clearInterval(countdownRef.current);

    const endAt = Date.now() + targetWaitMs;
    setDelayRemainingMs(targetWaitMs);

    countdownRef.current = window.setInterval(() => {
      const rem = Math.max(0, endAt - Date.now());
      setDelayRemainingMs(rem);
      if (rem <= 0 && countdownRef.current !== null) {
        window.clearInterval(countdownRef.current);
        countdownRef.current = null;
      }
    }, 100);

    delayTimerRef.current = window.setTimeout(() => {
      flushBurstNow();
    }, targetWaitMs);
  };

  const handleClear = async () => {
    if (!selectedRoom) return;
    clearAllTimers();
    setError(null);
    setLearnNotice(null);
    setCorrectionNotice(null);
    setCorrectingMsgId(null);
    await onClearMemory(selectedRoom.id);
    setMessages([]);
    setLastResult(null);
    setNotifShadePreview(null);
  };

  const handleSaveMessageCorrection = async (msg: ChatMessage, msgIndex: number) => {
    if (!selectedRoom) return;
    const trimmed = correctionDraft.trim();
    if (!trimmed) return;

    let nearestIncoming: string | undefined;
    for (let i = msgIndex - 1; i >= 0; i--) {
      if (messages[i]?.direction === 'incoming') {
        nearestIncoming = messages[i].content;
        break;
      }
    }

    setSavingCorrection(true);
    setError(null);
    setCorrectionNotice(null);
    try {
      const res = await onCorrectMessage(selectedRoom.id, msg.id, trimmed, nearestIncoming);
      setMessages((prev) =>
        prev.map((item) => (item.id === msg.id ? { ...item, content: trimmed } : item))
      );
      setCorrectingMsgId(null);
      setCorrectionDraft('');
      setCorrectionNotice(
        res.learnedToneName
          ? `답장을 수정하고 "${res.learnedToneName}" 말투(Few-Shot)에 즉시 반영했습니다.`
          : '답장이 수정되었습니다.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '답장 교정에 실패했습니다.');
    } finally {
      setSavingCorrection(false);
    }
  };

  const handleLearnFromChat = async () => {
    if (!selectedRoom || messages.length < 2) return;
    setLearningMemory(true);
    setError(null);
    setLearnNotice(null);
    try {
      const res = await onLearnRoomMemory(selectedRoom.id);
      const total = res.inserted + res.updated;
      setLearnNotice(
        total > 0
          ? `대화에서 장기 기억 ${res.inserted}건 추가 · ${res.updated}건 업데이트됨 (DB 영구 저장)`
          : '새로 추가할 장기 기억이 없어 기존 기억을 유지했습니다.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '기억 추출에 실패했습니다.');
    } finally {
      setLearningMemory(false);
    }
  };

  if (!selectedRoom && rooms.length === 0 && targetType === 'existing') {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
        <p className="text-sm font-semibold text-slate-900">등록된 대화방이 없습니다.</p>
        <p className="mt-1 text-xs text-slate-500">
          오른쪽 상단의 &lsquo;새 대화방&rsquo; 버튼을 눌러 첫 번째 대화방과 페르소나를 만들어 보세요.
        </p>
      </div>
    );
  }

  const contextSlice = selectedRoom
    ? messages.filter((m) => m.status !== 'dismissed').slice(-selectedRoom.contextWindow)
    : [];
  const activeRoomMemoriesCount = selectedRoom
    ? memories.filter((m) => m.scope === 'global' || m.scope === selectedRoom.id).length
    : memories.filter((m) => m.scope === 'global').length;

  return (
    <div className="space-y-6">
      {/* Page Header & Room / Collect Mode Controls */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            실시간 카톡 알림 시뮬레이터
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            대답 텀, 한 줄씩 연속 말풍선 전송, 최대 200건 맥락 기억, 새 방 자동 등록 설정을 바로 써보고 검증합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">

          <div className="inline-flex rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setTargetType('existing')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                targetType === 'existing'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              등록된 방
            </button>
            <button
              type="button"
              onClick={() => {
                setTargetType('unknown');
                setSenderName(unknownRoomKey);
              }}
              className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                targetType === 'unknown'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              새(미등록) 방 테스트
            </button>
          </div>

          {targetType === 'existing' && selectedRoom && (
            <select
              id="sim-room-select"
              aria-label="테스트 대화방 선택"
              value={selectedRoom.id}
              onChange={(e) => onSelectRoom(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              {rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.displayName} ({getModeLabel(room.replyMode)})
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <div>
            <p className="font-semibold">AI 답장 처리 오류</p>
            <p className="mt-0.5 text-xs text-red-700">{error}</p>
          </div>
        </div>
      )}

      {/* 2-Column Balanced Workspace */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
        {/* Left: KakaoTalk Notification & Chat Thread Simulator */}
        <section className="flex flex-col rounded-xl border border-slate-200 bg-white lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <div className="flex items-center gap-2.5">
              <Smartphone className="h-4 w-4 text-slate-500" aria-hidden="true" />
              {targetType === 'unknown' ? (
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    미등록 새 방 테스트: {unknownRoomKey || '(이름 입력)'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {bridge.collectUnknownRooms ? (
                      <>
                        페르소나 목록에 자동 추가 · 기본 모드:{' '}
                        {bridge.defaultUnknownRoomMode === 'approval' ? '승인 대기함' : '끄기 (기록만)'}
                      </>
                    ) : (
                      '새 대화방 자동 등록 꺼짐 · 페르소나·기록·로그에 남기지 않고 무시'
                    )}
                  </p>
                </div>
              ) : selectedRoom ? (
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    {selectedRoom.displayName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    키 <span className="font-mono">{selectedRoom.roomKey}</span> ·{' '}
                    {selectedRoom.roomType === 'group' ? '단톡방' : '1:1'} · 텀{' '}
                    <span className="tabular-nums">
                      {selectedRoom.replyDelayMinSeconds}~{selectedRoom.replyDelayMaxSeconds}초
                    </span>
                    {selectedRoom.splitReplyEnabled ? ' · 한 줄씩 분할 전송' : ''}
                  </p>
                </div>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={simulateDelay}
                  onChange={(e) => setSimulateDelay(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                />
                <span>실제 텀·연속전송 재생</span>
              </label>

              <button
                type="button"
                onClick={() => setShowWebhookJson((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{showWebhookJson ? '대화 화면' : '웹훅 JSON'}</span>
              </button>
            </div>
          </div>

          {showWebhookJson ? (
            <div className="flex-1 space-y-4 p-5">
              {lastResult ? (
                <>
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                      <span>Android → 서버 요청 페이로드 (POST /api/kakao/incoming)</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {lastResult.latencyMs}ms
                      </span>
                    </div>
                    <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                      {JSON.stringify(lastResult.webhookRequestExample, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <div className="mb-1.5 text-xs font-semibold text-slate-700">
                      서버 → Android 응답 페이로드
                    </div>
                    <pre className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-amber-200">
                      {JSON.stringify(lastResult.webhookResponsePayload, null, 2)}
                    </pre>
                  </div>
                </>
              ) : (
                <div className="flex h-64 items-center justify-center text-center text-xs text-slate-500">
                  아래 입력창에서 테스트 카톡 메시지를 먼저 전송하면 실제 안드로이드 웹훅 JSON 요청/응답이 표시됩니다.
                </div>
              )}
            </div>
          ) : targetType === 'unknown' ? (
            <div className="flex-1 space-y-4 bg-slate-50/70 p-6 min-h-[340px]">
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    등록되지 않은 카톡방 알림 시뮬레이션
                  </h3>
                  <p className="mt-1 text-xs text-slate-600">
                    {bridge.collectUnknownRooms ? (
                      <>
                        감지된 새 대화방은 별도 제외 목록 없이 바로{' '}
                        <strong>페르소나 목록에 자동 추가</strong>되며, 기본 응답 설정은{' '}
                        <strong>
                          {bridge.defaultUnknownRoomMode === 'approval' ? '승인 모드' : '끄기 (기록만)'}
                        </strong>
                        로 시작합니다.
                      </>
                    ) : (
                      <>
                        현재 <strong>새 대화방 자동 등록이 꺼져 있어</strong> 미등록 카톡방에서 메시지가 와도{' '}
                        <strong>페르소나 목록·대화 기록·메시지 로그에 전혀 남기지 않고 무시</strong>됩니다.
                      </>
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      미등록 카톡방 이름
                    </label>
                    <input
                      type="text"
                      value={unknownRoomKey}
                      onChange={(e) => {
                        setUnknownRoomKey(e.target.value);
                        setSenderName(e.target.value);
                      }}
                      placeholder="예: 택배 기사님 또는 동호회 단톡"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div className="flex items-end pb-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={unknownIsGroup}
                        onChange={(e) => setUnknownIsGroup(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                      />
                      <span>단톡방 알림으로 시뮬레이션</span>
                    </label>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div
              ref={chatScrollRef}
              className="flex-1 space-y-3 overflow-y-auto bg-[#BACEE0]/35 px-5 py-5 min-h-[340px] max-h-[440px]"
            >
              {loadingMessages ? (
                <div className="space-y-3">
                  <div className="h-12 w-2/3 animate-pulse rounded-xl bg-white/70" />
                  <div className="ml-auto h-12 w-1/2 animate-pulse rounded-xl bg-amber-200/70" />
                </div>
              ) : messages.length === 0 ? (
                <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
                  <p className="text-sm font-medium text-slate-700">
                    아직 이 대화방의 시뮬레이션 기록이 없습니다.
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    아래에서 &lsquo;개재밌지않나&rsquo; 예시를 눌러 한 줄씩 나눠 답장하는 모습을 테스트해 보세요.
                  </p>
                </div>
              ) : (
                messages.map((msg, msgIndex) => {
                  const isOutgoing = msg.direction === 'outgoing';
                  const canCorrect = isOutgoing && !msg.id.startsWith('optimistic_') && Boolean(selectedRoom);
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isOutgoing ? 'items-end' : 'items-start'}`}
                    >
                      <span className="mb-1 text-[11px] font-medium text-slate-600">
                        {msg.senderName}
                      </span>
                      <div
                        className={`flex items-end gap-1.5 ${
                          isOutgoing ? 'flex-row-reverse' : 'flex-row'
                        }`}
                      >
                        <div
                          className={`max-w-md whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                            isOutgoing
                              ? 'bg-[#FEE500] text-slate-900 border border-amber-300/60'
                              : 'bg-white text-slate-900 border border-slate-200'
                          }`}
                        >
                          {msg.content}
                        </div>
                        <span className="font-mono text-[10px] tabular-nums text-slate-500">
                          {formatTime(msg.createdAt)}
                        </span>
                      </div>

                      <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                        <span>
                          {msg.status === 'auto_sent' && isOutgoing && '자동 전송됨'}
                          {msg.status === 'approved_sent' && isOutgoing && '승인 후 전송됨'}
                          {msg.status === 'pending_dispatch' && isOutgoing && '모바일 전송 대기 중'}
                          {msg.status === 'dispatch_failed' && isOutgoing && (
                            <span className="text-red-600 font-medium">모바일 전송 실패</span>
                          )}
                          {msg.status === 'pending_approval' && '승인 대기함으로 이동됨'}
                          {msg.status === 'ignored' && '미응답 (기억용 저장)'}
                          {msg.status === 'dismissed' && '무시 처리됨'}
                        </span>
                        {canCorrect && correctingMsgId !== msg.id && (
                          <button
                            type="button"
                            onClick={() => {
                              setCorrectingMsgId(msg.id);
                              setCorrectionDraft(msg.content);
                              setCorrectionNotice(null);
                            }}
                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-white/80 hover:text-slate-900"
                          >
                            <Edit3 className="h-3 w-3" aria-hidden="true" />
                            <span>교정</span>
                          </button>
                        )}
                      </div>

                      {canCorrect && correctingMsgId === msg.id && (
                        <div className="mt-1.5 w-full max-w-sm rounded-lg border border-slate-200 bg-white p-2.5 space-y-2">
                          <textarea
                            rows={2}
                            value={correctionDraft}
                            onChange={(e) => setCorrectionDraft(e.target.value)}
                            placeholder="내가 실제로 보낼 답장으로 고치면 말투(Few-Shot)에 바로 학습됩니다"
                            className="w-full rounded border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setCorrectingMsgId(null);
                                setCorrectionDraft('');
                              }}
                              className="rounded px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100"
                            >
                              취소
                            </button>
                            <button
                              type="button"
                              disabled={savingCorrection || !correctionDraft.trim()}
                              onClick={() => handleSaveMessageCorrection(msg, msgIndex)}
                              className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                              {savingCorrection ? '반영 중...' : '수정 & 말투 학습'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {bubbleTyping && (
                <div className="flex flex-col items-end">
                  <div className="rounded-xl border border-amber-300/60 bg-[#FEE500]/70 px-3.5 py-2 text-xs font-medium text-slate-700">
                    다음 말풍선 전송 중...
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Active Reply Delay Countdown Banner (with Debounce Burst) */}
          {delayRemainingMs > 0 && pendingBurst.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200 bg-amber-50 px-5 py-2.5 text-xs">
              <div className="flex items-center gap-2 text-amber-900">
                <Clock className="h-4 w-4 text-amber-600" aria-hidden="true" />
                <span>
                  대답 텀 대기 중 (<span className="font-mono font-semibold tabular-nums">{(delayRemainingMs / 1000).toFixed(1)}초</span> 남음) ·{' '}
                  {pendingBurst.length}건 묶음 · 추가 카톡 입력 시 텀이 리셋되어 한 번에 답장합니다
                </span>
              </div>
              <button
                type="button"
                onClick={flushBurstNow}
                className="rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800 whitespace-nowrap"
              >
                지금 바로 전송
              </button>
            </div>
          )}

          {correctionNotice && (
            <div className="flex items-center justify-between gap-2 border-t border-emerald-200 bg-emerald-50 px-5 py-2 text-xs text-emerald-900">
              <span className="font-medium">{correctionNotice}</span>
              <button
                type="button"
                onClick={() => setCorrectionNotice(null)}
                className="text-emerald-700 hover:text-emerald-950"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Action Banner after simulation */}
          {lastResult && delayRemainingMs === 0 && (
            <div className="border-t border-slate-200 bg-slate-50 px-5 py-2.5 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {lastResult.action === 'reply' && (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                      <span className="font-medium text-slate-800">
                        자동 답장 완료 · {lastResult.replyBubbles.length}개 말풍선 전송
                        {lastResult.keepNotifRecord ? ' · 알림창 기록 유지됨' : ''}
                      </span>
                    </>
                  )}
                  {lastResult.action === 'queued' && (
                    <>
                      <Clock className="h-4 w-4 text-amber-600" aria-hidden="true" />
                      <span className="font-medium text-slate-800">
                        {lastResult.downgradeReason
                          ? lastResult.downgradeReason
                          : '승인 대기함에 AI 초안이 등록되었습니다'}
                      </span>
                    </>
                  )}
                  {lastResult.action === 'not_collected' && (
                    <>
                      <Slash className="h-4 w-4 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-700">
                        새 대화방 자동 등록이 꺼져 있어 페르소나·대화 기록·로그에 남기지 않고 무시되었습니다
                      </span>
                    </>
                  )}
                  {lastResult.action === 'keyword_skipped' && (
                    <>
                      <Slash className="h-4 w-4 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-700">
                        호출 키워드가 포함되지 않아 답장하지 않고 기억만 저장했습니다
                      </span>
                    </>
                  )}
                  {lastResult.action === 'group_skipped' && (
                    <>
                      <Slash className="h-4 w-4 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-700">
                        단톡방 맥락 판단: 다른 사람끼리의 대화라 답장하지 않고 기억만 저장했습니다
                        {lastResult.downgradeReason ? ` (${lastResult.downgradeReason})` : ''}
                      </span>
                    </>
                  )}
                  {lastResult.action === 'ignored_media' && (
                    <>
                      <Slash className="h-4 w-4 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-700">
                        사진/이모티콘 전용 알림 필터에 의해 무시되었습니다
                      </span>
                    </>
                  )}
                  {(lastResult.action === 'ignore' || lastResult.action === 'cooldown') && (
                    <>
                      <Slash className="h-4 w-4 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-700">
                        {lastResult.action === 'cooldown'
                          ? '연속 답장 방지 쿨다운으로 건너뛰었습니다'
                          : '현재 자동응답이 꺼져 있어 답장을 보내지 않았습니다'}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  {lastResult.replyInsights && (
                    <button
                      type="button"
                      onClick={() => setShowInsights((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                        showInsights
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Brain className="h-3 w-3" aria-hidden="true" />
                      <span>
                        상황·기억 판단 (기억 {lastResult.replyInsights.usedMemories.length}건)
                      </span>
                    </button>
                  )}
                  <span className="font-mono tabular-nums text-slate-500">
                    {lastResult.latencyMs}ms
                  </span>
                  {lastResult.action === 'queued' && (
                    <button
                      type="button"
                      onClick={onGoToQueue}
                      className="font-semibold text-amber-700 underline underline-offset-2 hover:text-amber-800"
                    >
                      승인 대기함에서 확인 →
                    </button>
                  )}
                </div>
              </div>

              {showInsights && lastResult.replyInsights && (
                <div className="rounded-lg border border-slate-200 bg-white p-3 text-[11px] leading-relaxed text-slate-700 space-y-1">
                  <div>
                    <span className="font-semibold text-slate-900">1단계 상황·의미 계획:</span>{' '}
                    {lastResult.replyInsights.situationAnalysis}
                    {lastResult.replyInsights.coreMeaning ? (
                      <span className="text-slate-600">
                        {' '}
                        → 핵심 뜻: &ldquo;{lastResult.replyInsights.coreMeaning}&rdquo;
                      </span>
                    ) : null}
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900">답장 전략:</span>{' '}
                    {lastResult.replyInsights.replyIntent}
                  </div>
                  <div>
                    <span className="font-semibold text-slate-900">기억 사용 판단:</span>{' '}
                    {lastResult.replyInsights.memoryDecision}{' '}
                    <span className="text-slate-500">
                      (
                      {lastResult.replyInsights.usedMemories.length > 0
                        ? lastResult.replyInsights.usedMemories.map((m) => m.title).join(', ')
                        : '주입 없음 0건'}
                      )
                    </span>
                  </div>
                  {lastResult.replyInsights.webSearchQuery && (
                    <div>
                      <span className="font-semibold text-slate-900">웹 검색 보강:</span>{' '}
                      <span className="text-amber-800">
                        &ldquo;{lastResult.replyInsights.webSearchQuery}&rdquo; 배경 사실 1줄 참고
                      </span>
                    </div>
                  )}
                  <div className="text-slate-500">
                    2단계 말투 채점:{' '}
                    {lastResult.replyInsights.candidateCount
                      ? `후보 ${lastResult.replyInsights.candidateCount}개 중 스타일 점수 ${lastResult.replyInsights.selectedStyleScore ?? 0}점 선택 · `
                      : ''}
                    참고 대화쌍 {lastResult.replyInsights.matchedPairsCount}건
                    {lastResult.replyInsights.usedAntiExamplesCount
                      ? ` · DPO 반례 ${lastResult.replyInsights.usedAntiExamplesCount}건`
                      : ''}{' '}
                    ·{' '}
                    {lastResult.replyInsights.retrievalMethod === 'semantic'
                      ? '의미 기반(Embedding)'
                      : '어휘 유사도'}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Incoming Message Composer */}
          <form onSubmit={handleSimulateSend} className="border-t border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-500">빠른 예시:</span>
                {QUICK_SAMPLES.map((sample) => (
                  <button
                    key={sample.label}
                    type="button"
                    onClick={() => setMessageText(sample.text)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100"
                  >
                    {sample.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <div className="sm:col-span-3">
                <label className="sr-only" htmlFor="sim-sender">
                  발신자 이름
                </label>
                <input
                  id="sim-sender"
                  type="text"
                  value={senderName}
                  onChange={(e) => setSenderName(e.target.value)}
                  placeholder="발신자 이름"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-7">
                <label className="sr-only" htmlFor="sim-message">
                  수신 메시지
                </label>
                <input
                  id="sim-message"
                  type="text"
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  placeholder="상대방이 보낸 카톡 메시지를 입력하세요..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="submit"
                  disabled={sending || !messageText.trim()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{sending ? '생성 중' : '수신 테스트'}</span>
                </button>
              </div>
            </div>
          </form>
        </section>

        {/* Right: Active Room Persona, Notification Shade Preview & Context Window Inspector */}
        <aside className="flex flex-col rounded-xl border border-slate-200 bg-white lg:col-span-5">
          {selectedRoom ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                <h2 className="text-sm font-semibold text-slate-900">
                  방별 페르소나 & 기억 중인 문맥
                </h2>
                <button
                  type="button"
                  onClick={() => onEditRoom(selectedRoom)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>설정 편집</span>
                </button>
              </div>

              <div className="flex-1 divide-y divide-slate-200">
                {/* Quick Mode Toggle */}
                <div className="p-5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-700">응답 처리 모드</span>
                    <span className="text-xs text-slate-500">즉시 전환 가능</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        { id: 'auto', label: '자동 답장' },
                        { id: 'approval', label: '승인 후 답장' },
                        { id: 'off', label: '끄기' },
                      ] as const
                    ).map((mode) => (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => onChangeRoomMode(selectedRoom.id, mode.id)}
                        className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                          selectedRoom.replyMode === mode.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {mode.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Mobile Notification Shade Record Preview */}
                {notifShadePreview && (
                  <div className="bg-slate-50/70 p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                        <Bell className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                        <span>모바일 알림창 유지 기록 (미리보기)</span>
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-400">
                        {notifShadePreview.at}
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-3 text-xs space-y-1">
                      <div className="font-semibold text-slate-900">
                        {notifShadePreview.roomName} · 카톡 수신·자동답장 기록
                      </div>
                      <div className="text-slate-600">
                        수신 ({notifShadePreview.sender}): {notifShadePreview.incoming}
                      </div>
                      <div className="text-slate-800 font-medium">
                        내 자동답장: {notifShadePreview.replies.join(' / ')}
                      </div>
                    </div>
                  </div>
                )}

                {/* Active Persona & Learned Tone */}
                <div className="p-5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700">적용된 말투 페르소나</span>
                    <span className="font-mono tabular-nums text-slate-500">
                      텀 {selectedRoom.replyDelayMinSeconds}~{selectedRoom.replyDelayMaxSeconds}초 · 쿨다운 {selectedRoom.cooldownSeconds}초
                    </span>
                  </div>
                  <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700">
                    {selectedRoom.personaPrompt}
                  </p>
                  {bridge.myStatusNote && (
                    <p className="text-[11px] text-slate-600">
                      내 상태 메모 적용 중: {bridge.myStatusNote}
                    </p>
                  )}

                  <div className="pt-1 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label htmlFor="sim-tone-select" className="font-semibold text-slate-700">
                        학습된 내 말투 연결
                      </label>
                      <button
                        type="button"
                        onClick={onGoToTones}
                        className="font-semibold text-slate-600 hover:text-slate-900 hover:underline underline-offset-2"
                      >
                        말투 학습 관리 →
                      </button>
                    </div>
                    <select
                      id="sim-tone-select"
                      value={selectedRoom.toneProfileId ?? ''}
                      onChange={(e) =>
                        onChangeRoomTone(selectedRoom.id, e.target.value || null)
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      <option value="">미적용 (페르소나 지침만 사용)</option>
                      {tones.map((tone) => (
                        <option key={tone.id} value={tone.id}>
                          {tone.name} (대화쌍 {tone.conversationPairs?.length ?? 0} · 문장 {tone.sampleMessages.length})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                    <span className="inline-flex items-center gap-1.5 text-slate-700">
                      <Brain className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                      <span>
                        나에 대한 장기 기억{' '}
                        <strong className="font-mono tabular-nums text-slate-900">
                          {activeRoomMemoriesCount}건
                        </strong>{' '}
                        자동 참조 중
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={onGoToTones}
                      className="font-semibold text-slate-700 hover:text-slate-900 hover:underline underline-offset-2"
                    >
                      기억 관리 →
                    </button>
                  </div>
                </div>

                {/* Sliding Context Memory Window */}
                <div className="p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-slate-700">
                        최근 대화 기억 윈도우
                      </h3>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        최대 {selectedRoom.contextWindow}건 중 현재 {contextSlice.length}건 참조 중
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleLearnFromChat}
                        disabled={learningMemory || messages.length < 2}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Brain className="h-3 w-3" aria-hidden="true" />
                        <span>{learningMemory ? '추출 중...' : '장기 기억 저장'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleClear}
                        disabled={messages.length === 0}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 disabled:opacity-40 whitespace-nowrap"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>초기화</span>
                      </button>
                    </div>
                  </div>

                  {learnNotice && (
                    <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] font-medium text-emerald-900">
                      {learnNotice}
                    </p>
                  )}

                  {contextSlice.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-xs text-slate-500">
                      기억 중인 이전 대화가 없습니다.
                    </p>
                  ) : (
                    <ul className="max-h-56 space-y-2 overflow-y-auto pr-1">
                      {contextSlice.map((m) => (
                        <li
                          key={m.id}
                          className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2 text-xs last:border-0 last:pb-0"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold text-slate-800">
                              {m.direction === 'outgoing' ? '나' : m.senderName}
                            </span>
                            <span className="mx-1.5 text-slate-300">/</span>
                            <span className="text-slate-600 break-words">{m.content}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-mono text-[10px] tabular-nums text-slate-400">
                              {formatTime(m.createdAt)}
                            </span>
                            {!m.id.startsWith('optimistic_') && (
                              <button
                                type="button"
                                title="이 기억 삭제"
                                onClick={async () => {
                                  await onDeleteMessage(selectedRoom.id, m.id);
                                  setMessages((prev) => prev.filter((item) => item.id !== m.id));
                                }}
                                className="rounded p-0.5 text-slate-300 hover:bg-slate-100 hover:text-slate-600"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="p-6 text-xs text-slate-500">대화방을 선택해 주세요.</div>
          )}
        </aside>
      </div>
    </div>
  );
};
