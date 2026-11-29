import { NextRequest, NextResponse } from 'next/server';
import YahooFinance from 'yahoo-finance2';
import type {
  CompanyProfilePayload,
  CompetitorSummary,
} from '@/types/company';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey'],
});

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (
    val &&
    typeof val === 'object' &&
    'raw' in val &&
    typeof (val as { raw?: unknown }).raw === 'number' &&
    Number.isFinite((val as { raw: number }).raw)
  ) {
    return (val as { raw: number }).raw;
  }
  return null;
}

function toIsoDate(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    // Yahoo timestamps may be seconds or milliseconds
    const ms = val > 1e12 ? val : val * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  return null;
}

function normalizeStockSymbol(raw: string): string {
  const cleaned = raw.trim().toUpperCase();
  return cleaned.replace(/^([A-Z0-9]+)\.([AB])$/, '$1-$2');
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const rawSymbol = searchParams.get('symbol') || '';
  const symbol = normalizeStockSymbol(rawSymbol);

  if (!symbol) {
    return NextResponse.json({ error: 'Missing symbol' }, { status: 400 });
  }

  try {
    // Fetch quoteSummary, quote, and peer recommendations in parallel with graceful degradation
    const [summaryRes, quoteRes, recRes] = await Promise.allSettled([
      yahooFinance.quoteSummary(
        symbol,
        {
          modules: [
            'assetProfile',
            'summaryDetail',
            'financialData',
            'defaultKeyStatistics',
            'calendarEvents',
          ],
        },
        { validateResult: false }
      ),
      yahooFinance.quote(symbol, undefined, { validateResult: false }),
      yahooFinance.recommendationsBySymbol(symbol, undefined, {
        validateResult: false,
      }),
    ]);

    const summary =
      summaryRes.status === 'fulfilled'
        ? (summaryRes.value as Record<string, Record<string, unknown>>)
        : null;
    const quote =
      quoteRes.status === 'fulfilled'
        ? (quoteRes.value as Record<string, unknown>)
        : null;
    const rec =
      recRes.status === 'fulfilled'
        ? (recRes.value as {
            recommendedSymbols?: Array<{ symbol?: string; score?: number }>;
          })
        : null;

    const profile = (summary?.assetProfile || {}) as Record<string, unknown>;
    const detail = (summary?.summaryDetail || {}) as Record<string, unknown>;
    const fin = (summary?.financialData || {}) as Record<string, unknown>;
    const stats = (summary?.defaultKeyStatistics || {}) as Record<
      string,
      unknown
    >;
    const cal = (summary?.calendarEvents || {}) as {
      earnings?: { earningsDate?: unknown[] };
    };

    // Resolve Next Earnings Date (prefer calendarEvents.earnings.earningsDate, fallback to quote.earningsTimestampStart/earningsTimestamp)
    const calDates = Array.isArray(cal?.earnings?.earningsDate)
      ? cal.earnings.earningsDate
      : [];
    const nextEarningsDate =
      toIsoDate(calDates[0]) ??
      toIsoDate(quote?.earningsTimestampStart) ??
      toIsoDate(quote?.earningsTimestamp) ??
      null;
    const nextEarningsDateEnd =
      calDates.length > 1
        ? toIsoDate(calDates[1])
        : toIsoDate(quote?.earningsTimestampEnd);

    // Fetch Direct Competitors / Peers (up to 6 recommended peer stocks)
    const peerSymbols = Array.from(
      new Set(
        (rec?.recommendedSymbols || [])
          .map((item) => item?.symbol?.trim().toUpperCase())
          .filter(
            (s): s is string =>
              typeof s === 'string' &&
              s.length > 0 &&
              s !== symbol &&
              !s.startsWith('^')
          )
      )
    ).slice(0, 6);

    const competitors: CompetitorSummary[] = [];
    if (peerSymbols.length > 0) {
      try {
        const peerQuotesRaw = await yahooFinance.quote(
          peerSymbols,
          undefined,
          { validateResult: false }
        );
        const peerList = Array.isArray(peerQuotesRaw)
          ? (peerQuotesRaw as Array<Record<string, unknown>>)
          : peerQuotesRaw
          ? [peerQuotesRaw as Record<string, unknown>]
          : [];

        for (const pq of peerList) {
          const psym = String(pq.symbol || '').trim();
          if (!psym) continue;
          competitors.push({
            symbol: psym,
            name: String(pq.shortName || pq.longName || psym),
            currency: String(pq.currency || 'USD'),
            price: toFiniteNumber(pq.regularMarketPrice),
            changePct: toFiniteNumber(pq.regularMarketChangePercent),
            marketCap: toFiniteNumber(pq.marketCap),
            trailingPE: toFiniteNumber(pq.trailingPE),
            forwardPE: toFiniteNumber(pq.forwardPE),
          });
        }
      } catch {
        // Non-fatal: competitors remain empty if peer batch fails
      }
    }

    const revGrowthRaw = toFiniteNumber(fin.revenueGrowth);
    const profitMarginRaw = toFiniteNumber(fin.profitMargins);
    const divYieldRaw = toFiniteNumber(detail.dividendYield);
    const shortFloatRaw = toFiniteNumber(stats.shortPercentOfFloat);

    const currency = String(detail.currency || quote?.currency || 'USD');
    const currentPrice =
      toFiniteNumber(quote?.regularMarketPrice) ??
      toFiniteNumber(fin.currentPrice) ??
      null;

    const avgDailyVolume =
      toFiniteNumber(detail.averageDailyVolume10Day) ??
      toFiniteNumber(quote?.averageDailyVolume10Day) ??
      toFiniteNumber(detail.averageVolume) ??
      toFiniteNumber(quote?.averageDailyVolume3Month) ??
      null;

    // UK equities quote prices in pence (GBp), convert to GBP when computing turnover
    const unitPriceForTurnover =
      currentPrice !== null
        ? currency === 'GBp'
          ? currentPrice / 100
          : currentPrice
        : null;
    const avgDailyTurnover =
      avgDailyVolume !== null && unitPriceForTurnover !== null
        ? avgDailyVolume * unitPriceForTurnover
        : null;

    const rawRecKey =
      typeof fin.recommendationKey === 'string' &&
      fin.recommendationKey !== 'none'
        ? fin.recommendationKey
        : null;

    const payload: CompanyProfilePayload = {
      symbol,
      name: String(quote?.longName || quote?.shortName || symbol),
      currency,
      financialCurrency: String(fin.financialCurrency || currency),
      currentPrice,
      sector: typeof profile.sector === 'string' ? profile.sector : null,
      industry: typeof profile.industry === 'string' ? profile.industry : null,
      country: typeof profile.country === 'string' ? profile.country : null,
      website: typeof profile.website === 'string' ? profile.website : null,
      employees: toFiniteNumber(profile.fullTimeEmployees),
      description:
        typeof profile.longBusinessSummary === 'string'
          ? profile.longBusinessSummary
          : null,
      marketCap:
        toFiniteNumber(detail.marketCap) ??
        toFiniteNumber(quote?.marketCap) ??
        null,
      enterpriseValue: toFiniteNumber(stats.enterpriseValue),
      revenue: toFiniteNumber(fin.totalRevenue),
      revenueGrowthPct: revGrowthRaw !== null ? revGrowthRaw * 100 : null,
      profitMarginPct:
        profitMarginRaw !== null ? profitMarginRaw * 100 : null,
      trailingPE:
        toFiniteNumber(detail.trailingPE) ??
        toFiniteNumber(quote?.trailingPE) ??
        null,
      forwardPE:
        toFiniteNumber(detail.forwardPE) ??
        toFiniteNumber(stats.forwardPE) ??
        toFiniteNumber(quote?.forwardPE) ??
        null,
      dividendYieldPct: divYieldRaw !== null ? divYieldRaw * 100 : null,
      nextEarningsDate,
      nextEarningsDateEnd:
        nextEarningsDateEnd && nextEarningsDateEnd !== nextEarningsDate
          ? nextEarningsDateEnd
          : null,
      analystRating: rawRecKey,
      targetMeanPrice: toFiniteNumber(fin.targetMeanPrice),
      analystCount: toFiniteNumber(fin.numberOfAnalystOpinions),
      fiftyTwoWeekLow:
        toFiniteNumber(detail.fiftyTwoWeekLow) ??
        toFiniteNumber(quote?.fiftyTwoWeekLow) ??
        null,
      fiftyTwoWeekHigh:
        toFiniteNumber(detail.fiftyTwoWeekHigh) ??
        toFiniteNumber(quote?.fiftyTwoWeekHigh) ??
        null,
      totalCash: toFiniteNumber(fin.totalCash),
      totalDebt: toFiniteNumber(fin.totalDebt),
      debtToEquityPct: toFiniteNumber(fin.debtToEquity),
      freeCashflow: toFiniteNumber(fin.freeCashflow),
      avgDailyVolume,
      avgDailyTurnover,
      beta:
        toFiniteNumber(detail.beta) ??
        toFiniteNumber(stats.beta) ??
        null,
      shortPercentOfFloatPct:
        shortFloatRaw !== null ? shortFloatRaw * 100 : null,
      shortRatio: toFiniteNumber(stats.shortRatio),
      competitors,
    };

    return NextResponse.json(payload, {
      status: 200,
      headers: {
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=7200',
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : 'Unable to fetch company profile',
      },
      { status: 500 }
    );
  }
}
