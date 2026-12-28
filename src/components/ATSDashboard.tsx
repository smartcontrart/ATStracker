'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChartsView } from '@/components/charts/ChartsView';
import {
  type DegenSupportPhase,
  DegenSupportSequence,
  openMcDonaldsDraftEmail,
} from '@/components/easter-egg/DegenSupportSequence';
import { KonamiYoloOverlay } from '@/components/easter-egg/KonamiYoloOverlay';
import { YoloFallingKnifeButton } from '@/components/easter-egg/YoloFallingKnifeModal';
import { Sidebar } from '@/components/layout/Sidebar';
import { ScreenerView } from '@/components/screener/ScreenerView';
import { compareScreenerResults } from '@/lib/atsScreener';
import { refreshLiveQuotesForCategory } from '@/lib/liveQuoteRescore';
import { decodeCompactSnapshot } from '@/lib/snapshotCodec';
import { cn } from '@/lib/utils';
import { type ActiveDashboardView, useATSStore } from '@/store/useATSStore';
import type { AssetCategory, ScreenerResult } from '@/types/ats';

const VALID_CATEGORIES = new Set<AssetCategory>([
  'stocks',
  'crypto',
  'forex',
  'commodities',
]);

export const ATSDashboard: React.FC = () => {
  const router = useRouter();
  const searchParams = useSearchParams();

  const {
    theme,
    toggleTheme,
    activeView,
    activeCategory,
    setActiveView,
    setActiveCategory,
    selectAssetAndNavigate,
    selectedAsset,
    watchlists,
    screenerResults,
    screenerLoading,
    snapshotChecked,
    loadSnapshot,
    markSnapshotChecked,
    getActiveSymbolsForCategory,
    startCategoryScan,
    appendScreenerBatch,
    finishCategoryScan,
  } = useATSStore();

  const warmupInFlightRef = useRef<Set<AssetCategory>>(new Set());

  const [degenPhase, setDegenPhase] = useState<DegenSupportPhase>('idle');
  const [flipOriginY, setFlipOriginY] = useState<string>('50vh');
  const shellRef = useRef<HTMLDivElement | null>(null);
  const sequenceTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const gravityAnimationsRef = useRef<Animation[]>([]);

  const clearDegenEffects = useCallback(() => {
    for (const t of sequenceTimersRef.current) clearTimeout(t);
    sequenceTimersRef.current = [];
    for (const anim of gravityAnimationsRef.current) {
      try {
        anim.cancel();
      } catch {
        // Already stopped
      }
    }
    gravityAnimationsRef.current = [];
  }, []);

  const handleResetDegenSequence = useCallback(() => {
    clearDegenEffects();
    setDegenPhase('idle');
  }, [clearDegenEffects]);

  // Drop every visible element under real gravity inside the 180°-rotated shell,
  // stopping each element precisely when it hits the bottom edge of the browser window.
  const triggerWindowFloorGravity = useCallback((): number => {
    const shell = shellRef.current;
    if (!shell || typeof window === 'undefined') return 1200;

    const SELECTOR = [
      '.sb-chart-header',
      '.sb-chart-hud',
      '.sb-chart-canvas',
      'aside nav button',
      'aside .space-y-1 > button',
      'main table tbody tr',
      'main > div > .grid > *',
      'main > div > div > .grid > *',
      'main > div > div:first-child > div',
      'main > div > div',
    ].join(', ');

    const rawNodes = Array.from(
      shell.querySelectorAll<HTMLElement>(SELECTOR)
    );
    const uniqueNodes = Array.from(new Set(rawNodes));

    // Keep only non-overlapping leaf targets so parents never double-translate their children
    const leafNodes = uniqueNodes.filter(
      (el) => !uniqueNodes.some((other) => other !== el && el.contains(other))
    );

    const viewportH = window.innerHeight;
    const floorY = viewportH - 6;
    let maxLandingMs = 900;

    const anims: Animation[] = [];

    leafNodes.forEach((el, idx) => {
      const rect = el.getBoundingClientRect();
      // Only animate elements currently visible in the viewport
      if (rect.width === 0 || rect.height === 0) return;
      if (rect.bottom < -20 || rect.top > viewportH + 20) return;

      // Subtle tilt: wider elements (charts/cards) tilt gently so corners rest cleanly on the window floor
      const maxTilt = rect.width > 260 ? 6 : 13;
      const tiltDeg =
        ((idx % 2 === 0 ? 1 : -1) * (2 + ((idx * 37) % 100) / 100 * (maxTilt - 2)));
      const driftX = (idx % 2 === 0 ? -1 : 1) * (4 + ((idx * 19) % 18));

      // Account for tilted corner overhang so lowest corner touches the exact bottom of the window
      const cornerOverhang =
        Math.abs(Math.sin((tiltDeg * Math.PI) / 180)) * (rect.width * 0.45);
      const fallPx = Math.max(0, floorY - rect.bottom - cornerOverhang);

      // Inside a rotate(180deg) container, local -Y moves visually DOWN toward window bottom
      const localDropY = -fallPx;
      const bounceBackY = localDropY + Math.min(26, fallPx * 0.085);
      const tinySettleY = localDropY + Math.min(8, fallPx * 0.025);

      // Physics-inspired fall duration: t ~ sqrt(2d/g)
      const fallDurMs = Math.round(420 + Math.sqrt(Math.max(40, fallPx)) * 34);
      const delayMs = Math.round((idx % 7) * 55 + Math.random() * 140);
      const totalMs = delayMs + fallDurMs;
      if (totalMs > maxLandingMs) maxLandingMs = totalMs;

      const anim = el.animate(
        [
          {
            transform: 'translate3d(0px, 0px, 0px) rotate(0deg)',
            easing: 'cubic-bezier(0.55, 0.055, 0.675, 0.19)',
            offset: 0,
          },
          {
            transform: `translate3d(${driftX}px, ${localDropY}px, 0px) rotate(${tiltDeg}deg)`,
            easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)',
            offset: 0.78,
          },
          {
            transform: `translate3d(${driftX * 1.05}px, ${bounceBackY}px, 0px) rotate(${tiltDeg * 0.85}deg)`,
            easing: 'cubic-bezier(0.55, 0.055, 0.675, 0.19)',
            offset: 0.89,
          },
          {
            transform: `translate3d(${driftX * 1.08}px, ${localDropY}px, 0px) rotate(${tiltDeg * 1.02}deg)`,
            easing: 'ease-out',
            offset: 0.95,
          },
          {
            transform: `translate3d(${driftX * 1.08}px, ${tinySettleY}px, 0px) rotate(${tiltDeg}deg)`,
            easing: 'ease-in',
            offset: 0.975,
          },
          {
            transform: `translate3d(${driftX * 1.08}px, ${localDropY}px, 0px) rotate(${tiltDeg}deg)`,
            offset: 1,
          },
        ],
        {
          duration: fallDurMs,
          delay: delayMs,
          fill: 'forwards',
        }
      );

      anims.push(anim);
    });

    gravityAnimationsRef.current = anims;
    return maxLandingMs;
  }, []);

  const handleTriggerDegenSupport = useCallback(() => {
    if (degenPhase !== 'idle') {
      handleResetDegenSequence();
      return;
    }

    clearDegenEffects();
    if (typeof window !== 'undefined') {
      const viewportCenterY = Math.round(
        window.scrollY + window.innerHeight / 2
      );
      setFlipOriginY(`${viewportCenterY}px`);
    }

    // 1) 4-second "Fixing your portfolio..." loading bar
    setDegenPhase('loading');

    // 2) At 4.0s: flip the entire screen 180° upside down (700ms transition)
    const tFlip = setTimeout(() => {
      setDegenPhase('flipped');
    }, 4000);

    // 3) At 4.78s (right after 180° flip finishes): detach & drop elements to the exact window floor
    const tShatter = setTimeout(() => {
      setDegenPhase('shattered');
      const maxLandingMs = triggerWindowFloorGravity();

      // 4) Pause exactly 2.0 seconds AFTER the last element touches the bottom of the window,
      //    then show fatal error modal & open the computer's email app with McDonald's draft
      const tCrash = setTimeout(() => {
        setDegenPhase('crashed');
        openMcDonaldsDraftEmail();
      }, maxLandingMs + 2000);

      sequenceTimersRef.current.push(tCrash);
    }, 4780);

    sequenceTimersRef.current = [tFlip, tShatter];
  }, [
    clearDegenEffects,
    degenPhase,
    handleResetDegenSequence,
    triggerWindowFloorGravity,
  ]);

  useEffect(() => {
    return () => clearDegenEffects();
  }, [clearDegenEffects]);

  // Press Escape at any time to abort / restore gravity
  useEffect(() => {
    if (degenPhase === 'idle') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleResetDegenSequence();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [degenPhase, handleResetDegenSequence]);

  const isScreenFlipped =
    degenPhase === 'flipped' ||
    degenPhase === 'shattered' ||
    degenPhase === 'crashed';
  const isScreenShattered =
    degenPhase === 'shattered' || degenPhase === 'crashed';

  // Apply persisted Dark / Day theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  // Synchronize deep-link URL query parameters (?view=charts&symbol=AAPL&category=stocks) into Zustand
  useEffect(() => {
    const viewParam = searchParams.get('view');
    const symbolParam = searchParams.get('symbol');
    const categoryParam = searchParams.get('category') as AssetCategory | null;

    const validCategory: AssetCategory =
      categoryParam && VALID_CATEGORIES.has(categoryParam)
        ? categoryParam
        : selectedAsset.category;

    if (symbolParam) {
      selectAssetAndNavigate(symbolParam.toUpperCase(), validCategory);
    } else if (viewParam === 'charts' || viewParam === 'screener') {
      setActiveView(viewParam);
      if (categoryParam && VALID_CATEGORIES.has(categoryParam)) {
        setActiveCategory(categoryParam);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Background warmup when starting directly on the 6-Chart Page so Sidebar Top Hit List
  // and Quick Switch tickers always load the full ranked snapshot (falling back to live warmup).
  useEffect(() => {
    if (activeView !== 'charts') return;
    const category = activeCategory;
    if (
      screenerResults[category].length > 0 ||
      screenerLoading[category] ||
      warmupInFlightRef.current.has(category)
    ) {
      return;
    }

    warmupInFlightRef.current.add(category);

    (async () => {
      try {
        if (!snapshotChecked[category]) {
          try {
            const snapRes = await fetch(
              `/api/snapshot?category=${encodeURIComponent(category)}`
            );
            if (snapRes.ok) {
              const snapJson = await snapRes.json();
              if (snapJson?.available) {
                const decoded = decodeCompactSnapshot(snapJson);
                if (decoded.results.length > 0) {
                  loadSnapshot(category, {
                    scannedAt: decoded.scannedAt || new Date().toISOString(),
                    universes: decoded.universes || {},
                    results: decoded.results,
                  });
                  void refreshLiveQuotesForCategory(category);
                  return;
                }
              }
            }
          } catch {
            // Fall through to live warmup
          }
          markSnapshotChecked(category);
        }

        const warmupSymbols = getActiveSymbolsForCategory(category).slice(0, 25);
        if (warmupSymbols.length === 0) return;

        startCategoryScan(category, warmupSymbols.length, false);
        const qs = new URLSearchParams({
          category,
          symbols: warmupSymbols.join(','),
        });

        try {
          const res = await fetch(`/api/screener?${qs.toString()}`);
          const json = res.ok ? await res.json() : null;
          if (json) {
            appendScreenerBatch(
              category,
              (json.results || []) as ScreenerResult[],
              warmupSymbols.length,
              warmupSymbols.length
            );
          }
        } finally {
          finishCategoryScan(category, null);
        }
      } finally {
        warmupInFlightRef.current.delete(category);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCategory, activeView, screenerResults]);

  const handleNavigateView = useCallback(
    (view: ActiveDashboardView) => {
      setActiveView(view);
      if (view === 'screener') {
        router.push('/?view=screener', { scroll: false });
      } else {
        const qs = new URLSearchParams({
          view: 'charts',
          symbol: selectedAsset.symbol,
          category: selectedAsset.category,
        });
        router.push(`/?${qs.toString()}`, { scroll: false });
      }
    },
    [router, selectedAsset.category, selectedAsset.symbol, setActiveView]
  );

  const handleSelectCandidate = useCallback(
    (symbol: string, category: AssetCategory) => {
      selectAssetAndNavigate(symbol, category);
      const qs = new URLSearchParams({
        view: 'charts',
        symbol,
        category,
      });
      router.push(`/?${qs.toString()}`, { scroll: false });
    },
    [router, selectAssetAndNavigate]
  );

  const handleSwitchCategory = useCallback(
    (nextCategory: AssetCategory) => {
      setActiveCategory(nextCategory);

      if (activeView === 'charts') {
        const topScanned = [...screenerResults[nextCategory]].sort((a, b) =>
          compareScreenerResults(a, b, 'STATE')
        )[0];
        const fallbackSymbol =
          topScanned?.symbol ||
          watchlists[nextCategory][0] ||
          (nextCategory === 'crypto'
            ? 'BTCUSDT'
            : nextCategory === 'forex'
            ? 'EURUSD=X'
            : nextCategory === 'commodities'
            ? 'GC=F'
            : 'AAPL');

        selectAssetAndNavigate(fallbackSymbol, nextCategory);
        const qs = new URLSearchParams({
          view: 'charts',
          symbol: fallbackSymbol,
          category: nextCategory,
        });
        router.push(`/?${qs.toString()}`, { scroll: false });
      } else {
        const qs = new URLSearchParams({
          view: 'screener',
          category: nextCategory,
        });
        router.push(`/?${qs.toString()}`, { scroll: false });
      }
    },
    [
      activeView,
      router,
      screenerResults,
      selectAssetAndNavigate,
      setActiveCategory,
      watchlists,
    ]
  );

  return (
    <>
      <KonamiYoloOverlay />
      <DegenSupportSequence
        phase={degenPhase}
        onReset={handleResetDegenSequence}
      />

      <div
        ref={shellRef}
        style={{
          transformOrigin: `50% ${flipOriginY}`,
          transform: isScreenFlipped ? 'rotate(180deg)' : 'rotate(0deg)',
        }}
        className={cn(
          'flex min-h-screen flex-col text-slate-900 dark:text-zinc-100 lg:flex-row transition-transform duration-700 ease-in-out',
          isScreenShattered && 'degen-gravity-shells'
        )}
      >
        <Sidebar
          onNavigateView={handleNavigateView}
          onSelectAsset={handleSelectCandidate}
          onSwitchCategory={handleSwitchCategory}
          gravityFlipped={degenPhase !== 'idle'}
          onToggleGravityFlip={handleTriggerDegenSupport}
        />

      <div className="flex flex-1 flex-col min-w-0">
        {/* Bloomberg-meets-Degen Terminal Status Bar + YOLO + Dark/Day Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-4 py-1.5 font-mono text-[10px] tracking-wider text-slate-500 dark:border-zinc-800/90 dark:bg-[#080a0f]/95 dark:text-zinc-400">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400 animate-pulse shadow-[0_0_8px_#34d399]" />
              LIVE TAPE
            </span>
            <span className="text-slate-300 dark:text-zinc-700">|</span>
            <span className="font-black text-amber-600 dark:text-amber-400">
              SmartBerg
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-zinc-700">
              //
            </span>
            <span className="hidden sm:inline text-slate-600 dark:text-zinc-400">
              Providing wrong non-financial advice since 2026
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden xl:inline text-slate-500 dark:text-zinc-500">
              <span className="rounded border border-amber-400/60 bg-amber-50 px-1 py-0.5 text-amber-800 font-bold dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300">
                ⌘K &lt;GO&gt;
              </span>{' '}
              SNIPE
            </span>

            {/* Pure Falling Knife YOLO Button */}
            <YoloFallingKnifeButton onSelectAsset={handleSelectCandidate} />

            {/* Dark / Day Theme Switch */}
            <button
              type="button"
              onClick={toggleTheme}
              title={
                theme === 'dark'
                  ? 'Switch to Day Theme'
                  : 'Switch to Dark Degen Theme'
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-slate-100 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-800 transition-colors hover:border-amber-500 hover:bg-amber-50 dark:border-zinc-700 dark:bg-[#111622] dark:text-amber-300 dark:hover:border-amber-400 dark:hover:bg-amber-500/10"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3 w-3 text-amber-400" />
                  <span>Day Theme</span>
                </>
              ) : (
                <>
                  <Moon className="h-3 w-3 text-indigo-600" />
                  <span>Dark Theme</span>
                </>
              )}
            </button>
          </div>
        </div>

        <main className="flex-1 min-w-0 p-4 sm:p-6 overflow-y-auto">
          {activeView === 'screener' ? (
            <ScreenerView
              onSelectCandidate={handleSelectCandidate}
              onSwitchCategory={handleSwitchCategory}
            />
          ) : (
            <ChartsView
              onBackToScreener={() => handleNavigateView('screener')}
              onChangeTicker={handleSelectCandidate}
            />
          )}
        </main>
      </div>
      </div>
    </>
  );
};
