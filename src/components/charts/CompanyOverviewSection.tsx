'use client';

import React, { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Building2,
  Calendar,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Loader2,
  Users,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { CompanyProfilePayload } from '@/types/company';

interface CompanyOverviewSectionProps {
  symbol: string;
  onSelectCompetitor: (symbol: string) => void;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  GBp: '£',
  CHF: 'CHF ',
  SEK: 'SEK ',
  DKK: 'DKK ',
  NOK: 'NOK ',
  JPY: '¥',
  CAD: 'C$',
  AUD: 'A$',
};

function formatCompactMoney(
  val: number | null | undefined,
  currency = 'USD'
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  // Yahoo UK stocks sometimes report prices in GBp (pence), while marketCap is in GBP
  const curKey = currency === 'GBp' ? 'GBP' : currency;
  const prefix = CURRENCY_SYMBOLS[curKey] ?? `${curKey} `;
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}${prefix}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(1)}M`;
  return `${sign}${prefix}${abs.toLocaleString('en-US', {
    maximumFractionDigits: 0,
  })}`;
}

function formatPE(pe: number | null | undefined): string {
  if (pe === null || pe === undefined || !Number.isFinite(pe) || pe <= 0) {
    return '—';
  }
  return `${pe.toFixed(1)}x`;
}

function formatCompactShares(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  if (abs >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(val / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
  return val.toFixed(0);
}

function formatStockPrice(
  val: number | null | undefined,
  currency = 'USD'
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const prefix =
    currency === 'GBp' ? '' : CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  const suffix = currency === 'GBp' ? 'p' : '';
  return `${prefix}${val.toLocaleString('en-US', {
    minimumFractionDigits: val < 10 ? 2 : 2,
    maximumFractionDigits: val < 10 ? 3 : 2,
  })}${suffix}`;
}

function formatAnalystRating(raw: string | null): {
  label: string;
  badgeClass: string;
} {
  if (!raw) {
    return {
      label: 'N/A',
      badgeClass:
        'bg-slate-100 text-slate-500 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
    };
  }
  const key = raw.toLowerCase();
  if (key === 'strong_buy') {
    return {
      label: 'Strong Buy',
      badgeClass:
        'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/50',
    };
  }
  if (key === 'buy') {
    return {
      label: 'Buy',
      badgeClass:
        'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/40',
    };
  }
  if (key === 'hold') {
    return {
      label: 'Hold',
      badgeClass:
        'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/45',
    };
  }
  if (key === 'underperform') {
    return {
      label: 'Underperform',
      badgeClass:
        'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/45',
    };
  }
  if (key === 'sell') {
    return {
      label: 'Sell',
      badgeClass:
        'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-500/25 dark:text-rose-200 dark:border-rose-500/60',
    };
  }
  return {
    label: raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-zinc-800 dark:text-zinc-200 dark:border-zinc-700',
  };
}

function formatEarningsLabel(
  startIso: string | null,
  endIso: string | null
): { dateText: string; countdownText: string | null; isPast: boolean } {
  if (!startIso) return { dateText: 'N/A', countdownText: null, isPast: false };

  const fmt = (iso: string) => {
    const d = new Date(`${iso}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
  };

  const dateText = endIso ? `${fmt(startIso)} – ${fmt(endIso)}` : fmt(startIso);
  const now = new Date();
  const target = new Date(`${startIso}T12:00:00Z`);
  const diffDays = Math.round(
    (target.getTime() - now.getTime()) / 86_400_000
  );

  let countdownText: string | null = null;
  if (diffDays === 0) countdownText = 'Today';
  else if (diffDays > 0 && diffDays <= 180) countdownText = `in ${diffDays}d`;
  else if (diffDays < 0 && diffDays >= -90)
    countdownText = `${Math.abs(diffDays)}d ago`;

  return { dateText, countdownText, isPast: diffDays < 0 };
}

export const CompanyOverviewSection: React.FC<CompanyOverviewSectionProps> = ({
  symbol,
  onSelectCompetitor,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [profile, setProfile] = useState<CompanyProfilePayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProfile(null);

    (async () => {
      try {
        const qs = new URLSearchParams({ symbol });
        const res = await fetch(`/api/company?${qs.toString()}`);
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json?.error || `HTTP ${res.status}`);
        }
        if (!cancelled) {
          setProfile(json as CompanyProfilePayload);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Company fundamentals unavailable'
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const earningsInfo = formatEarningsLabel(
    profile?.nextEarningsDate ?? null,
    profile?.nextEarningsDateEnd ?? null
  );

  const filteredCompetitors = (profile?.competitors ?? []).filter(
    (peer) =>
      !profile || peer.symbol.toUpperCase() !== profile.symbol.toUpperCase()
  );

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-zinc-800/90 dark:bg-[#0b0e14]/95 dark:shadow-[0_8px_28px_rgba(0,0,0,0.45)] overflow-hidden">
      {/* Compact Always-Visible Collapsible Summary Header */}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-2.5 px-4 py-3 text-left hover:bg-slate-50/80 dark:hover:bg-zinc-800/40 transition-colors"
      >
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span className="inline-flex items-center gap-2 font-mono text-sm font-black tracking-wide text-slate-900 dark:text-white">
            <Building2 className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            Company Overview &amp; Peers
          </span>

          {loading ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-mono text-slate-500 dark:text-zinc-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600 dark:text-amber-400" />
              Loading fundamentals...
            </span>
          ) : profile ? (
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-700 dark:text-zinc-300">
              {profile.sector && (
                <Badge
                  variant="outline"
                  className="text-xs py-0.5 px-2 font-sans font-semibold text-slate-700 bg-slate-100 border-slate-200 dark:text-zinc-200 dark:bg-[#131826] dark:border-zinc-700"
                >
                  {profile.sector}
                  {profile.industry ? ` · ${profile.industry}` : ''}
                </Badge>
              )}
              {!expanded && (
                <>
                  <span className="hidden sm:inline text-slate-300 dark:text-zinc-700">
                    |
                  </span>
                  <span>
                    Mkt Cap:{' '}
                    <strong className="text-slate-950 dark:text-white">
                      {formatCompactMoney(profile.marketCap, profile.currency)}
                    </strong>
                  </span>
                  <span className="text-slate-300 dark:text-zinc-700">·</span>
                  <span>
                    Rev:{' '}
                    <strong className="text-slate-950 dark:text-white">
                      {formatCompactMoney(
                        profile.revenue,
                        profile.financialCurrency
                      )}
                    </strong>
                  </span>
                  <span className="text-slate-300 dark:text-zinc-700">·</span>
                  <span>
                    P/E:{' '}
                    <strong className="text-slate-950 dark:text-white">
                      {formatPE(profile.trailingPE ?? profile.forwardPE)}
                    </strong>
                  </span>
                  {profile.nextEarningsDate && (
                    <>
                      <span className="text-slate-300 dark:text-zinc-700">
                        ·
                      </span>
                      <span className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-300 font-bold">
                        <Calendar className="h-3.5 w-3.5" />
                        {earningsInfo.isPast ? 'Last Earnings:' : 'Earnings:'}{' '}
                        {earningsInfo.dateText}
                        {earningsInfo.countdownText
                          ? ` (${earningsInfo.countdownText})`
                          : ''}
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
          ) : error ? (
            <span className="text-xs font-mono text-slate-500 dark:text-zinc-500">
              Fundamentals unavailable for this ticker
            </span>
          ) : null}
        </div>

        <span className="inline-flex items-center gap-1 font-mono text-xs font-bold text-amber-700 dark:text-amber-400 shrink-0">
          {expanded ? 'Hide' : 'Details'}
          {expanded ? (
            <ChevronUp className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </span>
      </button>

      {/* Expandable Full Company Profile, Key Financials & Direct Competitors */}
      {expanded && (
        <div className="border-t border-slate-200 bg-slate-50/60 dark:border-zinc-800 dark:bg-[#080a0f] p-4 sm:p-5 space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-slate-600 dark:text-zinc-400 font-mono">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600 dark:text-amber-400" />
              Fetching business description, valuation, revenue, P/E, earnings &amp;
              direct peers...
            </div>
          ) : error || !profile ? (
            <p className="text-sm text-slate-600 dark:text-zinc-400">
              No fundamental profile data is available for{' '}
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {symbol}
              </span>{' '}
              (this is normal for ETFs, indices, or newly listed tickers).
            </p>
          ) : (
            <>
              {/* 4 Key Valuation & Earnings KPI Cards */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono">
                <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                  <div className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                    Valuation (Market Cap)
                  </div>
                  <div className="mt-1 text-lg font-black text-slate-950 dark:text-white">
                    {formatCompactMoney(profile.marketCap, profile.currency)}
                  </div>
                  {profile.enterpriseValue !== null && (
                    <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                      EV:{' '}
                      <span className="font-semibold text-slate-800 dark:text-zinc-200">
                        {formatCompactMoney(
                          profile.enterpriseValue,
                          profile.currency
                        )}
                      </span>
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                  <div className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                    Revenue (TTM)
                  </div>
                  <div className="mt-1 text-lg font-black text-slate-950 dark:text-white">
                    {formatCompactMoney(
                      profile.revenue,
                      profile.financialCurrency
                    )}
                  </div>
                  <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                    {profile.revenueGrowthPct !== null ? (
                      <span
                        className={cn(
                          'font-bold',
                          profile.revenueGrowthPct >= 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        )}
                      >
                        {profile.revenueGrowthPct >= 0 ? '+' : ''}
                        {profile.revenueGrowthPct.toFixed(1)}% YoY
                      </span>
                    ) : (
                      'YoY Growth: —'
                    )}
                    {profile.profitMarginPct !== null
                      ? ` · Margin ${profile.profitMarginPct.toFixed(1)}%`
                      : ''}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                  <div className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                    P/E Ratio
                  </div>
                  <div className="mt-1 text-lg font-black text-slate-950 dark:text-white">
                    {formatPE(profile.trailingPE)}{' '}
                    <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                      TTM
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                    Forward P/E:{' '}
                    <span className="font-bold text-slate-900 dark:text-zinc-100">
                      {formatPE(profile.forwardPE)}
                    </span>
                    {profile.dividendYieldPct !== null &&
                    profile.dividendYieldPct > 0
                      ? ` · Div ${profile.dividendYieldPct.toFixed(2)}%`
                      : ''}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                  <div className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                    {earningsInfo.isPast
                      ? 'Last Earnings Release'
                      : 'Next Earnings Release'}
                  </div>
                  <div className="mt-1 text-base font-black text-indigo-700 dark:text-indigo-300 leading-snug">
                    {earningsInfo.dateText}
                  </div>
                  <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                    {earningsInfo.countdownText
                      ? earningsInfo.isPast
                        ? `Reported ${earningsInfo.countdownText} · Next TBD`
                        : `Scheduled ${earningsInfo.countdownText}`
                      : 'Estimated / unconfirmed date'}
                  </div>
                </div>
              </div>

              {/* Row 2: 4 Trading Context & Risk Cards */}
              {(() => {
                const ratingInfo = formatAnalystRating(profile.analystRating);
                const targetUpsidePct =
                  profile.targetMeanPrice !== null &&
                  profile.currentPrice !== null &&
                  profile.currentPrice > 0
                    ? ((profile.targetMeanPrice - profile.currentPrice) /
                        profile.currentPrice) *
                      100
                    : null;

                const low52 = profile.fiftyTwoWeekLow;
                const high52 = profile.fiftyTwoWeekHigh;
                const curPx = profile.currentPrice;
                const range52Pct =
                  low52 !== null &&
                  high52 !== null &&
                  curPx !== null &&
                  high52 > low52
                    ? Math.max(
                        0,
                        Math.min(100, ((curPx - low52) / (high52 - low52)) * 100)
                      )
                    : null;
                const fromHigh52Pct =
                  high52 !== null && curPx !== null && high52 > 0
                    ? ((curPx - high52) / high52) * 100
                    : null;

                return (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono">
                    {/* 1. Analyst Consensus & Target */}
                    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                          Analyst Consensus
                        </span>
                        <span
                          className={cn(
                            'rounded border px-2 py-0.5 font-sans text-xs font-bold',
                            ratingInfo.badgeClass
                          )}
                        >
                          {ratingInfo.label}
                        </span>
                      </div>
                      <div className="mt-1 flex items-baseline gap-2">
                        <span className="text-lg font-black text-slate-950 dark:text-white">
                          {profile.targetMeanPrice !== null
                            ? formatStockPrice(
                                profile.targetMeanPrice,
                                profile.currency
                              )
                            : '—'}
                        </span>
                        {targetUpsidePct !== null && (
                          <span
                            className={cn(
                              'text-sm font-bold',
                              targetUpsidePct >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            )}
                          >
                            ({targetUpsidePct >= 0 ? '+' : ''}
                            {targetUpsidePct.toFixed(1)}%)
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                        {profile.analystCount !== null
                          ? `Mean target · ${profile.analystCount} analysts`
                          : 'No analyst coverage'}
                      </div>
                    </div>

                    {/* 2. 52-Week Range Bar */}
                    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                          52-Week Range
                        </span>
                        {fromHigh52Pct !== null && (
                          <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                            {fromHigh52Pct.toFixed(1)}% vs High
                          </span>
                        )}
                      </div>
                      <div className="mt-2.5 flex items-center gap-2.5">
                        <span className="text-xs font-bold text-rose-700 dark:text-rose-400 shrink-0">
                          {formatStockPrice(low52, profile.currency)}
                        </span>
                        <div className="relative h-2.5 flex-1 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-visible">
                          {range52Pct !== null && (
                            <>
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-amber-500 to-sky-500 dark:to-cyan-400"
                                style={{ width: `${range52Pct}%` }}
                              />
                              <div
                                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3.5 w-3.5 rounded-full border-2 border-white bg-slate-900 shadow dark:border-black dark:bg-amber-400 dark:shadow-[0_0_8px_rgba(251,191,36,0.75)]"
                                style={{ left: `${range52Pct}%` }}
                                title={`Current position: ${range52Pct.toFixed(0)}% of 52W range`}
                              />
                            </>
                          )}
                        </div>
                        <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                          {formatStockPrice(high52, profile.currency)}
                        </span>
                      </div>
                      <div className="mt-1.5 text-xs text-slate-600 dark:text-zinc-400">
                        {range52Pct !== null
                          ? `At ${range52Pct.toFixed(0)}% of yearly range`
                          : '52W range unavailable'}
                      </div>
                    </div>

                    {/* 3. Balance Sheet & Free Cash Flow */}
                    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                          Balance Sheet &amp; FCF
                        </span>
                        {profile.debtToEquityPct !== null && (
                          <span
                            className={cn(
                              'text-xs font-bold',
                              profile.debtToEquityPct > 150
                                ? 'text-rose-700 dark:text-rose-400'
                                : profile.debtToEquityPct > 80
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            )}
                          >
                            D/E {profile.debtToEquityPct.toFixed(0)}%
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-sm font-bold text-slate-900 dark:text-zinc-200 leading-snug">
                        Cash{' '}
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {formatCompactMoney(
                            profile.totalCash,
                            profile.financialCurrency
                          )}
                        </span>{' '}
                        <span className="text-slate-300 dark:text-zinc-600">
                          /
                        </span>{' '}
                        Debt{' '}
                        <span className="text-rose-700 dark:text-rose-400">
                          {formatCompactMoney(
                            profile.totalDebt,
                            profile.financialCurrency
                          )}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                        FCF:{' '}
                        <span
                          className={cn(
                            'font-bold',
                            profile.freeCashflow === null
                              ? 'text-slate-500 dark:text-zinc-400'
                              : profile.freeCashflow >= 0
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-rose-700 dark:text-rose-400'
                          )}
                        >
                          {formatCompactMoney(
                            profile.freeCashflow,
                            profile.financialCurrency
                          )}
                        </span>
                      </div>
                    </div>

                    {/* 4. Liquidity (Avg Vol), Beta & Short Float */}
                    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#10141f]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-sans font-semibold uppercase tracking-wide text-slate-600 dark:text-zinc-400">
                          Liquidity · Beta · Short
                        </span>
                        {profile.beta !== null && (
                          <span
                            className={cn(
                              'text-xs font-bold',
                              profile.beta >= 1.5
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-800 dark:text-zinc-200'
                            )}
                          >
                            β {profile.beta.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-sm font-bold text-slate-950 dark:text-white leading-snug">
                        Vol {formatCompactShares(profile.avgDailyVolume)}/d{' '}
                        {profile.avgDailyTurnover !== null && (
                          <span className="text-xs font-semibold text-slate-600 dark:text-zinc-400">
                            (
                            {formatCompactMoney(
                              profile.avgDailyTurnover,
                              profile.currency
                            )}
                            /d)
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                        Short Float:{' '}
                        <span
                          className={cn(
                            'font-bold',
                            profile.shortPercentOfFloatPct !== null &&
                              profile.shortPercentOfFloatPct >= 10
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-900 dark:text-zinc-100'
                          )}
                        >
                          {profile.shortPercentOfFloatPct !== null
                            ? `${profile.shortPercentOfFloatPct.toFixed(1)}%`
                            : '—'}
                        </span>
                        {profile.shortRatio !== null
                          ? ` (${profile.shortRatio.toFixed(1)}d cover)`
                          : ''}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* 2-Column Details: Business Description (Left) + Direct Competitors Table (Right) */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Business Description & Sector Metadata */}
                <div className="lg:col-span-7 rounded-lg border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#10141f] p-4 sm:p-5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-mono text-sm font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                      Business Description
                    </h3>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-zinc-400">
                      {profile.country && (
                        <span className="inline-flex items-center gap-1">
                          <Globe className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                          {profile.country}
                        </span>
                      )}
                      {profile.employees !== null && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Users className="h-3.5 w-3.5 text-slate-400 dark:text-zinc-500" />
                          {profile.employees.toLocaleString('en-US')}
                        </span>
                      )}
                      {profile.website && (
                        <a
                          href={profile.website}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-sky-700 dark:text-cyan-400 hover:underline font-semibold"
                        >
                          Website
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>

                  <p className="text-sm text-slate-800 dark:text-zinc-200 leading-6">
                    {profile.description ||
                      'No business summary is published for this security.'}
                  </p>
                </div>

                {/* Direct Competitors Valuation & P/E Comparison */}
                <div className="lg:col-span-5 rounded-lg border border-slate-200 bg-white dark:border-zinc-800 dark:bg-[#10141f] p-4 sm:p-5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-mono text-sm font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                      Direct Competitors
                    </h3>
                    <span className="font-mono text-xs text-slate-500 dark:text-zinc-500">
                      Click any peer to open charts
                    </span>
                  </div>

                  {filteredCompetitors.length === 0 ? (
                    <p className="py-3 text-sm text-slate-500 dark:text-zinc-500">
                      No direct peer comparison data available for {symbol}.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm font-mono">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-zinc-800 text-left text-xs font-sans font-semibold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                            <th className="pb-2 pr-2">Competitor</th>
                            <th className="pb-2 px-2 text-right">Mkt Cap</th>
                            <th className="pb-2 px-2 text-right">P/E</th>
                            <th className="pb-2 pl-2 text-right">1D</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-zinc-800/70">
                          {filteredCompetitors.map((peer) => {
                            const peVal = peer.trailingPE ?? peer.forwardPE;
                            return (
                              <tr
                                key={peer.symbol}
                                onClick={() => onSelectCompetitor(peer.symbol)}
                                className="cursor-pointer hover:bg-slate-50 dark:hover:bg-zinc-800/50 transition-colors group"
                              >
                                <td className="py-2.5 pr-2">
                                  <div className="flex items-center gap-1 font-bold text-slate-950 group-hover:text-amber-700 dark:text-white dark:group-hover:text-amber-400">
                                    <span>{peer.symbol}</span>
                                    <ArrowUpRight className="h-3.5 w-3.5 opacity-0 group-hover:opacity-100 transition-opacity text-amber-600 dark:text-amber-400" />
                                  </div>
                                  <div className="font-sans text-xs text-slate-600 dark:text-zinc-400 truncate max-w-[190px]">
                                    {peer.name}
                                  </div>
                                </td>
                                <td className="py-2.5 px-2 text-right text-slate-900 dark:text-zinc-100 font-semibold whitespace-nowrap">
                                  {formatCompactMoney(
                                    peer.marketCap,
                                    peer.currency
                                  )}
                                </td>
                                <td className="py-2.5 px-2 text-right text-slate-900 dark:text-zinc-100 font-semibold whitespace-nowrap">
                                  {formatPE(peVal)}
                                </td>
                                <td
                                  className={cn(
                                    'py-2.5 pl-2 text-right font-bold whitespace-nowrap',
                                    peer.changePct === null
                                      ? 'text-slate-400 dark:text-zinc-500'
                                      : peer.changePct >= 0
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-rose-700 dark:text-rose-400'
                                  )}
                                >
                                  {peer.changePct !== null
                                    ? `${peer.changePct >= 0 ? '+' : ''}${peer.changePct.toFixed(1)}%`
                                    : '—'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
