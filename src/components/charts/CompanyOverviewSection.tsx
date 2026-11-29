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
      badgeClass: 'bg-slate-100 text-slate-500 border-slate-200',
    };
  }
  const key = raw.toLowerCase();
  if (key === 'strong_buy') {
    return {
      label: 'Strong Buy',
      badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    };
  }
  if (key === 'buy') {
    return {
      label: 'Buy',
      badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    };
  }
  if (key === 'hold') {
    return {
      label: 'Hold',
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    };
  }
  if (key === 'underperform') {
    return {
      label: 'Underperform',
      badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    };
  }
  if (key === 'sell') {
    return {
      label: 'Sell',
      badgeClass: 'bg-rose-100 text-rose-800 border-rose-300',
    };
  }
  return {
    label: raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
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

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      {/* Compact Always-Visible Collapsible Summary Header */}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-slate-50/80 transition-colors"
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900">
            <Building2 className="h-3.5 w-3.5 text-sky-600 shrink-0" />
            Company Overview &amp; Peers
          </span>

          {loading ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-400">
              <Loader2 className="h-3 w-3 animate-spin" />
              Loading fundamentals...
            </span>
          ) : profile ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-600">
              {profile.sector && (
                <Badge
                  variant="outline"
                  className="text-[10px] py-0 px-1.5 font-sans font-semibold text-slate-700 bg-slate-50"
                >
                  {profile.sector}
                  {profile.industry ? ` · ${profile.industry}` : ''}
                </Badge>
              )}
              {!expanded && (
                <>
                  <span className="hidden sm:inline text-slate-300">|</span>
                  <span>
                    Mkt Cap:{' '}
                    <strong className="text-slate-900">
                      {formatCompactMoney(profile.marketCap, profile.currency)}
                    </strong>
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    Rev:{' '}
                    <strong className="text-slate-900">
                      {formatCompactMoney(
                        profile.revenue,
                        profile.financialCurrency
                      )}
                    </strong>
                  </span>
                  <span className="text-slate-300">·</span>
                  <span>
                    P/E:{' '}
                    <strong className="text-slate-900">
                      {formatPE(profile.trailingPE ?? profile.forwardPE)}
                    </strong>
                  </span>
                  {profile.nextEarningsDate && (
                    <>
                      <span className="text-slate-300">·</span>
                      <span className="inline-flex items-center gap-1 text-indigo-700 font-semibold">
                        <Calendar className="h-3 w-3" />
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
            <span className="text-[11px] text-slate-400">
              Fundamentals unavailable for this ticker
            </span>
          ) : null}
        </div>

        <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 shrink-0">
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
        <div className="border-t border-slate-200 bg-slate-50/50 p-4 space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-500 font-mono">
              <Loader2 className="h-4 w-4 animate-spin text-sky-600" />
              Fetching business description, valuation, revenue, P/E, earnings &amp;
              direct peers...
            </div>
          ) : error || !profile ? (
            <p className="text-xs text-slate-500">
              No fundamental profile data is available for{' '}
              <span className="font-mono font-semibold">{symbol}</span> (this is
              normal for ETFs, indices, or newly listed tickers).
            </p>
          ) : (
            <>
              {/* 4 Key Valuation & Earnings KPI Cards */}
              <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 font-mono">
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <div className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                    Valuation (Market Cap)
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-slate-900">
                    {formatCompactMoney(profile.marketCap, profile.currency)}
                  </div>
                  {profile.enterpriseValue !== null && (
                    <div className="text-[10px] text-slate-500">
                      EV:{' '}
                      {formatCompactMoney(
                        profile.enterpriseValue,
                        profile.currency
                      )}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <div className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                    Revenue (TTM)
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-slate-900">
                    {formatCompactMoney(
                      profile.revenue,
                      profile.financialCurrency
                    )}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {profile.revenueGrowthPct !== null ? (
                      <span
                        className={cn(
                          'font-semibold',
                          profile.revenueGrowthPct >= 0
                            ? 'text-emerald-700'
                            : 'text-rose-700'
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

                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <div className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                    P/E Ratio
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-slate-900">
                    {formatPE(profile.trailingPE)}{' '}
                    <span className="text-[10px] font-normal text-slate-500">
                      TTM
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Forward P/E:{' '}
                    <span className="font-semibold text-slate-800">
                      {formatPE(profile.forwardPE)}
                    </span>
                    {profile.dividendYieldPct !== null &&
                    profile.dividendYieldPct > 0
                      ? ` · Div ${profile.dividendYieldPct.toFixed(2)}%`
                      : ''}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <div className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                    {earningsInfo.isPast
                      ? 'Last Earnings Release'
                      : 'Next Earnings Release'}
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-indigo-700">
                    {earningsInfo.dateText}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {earningsInfo.countdownText
                      ? earningsInfo.isPast
                        ? `Reported ${earningsInfo.countdownText} · Next TBD`
                        : `Scheduled ${earningsInfo.countdownText}`
                      : 'Estimated / unconfirmed date'}
                  </div>
                </div>
              </div>

              {/* Row 2: 4 Trading Context & Risk Cards (Analysts, 52W Range, Balance Sheet/FCF, Liquidity/Beta/Short) */}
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
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 font-mono">
                    {/* 1. Analyst Consensus & Target */}
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                          Analyst Consensus
                        </span>
                        <span
                          className={cn(
                            'rounded border px-1.5 py-0 font-sans text-[10px] font-bold',
                            ratingInfo.badgeClass
                          )}
                        >
                          {ratingInfo.label}
                        </span>
                      </div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-sm font-bold text-slate-900">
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
                              'text-[11px] font-bold',
                              targetUpsidePct >= 0
                                ? 'text-emerald-700'
                                : 'text-rose-700'
                            )}
                          >
                            ({targetUpsidePct >= 0 ? '+' : ''}
                            {targetUpsidePct.toFixed(1)}%)
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {profile.analystCount !== null
                          ? `Mean target · ${profile.analystCount} analysts`
                          : 'No analyst coverage'}
                      </div>
                    </div>

                    {/* 2. 52-Week Range Bar */}
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                          52-Week Range
                        </span>
                        {fromHigh52Pct !== null && (
                          <span className="text-[10px] font-semibold text-slate-500">
                            {fromHigh52Pct.toFixed(1)}% vs High
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <span className="text-[10px] font-semibold text-rose-700 shrink-0">
                          {formatStockPrice(low52, profile.currency)}
                        </span>
                        <div className="relative h-2 flex-1 rounded-full bg-slate-200 overflow-visible">
                          {range52Pct !== null && (
                            <>
                              <div
                                className="h-full rounded-full bg-sky-500/75"
                                style={{ width: `${range52Pct}%` }}
                              />
                              <div
                                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3 w-3 rounded-full border-2 border-white bg-slate-900 shadow"
                                style={{ left: `${range52Pct}%` }}
                                title={`Current position: ${range52Pct.toFixed(0)}% of 52W range`}
                              />
                            </>
                          )}
                        </div>
                        <span className="text-[10px] font-semibold text-emerald-700 shrink-0">
                          {formatStockPrice(high52, profile.currency)}
                        </span>
                      </div>
                      <div className="mt-1 text-[10px] text-slate-500">
                        {range52Pct !== null
                          ? `At ${range52Pct.toFixed(0)}% of yearly range`
                          : '52W range unavailable'}
                      </div>
                    </div>

                    {/* 3. Balance Sheet & Free Cash Flow */}
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                          Balance Sheet &amp; FCF
                        </span>
                        {profile.debtToEquityPct !== null && (
                          <span
                            className={cn(
                              'text-[10px] font-bold',
                              profile.debtToEquityPct > 150
                                ? 'text-rose-700'
                                : profile.debtToEquityPct > 80
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            )}
                          >
                            D/E {profile.debtToEquityPct.toFixed(0)}%
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs font-bold text-slate-900">
                        Cash{' '}
                        <span className="text-emerald-700">
                          {formatCompactMoney(
                            profile.totalCash,
                            profile.financialCurrency
                          )}
                        </span>{' '}
                        <span className="text-slate-300">/</span> Debt{' '}
                        <span className="text-rose-700">
                          {formatCompactMoney(
                            profile.totalDebt,
                            profile.financialCurrency
                          )}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        FCF:{' '}
                        <span
                          className={cn(
                            'font-bold',
                            profile.freeCashflow === null
                              ? 'text-slate-500'
                              : profile.freeCashflow >= 0
                              ? 'text-emerald-700'
                              : 'text-rose-700'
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
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                          Liquidity · Beta · Short
                        </span>
                        {profile.beta !== null && (
                          <span
                            className={cn(
                              'text-[10px] font-bold',
                              profile.beta >= 1.5
                                ? 'text-amber-700'
                                : 'text-slate-700'
                            )}
                          >
                            β {profile.beta.toFixed(2)}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-xs font-bold text-slate-900">
                        Vol {formatCompactShares(profile.avgDailyVolume)}/d{' '}
                        {profile.avgDailyTurnover !== null && (
                          <span className="text-[10px] font-semibold text-slate-500">
                            (
                            {formatCompactMoney(
                              profile.avgDailyTurnover,
                              profile.currency
                            )}
                            /d)
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[10px] text-slate-500">
                        Short Float:{' '}
                        <span
                          className={cn(
                            'font-bold',
                            profile.shortPercentOfFloatPct !== null &&
                              profile.shortPercentOfFloatPct >= 10
                              ? 'text-amber-700'
                              : 'text-slate-800'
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
                <div className="lg:col-span-7 rounded-lg border border-slate-200 bg-white p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Business Description
                    </h3>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      {profile.country && (
                        <span className="inline-flex items-center gap-1">
                          <Globe className="h-3 w-3 text-slate-400" />
                          {profile.country}
                        </span>
                      )}
                      {profile.employees !== null && (
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Users className="h-3 w-3 text-slate-400" />
                          {profile.employees.toLocaleString('en-US')}
                        </span>
                      )}
                      {profile.website && (
                        <a
                          href={profile.website}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-sky-700 hover:underline font-medium"
                        >
                          Website
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-slate-700 leading-relaxed">
                    {profile.description ||
                      'No business summary is published for this security.'}
                  </p>
                </div>

                {/* Direct Competitors Valuation & P/E Comparison */}
                <div className="lg:col-span-5 rounded-lg border border-slate-200 bg-white p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Direct Competitors
                    </h3>
                    <span className="text-[10px] text-slate-400">
                      Click any peer to open charts
                    </span>
                  </div>

                  {profile.competitors.length === 0 ? (
                    <p className="py-3 text-xs text-slate-400">
                      No direct peer comparison data available for {symbol}.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs font-mono">
                        <thead>
                          <tr className="border-b border-slate-200 text-left text-[10px] font-sans uppercase tracking-wider text-slate-400">
                            <th className="pb-1.5 pr-2">Competitor</th>
                            <th className="pb-1.5 px-2 text-right">Mkt Cap</th>
                            <th className="pb-1.5 px-2 text-right">P/E</th>
                            <th className="pb-1.5 pl-2 text-right">1D</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {profile.competitors
                            .filter(
                              (peer) =>
                                peer.symbol.toUpperCase() !==
                                profile.symbol.toUpperCase()
                            )
                            .map((peer) => {
                            const peVal = peer.trailingPE ?? peer.forwardPE;
                            return (
                              <tr
                                key={peer.symbol}
                                onClick={() => onSelectCompetitor(peer.symbol)}
                                className="cursor-pointer hover:bg-slate-50 transition-colors group"
                              >
                                <td className="py-1.5 pr-2">
                                  <div className="flex items-center gap-1 font-bold text-slate-900 group-hover:text-emerald-700">
                                    <span>{peer.symbol}</span>
                                    <ArrowUpRight className="h-3 w-3 opacity-0 group-hover:opacity-100 transition-opacity text-emerald-600" />
                                  </div>
                                  <div className="font-sans text-[10px] text-slate-500 truncate max-w-[140px]">
                                    {peer.name}
                                  </div>
                                </td>
                                <td className="py-1.5 px-2 text-right text-slate-800 font-semibold">
                                  {formatCompactMoney(
                                    peer.marketCap,
                                    peer.currency
                                  )}
                                </td>
                                <td className="py-1.5 px-2 text-right text-slate-800 font-semibold">
                                  {formatPE(peVal)}
                                </td>
                                <td
                                  className={cn(
                                    'py-1.5 pl-2 text-right font-semibold',
                                    peer.changePct === null
                                      ? 'text-slate-400'
                                      : peer.changePct >= 0
                                      ? 'text-emerald-700'
                                      : 'text-rose-700'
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
