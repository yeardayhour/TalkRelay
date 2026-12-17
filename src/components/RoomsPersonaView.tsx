import React, { useEffect, useState } from 'react';
import { Edit3, KeyRound, Plus, RotateCcw, Shield, Trash2 } from 'lucide-react';
import { apiFetch, setOwnerToken } from '../lib/api.ts';
import type {
  BridgeSettings,
  ReplyMode,
  Room,
  ToneProfile,
} from '../types.ts';

interface RoomsPersonaViewProps {
  rooms: Room[];
  tones: ToneProfile[];
  bridge: BridgeSettings;
  usesEnvPasscode: boolean;
  onNewRoom: () => void;
  onEditRoom: (room: Room) => void;
  onChangeMode: (roomId: string, mode: ReplyMode) => Promise<void>;
  onClearMemory: (roomId: string) => Promise<void>;
  onDeleteRoom: (roomId: string) => Promise<void>;
  onTestInSimulator: (roomId: string) => void;
  onGoToTones: () => void;
  onSaveBridgeSettings: (patch: {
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
  }) => Promise<void>;
}

const STATUS_PRESETS = [
  { label: '초기화', value: '' },
  { label: '운전 중', value: '지금 운전 중이라 길게 보기 어려워요. 도착 후 확인 예정.' },
  { label: '회의 중', value: '지금 회의 중이라 급한 용건만 짧게 답장 가능해요.' },
  { label: '집중 작업', value: '작업 집중 중이라 2시간 뒤쯤 여유롭게 답장 가능해요.' },
];

export const RoomsPersonaView: React.FC<RoomsPersonaViewProps> = ({
  rooms,
  tones,
  bridge,
  usesEnvPasscode,
  onNewRoom,
  onEditRoom,
  onChangeMode,
  onClearMemory,
  onDeleteRoom,
  onTestInSimulator,
  onGoToTones,
  onSaveBridgeSettings,
}) => {
  const [guardrails, setGuardrails] = useState(bridge.globalGuardrails);
  const [unknownMode, setUnknownMode] = useState<'approval' | 'off'>(
    bridge.defaultUnknownRoomMode
  );
  const [collectUnknownRooms, setCollectUnknownRooms] = useState<boolean>(
    bridge.collectUnknownRooms
  );
  const [togglingCollect, setTogglingCollect] = useState(false);
  const [defaultToneId, setDefaultToneId] = useState<string>(
    bridge.defaultToneProfileId ?? ''
  );
  const [quietEnabled, setQuietEnabled] = useState<boolean>(bridge.quietHoursEnabled);
  const [quietStart, setQuietStart] = useState<string>(bridge.quietHoursStart);
  const [quietEnd, setQuietEnd] = useState<string>(bridge.quietHoursEnd);
  const [myStatusNote, setMyStatusNote] = useState<string>(bridge.myStatusNote);
  const [sensitiveKeywords, setSensitiveKeywords] = useState<string>(bridge.sensitiveKeywords);
  const [ignoreMediaOnly, setIgnoreMediaOnly] = useState<boolean>(
    bridge.ignoreMediaOnlyNotifications
  );
  const [burstDebounceMs, setBurstDebounceMs] = useState<number>(
    bridge.burstDebounceMs ?? 3200
  );

  const [savingGlobal, setSavingGlobal] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setCollectUnknownRooms(bridge.collectUnknownRooms);
  }, [bridge.collectUnknownRooms]);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const handleGlobalSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGlobal(true);
    setSavedNotice(false);
    try {
      await onSaveBridgeSettings({
        globalGuardrails: guardrails,
        defaultUnknownRoomMode: unknownMode,
        defaultToneProfileId: defaultToneId || null,
        collectUnknownRooms,
        quietHoursEnabled: quietEnabled,
        quietHoursStart: quietStart,
        quietHoursEnd: quietEnd,
        myStatusNote,
        sensitiveKeywords,
        ignoreMediaOnlyNotifications: ignoreMediaOnly,
        burstDebounceMs: Math.max(0, Math.min(15000, Math.round(burstDebounceMs))),
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleToggleCollectUnknownRooms = async () => {
    if (togglingCollect) return;
    const next = !collectUnknownRooms;
    setCollectUnknownRooms(next);
    setTogglingCollect(true);
    try {
      await onSaveBridgeSettings({ collectUnknownRooms: next });
    } catch {
      setCollectUnknownRooms(!next);
    } finally {
      setTogglingCollect(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordMessage(null);
    if (newPassword.length < 4) {
      setPasswordMessage({ type: 'err', text: '새 비밀번호는 4자 이상으로 입력해 주세요.' });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordMessage({ type: 'err', text: '새 비밀번호 확인 값이 일치하지 않습니다.' });
      return;
    }

    setChangingPassword(true);
    try {
      const res = await apiFetch('api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword: confirmNewPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || '비밀번호 변경에 실패했습니다.');
      }
      if (data.token) {
        setOwnerToken(data.token as string);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordMessage({
        type: 'ok',
        text: '관리자 비밀번호가 변경되었으며, 다른 기존 세션은 즉시 해제되었습니다.',
      });
    } catch (err) {
      setPasswordMessage({
        type: 'err',
        text: err instanceof Error ? err.message : '비밀번호 변경 중 오류가 발생했습니다.',
      });
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            대화방별 페르소나 및 규칙
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            대화방마다 기억 수(최대 200건), 대답 텀, 한 줄씩 나눠 보내기, 알림창 기록 유지 여부를 개별 제어합니다.
          </p>
        </div>

        <button
          type="button"
          onClick={onNewRoom}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>새 대화방 추가</span>
        </button>
      </div>

      {rooms.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center">
          <p className="text-sm font-semibold text-slate-900">등록된 대화방 규칙이 없습니다.</p>
          <p className="mt-1 text-xs text-slate-500">
            새 대화방을 추가하면 상대방에 맞는 말투와 자동/승인 규칙을 지정할 수 있습니다.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {rooms.map((room) => {
            const linkedTone = room.toneProfileId
              ? tones.find((t) => t.id === room.toneProfileId)
              : null;
            return (
              <article
                key={room.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-slate-900 truncate">
                        {room.displayName}
                      </h2>
                      <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">
                        키 <span className="font-mono">{room.roomKey}</span> ·{' '}
                        {room.roomType === 'group' ? '단톡방' : '1:1'} · 기억{' '}
                        <span className="tabular-nums">{room.contextWindow}</span>건 · 텀{' '}
                        <span className="tabular-nums">
                          {room.replyDelayMinSeconds}~{room.replyDelayMaxSeconds}초
                        </span>
                        {room.splitReplyEnabled ? ' · 분할 전송' : ' · 한 번에 전송'}
                        {room.keepNotifRecord ? ' · 알림유지' : ''}
                        {linkedTone ? ` · 말투 ${linkedTone.name}` : ''}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => onEditRoom(room)}
                      aria-label={`${room.displayName} 편집`}
                      className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Mode Segmented Toggle */}
                  <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
                    {(
                      [
                        { id: 'auto', label: '자동 답장' },
                        { id: 'approval', label: '승인 모드' },
                        { id: 'off', label: '끄기' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onChangeMode(room.id, m.id)}
                        className={`rounded-md py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          room.replyMode === m.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <p className="line-clamp-3 text-xs leading-relaxed text-slate-600">
                    {room.personaPrompt}
                  </p>
                  {room.triggerKeywords.length > 0 && (
                    <p className="text-[11px] text-slate-500">
                      호출 키워드: {room.triggerKeywords.join(', ')}
                    </p>
                  )}
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-slate-100 pt-3.5 text-xs">
                  <button
                    type="button"
                    onClick={() => onTestInSimulator(room.id)}
                    className="font-semibold text-slate-900 hover:underline underline-offset-2"
                  >
                    시뮬레이터에서 테스트 →
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onClearMemory(room.id)}
                      title="최근 대화 기억 초기화"
                      className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteRoom(room.id)}
                      title="대화방 삭제"
                      className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Global Guardrails, Status Note, Quiet Hours & Safety Policies */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3 border-b border-slate-200 pb-4">
          <Shield className="mt-0.5 h-5 w-5 text-slate-700" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold text-slate-900">
              실사용 안전 규칙 · 내 상태 메모 · 방해 금지 시간
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              모든 대화방에 공통 적용되는 안전 규칙과, 내 현재 상황(운전/회의), 야간 방해 금지 시간대를 설정합니다.
            </p>
          </div>
        </div>

        <form onSubmit={handleGlobalSave} className="mt-5 space-y-5">
          {/* Current Status Note */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="my-status-note" className="text-xs font-semibold text-slate-700">
                현재 내 상태 메모 (전역 상황 컨텍스트)
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                {STATUS_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setMyStatusNote(p.value)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              id="my-status-note"
              type="text"
              value={myStatusNote}
              onChange={(e) => setMyStatusNote(e.target.value)}
              placeholder="예: 오늘 오후 6시까지 회의 중 / 지금 운전 중이라 짧게만 확인 가능"
              className="w-full rounded-lg border border-slate-200 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            {/* Quiet Hours */}
            <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                <input
                  type="checkbox"
                  checked={quietEnabled}
                  onChange={(e) => setQuietEnabled(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                />
                <span>야간 방해 금지 시간 (자동 답장 대신 승인 대기로 전환)</span>
              </label>
              <div className="flex items-center gap-2 text-xs">
                <input
                  type="time"
                  value={quietStart}
                  onChange={(e) => setQuietStart(e.target.value)}
                  disabled={!quietEnabled}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 disabled:opacity-50"
                />
                <span className="text-slate-500">부터</span>
                <input
                  type="time"
                  value={quietEnd}
                  onChange={(e) => setQuietEnd(e.target.value)}
                  disabled={!quietEnabled}
                  className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 disabled:opacity-50"
                />
                <span className="text-slate-500">까지 (한국 시간)</span>
              </div>
            </div>

            {/* Unknown Room Mode & Media Filter */}
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-200/80 pb-3">
                <div className="space-y-0.5">
                  <span className="block text-xs font-semibold text-slate-800">
                    새 대화방 자동 등록
                  </span>
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    {collectUnknownRooms
                      ? '켜짐: 미등록 새 대화방 알림이 오면 페르소나 목록에 자동 등록합니다.'
                      : '꺼짐: 미등록 새 대화방은 페르소나·대화 기록·메시지 로그에 전혀 남기지 않고 무시합니다. (AI 비서 전체 전원과는 별개)'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={collectUnknownRooms}
                  aria-label="새 대화방 자동 등록"
                  disabled={togglingCollect}
                  onClick={handleToggleCollectUnknownRooms}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none disabled:opacity-60 ${
                    collectUnknownRooms ? 'bg-slate-900' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                      collectUnknownRooms ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className={!collectUnknownRooms ? 'opacity-50' : ''}>
                <span className="mb-1.5 block text-xs font-semibold text-slate-700">
                  새 대화방 자동 등록 시 기본 응답 모드
                </span>
                <div className="inline-grid grid-cols-2 gap-1 rounded-lg bg-slate-200/70 p-1">
                  <button
                    type="button"
                    disabled={!collectUnknownRooms}
                    onClick={() => setUnknownMode('off')}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                      unknownMode === 'off'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    끄기 · 기록만 (권장)
                  </button>
                  <button
                    type="button"
                    disabled={!collectUnknownRooms}
                    onClick={() => setUnknownMode('approval')}
                    className={`rounded-md px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap disabled:cursor-not-allowed ${
                      unknownMode === 'approval'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    승인 대기함
                  </button>
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={ignoreMediaOnly}
                  onChange={(e) => setIgnoreMediaOnly(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                />
                <span>&lsquo;사진을 보냈습니다&rsquo;, &lsquo;이모티콘&rsquo; 등 미디어 단독 알림 무시</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="default-tone-select"
                  className="text-xs font-semibold text-slate-700"
                >
                  새 대화방 자동 생성 시 기본 적용할 내 말투
                </label>
                <button
                  type="button"
                  onClick={onGoToTones}
                  className="text-xs font-semibold text-slate-700 hover:underline underline-offset-2"
                >
                  내 말투 학습 →
                </button>
              </div>
              <select
                id="default-tone-select"
                value={defaultToneId}
                onChange={(e) => setDefaultToneId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              >
                <option value="">기본 말투 없음 (페르소나 지침만 사용)</option>
                {tones.map((tone) => (
                  <option key={tone.id} value={tone.id}>
                    {tone.name} (예시 {tone.sampleMessages.length}문장)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="sensitive-keywords"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                민감 키워드 (포함 시 자동답장 대신 승인 대기 전환)
              </label>
              <input
                id="sensitive-keywords"
                type="text"
                value={sensitiveKeywords}
                onChange={(e) => setSensitiveKeywords(e.target.value)}
                placeholder="예: 계좌,송금,이체,비밀번호,인증번호,신분증,급해"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Consecutive Message Burst Debounce Setting */}
          <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <label
                  htmlFor="burst-debounce-ms"
                  className="block text-xs font-semibold text-slate-800"
                >
                  연속 카톡 합치기 대기 시간 · 디바운스 (웹 시뮬레이터 기준, ms)
                </label>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  상대가 짧은 간격으로 여러 줄 보낼 때 한 턴으로 묶기 위해 기다리는 시간입니다. 휴대폰 실전 값은 안드로이드 앱 <strong>[권한 및 설정]</strong>에서 바로 조절할 수 있습니다.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { label: '즉시 (0ms)', value: 0 },
                  { label: '1.5초', value: 1500 },
                  { label: '3.2초 (기본)', value: 3200 },
                  { label: '5초', value: 5000 },
                  { label: '8초', value: 8000 },
                ].map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setBurstDebounceMs(preset.value)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      burstDebounceMs === preset.value
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <input
                id="burst-debounce-ms"
                type="number"
                min={0}
                max={15000}
                step={100}
                value={burstDebounceMs}
                onChange={(e) => setBurstDebounceMs(Number(e.target.value) || 0)}
                className="w-36 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <span className="text-xs text-slate-600 tabular-nums">
                ms ({(Math.max(0, Math.min(15000, burstDebounceMs)) / 1000).toFixed(1)}초 대기)
              </span>
            </div>
          </div>

          <div>
            <label
              htmlFor="global-guardrails"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              전역 안전 프롬프트
            </label>
            <textarea
              id="global-guardrails"
              rows={3}
              value={guardrails}
              onChange={(e) => setGuardrails(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-3">
            {savedNotice && (
              <span className="text-xs font-semibold text-emerald-700">
                전역 정책이 저장되었습니다.
              </span>
            )}
            <button
              type="submit"
              disabled={savingGlobal}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
            >
              {savingGlobal ? '저장 중...' : '전역 설정 저장'}
            </button>
          </div>
        </form>
      </section>

      {/* Owner Access Password Security Section */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3 border-b border-slate-200 pb-4">
          <KeyRound className="mt-0.5 h-5 w-5 text-slate-700" aria-hidden="true" />
          <div>
            <h2 className="text-base font-bold text-slate-900">
              웹 관리자 접근 잠금 · 비밀번호 관리
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              외부인이 웹 URL로 들어오더라도 비밀번호 없이는 대화방·말투·토큰 화면에 접근할 수 없습니다.
            </p>
          </div>
        </div>

        {usesEnvPasscode ? (
          <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-relaxed text-slate-700">
            현재 서버 환경 변수 <span className="font-mono font-semibold">ADMIN_ACCESS_CODE</span>가 설정되어 있습니다. 비밀번호를 바꾸려면 OCI/서버의 <span className="font-mono">.env</span>에서 <span className="font-mono">ADMIN_ACCESS_CODE</span> 값을 수정하고 서버를 재시작해 주세요.
          </p>
        ) : (
          <form onSubmit={handlePasswordChange} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label
                  htmlFor="owner-current-pw"
                  className="mb-1.5 block text-xs font-semibold text-slate-700"
                >
                  현재 비밀번호
                </label>
                <input
                  id="owner-current-pw"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="owner-new-pw"
                  className="mb-1.5 block text-xs font-semibold text-slate-700"
                >
                  새 비밀번호 (4자 이상)
                </label>
                <input
                  id="owner-new-pw"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
              <div>
                <label
                  htmlFor="owner-confirm-pw"
                  className="mb-1.5 block text-xs font-semibold text-slate-700"
                >
                  새 비밀번호 확인
                </label>
                <input
                  id="owner-confirm-pw"
                  type="password"
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {passwordMessage ? (
                <span
                  className={`text-xs font-semibold ${
                    passwordMessage.type === 'ok' ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {passwordMessage.text}
                </span>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={changingPassword}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50"
              >
                {changingPassword ? '변경 중...' : '관리자 비밀번호 변경'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
};
