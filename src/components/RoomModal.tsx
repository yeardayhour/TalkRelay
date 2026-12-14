import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  PERSONA_PRESETS,
  type ReplyMode,
  type Room,
  type RoomType,
  type ToneProfile,
} from '../types.ts';

interface RoomModalProps {
  isOpen: boolean;
  editingRoom: Room | null;
  tones: ToneProfile[];
  onClose: () => void;
  onSave: (payload: {
    id?: string;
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
  }) => Promise<void>;
}

const CONTEXT_PRESETS = [10, 30, 50, 100, 150, 200];

export const RoomModal: React.FC<RoomModalProps> = ({
  isOpen,
  editingRoom,
  tones,
  onClose,
  onSave,
}) => {
  const [roomKey, setRoomKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [roomType, setRoomType] = useState<RoomType>('direct');
  const [replyMode, setReplyMode] = useState<ReplyMode>('approval');
  const [presetId, setPresetId] = useState('friend');
  const [personaPrompt, setPersonaPrompt] = useState(PERSONA_PRESETS[0].prompt);
  const [toneProfileId, setToneProfileId] = useState<string | null>(null);
  const [contextWindow, setContextWindow] = useState(30);
  const [cooldownSeconds, setCooldownSeconds] = useState(2);
  const [replyDelayMinSeconds, setReplyDelayMinSeconds] = useState(2);
  const [replyDelayMaxSeconds, setReplyDelayMaxSeconds] = useState(5);
  const [splitReplyEnabled, setSplitReplyEnabled] = useState(true);
  const [bubbleIntervalMs, setBubbleIntervalMs] = useState(1200);
  const [keepNotifRecord, setKeepNotifRecord] = useState(true);
  const [triggerKeywordsText, setTriggerKeywordsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (editingRoom) {
      setRoomKey(editingRoom.roomKey);
      setDisplayName(editingRoom.displayName);
      setRoomType(editingRoom.roomType);
      setReplyMode(editingRoom.replyMode);
      setPresetId(editingRoom.relationshipPreset);
      setPersonaPrompt(editingRoom.personaPrompt);
      setToneProfileId(editingRoom.toneProfileId);
      setContextWindow(editingRoom.contextWindow);
      setCooldownSeconds(editingRoom.cooldownSeconds);
      setReplyDelayMinSeconds(editingRoom.replyDelayMinSeconds ?? 2);
      setReplyDelayMaxSeconds(editingRoom.replyDelayMaxSeconds ?? 5);
      setSplitReplyEnabled(editingRoom.splitReplyEnabled ?? true);
      setBubbleIntervalMs(editingRoom.bubbleIntervalMs ?? 1200);
      setKeepNotifRecord(editingRoom.keepNotifRecord ?? true);
      setTriggerKeywordsText((editingRoom.triggerKeywords || []).join(', '));
    } else {
      const defaultTone = tones.find((t) => t.isDefault) || null;
      setRoomKey('');
      setDisplayName('');
      setRoomType('direct');
      setReplyMode('approval');
      setPresetId('friend');
      setPersonaPrompt(PERSONA_PRESETS[0].prompt);
      setToneProfileId(defaultTone?.id ?? null);
      setContextWindow(30);
      setCooldownSeconds(2);
      setReplyDelayMinSeconds(2);
      setReplyDelayMaxSeconds(5);
      setSplitReplyEnabled(true);
      setBubbleIntervalMs(1200);
      setKeepNotifRecord(true);
      setTriggerKeywordsText('');
    }
  }, [isOpen, editingRoom, tones]);

  if (!isOpen) return null;

  const handlePresetChange = (nextPresetId: string) => {
    setPresetId(nextPresetId);
    const preset = PERSONA_PRESETS.find((p) => p.id === nextPresetId);
    if (preset) {
      setPersonaPrompt(preset.prompt);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomKey.trim() || !personaPrompt.trim()) {
      setError('카톡 알림 제목과 AI 페르소나 지침을 모두 입력해 주세요.');
      return;
    }
    const safeMin = Math.max(0, Math.min(120, Math.round(replyDelayMinSeconds)));
    const safeMax = Math.max(safeMin, Math.min(120, Math.round(replyDelayMaxSeconds)));
    const parsedKeywords = triggerKeywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);

    setSaving(true);
    setError(null);
    try {
      await onSave({
        id: editingRoom?.id,
        roomKey: roomKey.trim(),
        displayName: displayName.trim() || roomKey.trim(),
        roomType,
        replyMode,
        relationshipPreset: presetId,
        personaPrompt: personaPrompt.trim(),
        toneProfileId,
        contextWindow: Math.max(2, Math.min(200, Math.round(contextWindow))),
        cooldownSeconds,
        replyDelayMinSeconds: safeMin,
        replyDelayMaxSeconds: safeMax,
        splitReplyEnabled,
        bubbleIntervalMs: Math.max(300, Math.min(5000, Math.round(bubbleIntervalMs))),
        keepNotifRecord,
        triggerKeywords: parsedKeywords,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="room-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 shrink-0">
          <h2 id="room-modal-title" className="text-base font-semibold text-slate-900">
            {editingRoom ? '대화방 및 페르소나 수정' : '새 대화방 규칙 추가'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 overflow-y-auto p-6">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                카톡 알림 제목 (매칭 키)
              </label>
              <input
                type="text"
                value={roomKey}
                onChange={(e) => setRoomKey(e.target.value)}
                placeholder="예: 김민수 또는 개발팀 단톡방"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                required
              />
              <p className="mt-1 text-[11px] text-slate-500">
                안드로이드 알림 상단에 뜨는 이름과 일치해야 합니다.
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                대시보드 표시 이름
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="예: 김민수 (대학 동기)"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                대화방 유형
              </span>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                {(
                  [
                    { id: 'direct', label: '1:1 대화' },
                    { id: 'group', label: '단톡방' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRoomType(opt.id)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      roomType === opt.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                AI 답장 모드
              </span>
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                {(
                  [
                    { id: 'auto', label: '자동 답장' },
                    { id: 'approval', label: '승인 모드' },
                    { id: 'off', label: '끄기' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setReplyMode(opt.id)}
                    className={`rounded-md py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                      replyMode === opt.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-semibold text-slate-700">
              말투 페르소나 프리셋
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PERSONA_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handlePresetChange(preset.id)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                    presetId === preset.id
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                  }`}
                >
                  <div className="font-semibold truncate">{preset.label}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-700">
              AI 페르소나 및 답장 지침
            </label>
            <textarea
              rows={3}
              value={personaPrompt}
              onChange={(e) => setPersonaPrompt(e.target.value)}
              placeholder="상대와의 관계, 말투(반말/존댓말), 피해야 할 주제 등을 적어주세요."
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              required
            />
          </div>

          <div>
            <label htmlFor="room-tone-select" className="mb-1.5 block text-xs font-semibold text-slate-700">
              학습된 내 말투 프로필 적용
            </label>
            <select
              id="room-tone-select"
              value={toneProfileId ?? ''}
              onChange={(e) => setToneProfileId(e.target.value || null)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="">적용 안 함 (위 페르소나 지침만 사용)</option>
              {tones.map((tone) => (
                <option key={tone.id} value={tone.id}>
                  {tone.name} (예시 {tone.sampleMessages.length}문장{tone.isDefault ? ' · 기본' : ''})
                </option>
              ))}
            </select>
          </div>

          {/* Memory Depth (2 ~ 200) */}
          <div className="space-y-2.5 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="room-context-range" className="text-xs font-semibold text-slate-700">
                기억할 최근 대화 수 (최대 200건)
              </label>
              <div className="flex items-center gap-1.5">
                {CONTEXT_PRESETS.map((presetVal) => (
                  <button
                    key={presetVal}
                    type="button"
                    onClick={() => setContextWindow(presetVal)}
                    className={`rounded px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors ${
                      contextWindow === presetVal
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {presetVal}
                  </button>
                ))}
                <span className="ml-1 font-mono text-xs font-semibold tabular-nums text-slate-900">
                  {contextWindow}건
                </span>
              </div>
            </div>
            <input
              id="room-context-range"
              type="range"
              min={2}
              max={200}
              step={2}
              value={contextWindow}
              onChange={(e) => setContextWindow(Number(e.target.value))}
              className="w-full accent-slate-900"
            />
          </div>

          {/* Reply Cadence: Reply Delay & Cooldown */}
          <div className="grid grid-cols-1 gap-4 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <div>
              <label className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>대답 텀 최소</span>
                <span className="font-mono tabular-nums text-slate-600">{replyDelayMinSeconds}초</span>
              </label>
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                value={replyDelayMinSeconds}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setReplyDelayMinSeconds(val);
                  if (replyDelayMaxSeconds < val) {
                    setReplyDelayMaxSeconds(val);
                  }
                }}
                className="w-full accent-slate-900"
              />
            </div>

            <div>
              <label className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>대답 텀 최대</span>
                <span className="font-mono tabular-nums text-slate-600">{replyDelayMaxSeconds}초</span>
              </label>
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                value={replyDelayMaxSeconds}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setReplyDelayMaxSeconds(Math.max(replyDelayMinSeconds, val));
                }}
                className="w-full accent-slate-900"
              />
            </div>

            <div>
              <label className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>연속 답장 쿨다운</span>
                <span className="font-mono tabular-nums text-slate-600">{cooldownSeconds}초</span>
              </label>
              <input
                type="range"
                min={0}
                max={120}
                step={1}
                value={cooldownSeconds}
                onChange={(e) => setCooldownSeconds(Number(e.target.value))}
                className="w-full accent-slate-900"
              />
            </div>
          </div>
          <p className="-mt-2 text-[11px] text-slate-500">
            카톡이 오면 {replyDelayMinSeconds}~{replyDelayMaxSeconds}초 사이 랜덤 텀을 두고 답장하며, 대기 중 상대가 연타로 보내면 묶어서 한 번에 답장합니다.
          </p>

          {/* Split Bubbles & Mobile Notification Record */}
          <div className="space-y-3 border-t border-slate-100 pt-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                <input
                  type="checkbox"
                  checked={splitReplyEnabled}
                  onChange={(e) => setSplitReplyEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                />
                <span>한 줄씩 나눠 연속 전송하기 (예: &lsquo;?&rsquo; 전송 후 &lsquo;음... 그정둔가&rsquo; 이어 전송)</span>
              </label>

              {splitReplyEnabled && (
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11px] text-slate-500">줄 간격</span>
                  <select
                    value={bubbleIntervalMs}
                    onChange={(e) => setBubbleIntervalMs(Number(e.target.value))}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs tabular-nums text-slate-900"
                  >
                    <option value={600}>0.6초</option>
                    <option value={900}>0.9초</option>
                    <option value={1200}>1.2초</option>
                    <option value={1800}>1.8초</option>
                    <option value={2500}>2.5초</option>
                  </select>
                </div>
              )}
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={keepNotifRecord}
                onChange={(e) => setKeepNotifRecord(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 accent-slate-900"
              />
              <span>자동 답장 후에도 모바일 알림창에 카톡 수신·답장 기록 남겨두기</span>
            </label>
          </div>

          {/* Group Trigger Keywords */}
          <div className="border-t border-slate-100 pt-4">
            <label htmlFor="room-trigger-keywords" className="mb-1.5 block text-xs font-semibold text-slate-700">
              반응할 호출 키워드 필터 (선택 · 주로 단톡방용)
            </label>
            <input
              id="room-trigger-keywords"
              type="text"
              value={triggerKeywordsText}
              onChange={(e) => setTriggerKeywordsText(e.target.value)}
              placeholder="비워두면 모든 메시지에 반응 · 예: 철수, @철수, 민수야"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              키워드를 적으면 해당 단어가 포함된 메시지에만 답장하고, 나머지 대화는 맥락 기억용으로만 조용히 저장합니다.
            </p>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? '저장 중...' : editingRoom ? '변경사항 저장' : '대화방 등록'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
