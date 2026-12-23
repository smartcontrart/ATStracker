import { buildMTFAssetPayload } from '../marketDataFetcher.ts';
import type { AssetCategory } from '../../types/ats.ts';
import { sendMessage } from './api.ts';
import { formatHitAlert, formatRankingMessage } from './formatters.ts';
import {
  evaluateTradeHits,
  fetchLiveQuotesBatch,
  fetchRankedSnapshot,
} from './marketData.ts';
import { loadBotState, saveBotState } from './store.ts';
import type { BotConfig, TrackedTrade } from './types.ts';

const LEVELS_REFRESH_TTL_MS = 30 * 60 * 1000; // Refresh dynamic M7/M20 every 30 min

export function isScheduledReportDue(
  config: BotConfig,
  latestScannedAt: string,
  now: Date
): { due: boolean; reason: string } {
  if (!config.reportEnabled) {
    return { due: false, reason: 'reports_paused' };
  }

  const sched = (config.reportSchedule || 'refresh').trim().toLowerCase();

  if (sched === 'refresh') {
    if (latestScannedAt && latestScannedAt !== config.lastReportedScannedAt) {
      return { due: true, reason: 'new_snapshot_detected' };
    }
    return { due: false, reason: 'already_reported_latest_snapshot' };
  }

  if (sched.startsWith('interval:')) {
    const match = sched.match(/^interval:(\d+)h$/);
    const hours = match ? Math.max(1, Number(match[1])) : 24;
    if (!config.lastReportSentAt) {
      return { due: true, reason: 'first_interval_report' };
    }
    const elapsedMs = now.getTime() - new Date(config.lastReportSentAt).getTime();
    if (elapsedMs >= hours * 60 * 60 * 1000) {
      return { due: true, reason: `interval_${hours}h_elapsed` };
    }
    return { due: false, reason: `interval_${hours}h_not_elapsed` };
  }

  const timeMatch = sched.match(/^(\d{1,2}):(\d{2})$/);
  if (timeMatch) {
    const targetH = Number(timeMatch[1]);
    const targetM = Number(timeMatch[2]);
    const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
    const targetMin = targetH * 60 + targetM;
    const todayUtc = now.toISOString().slice(0, 10);
    const lastSentDay = config.lastReportSentAt
      ? config.lastReportSentAt.slice(0, 10)
      : null;

    if (lastSentDay === todayUtc) {
      return { due: false, reason: 'already_sent_today_utc' };
    }
    if (nowMin >= targetMin) {
      return { due: true, reason: `daily_utc_${sched}_reached` };
    }
    return { due: false, reason: `before_daily_utc_${sched}` };
  }

  return { due: false, reason: `unknown_schedule_${sched}` };
}

export async function runScheduledReport(options?: {
  force?: boolean;
  chatIdOverride?: number;
  topicIdOverride?: number | null;
}): Promise<{
  sent: boolean;
  reason: string;
  scannedAt?: string;
  count?: number;
}> {
  const state = await loadBotState();
  const chatId = options?.chatIdOverride ?? state.config.chatId;
  const topicId =
    options?.topicIdOverride !== undefined
      ? options.topicIdOverride
      : state.config.topicId;

  if (!chatId) {
    return {
      sent: false,
      reason: 'no_group_bound (run /bindgroup in your Telegram group or set TELEGRAM_GROUP_CHAT_ID)',
    };
  }

  const snapshot = await fetchRankedSnapshot('stocks', true);
  const now = new Date();

  if (!options?.force) {
    const check = isScheduledReportDue(state.config, snapshot.scannedAt, now);
    if (!check.due) {
      return {
        sent: false,
        reason: check.reason,
        scannedAt: snapshot.scannedAt,
      };
    }
  }

  const pageSize = state.config.reportLimit || 50;
  const { text, replyMarkup } = formatRankingMessage({
    category: 'stocks',
    rows: snapshot.rows,
    scannedAt: snapshot.scannedAt,
    startIndex: 0,
    pageSize,
  });

  await sendMessage({
    chatId,
    topicId,
    text,
    replyMarkup,
  });

  state.config.lastReportedScannedAt = snapshot.scannedAt;
  state.config.lastReportSentAt = now.toISOString();
  await saveBotState(state);

  return {
    sent: true,
    reason: options?.force ? 'forced' : 'scheduled',
    scannedAt: snapshot.scannedAt,
    count: Math.min(pageSize, snapshot.rows.length),
  };
}

export async function runTradeMonitor(): Promise<{
  checkedTrades: number;
  alertsSent: number;
  refreshedLevels: number;
}> {
  const state = await loadBotState();
  const openTrades = state.trades.filter((t) => t.status === 'OPEN');

  if (openTrades.length === 0) {
    return { checkedTrades: 0, alertsSent: 0, refreshedLevels: 0 };
  }

  // 1. Batch-fetch live quotes per category
  const byCategory: Record<AssetCategory, TrackedTrade[]> = {
    stocks: [],
    crypto: [],
    forex: [],
  };
  for (const t of openTrades) {
    byCategory[t.category].push(t);
  }

  const liveQuotesByCategory: Record<AssetCategory, Record<string, number>> = {
    stocks: {},
    crypto: {},
    forex: {},
  };

  for (const cat of ['stocks', 'crypto', 'forex'] as const) {
    if (byCategory[cat].length === 0) continue;
    const symbols = byCategory[cat].map((t) => t.symbol);
    liveQuotesByCategory[cat] = await fetchLiveQuotesBatch(cat, symbols);
  }

  // 2. Refresh dynamic M7 / M20 for trades whose levels are stale (unless both overridden)
  const now = Date.now();
  let refreshedLevels = 0;
  const payloadCache = new Map<string, Awaited<ReturnType<typeof buildMTFAssetPayload>>>();

  for (const trade of openTrades) {
    const needsDynamicLevels =
      trade.tp1M7Override == null || trade.tp2M20Override == null;
    const lastUpdated = trade.levelsUpdatedAt
      ? new Date(trade.levelsUpdatedAt).getTime()
      : 0;
    const isStale =
      !lastUpdated ||
      now - lastUpdated >= LEVELS_REFRESH_TTL_MS ||
      trade.lastM7 == null ||
      trade.lastM20 == null;

    if (needsDynamicLevels && isStale) {
      const key = `${trade.category}:${trade.symbol}`;
      try {
        let payload = payloadCache.get(key);
        if (!payload) {
          payload = await buildMTFAssetPayload(trade.symbol, trade.category, {
            fastScan: true,
          });
          payloadCache.set(key, payload);
        }
        const tfData = payload.timeframes[trade.timeframe];
        if (tfData?.latestSMA7?.value) {
          trade.lastM7 = tfData.latestSMA7.value;
        }
        if (tfData?.latestSMA20?.value) {
          trade.lastM20 = tfData.latestSMA20.value;
        }
        trade.levelsUpdatedAt = new Date().toISOString();
        refreshedLevels++;
      } catch {
        // Keep last known M7/M20 if upstream fetch transiently fails
      }
    }
  }

  // 3. Evaluate hits against live price and send alerts (no auto-close)
  let alertsSent = 0;
  for (const trade of openTrades) {
    const livePrice = liveQuotesByCategory[trade.category][trade.symbol];
    if (!Number.isFinite(livePrice) || livePrice <= 0) continue;

    trade.lastPrice = livePrice;
    const hits = evaluateTradeHits(trade, livePrice);

    for (const hit of hits) {
      const { text, replyMarkup } = formatHitAlert({
        trade,
        hitType: hit.type,
        livePrice: hit.livePrice,
        levelPrice: hit.levelPrice,
        pnlPct: hit.pnlPct,
      });

      await sendMessage({
        chatId: trade.chatId,
        topicId: trade.topicId ?? state.config.topicId,
        text,
        replyMarkup,
      });

      if (hit.type === 'SL') trade.slAlerted = true;
      if (hit.type === 'TP1') trade.tp1Alerted = true;
      if (hit.type === 'TP2') trade.tp2Alerted = true;
      alertsSent++;
    }
  }

  await saveBotState(state);
  return {
    checkedTrades: openTrades.length,
    alertsSent,
    refreshedLevels,
  };
}
