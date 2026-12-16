import React, { useState } from 'react';
import { AlertCircle, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import type { AuthStatusPayload } from '../types.ts';

interface OwnerLockScreenProps {
  setupRequired: boolean;
  usesEnvPasscode: boolean;
  onAuthenticated: (token: string, status: AuthStatusPayload) => void;
  onRefreshStatus: () => Promise<void>;
}

export const OwnerLockScreen: React.FC<OwnerLockScreenProps> = ({
  setupRequired,
  usesEnvPasscode,
  onAuthenticated,
  onRefreshStatus,
}) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (setupRequired) {
      if (password.length < 4) {
        setError('비밀번호는 최소 4자 이상으로 설정해 주세요.');
        return;
      }
      if (password !== confirmPassword) {
        setError('비밀번호 확인 값이 일치하지 않습니다.');
        return;
      }
    } else if (!password) {
      setError('관리자 비밀번호를 입력해 주세요.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = setupRequired ? 'api/auth/setup' : 'api/auth/login';
      const body = setupRequired
        ? { password, confirmPassword }
        : { password };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 409) {
          await onRefreshStatus();
        }
        throw new Error(data.error || '인증에 실패했습니다.');
      }
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(data.token as string, data.status as AuthStatusPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : '인증 처리 중 오류가 발생했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-7 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
            {setupRequired ? (
              <KeyRound className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Lock className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <div>
            <p className="text-xs font-semibold tracking-tight text-slate-500">
              TalkRelay Studio · 본인 전용 접근 제어
            </p>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">
              {setupRequired ? '관리자 비밀번호 최초 설정' : '웹 대시보드 잠금 해제'}
            </h1>
          </div>
        </div>

        <p className="mt-4 text-xs leading-relaxed text-slate-600">
          {setupRequired
            ? '카톡 대화 내용, 페르소나, 브릿지 토큰을 외부인이 볼 수 없도록 본인만 아는 관리자 비밀번호를 먼저 설정해 주세요.'
            : '이 사이트는 소유자 전용으로 잠겨 있습니다. 등록된 비밀번호를 입력해야 대시보드와 API를 사용할 수 있습니다.'}
        </p>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label
              htmlFor="owner-passcode"
              className="mb-1.5 block text-xs font-semibold text-slate-700"
            >
              {setupRequired ? '새 관리자 비밀번호 (4자 이상)' : '관리자 비밀번호'}
            </label>
            <input
              id="owner-passcode"
              type="password"
              autoFocus
              autoComplete={setupRequired ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호를 입력하세요"
              className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>

          {setupRequired && (
            <div>
              <label
                htmlFor="owner-passcode-confirm"
                className="mb-1.5 block text-xs font-semibold text-slate-700"
              >
                비밀번호 확인
              </label>
              <input
                id="owner-passcode-confirm"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="동일한 비밀번호를 다시 입력하세요"
                className="w-full rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting
              ? '확인 중...'
              : setupRequired
                ? '비밀번호 저장 후 대시보드 열기'
                : '잠금 해제'}
          </button>
        </form>

        <div className="mt-5 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11px] leading-relaxed text-slate-600">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-700" aria-hidden="true" />
          <span>
            {usesEnvPasscode
              ? '현재 서버 환경 변수(ADMIN_ACCESS_CODE)로 잠금이 제어되고 있습니다. 안드로이드 브릿지 API는 별도 전용 토큰으로 계속 동작합니다.'
              : '세션은 브라우저 영구 저장소(localStorage)에 남지 않으며, 탭을 닫거나 잠금 버튼을 누르면 즉시 다시 보호됩니다.'}
          </span>
        </div>
      </div>
    </div>
  );
};
