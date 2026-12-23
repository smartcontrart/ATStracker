import YahooFinance from 'yahoo-finance2';
import {
  TOP_100_CRYPTO_TICKERS,
  TOP_50_FOREX_TICKERS,
} from '../assetUniverses.ts';
import { compareScreenerResults, isAnyStepState } from '../atsScreener.ts';
import {
  buildMTFAssetPayload,
  normalizeTickerForCategory,
} from '../marketDataFetcher.ts';
import {
  decodeCompactSnapshot,
  isCompactSnapshotPayload,
} from '../snapshotCodec.ts';
import type {
  AssetCategory,
  ScreenerResult,
  Timeframe,
} from '../../types/ats.ts';
import type {
  DidiSource,
  HitLevelType,
  TrackedTrade,
  TradeDirection,
} from './types.ts';

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey'],
});

const CRYPTO_SET = new Set(
  TOP_100_CRYPTO_TICKERS.flatMap((sym) => {
    const clean = sym.toUpperCase();
    const base = clean.replace(/(USDT|USD)$/, '');
    return [clean, base, `${base}USDT`, `${base}USD`, `${base}/USDT`];
  })
);

const FOREX_SET = new Set(
  TOP_50_FOREX_TICKERS.flatMap((sym) => {
    const clean = sym.toUpperCase();
    const bare = clean.replace(/=X$/, '');
    return [clean, bare, `${bare.slice(0, 3)}/${bare.slice(3, 6)}`];
  })
);

export function autoDetectCategory(rawSymbol: string): AssetCategory {
  const upper = rawSymbol.trim().toUpperCase();
  if (upper.endsWith('=X') || FOREX_SET.has(upper) || upper === 'DXY') {
    return 'forex';
  }
  if (
    upper.endsWith('USDT') ||
    upper.includes('/USDT') ||
    upper.endsWith('-USD') ||
    CRYPTO_SET.has(upper)
  ) {
    return 'crypto';
  }
  return 'stocks';
}

export function normalizeTimeframeInput(raw: string): Timeframe | null {
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === 'D' || cleaned === '1D' || cleaned === 'DAY' || cleaned === 'DAILY') {
    return 'D';
  }
  if (cleaned === 'W' || cleaned === '1W' || cleaned === 'WEEK' || cleaned === 'WEEKLY') {
    return 'W';
  }
  if (cleaned === 'M' || cleaned === '1M' || cleaned === 'MONTH' || cleaned === 'MONTHLY') {
    return 'M';
  }
  if (cleaned === '3M' || cleaned === 'Q' || cleaned === 'QUARTER') {
    return '3M';
  }
  if (cleaned === '6M' || cleaned === 'S' || cleaned === 'SEMESTER') {
    return '6M';
  }
  if (cleaned === '12M' || cleaned === '1Y' || cleaned === 'Y' || cleaned === 'YEAR') {
    return '12M';
  }
  return null;
}

export function normalizeDirectionInput(raw: string): TradeDirection | null {
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === 'LONG' || cleaned === 'BUY' || cleaned === 'L' || cleaned === 'B') {
    return 'LONG';
  }
  if (cleaned === 'SHORT' || cleaned === 'SELL' || cleaned === 'S') {
    return 'SHORT';
  }
  return null;
}

interface GitTreeEntry {
  path: string;
  sha: string;
}

export async function fetchRankedSnapshot(
  category: AssetCategory,
  forceFresh = true
): Promise<{
  scannedAt: string;
  totalScanned: number;
  activeCount: number;
  rows: ScreenerResult[];
}> {
  const repo = process.env.GITHUB_SCAN_REPO || 'smartcontrart/ATStracker';
  const branch = process.env.GITHUB_SCAN_BRANCH || 'scan-data';
  const token = (
    process.env.GITHUB_SCAN_TOKEN ||
    process.env.GITHUB_TOKEN ||
    ''
  ).trim();
  const fileName = `${category}.json`;

  const fetchViaGitHubApi = async (): Promise<string | null> => {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'SmartBerg-Telegram-Bot',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const treeRes = await fetch(
      `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(branch)}`,
      { headers, cache: forceFresh ? 'no-store' : 'default' }
    );
    if (!treeRes.ok) return null;
    const treeJson = (await treeRes.json()) as { tree?: GitTreeEntry[] };
    const entry = (treeJson.tree || []).find((e) => e.path === fileName);
    if (!entry?.sha) return null;

    const blobRes = await fetch(
      `https://api.github.com/repos/${repo}/git/blobs/${entry.sha}`,
      {
        headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
        cache: forceFresh ? 'no-store' : 'default',
      }
    );
    if (!blobRes.ok) return null;
    return await blobRes.text();
  };

  const fetchViaRaw = async (): Promise<string | null> => {
    const cb = forceFresh ? `?cb=${Date.now()}` : '';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'SmartBerg-Telegram-Bot',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(
      `https://raw.githubusercontent.com/${repo}/${branch}/${fileName}${cb}`,
      { headers, cache: forceFresh ? 'no-store' : 'default' }
    );
    if (!res.ok) return null;
    return await res.text();
  };

  let text: string | null = null;
  if (token) {
    text = (await fetchViaGitHubApi()) ?? (await fetchViaRaw());
  } else {
    text = (await fetchViaRaw()) ?? (await fetchViaGitHubApi());
  }

  if (!text) {
    throw new Error(
      `Could not load ${fileName} from ${repo}@${branch}. Ensure GITHUB_SCAN_TOKEN is set if repo is private.`
    );
  }

  const rawJson = JSON.parse(text);
  const decoded = isCompactSnapshotPayload(rawJson)
    ? decodeCompactSnapshot(rawJson)
    : {
        category,
        scannedAt: rawJson.scannedAt || new Date().toISOString(),
        totalScanned: rawJson.totalScanned,
        results: Array.isArray(rawJson.results)
          ? (rawJson.results as ScreenerResult[])
          : [],
      };

  // Rank active setups strictly by Confidence Score (descending), tie-breaking with compareScreenerResults
  const activeRows = decoded.results.filter(
    (r) => isAnyStepState(r.atsState) && r.setupConfidenceScore > 0
  );
  activeRows.sort((a, b) => {
    if (b.setupConfidenceScore !== a.setupConfidenceScore) {
      return b.setupConfidenceScore - a.setupConfidenceScore;
    }
    return compareScreenerResults(a, b);
  });

  return {
    scannedAt: decoded.scannedAt,
    totalScanned: decoded.totalScanned ?? decoded.results.length,
    activeCount: activeRows.length,
    rows: activeRows,
  };
}

export interface EntrySnapshotData {
  symbol: string;
  displaySymbol: string;
  category: AssetCategory;
  timeframe: Timeframe;
  direction: TradeDirection;
  livePrice: number;
  didiPrice: number;
  didiSource: DidiSource;
  m7Price: number | null;
  m20Price: number | null;
  atsState: string;
  confidenceScore: number;
}

export async function fetchTradeEntrySnapshot(params: {
  rawSymbol: string;
  category?: AssetCategory;
  timeframe: Timeframe;
  direction?: TradeDirection;
}): Promise<EntrySnapshotData> {
  const category = params.category ?? autoDetectCategory(params.rawSymbol);
  const payload = await buildMTFAssetPayload(params.rawSymbol, category);
  const tfData = payload.timeframes[params.timeframe];
  const setup = tfData?.setup1234;

  // Determine direction: explicit user choice > active setup direction > LONG default
  let direction: TradeDirection = params.direction ?? 'LONG';
  if (!params.direction) {
    if (setup && setup.status !== 'NONE') {
      direction = setup.isBull ? 'LONG' : 'SHORT';
    } else if (payload.screener.setupSide === 'SELL') {
      direction = 'SHORT';
    }
  }

  // Didi S/L: prefer exact setup1234.signalPriceLevel on the chosen timeframe
  let didiPrice: number;
  let didiSource: DidiSource;
  if (
    setup &&
    setup.status !== 'NONE' &&
    setup.signalPriceLevel &&
    setup.signalPriceLevel > 0
  ) {
    didiPrice = setup.signalPriceLevel;
    didiSource = 'setup1234';
  } else {
    // Fallback to latest candle extreme on that timeframe so user can review & adjust
    const lastBar =
      tfData && tfData.bars.length > 0
        ? tfData.bars[tfData.bars.length - 1]
        : null;
    if (lastBar) {
      didiPrice = direction === 'LONG' ? lastBar.low : lastBar.high;
      didiSource = 'bar_extreme';
    } else {
      didiPrice =
        direction === 'LONG'
          ? payload.livePrice * 0.97
          : payload.livePrice * 1.03;
      didiSource = 'bar_extreme';
    }
  }

  const m7Price = tfData?.latestSMA7?.value ?? setup?.tp1Sma7 ?? null;
  const m20Price = tfData?.latestSMA20?.value ?? setup?.tp2Sma20 ?? null;

  return {
    symbol: payload.symbol,
    displaySymbol: payload.displaySymbol,
    category,
    timeframe: params.timeframe,
    direction,
    livePrice: payload.livePrice,
    didiPrice,
    didiSource,
    m7Price,
    m20Price,
    atsState: payload.screener.atsState,
    confidenceScore: payload.screener.setupConfidenceScore,
  };
}

export async function fetchLiveQuotesBatch(
  category: AssetCategory,
  symbols: string[]
): Promise<Record<string, number>> {
  const unique = Array.from(new Set(symbols.filter(Boolean)));
  if (unique.length === 0) return {};

  const result: Record<string, number> = {};

  if (category === 'crypto') {
    const queryToOrig = new Map<string, string[]>();
    for (const raw of unique) {
      const { querySymbol } = normalizeTickerForCategory(raw, 'crypto');
      const list = queryToOrig.get(querySymbol) ?? [];
      list.push(raw);
      queryToOrig.set(querySymbol, list);
    }
    const querySymbols = Array.from(queryToOrig.keys());
    const endpoints = [
      'https://data-api.binance.vision',
      'https://api.binance.com',
    ];
    for (let i = 0; i < querySymbols.length; i += 100) {
      const chunk = querySymbols.slice(i, i + 100);
      const encoded = encodeURIComponent(JSON.stringify(chunk));
      for (const baseUrl of endpoints) {
        try {
          const res = await fetch(
            `${baseUrl}/api/v3/ticker/24hr?symbols=${encoded}`,
            { headers: { Accept: 'application/json' }, cache: 'no-store' }
          );
          if (!res.ok) continue;
          const rows = (await res.json()) as Array<{
            symbol?: string;
            lastPrice?: string;
          }>;
          for (const r of rows) {
            if (!r.symbol) continue;
            const price = Number(r.lastPrice);
            if (!Number.isFinite(price) || price <= 0) continue;
            result[r.symbol] = price;
            for (const orig of queryToOrig.get(r.symbol) ?? []) {
              result[orig] = price;
            }
          }
          break;
        } catch {
          // Try next endpoint
        }
      }
    }
    return result;
  }

  // Stocks & Forex via yahoo-finance2
  const queryToOrig = new Map<string, string[]>();
  for (const raw of unique) {
    const { querySymbol } = normalizeTickerForCategory(raw, category);
    const list = queryToOrig.get(querySymbol) ?? [];
    list.push(raw);
    queryToOrig.set(querySymbol, list);
  }
  const querySymbols = Array.from(queryToOrig.keys());
  for (let i = 0; i < querySymbols.length; i += 150) {
    const chunk = querySymbols.slice(i, i + 150);
    try {
      const quotes = await yahooFinance.quote(chunk, {
        fields: ['symbol', 'regularMarketPrice'],
      });
      const list = Array.isArray(quotes) ? quotes : quotes ? [quotes] : [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const sym = (item as { symbol?: string }).symbol;
        const price = Number(
          (item as { regularMarketPrice?: unknown }).regularMarketPrice
        );
        if (!sym || !Number.isFinite(price) || price <= 0) continue;
        result[sym] = price;
        for (const orig of queryToOrig.get(sym) ?? []) {
          result[orig] = price;
        }
      }
    } catch {
      // Non-fatal
    }
  }
  return result;
}

// --- Pure Trade P&L & Alert Evaluation Helpers ---

export function computePnlPct(
  direction: TradeDirection,
  entryPrice: number,
  currentPrice: number
): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(currentPrice)) {
    return 0;
  }
  const raw =
    direction === 'LONG'
      ? ((currentPrice - entryPrice) / entryPrice) * 100
      : ((entryPrice - currentPrice) / entryPrice) * 100;
  return Math.round(raw * 100) / 100;
}

export function getEffectiveTp1(trade: TrackedTrade): number | null {
  return trade.tp1M7Override ?? trade.lastM7 ?? null;
}

export function getEffectiveTp2(trade: TrackedTrade): number | null {
  return trade.tp2M20Override ?? trade.lastM20 ?? null;
}

export function computeBlendedTradePnlPct(
  trade: TrackedTrade,
  markPrice: number
): number {
  if (trade.initialSize <= 0) {
    return computePnlPct(trade.direction, trade.entryPrice, markPrice);
  }
  let weightedSum = 0;
  let totalWeight = 0;

  for (const p of trade.partialCloses) {
    weightedSum += p.closedSize * p.pnlPct;
    totalWeight += p.closedSize;
  }

  if (trade.status === 'OPEN' && trade.remainingSize > 0) {
    const openPnl = computePnlPct(trade.direction, trade.entryPrice, markPrice);
    weightedSum += trade.remainingSize * openPnl;
    totalWeight += trade.remainingSize;
  }

  if (totalWeight <= 0) {
    return computePnlPct(trade.direction, trade.entryPrice, markPrice);
  }
  return Math.round((weightedSum / totalWeight) * 100) / 100;
}

export interface DetectedHit {
  type: HitLevelType;
  levelPrice: number;
  livePrice: number;
  pnlPct: number;
}

export function evaluateTradeHits(
  trade: TrackedTrade,
  livePrice: number
): DetectedHit[] {
  if (trade.status !== 'OPEN' || !Number.isFinite(livePrice) || livePrice <= 0) {
    return [];
  }

  const hits: DetectedHit[] = [];
  const pnlPct = computePnlPct(trade.direction, trade.entryPrice, livePrice);
  const tp1 = getEffectiveTp1(trade);
  const tp2 = getEffectiveTp2(trade);

  if (trade.direction === 'LONG') {
    if (!trade.slAlerted && trade.stopLossDidi > 0 && livePrice <= trade.stopLossDidi) {
      hits.push({ type: 'SL', levelPrice: trade.stopLossDidi, livePrice, pnlPct });
    }
    if (!trade.tp1Alerted && tp1 && tp1 > 0 && livePrice >= tp1) {
      hits.push({ type: 'TP1', levelPrice: tp1, livePrice, pnlPct });
    }
    if (!trade.tp2Alerted && tp2 && tp2 > 0 && livePrice >= tp2) {
      hits.push({ type: 'TP2', levelPrice: tp2, livePrice, pnlPct });
    }
  } else {
    if (!trade.slAlerted && trade.stopLossDidi > 0 && livePrice >= trade.stopLossDidi) {
      hits.push({ type: 'SL', levelPrice: trade.stopLossDidi, livePrice, pnlPct });
    }
    if (!trade.tp1Alerted && tp1 && tp1 > 0 && livePrice <= tp1) {
      hits.push({ type: 'TP1', levelPrice: tp1, livePrice, pnlPct });
    }
    if (!trade.tp2Alerted && tp2 && tp2 > 0 && livePrice <= tp2) {
      hits.push({ type: 'TP2', levelPrice: tp2, livePrice, pnlPct });
    }
  }

  return hits;
}
