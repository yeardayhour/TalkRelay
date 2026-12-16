import React, { useEffect, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  Download,
  FolderOpen,
  KeyRound,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import type { BridgeSettings } from '../types.ts';

interface AndroidProjectFile {
  path: string;
  filename: string;
  content: string;
}

interface AndroidStudioViewProps {
  bridge: BridgeSettings;
  onRotateToken: () => Promise<{ token: string; tokenPreview: string }>;
}

export const AndroidStudioView: React.FC<AndroidStudioViewProps> = ({
  bridge,
  onRotateToken,
}) => {
  const [files, setFiles] = useState<AndroidProjectFile[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(true);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);

  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [showBridgeOptions, setShowBridgeOptions] = useState(false);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);
  const [confirmRotateAck, setConfirmRotateAck] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingFiles(true);
    setFilesError(null);
    apiFetch('api/android/files')
      .then(async (res) => {
        if (!res.ok) throw new Error('안드로이드 프로젝트 파일을 불러오지 못했습니다.');
        return res.json();
      })
      .then((data) => {
        if (active) {
          setFiles(data.files || []);
          setSelectedIndex(0);
        }
      })
      .catch((err) => {
        if (active) setFilesError(err instanceof Error ? err.message : '오류가 발생했습니다.');
      })
      .finally(() => {
        if (active) setLoadingFiles(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const activeFile = files[selectedIndex] || null;

  const handleCopy = async (text: string, id: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDownloadZip = async () => {
    if (files.length === 0) return;
    setDownloadingZip(true);
    try {
      const zip = new JSZip();
      const rootFolder = zip.folder('TalkRelayAndroid');
      for (const f of files) {
        let content = f.content;
        if (f.filename === 'local.properties.example' && revealedToken) {
          content = `${content.trimEnd()}\nTALKRELAY_SERVER_URL=${bridge.appUrl}\nTALKRELAY_BRIDGE_TOKEN=${revealedToken}\n`;
        }
        rootFolder?.file(f.path, content);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'TalkRelayAndroid.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloadingZip(false);
    }
  };

  const handleGenerateToken = async () => {
    if (!confirmRotateAck) return;
    setRotating(true);
    try {
      const res = await onRotateToken();
      setRevealedToken(res.token);
      setConfirmRotateOpen(false);
      setConfirmRotateAck(false);
    } finally {
      setRotating(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header + Primary ZIP Download CTA */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            안드로이드 단독 실행 앱 (TalkRelayAndroid)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            웹 서버 없이 휴대폰에서 직접 카카오톡 알림을 감지(<span className="font-mono">NotificationListenerService</span>)해 최대 200건 대화 기억, 대답 텀·연속 카톡 묶기, 한 줄씩 말풍선 분할 전송(<span className="font-mono">RemoteInput</span>), 알림창 기록 유지까지 지원하는 완성형 Android Studio 프로젝트입니다.
          </p>
        </div>

        <button
          type="button"
          disabled={downloadingZip || files.length === 0}
          onClick={handleDownloadZip}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          <span>
            {downloadingZip
              ? 'ZIP 생성 중...'
              : `Android Studio 프로젝트 ZIP 받기 (${files.length}개 파일)`}
          </span>
        </button>
      </div>

      {/* 3-Step Quickstart Answering Android Studio Setup */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <FolderOpen className="h-4 w-4 text-slate-700" aria-hidden="true" />
            <span>01. Android Studio 설치 후 바로 열기</span>
          </div>
          <h2 className="text-sm font-bold text-slate-900">
            새 프로젝트를 직접 만들지 않아도 됩니다
          </h2>
          <p className="text-xs leading-relaxed text-slate-600">
            Android Studio를 설치한 뒤 위 <strong>ZIP 받기</strong>로 압축을 풀고 <strong>File → Open</strong>으로 <span className="font-mono">TalkRelayAndroid</span> 폴더를 바로 열면 Gradle 설정과 전체 Kotlin 코드가 즉시 로드됩니다.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <KeyRound className="h-4 w-4 text-slate-700" aria-hidden="true" />
            <span>02. local.properties에 API 키 넣기</span>
          </div>
          <h2 className="text-sm font-bold text-slate-900">
            앱 내부에 API 키를 하드코딩하지 않습니다
          </h2>
          <p className="text-xs leading-relaxed text-slate-600">
            Android Studio가 생성하는 루트 <span className="font-mono">local.properties</span> 파일 맨 아래에 <span className="font-mono">GEMINI_API_KEY=본인키</span>를 한 줄 추가하면 <span className="font-mono">BuildConfig</span>로 안전하게 주입됩니다.
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Smartphone className="h-4 w-4 text-slate-700" aria-hidden="true" />
            <span>03. 휴대폰 설치 및 권한 2가지 켜기</span>
          </div>
          <h2 className="text-sm font-bold text-slate-900">
            상단 알림 승인 및 자동답장 기록 유지까지 내장
          </h2>
          <p className="text-xs leading-relaxed text-slate-600">
            승인 모드에서는 폰 상단 알림에 <strong>초안 전송 / 무시</strong> 버튼이 바로 뜨며, 자동 답장 후에도 상단 알림창에 카톡 기록을 남겨두는 채널이 내장되어 있습니다. Android 14 이상은 <strong>⋮ → 제한된 설정 허용</strong> 후 알림 접근 권한을 켜면 동작합니다.
          </p>
        </div>
      </div>

      {/* Complete Android Project File Explorer */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              프로젝트 소스 코드 탐색기
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              단독 실행형 SQLite 저장소(<span className="font-mono">LocalStore.kt</span>), Gemini 연동(<span className="font-mono">GeminiReplyService.kt</span>), 알림 리스너 및 안드로이드 UI(<span className="font-mono">MainActivity.kt</span>)가 모두 포함됩니다.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {files.length} files · Kotlin + Gradle 8.9
          </span>
        </div>

        {loadingFiles ? (
          <div className="space-y-3 p-6">
            <div className="h-8 w-full animate-pulse rounded-lg bg-slate-100" />
            <div className="h-80 w-full animate-pulse rounded-xl bg-slate-100" />
          </div>
        ) : filesError ? (
          <div className="flex items-center gap-2 p-6 text-sm text-red-700">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{filesError}</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12">
            {/* Left File Tree List */}
            <aside className="border-b border-slate-200 bg-slate-50 p-3 lg:col-span-4 lg:border-b-0 lg:border-r">
              <div className="space-y-1 max-h-[520px] overflow-y-auto">
                {files.map((file, idx) => {
                  const isActive = idx === selectedIndex;
                  return (
                    <button
                      key={file.path}
                      type="button"
                      onClick={() => setSelectedIndex(idx)}
                      className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                        isActive
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-slate-200/60'
                      }`}
                    >
                      <div className="font-mono text-xs font-semibold truncate">
                        {file.filename}
                      </div>
                      <div
                        className={`font-mono text-[10px] truncate ${
                          isActive ? 'text-slate-300' : 'text-slate-500'
                        }`}
                      >
                        {file.path}
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Code Viewer */}
            <div className="p-5 lg:col-span-8 space-y-3">
              {activeFile && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-800">
                      TalkRelayAndroid/{activeFile.path}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(activeFile.content, activeFile.path)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                    >
                      {copiedId === activeFile.path ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                          <span>복사됨</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          <span>파일 복사</span>
                        </>
                      )}
                    </button>
                  </div>

                  <pre className="max-h-[470px] overflow-auto rounded-xl border border-slate-200 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                    {activeFile.content}
                  </pre>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Optional Server Bridge Section (Secondary / Collapsible) */}
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              선택 사항: 이 웹 서버를 백엔드 브릿지로 함께 쓰고 싶다면
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              안드로이드 앱 설정에서 &lsquo;TalkRelay 웹 서버 브릿지 연동&rsquo;을 선택하면, 폰에 Gemini API 키를 넣지 않고도 이 웹 서버를 통해 답장을 생성할 수 있습니다.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowBridgeOptions((v) => !v)}
            className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            {showBridgeOptions ? '브릿지 정보 닫기' : '서버 브릿지 토큰 관리'}
          </button>
        </div>

        {showBridgeOptions && (
          <div className="mt-4 space-y-4 border-t border-slate-200 pt-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-1">
                <span className="text-xs font-semibold text-slate-700">TALKRELAY_SERVER_URL</span>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <code className="truncate font-mono text-xs text-slate-800">{bridge.appUrl}</code>
                  <button
                    type="button"
                    onClick={() => handleCopy(bridge.appUrl, 'server-url')}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 shrink-0"
                  >
                    {copiedId === 'server-url' ? '복사됨' : '복사'}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-xs font-semibold text-slate-700">TALKRELAY_BRIDGE_TOKEN</span>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                  <code className="truncate font-mono text-xs text-slate-800">
                    {revealedToken
                      ? revealedToken
                      : bridge.tokenPreview || '미발급'}
                  </code>
                  <button
                    type="button"
                    disabled={rotating}
                    onClick={() => {
                      setConfirmRotateAck(false);
                      setConfirmRotateOpen((v) => !v);
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 shrink-0"
                  >
                    {bridge.hasToken ? '토큰 재발급...' : '토큰 발급...'}
                  </button>
                </div>
              </div>
            </div>

            {confirmRotateOpen && (
              <div className="rounded-xl border border-red-200 bg-red-50/80 p-4 space-y-3">
                <div className="flex items-start gap-2.5 text-xs text-red-900">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-bold">
                      {bridge.hasToken
                        ? '브릿지 토큰 재발급 확인 (오클릭 방지)'
                        : '새 브릿지 토큰 발급 확인'}
                    </p>
                    <p className="leading-relaxed text-red-800">
                      {bridge.hasToken
                        ? '새 토큰을 발급하면 현재 휴대폰에 설치된 TalkRelay 앱의 기존 토큰이 즉시 무효화되어 브릿지 연결이 끊깁니다. 새 토큰을 넣어 APK를 다시 빌드·설치할 때만 진행해 주세요.'
                        : '새 토큰을 발급한 뒤에는 반드시 아래 ZIP 파일이나 local.properties에 토큰을 넣어 안드로이드 앱을 빌드해야 연결됩니다.'}
                    </p>
                  </div>
                </div>

                <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-medium text-slate-800">
                  <input
                    type="checkbox"
                    checked={confirmRotateAck}
                    onChange={(e) => setConfirmRotateAck(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 accent-red-600"
                  />
                  <span>
                    {bridge.hasToken
                      ? '기존 안드로이드 앱의 브릿지 연결이 즉시 끊어지는 것을 확인했습니다.'
                      : '새 브릿지 토큰을 발급하여 앱 빌드에 적용할 것을 확인했습니다.'}
                  </span>
                </label>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmRotateOpen(false);
                      setConfirmRotateAck(false);
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    취소
                  </button>
                  <button
                    type="button"
                    disabled={!confirmRotateAck || rotating}
                    onClick={handleGenerateToken}
                    className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {rotating ? '발급 중...' : '확인 · 새 토큰 발급'}
                  </button>
                </div>
              </div>
            )}

            {revealedToken && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                <span>
                  지금 상단의 <strong>ZIP 받기</strong>를 누르면 <span className="font-mono">local.properties.example</span>에 위 서버 주소와 토큰이 함께 포함됩니다.
                </span>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
