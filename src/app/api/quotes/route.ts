import { NextRequest, NextResponse } from 'next/server';
import YahooFinance from 'yahoo-finance2';
import { normalizeTickerForCategory } from '@/lib/marketDataFetcher';
import type { AssetCategory } from '@/types/ats';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const VALID_CATEGORIES = new Set<AssetCategory>([
  'stocks',
  'crypto',
  'forex',
  'commodities',
]);
const YAHOO_BATCH_SIZE = 150;
const YAHOO_CONCURRENCY = 6;
const BINANCE_BATCH_SIZE = 100;

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey'],
});

type QuoteTuple = [number, number]; // [livePrice, change24hPct]

async function fetchCryptoBatchQuotes(
  symbols: string[]
): Promise<Record<string, QuoteTuple>> {
  const quotes: Record<string, QuoteTuple> = {};
  const queryToOriginals = new Map<string, string[]>();

  for (const raw of symbols) {
    const { querySymbol } = normalizeTickerForCategory(raw, 'crypto');
    const list = queryToOriginals.get(querySymbol) ?? [];
    list.push(raw);
    queryToOriginals.set(querySymbol, list);
  }

  const uniqueQuerySymbols = Array.from(queryToOriginals.keys());
  const endpoints = [
    'https://data-api.binance.vision',
    'https://api.binance.com',
  ];

  for (let i = 0; i < uniqueQuerySymbols.length; i += BINANCE_BATCH_SIZE) {
    const chunk = uniqueQuerySymbols.slice(i, i + BINANCE_BATCH_SIZE);
    const encoded = encodeURIComponent(JSON.stringify(chunk));

    for (const baseUrl of endpoints) {
      try {
        const res = await fetch(
          `${baseUrl}/api/v3/ticker/24hr?symbols=${encoded}`,
          {
            headers: { Accept: 'application/json' },
            cache: 'no-store',
          }
        );
        if (!res.ok) continue;
        const rows = (await res.json()) as Array<{
          symbol?: string;
          lastPrice?: string;
          priceChangePercent?: string;
        }>;
        if (!Array.isArray(rows)) continue;

        for (const r of rows) {
          if (!r.symbol) continue;
          const price = Number(r.lastPrice);
          const chg = Number(r.priceChangePercent);
          if (!Number.isFinite(price) || price <= 0) continue;
          const tuple: QuoteTuple = [
            price,
            Number.isFinite(chg) ? Math.round(chg * 100) / 100 : 0,
          ];
          quotes[r.symbol] = tuple;
          const originals = queryToOriginals.get(r.symbol) ?? [];
          for (const orig of originals) {
            quotes[orig] = tuple;
          }
        }
        break;
      } catch {
        // Try fallback Binance endpoint
      }
    }
  }

  return quotes;
}

async function fetchYahooBatchQuotes(
  symbols: string[],
  category: 'stocks' | 'forex' | 'commodities'
): Promise<Record<string, QuoteTuple>> {
  const quotes: Record<string, QuoteTuple> = {};
  const queryToOriginals = new Map<string, string[]>();

  for (const raw of symbols) {
    const { querySymbol } = normalizeTickerForCategory(raw, category);
    const list = queryToOriginals.get(querySymbol) ?? [];
    list.push(raw);
    queryToOriginals.set(querySymbol, list);
  }

  const uniqueQuerySymbols = Array.from(queryToOriginals.keys());
  const chunks: string[][] = [];
  for (let i = 0; i < uniqueQuerySymbols.length; i += YAHOO_BATCH_SIZE) {
    chunks.push(uniqueQuerySymbols.slice(i, i + YAHOO_BATCH_SIZE));
  }

  let cursor = 0;
  async function worker() {
    while (cursor < chunks.length) {
      const chunk = chunks[cursor++];
      try {
        const result = await yahooFinance.quote(chunk, {
          fields: [
            'symbol',
            'regularMarketPrice',
            'regularMarketChangePercent',
          ],
        });
        const list = Array.isArray(result) ? result : result ? [result] : [];
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const sym = (item as { symbol?: string }).symbol;
          const price = Number(
            (item as { regularMarketPrice?: unknown }).regularMarketPrice
          );
          const chg = Number(
            (item as { regularMarketChangePercent?: unknown })
              .regularMarketChangePercent
          );
          if (!sym || !Number.isFinite(price) || price <= 0) continue;
          const tuple: QuoteTuple = [
            price,
            Number.isFinite(chg) ? Math.round(chg * 100) / 100 : 0,
          ];
          quotes[sym] = tuple;
          const originals = queryToOriginals.get(sym) ?? [];
          for (const orig of originals) {
            quotes[orig] = tuple;
          }
        }
      } catch {
        // Non-fatal: skip failed chunk and keep remaining quotes
      }
    }
  }

  const runners = Array.from(
    { length: Math.min(YAHOO_CONCURRENCY, chunks.length) },
    () => worker()
  );
  await Promise.all(runners);

  return quotes;
}

export async function POST(request: NextRequest) {
  let body: { category?: unknown; symbols?: unknown } = {};
  try {
    body = (await request.json()) as { category?: unknown; symbols?: unknown };
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON request body' },
      { status: 400 }
    );
  }

  const rawCategory = String(body.category || 'stocks')
    .trim()
    .toLowerCase() as AssetCategory;
  const category: AssetCategory = VALID_CATEGORIES.has(rawCategory)
    ? rawCategory
    : 'stocks';

  const rawSymbols = Array.isArray(body.symbols) ? body.symbols : [];
  const symbols = Array.from(
    new Set(
      rawSymbols
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
    )
  ).slice(0, 3500);

  if (symbols.length === 0) {
    return NextResponse.json({
      category,
      quotedAt: new Date().toISOString(),
      count: 0,
      quotes: {},
    });
  }

  try {
    const quotes =
      category === 'crypto'
        ? await fetchCryptoBatchQuotes(symbols)
        : await fetchYahooBatchQuotes(symbols, category);

    return NextResponse.json(
      {
        category,
        quotedAt: new Date().toISOString(),
        count: Object.keys(quotes).length,
        quotes,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
        },
      }
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Failed to fetch batch quotes';
    return NextResponse.json(
      { error: message, category },
      { status: 502 }
    );
  }
}
