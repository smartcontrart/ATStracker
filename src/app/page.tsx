import React, { Suspense } from 'react';
import { ATSDashboard } from '@/components/ATSDashboard';

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen flex-col items-center justify-center gap-2 bg-slate-50 dark:bg-[#06070a] font-mono text-sm text-amber-600 dark:text-amber-400">
          <div className="flex items-center gap-2 text-lg font-black tracking-wide">
            <span className="text-slate-950 dark:text-white">Smart</span>
            <span className="text-amber-600 dark:text-amber-400">Berg</span>
            <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] text-black">
              DEGEN
            </span>
          </div>
          <div className="text-xs text-slate-500 dark:text-zinc-400">
            Providing wrong non-financial advice since 2026...
          </div>
        </div>
      }
    >
      <ATSDashboard />
    </Suspense>
  );
}
