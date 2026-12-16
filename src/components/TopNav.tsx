import React from 'react';
import { Lock, Plus } from 'lucide-react';

export type ActiveTab = 'simulator' | 'queue' | 'rooms' | 'tones' | 'android';

interface TopNavProps {
  activeTab: ActiveTab;
  onChangeTab: (tab: ActiveTab) => void;
  pendingCount: number;
  onNewRoom: () => void;
  onLock: () => void;
}

export const TopNav: React.FC<TopNavProps> = ({
  activeTab,
  onChangeTab,
  pendingCount,
  onNewRoom,
  onLock,
}) => {
  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'android', label: '안드로이드 프로젝트' },
    { id: 'simulator', label: '웹 시뮬레이터' },
    {
      id: 'queue',
      label: pendingCount > 0 ? `승인 대기함 (${pendingCount})` : '승인 대기함',
    },
    { id: 'rooms', label: '대화방 페르소나' },
    { id: 'tones', label: '내 말투 학습' },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 pt-[env(safe-area-inset-top)] backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1360px] items-center justify-between gap-6 px-6 py-3.5">
        <button
          type="button"
          onClick={() => onChangeTab('simulator')}
          className="text-left text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-slate-900"
        >
          TalkRelay
        </button>

        <nav
          aria-label="주요 메뉴"
          className="flex items-center gap-6 overflow-x-auto text-sm font-medium"
        >
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeTab(item.id)}
                className={`relative py-1.5 whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-slate-900 ${
                  isActive
                    ? 'font-semibold text-slate-900'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <span className="tabular-nums">{item.label}</span>
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-slate-900"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onLock}
            title="웹 대시보드 즉시 잠금"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>잠금</span>
          </button>

          <button
            type="button"
            onClick={onNewRoom}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>새 대화방</span>
          </button>
        </div>
      </div>
    </header>
  );
};

