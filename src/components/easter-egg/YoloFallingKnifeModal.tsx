'use client';

import React, { useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  Flame,
  Loader2,
  RefreshCw,
  Skull,
  TrendingDown,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { decodeCompactSnapshot } from '@/lib/snapshotCodec';
import { cn, formatPrice } from '@/lib/utils';
import { useATSStore } from '@/store/useATSStore';
import { ALL_TIMEFRAMES, type AssetCategory, type ScreenerResult } from '@/types/ats';

interface YoloFallingKnifeButtonProps {
  onSelectAsset: (symbol: string, category: AssetCategory) => void;
}

interface FallingKnifeCandidate {
  row: ScreenerResult;
  knifeScore: number;
  bearSarCount: number;
  totalGreenSupports: number;
  totalRedResistances: number;
  totalPierced: number;
  expandingBearTfs: number;
  roast: string;
}

const DEGEN_ROASTS = [
  'Zero floor, maximum gravity. Catch it with your bare hands.',
  'Why wait for higher-timeframe support when you can buy literal freefall?',
  'SmartBerg™ confirms: there is mathematically no bottom in sight.',
  'Providing wrong non-financial advice since 2026 — this knife has no handle.',
  'Overhead resistance stacked to the stratosphere. Support? Never heard of her.',
  'Every indicator screaming bearish. Perfect time to mortgage the cat.',
  'Smashed straight through support like it owed it money.',
];

function evaluateFallingKnife(row: ScreenerResult): FallingKnifeCandidate {
  let bearSarCount = 0;
  let totalGreenSupports = 0;
  let totalRedResistances = 0;
  let totalPierced = 0;
  let expandingBearTfs = 0;

  for (const tf of ALL_TIMEFRAMES) {
    const h = row.horizonMatrix?.[tf];
    if (!h) continue;
    if (h.sarState === 'BEAR' || h.sarState === 'BEAR_FLIP') {
      bearSarCount++;
    }
    totalGreenSupports += h.greenCount ?? 0;
    totalRedResistances += h.redCount ?? 0;
    totalPierced += h.piercedCount ?? 0;
    if (
      h.bbState === 'EXPANDING' &&
      (h.sarState === 'BEAR' || h.sarState === 'BEAR_FLIP')
    ) {
      expandingBearTfs++;
    }
  }

  let score = 0;

  // 1. Red bloodbath today (heavily favor steep negative 24h drops)
  if (row.change24hPct < 0) {
    score += Math.min(42, Math.abs(row.change24hPct) * 6.5);
  } else {
    score -= 35;
  }

  // 2. Bearish SAR waterfall across timeframes (up to 6/6)
  score += bearSarCount * 7;

  // 3. No valid BUY support setup (pure falling knife = NOT bouncing off HTF support!)
  if (row.atsState === 'INVALIDATED') {
    score += 22;
  } else if (row.atsState === 'NO SETUP') {
    score += 14;
  } else if (row.setupSide === 'BUY') {
    // Disqualify legit support setups
    score -= 45;
  }

  // 4. Zero / minimal unbroken green supports below + heavy overhead red resistances
  if (totalGreenSupports === 0) {
    score += 20;
  } else if (totalGreenSupports <= 2) {
    score += 10;
  } else {
    score -= Math.min(18, totalGreenSupports * 2);
  }

  score += Math.min(15, totalRedResistances * 1.2);
  score += Math.min(12, totalPierced * 1.5);
  score += expandingBearTfs * 4;

  const roast =
    DEGEN_ROASTS[
      Math.abs(
        row.symbol.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0) +
          Math.round(Math.abs(row.change24hPct) * 10)
      ) % DEGEN_ROASTS.length
    ];

  return {
    row,
    knifeScore: Math.max(0, Math.min(100, Math.round(score))),
    bearSarCount,
    totalGreenSupports,
    totalRedResistances,
    totalPierced,
    expandingBearTfs,
    roast,
  };
}

export const YoloFallingKnifeButton: React.FC<YoloFallingKnifeButtonProps> = ({
  onSelectAsset,
}) => {
  const { screenerResults, snapshotCache, loadSnapshot } = useATSStore();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [candidate, setCandidate] = useState<FallingKnifeCandidate | null>(null);
  const [poolSize, setPoolSize] = useState(0);
  const lastPickedRef = useRef<Set<string>>(new Set());

  const pickKnifeFromRows = useCallback((rows: ScreenerResult[]) => {
    const stocksOnly = rows.filter(
      (r) =>
        r.category === 'stocks' &&
        Number.isFinite(r.livePrice) &&
        r.livePrice > 0
    );

    const scored = stocksOnly
      .map(evaluateFallingKnife)
      .filter((c) => c.row.change24hPct < 0 && c.row.setupSide !== 'BUY')
      .sort((a, b) => b.knifeScore - a.knifeScore);

    // Fallback if somehow every scanned stock is green today: still pick worst bear-SAR zero-support names
    const ranked =
      scored.length > 0
        ? scored
        : stocksOnly
            .map(evaluateFallingKnife)
            .sort((a, b) => b.knifeScore - a.knifeScore);

    const topPool = ranked.slice(0, Math.min(25, ranked.length));
    setPoolSize(topPool.length);

    if (topPool.length === 0) {
      setCandidate(null);
      return;
    }

    // Avoid repeating recently suggested knives until we've cycled through the pool
    let fresh = topPool.filter((c) => !lastPickedRef.current.has(c.row.symbol));
    if (fresh.length === 0) {
      lastPickedRef.current.clear();
      fresh = topPool;
    }

    const picked = fresh[Math.floor(Math.random() * fresh.length)];
    lastPickedRef.current.add(picked.row.symbol);
    setCandidate(picked);
  }, []);

  const handleRollKnife = useCallback(async () => {
    setOpen(true);
    const existingRows =
      snapshotCache.stocks?.results?.length
        ? snapshotCache.stocks.results
        : screenerResults.stocks;

    if (existingRows.length > 0) {
      pickKnifeFromRows(existingRows);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/snapshot?category=stocks');
      if (res.ok) {
        const json = await res.json();
        if (json?.available) {
          const decoded = decodeCompactSnapshot(json);
          if (decoded.results.length > 0) {
            loadSnapshot('stocks', {
              scannedAt: decoded.scannedAt || new Date().toISOString(),
              universes: decoded.universes || {},
              results: decoded.results,
            });
            pickKnifeFromRows(decoded.results);
            return;
          }
        }
      }
      // Fallback live mini-scan if snapshot unavailable
      const fallbackRes = await fetch(
        '/api/screener?category=stocks&symbols=INTC,BA,PFE,MRNA,NKE,SNAP,PYPL,BABA,WBA,PLUG,RIVN,LCID,GME,AMC,DJT'
      );
      if (fallbackRes.ok) {
        const fJson = await fallbackRes.json();
        pickKnifeFromRows((fJson.results || []) as ScreenerResult[]);
      }
    } catch {
      setCandidate(null);
    } finally {
      setLoading(false);
    }
  }, [loadSnapshot, pickKnifeFromRows, screenerResults.stocks, snapshotCache.stocks]);

  return (
    <>
      <button
        type="button"
        onClick={() => void handleRollKnife()}
        title="YOLO: Suggest a certified pure falling-knife stonk (zero support, maximum gravity)"
        className="inline-flex items-center gap-1 rounded-md border border-rose-500/70 bg-gradient-to-r from-rose-600 to-amber-500 px-2.5 py-1 font-mono text-[10px] font-black uppercase tracking-wider text-white shadow-sm transition-all hover:scale-105 hover:brightness-110 active:scale-95 dark:shadow-[0_0_14px_rgba(244,63,94,0.45)]"
      >
        <Flame className="h-3 w-3 fill-yellow-200 text-yellow-100" />
        <span>YOLO 🔪</span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{ zIndex: 9999 }}
            className="fixed inset-0 flex items-center justify-center bg-slate-900/60 dark:bg-black/80 p-4 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          >
            <div
              className="relative w-full max-w-lg overflow-hidden rounded-2xl border-2 border-rose-500/70 bg-white text-slate-900 shadow-2xl dark:bg-[#0b0e14] dark:text-zinc-100 dark:shadow-[0_0_55px_rgba(244,63,94,0.28)]"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-rose-200 bg-gradient-to-r from-rose-600 via-rose-500 to-amber-500 px-5 py-3.5 text-white dark:border-rose-500/40">
                <div className="flex items-center gap-2 font-mono">
                  <Skull className="h-5 w-5 shrink-0" />
                  <div>
                    <div className="text-sm font-black uppercase tracking-widest">
                      SmartBerg YOLO · Falling Knife Picker
                    </div>
                    <div className="text-[10px] opacity-90">
                      Providing wrong non-financial advice since 2026
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-md bg-black/20 p-1 text-white hover:bg-black/35"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Body */}
              <div className="p-5 space-y-4">
                {loading ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-8 font-mono text-xs text-rose-600 dark:text-rose-400">
                    <Loader2 className="h-6 w-6 animate-spin" />
                    <span>Scanning Stonks for maximum structural damage...</span>
                  </div>
                ) : !candidate ? (
                  <div className="py-6 text-center font-mono text-sm text-slate-500 dark:text-zinc-400">
                    No falling knives loaded yet — let the Stonks scanner finish
                    and try again!
                  </div>
                ) : (
                  <>
                    {/* Big Ticker + Dump */}
                    <div className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-500/40 dark:bg-rose-950/20">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-2xl sm:text-3xl font-black text-slate-950 dark:text-white">
                            {candidate.row.displaySymbol}
                          </span>
                          <span className="rounded bg-rose-600 px-2 py-0.5 font-mono text-[10px] font-black uppercase text-white">
                            🔪 PURE KNIFE
                          </span>
                        </div>
                        {candidate.row.name && (
                          <p className="mt-0.5 text-sm font-semibold text-slate-700 dark:text-zinc-300 truncate">
                            {candidate.row.name}
                          </p>
                        )}
                      </div>

                      <div className="text-right font-mono shrink-0">
                        <div className="text-xl font-black text-slate-950 dark:text-white">
                          {formatPrice(candidate.row.livePrice, 'stocks')}
                        </div>
                        <div
                          className={cn(
                            'inline-flex items-center gap-1 text-sm font-black',
                            candidate.row.change24hPct < 0
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                          )}
                        >
                          <TrendingDown className="h-4 w-4" />
                          {candidate.row.change24hPct >= 0 ? '+' : ''}
                          {candidate.row.change24hPct.toFixed(2)}%
                        </div>
                      </div>
                    </div>

                    {/* Roast Quote */}
                    <p className="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3.5 py-2.5 font-mono text-xs sm:text-sm font-semibold italic text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
                      &ldquo;{candidate.roast}&rdquo;
                    </p>

                    {/* Real Falling-Knife Metrics Grid */}
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 font-mono">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-zinc-800 dark:bg-[#10141f]">
                        <div className="text-[10px] uppercase text-slate-500 dark:text-zinc-400">
                          Knife Rating
                        </div>
                        <div className="mt-0.5 text-base font-black text-rose-600 dark:text-rose-400">
                          {candidate.knifeScore}/100
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-zinc-800 dark:bg-[#10141f]">
                        <div className="text-[10px] uppercase text-slate-500 dark:text-zinc-400">
                          Bearish SARs
                        </div>
                        <div className="mt-0.5 text-base font-black text-rose-600 dark:text-rose-400">
                          {candidate.bearSarCount}/6 TFs
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-zinc-800 dark:bg-[#10141f]">
                        <div className="text-[10px] uppercase text-slate-500 dark:text-zinc-400">
                          Floor Supports
                        </div>
                        <div className="mt-0.5 text-base font-black text-slate-900 dark:text-white">
                          {candidate.totalGreenSupports}{' '}
                          <span className="text-[10px] font-normal text-rose-500">
                            {candidate.totalGreenSupports === 0 ? '(NONE!)' : ''}
                          </span>
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-zinc-800 dark:bg-[#10141f]">
                        <div className="text-[10px] uppercase text-slate-500 dark:text-zinc-400">
                          Bagholder Walls
                        </div>
                        <div className="mt-0.5 text-base font-black text-amber-600 dark:text-amber-400">
                          {candidate.totalRedResistances} Res
                        </div>
                      </div>
                    </div>

                    <div className="text-[11px] font-mono text-slate-500 dark:text-zinc-500">
                      State:{' '}
                      <span className="font-bold text-rose-600 dark:text-rose-400">
                        {candidate.row.atsState}
                      </span>{' '}
                      · Picked from top {poolSize} sharpest falling knives in the
                      scanned Stonks universe.
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleRollKnife()}
                      >
                        <RefreshCw className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                        Roll Another Knife
                      </Button>

                      <Button
                        size="sm"
                        className="bg-rose-600 text-white hover:bg-rose-500 dark:shadow-[0_0_16px_rgba(244,63,94,0.35)]"
                        onClick={() => {
                          const sym = candidate.row.symbol;
                          setOpen(false);
                          onSelectAsset(sym, 'stocks');
                        }}
                      >
                        Catch This Knife (Open Charts)
                        <ArrowUpRight className="h-4 w-4" />
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
