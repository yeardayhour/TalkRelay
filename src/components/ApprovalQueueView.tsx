import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  Send,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { ChatMessage, QueueItem } from '../types.ts';

interface ApprovalQueueViewProps {
  queue: QueueItem[];
  logs: ChatMessage[];
  onApprove: (
    id: string,
    finalReply: string,
    learnFromEdit?: boolean
  ) => Promise<{ learnedToneName?: string | null } | void>;
  onRegenerate: (id: string, extraInstruction?: string) => Promise<void>;
  onDismiss: (id: string) => Promise<void>;
  onSimulateDispatch: (id: string) => Promise<void>;
  onDeleteLog: (id: string) => Promise<void>;
  onClearLogs: () => Promise<number>;
  onClearHistory: () => Promise<number>;
  onGoToSimulator: () => void;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function getQueueStatusText(status: QueueItem['status']): {
  label: string;
  colorClass: string;
} {
  switch (status) {
    case 'pending':
      return { label: '승인 대기 중', colorClass: 'text-amber-700' };
    case 'approved_queued':
      return { label: '안드로이드 전송 대기', colorClass: 'text-emerald-700' };
    case 'dispatched':
      return { label: '카톡 전송 완료', colorClass: 'text-slate-700' };
    case 'dismissed':
      return { label: '무시됨', colorClass: 'text-slate-400' };
  }
}

export const ApprovalQueueView: React.FC<ApprovalQueueViewProps> = ({
  queue,
  logs,
  onApprove,
  onRegenerate,
  onDismiss,
  onSimulateDispatch,
  onDeleteLog,
  onClearLogs,
  onClearHistory,
  onGoToSimulator,
}) => {
  const [subTab, setSubTab] = useState<'pending' | 'logs' | 'history'>('pending');
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [learnEditMap, setLearnEditMap] = useState<Record<string, boolean>>({});
  const [regenHints, setRegenHints] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const activeItems = useMemo(
    () => queue.filter((q) => q.status === 'pending' || q.status === 'approved_queued'),
    [queue]
  );

  const historyItems = useMemo(
    () => queue.filter((q) => q.status === 'dispatched' || q.status === 'dismissed'),
    [queue]
  );

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        m.senderName.toLowerCase().includes(q) ||
        (m.roomDisplayName || '').toLowerCase().includes(q)
    );
  }, [logs, searchQuery]);

  const handleAction = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : '요청 처리 중 오류가 발생했습니다.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            승인 대기함 및 메시지 로그
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            승인 모드로 설정된 대화방의 AI 답장 초안을 검토·수정한 뒤 전송하거나 전체 대화 로그를 조회합니다.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          {(
            [
              { id: 'pending', label: `대기 및 아웃박스 (${activeItems.length})` },
              { id: 'logs', label: `전체 로그 (${logs.length})` },
              { id: 'history', label: `처리 완료 (${historyItems.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium tabular-nums transition-colors whitespace-nowrap ${
                subTab === t.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {subTab === 'pending' && (
        <>
          {activeItems.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center">
              <p className="text-sm font-semibold text-slate-900">
                현재 승인을 기다리는 답장 초안이 없습니다.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                시뮬레이터에서 승인 모드 대화방(예: 박지훈 팀장님, 우리집 단톡방)으로 메시지를 테스트해 보세요.
              </p>
              <button
                type="button"
                onClick={onGoToSimulator}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800"
              >
                시뮬레이터로 이동
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {activeItems.map((item) => {
                const draftValue = draftEdits[item.id] ?? item.finalReply;
                const statusInfo = getQueueStatusText(item.status);
                const isBusy = busyId === item.id;

                return (
                  <article
                    key={item.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-sm font-bold text-slate-900">
                          {item.roomDisplayName}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-600">발신자: {item.senderName}</span>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {formatDateTime(item.createdAt)}
                        </span>
                      </div>

                      <div className={`inline-flex items-center gap-1.5 text-xs font-semibold ${statusInfo.colorClass}`}>
                        {item.status === 'pending' ? (
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{statusInfo.label}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                      <div className="lg:col-span-5 space-y-1.5">
                        <div className="text-xs font-semibold text-slate-500">
                          수신된 카카오톡 메시지
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-800">
                          {item.incomingText}
                        </div>
                      </div>

                      <div className="lg:col-span-7 space-y-2">
                        <div className="flex items-center justify-between">
                          <label
                            htmlFor={`draft-${item.id}`}
                            className="block text-xs font-semibold text-slate-700"
                          >
                            AI 추천 답장 초안 (줄바꿈 시 한 줄씩 나눠 전송)
                          </label>
                          <span className="font-mono text-[11px] tabular-nums text-slate-500">
                            {Math.max(
                              1,
                              draftValue
                                .split(/\r?\n/)
                                .map((s) => s.trim())
                                .filter(Boolean).length
                            )}
                            개 말풍선
                          </span>
                        </div>
                        <textarea
                          id={`draft-${item.id}`}
                          rows={3}
                          disabled={item.status !== 'pending' || isBusy}
                          value={draftValue}
                          onChange={(e) =>
                            setDraftEdits((prev) => ({
                              ...prev,
                              [item.id]: e.target.value,
                            }))
                          }
                          className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 focus:border-slate-900 focus:outline-none disabled:bg-slate-50 disabled:text-slate-600"
                        />

                        {item.status === 'pending' ? (
                          <div className="space-y-2 pt-1">
                            {draftValue.trim() !== item.aiDraft.trim() && (
                              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-amber-900">
                                <input
                                  type="checkbox"
                                  checked={learnEditMap[item.id] !== false}
                                  onChange={(e) =>
                                    setLearnEditMap((prev) => ({
                                      ...prev,
                                      [item.id]: e.target.checked,
                                    }))
                                  }
                                  className="h-3.5 w-3.5 rounded border-slate-300 accent-slate-900"
                                />
                                <span>수정한 답장을 내 말투(Few-Shot 대화쌍)에 자동 학습하기</span>
                              </label>
                            )}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={regenHints[item.id] ?? ''}
                                  onChange={(e) =>
                                    setRegenHints((prev) => ({
                                      ...prev,
                                      [item.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="재생성 힌트 (예: 더 짧게, 더 정중하게)"
                                  className="w-52 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleAction(item.id, async () => {
                                      setNotice(null);
                                      await onRegenerate(item.id, regenHints[item.id]);
                                      setDraftEdits((prev) => {
                                        const copy = { ...prev };
                                        delete copy[item.id];
                                        return copy;
                                      });
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                                >
                                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>다시 생성</span>
                                </button>
                              </div>

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleAction(item.id, () => onDismiss(item.id))
                                  }
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 hover:text-red-700 disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>무시</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy || !draftValue.trim()}
                                  onClick={() =>
                                    handleAction(item.id, async () => {
                                      setNotice(null);
                                      const res = await onApprove(
                                        item.id,
                                        draftValue.trim(),
                                        learnEditMap[item.id] !== false
                                      );
                                      if (res && res.learnedToneName) {
                                        setNotice(
                                          `답장을 승인했고, 수정하신 표현을 "${res.learnedToneName}" 말투 대화쌍에 자동 학습했습니다.`
                                        );
                                      }
                                    })
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
                                >
                                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>답장 승인</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs">
                            <span className="text-emerald-900">
                              안드로이드 앱이 아웃박스(<span className="font-mono">GET /api/kakao/outbox</span>)를 조회해 RemoteInput으로 전송할 준비가 되었습니다.
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleAction(item.id, () => onSimulateDispatch(item.id))
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-3 py-1 font-semibold text-white hover:bg-emerald-800 whitespace-nowrap"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>휴대폰 전송 완료 시뮬레이션</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {subTab === 'logs' && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">최근 수신 및 AI 답장 로그</h2>
              <p className="text-[11px] text-slate-500">
                표시되는 기록을 개별 삭제하거나 전체 비우기할 수 있습니다.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-64 sm:flex-initial">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="대화방, 발신자, 내용 검색..."
                  className="w-full rounded-lg border border-slate-200 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              {logs.length > 0 && (
                confirmClearLogs ? (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyId === 'clear_logs'}
                      onClick={() =>
                        handleAction('clear_logs', async () => {
                          const cnt = await onClearLogs();
                          setConfirmClearLogs(false);
                          setNotice(`전체 메시지 로그 ${cnt}건을 비웠습니다.`);
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>정말 비우기</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearLogs(false)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                    >
                      취소
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearLogs(true)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>로그 전체 지우기</span>
                  </button>
                )
              )}
            </div>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              검색 조건에 맞는 메시지 로그가 없습니다.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">시각</th>
                    <th className="px-4 py-2.5 font-semibold">대화방</th>
                    <th className="px-4 py-2.5 font-semibold">방향 / 발신자</th>
                    <th className="px-4 py-2.5 font-semibold">메시지 내용</th>
                    <th className="px-4 py-2.5 font-semibold">상태</th>
                    <th className="px-4 py-2.5 font-semibold text-right">소스</th>
                    <th className="px-3 py-2.5 font-semibold text-right">삭제</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatDateTime(log.createdAt)}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                        {log.roomDisplayName || log.roomKey || '-'}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700 whitespace-nowrap">
                        {log.direction === 'outgoing' ? '발신' : '수신'} · {log.senderName}
                      </td>
                      <td className="px-4 py-2.5 text-slate-800 max-w-md truncate">
                        {log.content}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`font-medium ${
                            log.status === 'auto_sent' || log.status === 'approved_sent'
                              ? 'text-emerald-700'
                              : log.status === 'pending_approval' || log.status === 'pending_dispatch'
                                ? 'text-amber-700'
                                : log.status === 'dispatch_failed'
                                  ? 'text-red-700'
                                  : 'text-slate-500'
                          }`}
                        >
                          {log.status === 'auto_sent' && '자동 전송'}
                          {log.status === 'approved_sent' && '승인 전송'}
                          {log.status === 'pending_dispatch' && '모바일 전송 대기'}
                          {log.status === 'dispatch_failed' && '모바일 전송 실패'}
                          {log.status === 'pending_approval' && '승인 대기'}
                          {log.status === 'ignored' && '꺼짐(기록)'}
                          {log.status === 'dismissed' && '무시됨'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-slate-500 whitespace-nowrap">
                        {log.source}
                      </td>
                      <td className="px-3 py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          disabled={busyId === log.id}
                          onClick={() =>
                            handleAction(log.id, () => onDeleteLog(log.id))
                          }
                          aria-label="로그 삭제"
                          className="rounded p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'history' && (
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
            <h2 className="text-sm font-semibold text-slate-900">
              처리 완료 및 무시된 대기열 기록 ({historyItems.length})
            </h2>
            {historyItems.length > 0 && (
              confirmClearHistory ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyId === 'clear_history'}
                    onClick={() =>
                      handleAction('clear_history', async () => {
                        const cnt = await onClearHistory();
                        setConfirmClearHistory(false);
                        setNotice(`처리 완료 기록 ${cnt}건을 비웠습니다.`);
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>정말 비우기</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(false)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
                  >
                    취소
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearHistory(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-700 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>처리 기록 비우기</span>
                </button>
              )
            )}
          </div>
          {historyItems.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              아직 승인 완료되거나 무시된 대기열 기록이 없습니다.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {historyItems.map((item) => {
                const statusInfo = getQueueStatusText(item.status);
                return (
                  <li key={item.id} className="p-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-slate-900">
                          {item.roomDisplayName}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-600">{item.senderName}</span>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {formatDateTime(item.updatedAt)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 truncate">
                        수신: {item.incomingText}
                      </p>
                      <p className="text-xs font-medium text-slate-800 truncate">
                        답장: {item.finalReply}
                      </p>
                    </div>
                    <div className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 ${statusInfo.colorClass}`}>
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{statusInfo.label}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
