import type { AssetCategory, ScreenerResult, Timeframe } from '../../types/ats.ts';
import { escapeHtml } from './api.ts';
import {
  computeBlendedTradePnlPct,
  computePnlPct,
  getEffectiveTp1,
  getEffectiveTp2,
} from './marketData.ts';
import type {
  BotConfig,
  HitLevelType,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  LogDraft,
  TrackedTrade,
} from './types.ts';

export function formatPrice(price: number | null | undefined): string {
  if (price == null || !Number.isFinite(price)) return '—';
  const abs = Math.abs(price);
  if (abs >= 1000) return price.toFixed(2);
  if (abs >= 1) return price.toFixed(2);
  if (abs >= 0.01) return price.toFixed(4);
  return price.toFixed(6);
}

export function formatPnl(pnlPct: number): string {
  const sign = pnlPct > 0 ? '+' : '';
  const emoji = pnlPct > 0 ? '🟢' : pnlPct < 0 ? '🔴' : '⚪';
  return `${emoji} ${sign}${pnlPct.toFixed(2)}%`;
}

export function formatShortStep(atsState: string): string {
  if (atsState.includes('STEP 4')) return 'S4·M20';
  if (atsState.includes('STEP 3')) return 'S3·M7';
  if (atsState.includes('STEP 2')) return 'S2';
  if (atsState.includes('STEP 1')) return 'S1';
  return '—';
}

export function formatOwnerTag(trade: TrackedTrade): string {
  if (trade.ownerUsername) {
    return `@${escapeHtml(trade.ownerUsername)}`;
  }
  return `<a href="tg://user?id=${trade.ownerId}">${escapeHtml(trade.ownerName)}</a>`;
}

export function formatCategoryTitle(category: AssetCategory): string {
  if (category === 'stocks') return 'Stocks (Stonks)';
  if (category === 'crypto') return 'Crypto (Shitcoins)';
  return 'Forex (Fiat)';
}

export function formatRankingMessage(params: {
  category: AssetCategory;
  rows: ScreenerResult[];
  scannedAt: string;
  startIndex: number;
  pageSize: number;
}): { text: string; replyMarkup: InlineKeyboardMarkup } {
  const { category, rows, scannedAt, startIndex, pageSize } = params;
  const total = rows.length;
  const safeStart = Math.max(0, Math.min(startIndex, Math.max(0, total - 1)));
  const slice = rows.slice(safeStart, safeStart + pageSize);
  const endRank = safeStart + slice.length;

  const dateLabel = scannedAt
    ? scannedAt.replace('T', ' ').slice(0, 16) + ' UTC'
    : 'Unknown';

  const header = [
    `📊 <b>SmartBerg AT.S — ${escapeHtml(formatCategoryTitle(category))}</b>`,
    `🏆 Confidence Ranking <b>#${safeStart + 1}–#${endRank}</b> of <b>${total}</b> active setups`,
    `🕒 Refresh: <code>${escapeHtml(dateLabel)}</code>`,
    '',
  ];

  if (slice.length === 0) {
    header.push('<i>No active setups found in this snapshot.</i>');
  } else {
    const lines = slice.map((r, i) => {
      const rank = safeStart + i + 1;
      const sideIcon = r.setupSide === 'SELL' ? '🔴' : '🟢';
      const tf = r.bbExitTimeframe ?? '?';
      const step = formatShortStep(r.atsState);
      const sym = escapeHtml(r.displaySymbol || r.symbol);
      const score = String(Math.round(r.setupConfidenceScore)).padStart(2, ' ');
      const price = formatPrice(r.livePrice);
      const didi = formatPrice(r.didiPrice);
      return `${rank}. ${sideIcon} <b>${sym}</b> · <b>${score}</b> · ${tf} ${step} · P:${price} · Didi:${didi}`;
    });
    header.push(...lines);
  }

  header.push('');
  header.push(
    '<i>Tip: /rank &lt;TICKER&gt; for full M7/M20 · /log &lt;TICKER&gt; to track a trade</i>'
  );

  // Build pagination keyboard
  const navRow: InlineKeyboardButton[] = [];
  if (safeStart > 0) {
    const prevStart = Math.max(0, safeStart - pageSize);
    navRow.push({
      text: `⬅️ #${prevStart + 1}–${safeStart}`,
      callback_data: `rank:${category}:${prevStart}:${pageSize}`,
    });
  }
  if (endRank < total) {
    const nextEnd = Math.min(total, endRank + pageSize);
    navRow.push({
      text: `More #${endRank + 1}–${nextEnd} ➡️`,
      callback_data: `rank:${category}:${endRank}:${pageSize}`,
    });
  }

  const quickRow: InlineKeyboardButton[] = [];
  if (category !== 'stocks') {
    quickRow.push({ text: '📈 Stocks Top 50', callback_data: 'rank:stocks:0:50' });
  }
  if (category !== 'crypto') {
    quickRow.push({ text: '🪙 Crypto Top 10', callback_data: 'rank:crypto:0:10' });
  }
  if (category !== 'forex') {
    quickRow.push({ text: '💱 Forex Top 10', callback_data: 'rank:forex:0:10' });
  }

  const inline_keyboard: InlineKeyboardButton[][] = [];
  if (navRow.length > 0) inline_keyboard.push(navRow);
  if (quickRow.length > 0) inline_keyboard.push(quickRow);

  return {
    text: header.join('\n'),
    replyMarkup: { inline_keyboard },
  };
}

export function formatTradeDraftCard(
  draft: LogDraft
): { text: string; replyMarkup: InlineKeyboardMarkup } {
  const dirIcon = draft.direction === 'SHORT' ? '🔴 SHORT' : '🟢 LONG';
  const sym = escapeHtml(draft.displaySymbol || draft.symbol || '?');
  const tf = draft.timeframe || 'D';
  const didiNote =
    draft.didiSource === 'setup1234'
      ? '(AT.S Didi)'
      : draft.didiSource === 'manual'
        ? '(edited)'
        : '(bar extreme — verify)';

  const tp1Val = draft.tp1Override ?? draft.m7Dynamic;
  const tp1Tag = draft.tp1Override != null ? '(fixed override)' : '(dynamic M7)';
  const tp2Val = draft.tp2Override ?? draft.m20Dynamic;
  const tp2Tag = draft.tp2Override != null ? '(fixed override)' : '(dynamic M20)';
  const sizeLabel =
    draft.sizeUnit === 'units'
      ? `${draft.initialSize ?? 100} units`
      : `${draft.initialSize ?? 100}%`;

  const lines = [
    `📝 <b>New Trade Preview — ${sym} (${dirIcon})</b>`,
    `⏱ Timeframe: <b>${tf}</b> · Category: <code>${draft.category ?? 'stocks'}</code>`,
  ];

  if (draft.confidenceScore != null && draft.confidenceScore > 0) {
    lines.push(
      `⭐️ AT.S Score: <b>${Math.round(draft.confidenceScore)}/100</b> (${escapeHtml(
        draft.atsState || '—'
      )})`
    );
  }

  lines.push(
    '',
    `• Entry: <code>${formatPrice(draft.entryPrice)}</code>`,
    `• S/L (Didi): <code>${formatPrice(draft.stopLossDidi)}</code> <i>${didiNote}</i>`,
    `• TP1 (M7): <code>${formatPrice(tp1Val)}</code> <i>${tp1Tag}</i>`,
    `• TP2 (M20): <code>${formatPrice(tp2Val)}</code> <i>${tp2Tag}</i>`,
    `• Size: <code>${sizeLabel}</code>`,
    '',
    '<i>Review pre-populated values, tap any button to modify, or Confirm to start live alerts.</i>'
  );

  const inline_keyboard: InlineKeyboardButton[][] = [
    [{ text: '✅ Confirm & Track Trade', callback_data: 'draft:confirm' }],
    [
      { text: '✏️ Entry', callback_data: 'draft:edit:entry' },
      { text: '✏️ S/L (Didi)', callback_data: 'draft:edit:sl' },
      { text: '✏️ Size', callback_data: 'draft:edit:size' },
    ],
    [
      { text: '✏️ TP1 (M7)', callback_data: 'draft:edit:tp1' },
      { text: '✏️ TP2 (M20)', callback_data: 'draft:edit:tp2' },
    ],
    [
      { text: '🔄 Flip Long/Short', callback_data: 'draft:flip' },
      { text: '⏱ Change TF', callback_data: 'draft:choosetf' },
    ],
    [{ text: '❌ Cancel', callback_data: 'draft:cancel' }],
  ];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard } };
}

export function formatTimeframePicker(
  prefix: string,
  title: string
): { text: string; replyMarkup: InlineKeyboardMarkup } {
  const tfs: Timeframe[] = ['D', 'W', 'M', '3M', '6M', '12M'];
  const row1 = tfs.slice(0, 3).map((tf) => ({
    text: tf,
    callback_data: `${prefix}:${tf}`,
  }));
  const row2 = tfs.slice(3).map((tf) => ({
    text: tf,
    callback_data: `${prefix}:${tf}`,
  }));

  return {
    text: title,
    replyMarkup: {
      inline_keyboard: [
        row1,
        row2,
        [{ text: '❌ Cancel', callback_data: 'draft:cancel' }],
      ],
    },
  };
}

export function formatHitAlert(params: {
  trade: TrackedTrade;
  hitType: HitLevelType;
  livePrice: number;
  levelPrice: number;
  pnlPct: number;
}): { text: string; replyMarkup: InlineKeyboardMarkup } {
  const { trade, hitType, livePrice, levelPrice, pnlPct } = params;
  const hitHeader =
    hitType === 'SL'
      ? '🛑 <b>STOP-LOSS (Didi) HIT</b>'
      : hitType === 'TP1'
        ? '🎯 <b>TP1 (M7) HIT</b>'
        : '🏆 <b>TP2 (M20) HIT</b>';

  const dirIcon = trade.direction === 'SHORT' ? '🔴 SHORT' : '🟢 LONG';
  const remPct =
    trade.initialSize > 0
      ? Math.round((trade.remainingSize / trade.initialSize) * 100)
      : 100;

  const lines = [
    `${hitHeader} — Trade <b>#${trade.id}</b>`,
    `👤 ${formatOwnerTag(trade)} · <b>${escapeHtml(trade.displaySymbol)}</b> (${dirIcon} · ${trade.timeframe})`,
    '',
    `• Live Price: <code>${formatPrice(livePrice)}</code>`,
    `• Triggered Level: <code>${formatPrice(levelPrice)}</code>`,
    `• Entry: <code>${formatPrice(trade.entryPrice)}</code> · Remaining: <code>${remPct}%</code>`,
    `• P&amp;L at hit: <b>${formatPnl(pnlPct)}</b>`,
    '',
    '<i>Trade stays OPEN (no auto-close). Choose an action below:</i>',
  ];

  const inline_keyboard: InlineKeyboardButton[][] = [
    [
      { text: '✅ Close 100%', callback_data: `act:close:${trade.id}:100` },
      { text: '✂️ Partial 50%', callback_data: `act:partial:${trade.id}:50` },
      { text: '✂️ Partial 25%', callback_data: `act:partial:${trade.id}:25` },
    ],
    [
      { text: '✏️ Custom Partial %', callback_data: `act:partialcustom:${trade.id}` },
      { text: '✏️ Adjust Trade', callback_data: `act:manage:${trade.id}` },
    ],
    [{ text: '👍 Keep Open', callback_data: `act:keep:${trade.id}` }],
  ];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard } };
}

export function formatTradeManageCard(
  trade: TrackedTrade
): { text: string; replyMarkup: InlineKeyboardMarkup } {
  const dirIcon = trade.direction === 'SHORT' ? '🔴 SHORT' : '🟢 LONG';
  const tp1 = getEffectiveTp1(trade);
  const tp2 = getEffectiveTp2(trade);
  const mark = trade.lastPrice ?? trade.entryPrice;
  const livePnl = computePnlPct(trade.direction, trade.entryPrice, mark);
  const blendedPnl = computeBlendedTradePnlPct(trade, mark);
  const remPct =
    trade.initialSize > 0
      ? Math.round((trade.remainingSize / trade.initialSize) * 100)
      : 100;

  const lines = [
    `📌 <b>Trade #${trade.id} — ${escapeHtml(trade.displaySymbol)}</b> (${dirIcon} · ${trade.timeframe})`,
    `👤 Owner: ${formatOwnerTag(trade)} · Status: <b>${trade.status}</b>`,
    '',
    `• Entry: <code>${formatPrice(trade.entryPrice)}</code> · Last: <code>${formatPrice(mark)}</code>`,
    `• S/L (Didi): <code>${formatPrice(trade.stopLossDidi)}</code> ${trade.slAlerted ? '🛑 hit' : ''}`,
    `• TP1 (M7${trade.tp1M7Override != null ? ' fixed' : ' dyn'}): <code>${formatPrice(tp1)}</code> ${trade.tp1Alerted ? '✅ hit' : ''}`,
    `• TP2 (M20${trade.tp2M20Override != null ? ' fixed' : ' dyn'}): <code>${formatPrice(tp2)}</code> ${trade.tp2Alerted ? '✅ hit' : ''}`,
    `• Remaining Size: <code>${trade.remainingSize}${trade.sizeUnit === 'pct' ? '%' : ' units'}</code> (${remPct}% of initial)`,
    `• Live P&amp;L: ${formatPnl(livePnl)}${trade.partialCloses.length > 0 ? ` · Blended: ${formatPnl(blendedPnl)}` : ''}`,
  ];

  if (trade.partialCloses.length > 0) {
    lines.push(
      `• Partial closes: ${trade.partialCloses
        .map((p) => `${p.closedPctOfInitial}% @ ${formatPrice(p.exitPrice)} (${p.pnlPct > 0 ? '+' : ''}${p.pnlPct}%)`)
        .join(', ')}`
    );
  }

  const inline_keyboard: InlineKeyboardButton[][] =
    trade.status === 'OPEN'
      ? [
          [
            { text: '✏️ Edit Entry', callback_data: `edit:${trade.id}:entry` },
            { text: '✏️ Edit S/L', callback_data: `edit:${trade.id}:sl` },
            { text: '✏️ Edit Size', callback_data: `edit:${trade.id}:size` },
          ],
          [
            { text: '✏️ Override TP1', callback_data: `edit:${trade.id}:tp1` },
            { text: '✏️ Override TP2', callback_data: `edit:${trade.id}:tp2` },
          ],
          [
            { text: '✂️ Partial 50%', callback_data: `act:partial:${trade.id}:50` },
            { text: '✂️ Custom Partial', callback_data: `act:partialcustom:${trade.id}` },
          ],
          [{ text: '✅ Close Full Position', callback_data: `act:close:${trade.id}:100` }],
        ]
      : [];

  return { text: lines.join('\n'), replyMarkup: { inline_keyboard } };
}

export function formatOpenTradesList(
  trades: TrackedTrade[],
  title: string,
  includeManageButtons: boolean
): { text: string; replyMarkup?: InlineKeyboardMarkup } {
  if (trades.length === 0) {
    return { text: `${title}\n\n<i>No open trades right now. Use /log to track one.</i>` };
  }

  const lines = [title, ''];
  const buttons: InlineKeyboardButton[] = [];

  for (const t of trades) {
    const dirIcon = t.direction === 'SHORT' ? '🔴' : '🟢';
    const mark = t.lastPrice ?? t.entryPrice;
    const pnl = computePnlPct(t.direction, t.entryPrice, mark);
    const tp1 = getEffectiveTp1(t);
    const tp2 = getEffectiveTp2(t);
    const remPct =
      t.initialSize > 0
        ? Math.round((t.remainingSize / t.initialSize) * 100)
        : 100;

    lines.push(
      `<b>#${t.id}</b> ${dirIcon} <b>${escapeHtml(t.displaySymbol)}</b> (${t.timeframe}) · ${formatOwnerTag(t)} · ${remPct}%`,
      `   E:<code>${formatPrice(t.entryPrice)}</code> · P:<code>${formatPrice(mark)}</code> · ${formatPnl(pnl)}`,
      `   SL:<code>${formatPrice(t.stopLossDidi)}</code>${t.slAlerted ? '🛑' : ''} · M7:<code>${formatPrice(tp1)}</code>${t.tp1Alerted ? '✅' : ''} · M20:<code>${formatPrice(tp2)}</code>${t.tp2Alerted ? '✅' : ''}`
    );

    if (includeManageButtons && buttons.length < 12) {
      buttons.push({
        text: `⚙️ #${t.id} ${t.displaySymbol}`,
        callback_data: `act:manage:${t.id}`,
      });
    }
  }

  const inline_keyboard: InlineKeyboardButton[][] = [];
  for (let i = 0; i < buttons.length; i += 2) {
    inline_keyboard.push(buttons.slice(i, i + 2));
  }

  return {
    text: lines.join('\n'),
    replyMarkup:
      inline_keyboard.length > 0 ? { inline_keyboard } : undefined,
  };
}

export function formatStatsSummary(
  trades: TrackedTrade[],
  heading: string
): string {
  const closed = trades.filter((t) => t.status === 'CLOSED');
  const open = trades.filter((t) => t.status === 'OPEN');

  if (trades.length === 0) {
    return `${heading}\n\n<i>No trades logged yet.</i>`;
  }

  const wins = closed.filter((t) => (t.finalPnlPct ?? 0) > 0);
  const winRate =
    closed.length > 0 ? Math.round((wins.length / closed.length) * 100) : 0;
  const avgPnl =
    closed.length > 0
      ? closed.reduce((s, t) => s + (t.finalPnlPct ?? 0), 0) / closed.length
      : 0;
  const tp1Hits = trades.filter((t) => t.tp1Alerted).length;
  const tp2Hits = trades.filter((t) => t.tp2Alerted).length;
  const slHits = trades.filter((t) => t.slAlerted).length;

  return [
    heading,
    '',
    `• Total Logged: <b>${trades.length}</b> (${open.length} open · ${closed.length} closed)`,
    `• Closed Win Rate: <b>${winRate}%</b> (${wins.length}/${closed.length})`,
    `• Avg Closed P&amp;L: <b>${formatPnl(avgPnl)}</b>`,
    `• Alert Hits: 🎯 TP1(M7): <b>${tp1Hits}</b> · 🏆 TP2(M20): <b>${tp2Hits}</b> · 🛑 SL(Didi): <b>${slHits}</b>`,
  ].join('\n');
}

export function formatConfigMessage(
  config: BotConfig,
  ownerIds: number[],
  storageBackend: string
): string {
  return [
    '⚙️ <b>SmartBerg Bot Configuration</b>',
    '',
    `• Bound Group Chat ID: <code>${config.chatId ?? 'Not bound (/bindgroup)'}</code>`,
    `• Topic Thread ID: <code>${config.topicId ?? 'Main / None'}</code>`,
    `• Auto Reports: <b>${config.reportEnabled ? 'ON ✅' : 'PAUSED ⏸'}</b>`,
    `• Stocks Report Size: <b>Top ${config.reportLimit}</b>`,
    `• Report Schedule: <code>${escapeHtml(config.reportSchedule)}</code>`,
    `• Last Snapshot Reported: <code>${escapeHtml(config.lastReportedScannedAt ?? 'Never')}</code>`,
    `• Last Report Sent: <code>${escapeHtml(config.lastReportSentAt ?? 'Never')}</code>`,
    `• Owners: <code>${ownerIds.length > 0 ? ownerIds.join(', ') : 'None set'}</code>`,
    `• Bot Admins: <b>${config.admins.length}</b> (/admins)`,
    `• Storage: <code>${storageBackend}</code>`,
  ].join('\n');
}

export function formatHelpMessage(): string {
  return [
    '🤖 <b>SmartBerg AT.S Telegram Bot</b>',
    '',
    '<b>📊 Rankings &amp; Lookups</b>',
    '• <code>/top [start] [count]</code> — Top 50 Stocks by confidence score',
    '• <code>/crypto [count]</code> — Top 10 Crypto by confidence score',
    '• <code>/forex [count]</code> — Top 10 Forex by confidence score',
    '• <code>/rank &lt;TICKER&gt;</code> — Full AT.S score, Didi, M7 &amp; M20',
    '',
    '<b>📝 Self-Service Trade Tracking (Didi / M7 / M20)</b>',
    '• <code>/log</code> — Guided trade logger (or <code>/log AAPL LONG D</code>)',
    '• <code>/mytrades</code> — View &amp; manage your open trades',
    '• <code>/open</code> — View all ongoing group trades',
    '• <code>/edit &lt;ID&gt;</code> — Modify your trade (Entry, S/L, Size, TP1/TP2)',
    '• <code>/close &lt;ID&gt; [price]</code> — Close your trade',
    '• <code>/stats</code> / <code>/mystats</code> — Group or personal P&amp;L stats',
    '',
    '<b>⚙️ Admin Configuration</b>',
    '• <code>/addadmin</code> / <code>/removeadmin</code> (reply to user or pass ID)',
    '• <code>/admins</code> — List Owner &amp; Bot Admins',
    '• <code>/config</code> — View current report &amp; alert settings',
    '• <code>/bindgroup</code> — Bind this group/topic for reports &amp; alerts',
    '• <code>/setreport on|off</code> — Enable or pause auto reports',
    '• <code>/setschedule refresh|HH:MM|interval:Xh</code> — Set report timing',
    '• <code>/setlimit &lt;5-100&gt;</code> — Set Stocks report size (default 50)',
    '• <code>/sendreport</code> — Send Top 50 Stocks report immediately',
    '• <code>/whoami</code> — Show your User ID &amp; Chat ID',
  ].join('\n');
}
