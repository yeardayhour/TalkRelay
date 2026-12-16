/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { AndroidStudioView } from './components/AndroidStudioView.tsx';
import { ApprovalQueueView } from './components/ApprovalQueueView.tsx';
import { OwnerLockScreen } from './components/OwnerLockScreen.tsx';
import { RoomModal } from './components/RoomModal.tsx';
import { RoomsPersonaView } from './components/RoomsPersonaView.tsx';
import { SimulatorView } from './components/SimulatorView.tsx';
import { ToneLearningView } from './components/ToneLearningView.tsx';
import { TopNav, type ActiveTab } from './components/TopNav.tsx';
import { apiFetch, setOwnerToken, setUnauthorizedListener } from './lib/api.ts';
import type {
  AuthStatusPayload,
  BootstrapPayload,
  BridgeSettings,
  ChatMessage,
  MemoryCategory,
  PersonaMemory,
  QueueItem,
  RecencyWeightMode,
  ReplyMode,
  Room,
  RoomType,
  ToneConversationPair,
  ToneProfile,
  ToneSettings,
} from './types.ts';

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authStatus, setAuthStatus] = useState<AuthStatusPayload>({
    authenticated: false,
    setupRequired: false,
    usesEnvPasscode: false,
  });

  const [activeTab, setActiveTab] = useState<ActiveTab>('simulator');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [logs, setLogs] = useState<ChatMessage[]>([]);
  const [tones, setTones] = useState<ToneProfile[]>([]);
  const [memories, setMemories] = useState<PersonaMemory[]>([]);
  const [bridge, setBridge] = useState<BridgeSettings | null>(null);
  const [selectedRoomId, setSelectedRoomId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const res = await apiFetch('api/auth/status');
      if (res.ok) {
        const status = (await res.json()) as AuthStatusPayload;
        setAuthStatus(status);
      }
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedListener((setupRequired) => {
      setAuthStatus((prev) => ({
        authenticated: false,
        setupRequired: setupRequired ?? prev.setupRequired,
        usesEnvPasscode: prev.usesEnvPasscode,
      }));
      setBridge(null);
      setRooms([]);
      setQueue([]);
      setLogs([]);
    });
    void refreshAuthStatus();
    return () => setUnauthorizedListener(null);
  }, [refreshAuthStatus]);

  const loadBootstrap = useCallback(async (silent = false) => {
    if (!authStatus.authenticated) return;
    if (!silent) {
      setLoadError(null);
    }
    try {
      const res = await apiFetch('api/bootstrap');
      if (!res.ok) {
        throw new Error('서버 데이터를 불러오지 못했습니다.');
      }
      const data = (await res.json()) as BootstrapPayload;
      setRooms(data.rooms);
      setQueue(data.queue);
      setLogs(data.logs);
      setTones(data.tones || []);
      setMemories(data.memories || []);
      setBridge(data.bridge);
      setSelectedRoomId((prev) => {
        if (prev && data.rooms.some((r) => r.id === prev)) return prev;
        return data.rooms[0]?.id ?? '';
      });
    } catch (err) {
      if (!silent) {
        setLoadError(err instanceof Error ? err.message : '네트워크 오류가 발생했습니다.');
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [authStatus.authenticated]);

  useEffect(() => {
    if (!authStatus.authenticated) return;
    setLoading(true);
    void loadBootstrap(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadBootstrap(true);
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [authStatus.authenticated, loadBootstrap]);

  const handleAuthenticated = (token: string, status: AuthStatusPayload) => {
    setOwnerToken(token);
    setAuthStatus(status);
    setLoading(true);
  };

  const handleLockDashboard = async () => {
    try {
      await apiFetch('api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on lock
    }
    setOwnerToken(null);
    setAuthStatus((prev) => ({
      ...prev,
      authenticated: false,
      setupRequired: false,
    }));
    setBridge(null);
    setRooms([]);
    setQueue([]);
    setLogs([]);
  };

  const pendingCount = useMemo(
    () => queue.filter((q) => q.status === 'pending').length,
    [queue]
  );

  const handleSaveRoom = async (payload: {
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
  }) => {
    const isEdit = Boolean(payload.id);
    const url = isEdit ? `api/rooms/${encodeURIComponent(payload.id!)}` : 'api/rooms';
    const res = await apiFetch(url, {
      method: isEdit ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '대화방 저장에 실패했습니다.');
    }
    await loadBootstrap();
    if (!isEdit && data.room?.id) {
      setSelectedRoomId(data.room.id);
    }
  };

  const handleChangeRoomMode = async (roomId: string, mode: ReplyMode) => {
    const res = await apiFetch(`api/rooms/${encodeURIComponent(roomId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyMode: mode }),
    });
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || '모드 변경에 실패했습니다.');
    }
    await loadBootstrap();
  };

  const handleChangeRoomTone = async (roomId: string, toneProfileId: string | null) => {
    const res = await apiFetch(`api/rooms/${encodeURIComponent(roomId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toneProfileId }),
    });
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || '말투 연결 변경에 실패했습니다.');
    }
    await loadBootstrap();
  };

  const handleClearMemory = async (roomId: string) => {
    const res = await apiFetch(`api/rooms/${encodeURIComponent(roomId)}/messages`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      throw new Error('대화 기억 초기화에 실패했습니다.');
    }
    await loadBootstrap();
  };

  const handleDeleteMessage = async (roomId: string, messageId: string) => {
    const res = await apiFetch(
      `api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' }
    );
    if (!res.ok) {
      throw new Error('메시지 삭제에 실패했습니다.');
    }
    await loadBootstrap();
  };

  const handleCorrectMessage = async (
    roomId: string,
    messageId: string,
    correctedReply: string,
    incomingText?: string
  ): Promise<{ learnedToneName: string | null }> => {
    const res = await apiFetch(
      `api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(messageId)}/correct`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ correctedReply, incomingText }),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '답장 교정 저장에 실패했습니다.');
    }
    await loadBootstrap();
    return { learnedToneName: (data.learnedToneName as string | null) ?? null };
  };

  const handleDeleteRoom = async (roomId: string) => {
    const res = await apiFetch(`api/rooms/${encodeURIComponent(roomId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      throw new Error('대화방 삭제에 실패했습니다.');
    }
    await loadBootstrap();
  };

  const handleApproveQueue = async (
    id: string,
    finalReply: string,
    learnFromEdit = true
  ): Promise<{ learnedToneName: string | null }> => {
    const res = await apiFetch(`api/queue/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ finalReply, learnFromEdit }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '승인 처리에 실패했습니다.');
    await loadBootstrap();
    return { learnedToneName: (data.learnedToneName as string | null) ?? null };
  };

  const handleRegenerateQueue = async (id: string, extraInstruction?: string) => {
    const res = await apiFetch(`api/queue/${encodeURIComponent(id)}/regenerate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extraInstruction }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'AI 초안 재생성에 실패했습니다.');
    await loadBootstrap();
  };

  const handleDismissQueue = async (id: string) => {
    const res = await apiFetch(`api/queue/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '무시 처리에 실패했습니다.');
    await loadBootstrap();
  };

  const handleSimulateDispatch = async (id: string) => {
    const res = await apiFetch(`api/queue/${encodeURIComponent(id)}/simulate-dispatch`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '전송 완료 처리에 실패했습니다.');
    await loadBootstrap();
  };

  const handleRotateToken = async () => {
    const res = await apiFetch('api/bridge/token', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '토큰 발급에 실패했습니다.');
    setBridge(data.bridge);
    return { token: data.token as string, tokenPreview: data.tokenPreview as string };
  };

  const handleSaveBridgeSettings = async (patch: {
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
  }) => {
    const res = await apiFetch('api/bridge/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '설정 저장에 실패했습니다.');
    setBridge(data.bridge);
  };

  const handleDeleteLog = async (id: string) => {
    const res = await apiFetch(`api/logs/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('로그 삭제에 실패했습니다.');
    await loadBootstrap();
  };

  const handleClearLogs = async (): Promise<number> => {
    const res = await apiFetch('api/logs', { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '로그 비우기에 실패했습니다.');
    await loadBootstrap();
    return Number(data.deletedCount ?? 0);
  };

  const handleClearQueueHistory = async (): Promise<number> => {
    const res = await apiFetch('api/queue/history', { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '처리 기록 비우기에 실패했습니다.');
    await loadBootstrap();
    return Number(data.deletedCount ?? 0);
  };

  const handleSaveTone = async (payload: {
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
  }): Promise<ToneProfile> => {
    const isEdit = Boolean(payload.id);
    const url = isEdit ? `api/tones/${encodeURIComponent(payload.id!)}` : 'api/tones';
    const res = await apiFetch(url, {
      method: isEdit ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '말투 저장에 실패했습니다.');
    }
    await loadBootstrap();
    return data.tone as ToneProfile;
  };

  const handleDeleteTone = async (id: string) => {
    const res = await apiFetch(`api/tones/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || '말투 삭제에 실패했습니다.');
    }
    await loadBootstrap();
  };

  const handleApplyToneToAllRooms = async (id: string): Promise<number> => {
    const res = await apiFetch(`api/tones/${encodeURIComponent(id)}/apply-all`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '전체 대화방 적용에 실패했습니다.');
    }
    await loadBootstrap();
    return Number(data.updatedCount ?? 0);
  };

  const handleCreateMemory = async (payload: {
    category: MemoryCategory;
    scope: string;
    title: string;
    fact: string;
    keywords: string[];
  }) => {
    const res = await apiFetch('api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '기억 저장에 실패했습니다.');
    await loadBootstrap();
  };

  const handleUpdateMemory = async (
    id: string,
    patch: Partial<{
      category: MemoryCategory;
      scope: string;
      title: string;
      fact: string;
      keywords: string[];
    }>
  ) => {
    const res = await apiFetch(`api/memories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '기억 수정에 실패했습니다.');
    await loadBootstrap();
  };

  const handleDeleteMemory = async (id: string) => {
    const res = await apiFetch(`api/memories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('기억 삭제에 실패했습니다.');
    await loadBootstrap();
  };

  const handleLearnRoomMemory = async (
    roomId: string
  ): Promise<{ inserted: number; updated: number }> => {
    const res = await apiFetch(`api/rooms/${encodeURIComponent(roomId)}/learn-memory`, {
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '대화 기억 추출에 실패했습니다.');
    if (Array.isArray(data.allMemories)) {
      setMemories(data.allMemories as PersonaMemory[]);
    } else {
      await loadBootstrap();
    }
    return {
      inserted: Number(data.inserted ?? 0),
      updated: Number(data.updated ?? 0),
    };
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6">
        <div className="w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="h-5 w-1/2 animate-pulse rounded bg-slate-200" />
          <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-10 w-full animate-pulse rounded-lg bg-slate-100" />
        </div>
      </div>
    );
  }

  if (!authStatus.authenticated) {
    return (
      <OwnerLockScreen
        setupRequired={authStatus.setupRequired}
        usesEnvPasscode={authStatus.usesEnvPasscode}
        onAuthenticated={handleAuthenticated}
        onRefreshStatus={refreshAuthStatus}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <TopNav
        activeTab={activeTab}
        onChangeTab={setActiveTab}
        pendingCount={pendingCount}
        onNewRoom={() => {
          setEditingRoom(null);
          setModalOpen(true);
        }}
        onLock={() => void handleLockDashboard()}
      />

      <main className="mx-auto max-w-[1360px] px-6 py-8">
        {loading ? (
          <div className="space-y-6">
            <div className="h-14 w-1/3 animate-pulse rounded-xl bg-slate-200" />
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="h-96 animate-pulse rounded-xl bg-slate-200 lg:col-span-7" />
              <div className="h-96 animate-pulse rounded-xl bg-slate-200 lg:col-span-5" />
            </div>
          </div>
        ) : loadError || !bridge ? (
          <div className="rounded-xl border border-red-200 bg-white p-8 text-center">
            <AlertCircle className="mx-auto h-6 w-6 text-red-600" aria-hidden="true" />
            <p className="mt-2 text-sm font-semibold text-slate-900">
              {loadError || '초기 데이터를 불러올 수 없습니다.'}
            </p>
            <button
              type="button"
              onClick={() => void loadBootstrap(false)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>다시 시도</span>
            </button>
          </div>
        ) : (
          <>
            {activeTab === 'simulator' && (
              <SimulatorView
                rooms={rooms}
                tones={tones}
                memories={memories}
                bridge={bridge}
                selectedRoomId={selectedRoomId}
                onSelectRoom={setSelectedRoomId}
                onEditRoom={(room) => {
                  setEditingRoom(room);
                  setModalOpen(true);
                }}
                onChangeRoomMode={handleChangeRoomMode}
                onChangeRoomTone={handleChangeRoomTone}
                onClearMemory={handleClearMemory}
                onLearnRoomMemory={handleLearnRoomMemory}
                onDeleteMessage={handleDeleteMessage}
                onCorrectMessage={handleCorrectMessage}
                onSimulated={() => {
                  loadBootstrap();
                }}
                onGoToQueue={() => setActiveTab('queue')}
                onGoToTones={() => setActiveTab('tones')}
              />
            )}

            {activeTab === 'queue' && (
              <ApprovalQueueView
                queue={queue}
                logs={logs}
                onApprove={handleApproveQueue}
                onRegenerate={handleRegenerateQueue}
                onDismiss={handleDismissQueue}
                onSimulateDispatch={handleSimulateDispatch}
                onDeleteLog={handleDeleteLog}
                onClearLogs={handleClearLogs}
                onClearHistory={handleClearQueueHistory}
                onGoToSimulator={() => setActiveTab('simulator')}
              />
            )}

            {activeTab === 'rooms' && (
              <RoomsPersonaView
                rooms={rooms}
                tones={tones}
                bridge={bridge}
                usesEnvPasscode={authStatus.usesEnvPasscode}
                onNewRoom={() => {
                  setEditingRoom(null);
                  setModalOpen(true);
                }}
                onEditRoom={(room) => {
                  setEditingRoom(room);
                  setModalOpen(true);
                }}
                onChangeMode={handleChangeRoomMode}
                onClearMemory={handleClearMemory}
                onDeleteRoom={handleDeleteRoom}
                onTestInSimulator={(roomId) => {
                  setSelectedRoomId(roomId);
                  setActiveTab('simulator');
                }}
                onGoToTones={() => setActiveTab('tones')}
                onSaveBridgeSettings={handleSaveBridgeSettings}
              />
            )}

            {activeTab === 'tones' && (
              <ToneLearningView
                tones={tones}
                rooms={rooms}
                memories={memories}
                onSaveTone={handleSaveTone}
                onDeleteTone={handleDeleteTone}
                onApplyAllRooms={handleApplyToneToAllRooms}
                onCreateMemory={handleCreateMemory}
                onUpdateMemory={handleUpdateMemory}
                onDeleteMemory={handleDeleteMemory}
                onMemoriesUpdated={setMemories}
              />
            )}

            {activeTab === 'android' && (
              <AndroidStudioView
                bridge={bridge}
                onRotateToken={handleRotateToken}
              />
            )}
          </>
        )}
      </main>

      <RoomModal
        isOpen={modalOpen}
        editingRoom={editingRoom}
        tones={tones}
        onClose={() => {
          setModalOpen(false);
          setEditingRoom(null);
        }}
        onSave={handleSaveRoom}
      />
    </div>
  );
}
