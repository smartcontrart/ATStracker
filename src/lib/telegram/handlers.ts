import { buildMTFAssetPayload } from '../marketDataFetcher.ts';
import type { AssetCategory, Timeframe } from '../../types/ats.ts';
import {
  answerCallbackQuery,
  editMessageText,
  escapeHtml,
  sendMessage,
} from './api.ts';
import {
  formatConfigMessage,
  formatHelpMessage,
  formatOpenTradesList,
  formatPnl,
  formatPrice,
  formatRankingMessage,
  formatShortStep,
  formatStatsSummary,
  formatTimeframePicker,
  formatTradeDraftCard,
  formatTradeManageCard,
} from './formatters.ts';
import {
  autoDetectCategory,
  computeBlendedTradePnlPct,
  computePnlPct,
  fetchLiveQuotesBatch,
  fetchRankedSnapshot,
  fetchTradeEntrySnapshot,
  normalizeDirectionInput,
  normalizeTimeframeInput,
} from './marketData.ts';
import { runScheduledReport } from './monitor.ts';
import {
  addAdminEntry,
  clearSession,
  createTradeRecord,
  findTradeById,
  getOwnerUserIds,
  getSession,
  getStorageBackendName,
  isAdmin,
  isOwner,
  loadBotState,
  removeAdminEntry,
  saveBotState,
  setSession,
} from './store.ts';
import type {
  LogDraft,
  PendingField,
  PendingSession,
  PersistedBotState,
  TelegramCallbackQuery,
  TelegramMessage,
  TelegramUpdate,
  TelegramUser,
  TrackedTrade,
} from './types.ts';

function displayName(user: TelegramUser): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ') || 'User';
}

function parseCommand(text: string): { command: string; args: string[] } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split(/\s+/);
  const rawCmd = parts[0].slice(1).split('@')[0].toLowerCase();
  return { command: rawCmd, args: parts.slice(1) };
}

function parsePositiveNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/[$,%]/g, '').replace(/,/g, '.');
  const val = Number(cleaned);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function applyPartialClose(
  trade: TrackedTrade,
  closePctOfInitial: number,
  exitPrice: number,
  note?: string
): { closedFull: boolean; closedSize: number; stepPnlPct: number } {
  const stepPnlPct = computePnlPct(trade.direction, trade.entryPrice, exitPrice);
  const requestedSize = (trade.initialSize * closePctOfInitial) / 100;
  const closedSize = Math.min(trade.remainingSize, Math.max(0, requestedSize));
  const actualPct =
    trade.initialSize > 0
      ? Math.round((closedSize / trade.initialSize) * 10000) / 100
      : 100;

  trade.partialCloses.push({
    closedAt: new Date().toISOString(),
    closedPctOfInitial: actualPct,
    closedSize: Math.round(closedSize * 10000) / 10000,
    exitPrice,
    pnlPct: stepPnlPct,
    note,
  });

  trade.remainingSize = Math.max(
    0,
    Math.round((trade.remainingSize - closedSize) * 10000) / 10000
  );
  trade.lastPrice = exitPrice;

  const isClosed =
    trade.remainingSize <= 0.0001 ||
    (trade.initialSize > 0 && trade.remainingSize / trade.initialSize < 0.005);

  if (isClosed) {
    trade.remainingSize = 0;
    trade.status = 'CLOSED';
    trade.closedAt = new Date().toISOString();
    trade.closePrice = exitPrice;
    trade.finalPnlPct = computeBlendedTradePnlPct(trade, exitPrice);
    return { closedFull: true, closedSize, stepPnlPct };
  }

  return { closedFull: false, closedSize, stepPnlPct };
}

async function resolveCurrentPriceForTrade(trade: TrackedTrade): Promise<number> {
  try {
    const quotes = await fetchLiveQuotesBatch(trade.category, [trade.symbol]);
    const live = quotes[trade.symbol];
    if (Number.isFinite(live) && live > 0) {
      return live;
    }
  } catch {
    // Fallback to cached price
  }
  return trade.lastPrice ?? trade.entryPrice;
}

async function populateDraftSnapshot(
  draft: LogDraft,
  timeframe: Timeframe
): Promise<LogDraft> {
  if (!draft.symbol) return draft;
  const snap = await fetchTradeEntrySnapshot({
    rawSymbol: draft.symbol,
    category: draft.category,
    timeframe,
    direction: draft.direction,
  });
  return {
    ...draft,
    symbol: snap.symbol,
    displaySymbol: snap.displaySymbol,
    category: snap.category,
    timeframe: snap.timeframe,
    direction: snap.direction,
    entryPrice: snap.livePrice,
    stopLossDidi: snap.didiPrice,
    didiSource: snap.didiSource,
    m7Dynamic: snap.m7Price,
    m20Dynamic: snap.m20Price,
    tp1Override: null,
    tp2Override: null,
    initialSize: draft.initialSize ?? 100,
    sizeUnit: draft.sizeUnit ?? 'pct',
    atsState: snap.atsState,
    confidenceScore: snap.confidenceScore,
  };
}

async function handlePendingTextInput(
  state: PersistedBotState,
  msg: TelegramMessage,
  session: PendingSession
): Promise<boolean> {
  const text = (msg.text || '').trim();
  if (!text || text.startsWith('/')) return false;
  if (!session.awaitingField) return false;

  const chatId = msg.chat.id;
  const userId = msg.from!.id;
  const topicId = msg.message_thread_id ?? session.topicId ?? null;
  const field = session.awaitingField;

  // 1. New trade draft flow
  if (session.kind === 'log_draft' && session.draft) {
    if (field === 'ticker') {
      const token = text.split(/\s+/)[0].toUpperCase();
      session.draft.symbol = token;
      session.draft.category = autoDetectCategory(token);
      session.awaitingField = undefined;
      setSession(state, session);
      await saveBotState(state);

      const picker = formatTimeframePicker(
        'draft:tf',
        `⏱ Select the <b>timeframe</b> for <b>${escapeHtml(token)}</b> (Didi, M7 &amp; M20 depend on it):`
      );
      await sendMessage({
        chatId,
        topicId,
        replyToMessageId: msg.message_id,
        text: picker.text,
        replyMarkup: picker.replyMarkup,
      });
      return true;
    }

    const num = parsePositiveNumber(text);
    if (
      (field === 'tp1' || field === 'tp2') &&
      text.toLowerCase() === 'auto'
    ) {
      if (field === 'tp1') session.draft.tp1Override = null;
      if (field === 'tp2') session.draft.tp2Override = null;
    } else if (num == null) {
      await sendMessage({
        chatId,
        topicId,
        replyToMessageId: msg.message_id,
        text: '⚠️ Please enter a valid positive number (or /cancel to abort).',
      });
      return true;
    } else {
      if (field === 'entry') session.draft.entryPrice = num;
      if (field === 'sl') {
        session.draft.stopLossDidi = num;
        session.draft.didiSource = 'manual';
      }
      if (field === 'tp1') session.draft.tp1Override = num;
      if (field === 'tp2') session.draft.tp2Override = num;
      if (field === 'size') {
        session.draft.initialSize = num;
        session.draft.sizeUnit = text.includes('%') ? 'pct' : 'units';
      }
    }

    session.awaitingField = undefined;
    setSession(state, session);
    await saveBotState(state);

    const card = formatTradeDraftCard(session.draft);
    await sendMessage({
      chatId,
      topicId,
      replyToMessageId: msg.message_id,
      text: card.text,
      replyMarkup: card.replyMarkup,
    });
    return true;
  }

  // 2. Edit existing open trade
  if (session.kind === 'edit_trade' && session.tradeId) {
    const trade = findTradeById(state, session.tradeId);
    if (!trade || trade.ownerId !== userId || trade.status !== 'OPEN') {
      clearSession(state, chatId, userId);
      await saveBotState(state);
      return true;
    }

    if (
      (field === 'tp1' || field === 'tp2') &&
      text.toLowerCase() === 'auto'
    ) {
      if (field === 'tp1') {
        trade.tp1M7Override = null;
        trade.tp1Alerted = false;
      }
      if (field === 'tp2') {
        trade.tp2M20Override = null;
        trade.tp2Alerted = false;
      }
    } else {
      const num = parsePositiveNumber(text);
      if (num == null) {
        await sendMessage({
          chatId,
          topicId,
          replyToMessageId: msg.message_id,
          text: '⚠️ Please enter a valid positive number (or send <code>auto</code> for dynamic M7/M20).',
        });
        return true;
      }

      if (field === 'entry') trade.entryPrice = num;
      if (field === 'sl') {
        trade.stopLossDidi = num;
        trade.didiSource = 'manual';
        trade.slAlerted = false; // Re-arm alert for new S/L
      }
      if (field === 'tp1') {
        trade.tp1M7Override = num;
        trade.tp1Alerted = false;
      }
      if (field === 'tp2') {
        trade.tp2M20Override = num;
        trade.tp2Alerted = false;
      }
      if (field === 'size') {
        trade.remainingSize = num;
        if (num > trade.initialSize) trade.initialSize = num;
        trade.sizeUnit = text.includes('%') ? 'pct' : 'units';
      }
    }

    clearSession(state, chatId, userId);
    await saveBotState(state);

    const card = formatTradeManageCard(trade);
    await sendMessage({
      chatId,
      topicId,
      replyToMessageId: msg.message_id,
      text: `✅ Updated Trade <b>#${trade.id}</b>.\n\n${card.text}`,
      replyMarkup: card.replyMarkup,
    });
    return true;
  }

  // 3. Custom partial close % (optional custom price: "30" or "30 152.40")
  if (session.kind === 'partial_close' && session.tradeId && field === 'partial_pct') {
    const trade = findTradeById(state, session.tradeId);
    if (!trade || trade.ownerId !== userId || trade.status !== 'OPEN') {
      clearSession(state, chatId, userId);
      await saveBotState(state);
      return true;
    }

    const parts = text.split(/\s+/);
    const pct = parsePositiveNumber(parts[0]);
    if (pct == null || pct > 100) {
      await sendMessage({
        chatId,
        topicId,
        replyToMessageId: msg.message_id,
        text: '⚠️ Enter a percentage between 1 and 100 (e.g. <code>30</code> or <code>50 185.20</code>).',
      });
      return true;
    }

    const customExit = parts[1] ? parsePositiveNumber(parts[1]) : null;
    const exitPrice = customExit ?? (await resolveCurrentPriceForTrade(trade));
    const res = applyPartialClose(trade, pct, exitPrice, 'custom_partial');

    clearSession(state, chatId, userId);
    await saveBotState(state);

    const card = formatTradeManageCard(trade);
    const summary = res.closedFull
      ? `✅ Trade <b>#${trade.id}</b> fully closed @ <code>${formatPrice(exitPrice)}</code> · Final P&amp;L: <b>${formatPnl(trade.finalPnlPct ?? res.stepPnlPct)}</b>`
      : `✂️ Partially closed <b>${pct}%</b> of Trade <b>#${trade.id}</b> @ <code>${formatPrice(exitPrice)}</code> (${formatPnl(res.stepPnlPct)}).`;

    await sendMessage({
      chatId,
      topicId,
      replyToMessageId: msg.message_id,
      text: `${summary}\n\n${card.text}`,
      replyMarkup: card.replyMarkup,
    });
    return true;
  }

  return false;
}

async function handleCommandMessage(
  state: PersistedBotState,
  msg: TelegramMessage,
  command: string,
  args: string[]
): Promise<void> {
  const chatId = msg.chat.id;
  const user = msg.from!;
  const topicId = msg.message_thread_id ?? null;

  const reply = (text: string, replyMarkup?: Parameters<typeof sendMessage>[0]['replyMarkup']) =>
    sendMessage({
      chatId,
      topicId,
      replyToMessageId: msg.message_id,
      text,
      replyMarkup,
    });

  if (command === 'start' || command === 'help') {
    await reply(formatHelpMessage());
    return;
  }

  if (command === 'cancel') {
    clearSession(state, chatId, user.id);
    await saveBotState(state);
    await reply('✅ Cancelled active input.');
    return;
  }

  if (command === 'whoami') {
    const role = isOwner(user.id)
      ? 'Owner (Super-Admin)'
      : isAdmin(state, user.id)
        ? 'Bot Admin'
        : 'Member';
    await reply(
      [
        '🪪 <b>Telegram Identity &amp; Chat Info</b>',
        `• Your User ID: <code>${user.id}</code>`,
        `• Username: ${user.username ? `@${escapeHtml(user.username)}` : '<i>none</i>'}`,
        `• Bot Role: <b>${role}</b>`,
        `• Chat ID: <code>${chatId}</code> (${msg.chat.type})`,
        `• Topic Thread ID: <code>${topicId ?? 'none'}</code>`,
      ].join('\n')
    );
    return;
  }

  // --- Rankings ---
  if (command === 'top' || command === 'stocks' || command === 'crypto' || command === 'forex') {
    const category: AssetCategory =
      command === 'crypto'
        ? 'crypto'
        : command === 'forex'
          ? 'forex'
          : 'stocks';
    const defaultSize =
      category === 'stocks' ? state.config.reportLimit || 50 : 10;

    let startIndex = 0;
    let pageSize = defaultSize;

    if (args.length === 1) {
      const n = Number(args[0]);
      if (Number.isFinite(n) && n >= 1) {
        pageSize = Math.min(50, Math.round(n));
      }
    } else if (args.length >= 2) {
      const startRank = Number(args[0]);
      const count = Number(args[1]);
      if (Number.isFinite(startRank) && startRank >= 1) {
        startIndex = Math.round(startRank) - 1;
      }
      if (Number.isFinite(count) && count >= 1) {
        pageSize = Math.min(50, Math.round(count));
      }
    }

    const snap = await fetchRankedSnapshot(category, false);
    const { text, replyMarkup } = formatRankingMessage({
      category,
      rows: snap.rows,
      scannedAt: snap.scannedAt,
      startIndex,
      pageSize,
    });
    await reply(text, replyMarkup);
    return;
  }

  if (command === 'rank' || command === 'info') {
    const rawSym = args[0];
    if (!rawSym) {
      await reply('Usage: <code>/rank AAPL</code> or <code>/rank BTC</code>');
      return;
    }
    const category = autoDetectCategory(rawSym);
    const payload = await buildMTFAssetPayload(rawSym, category);
    const s = payload.screener;
    const tfLines = (['D', 'W', 'M', '3M', '6M'] as Timeframe[]).map((tf) => {
      const td = payload.timeframes[tf];
      const m7 = formatPrice(td?.latestSMA7?.value);
      const m20 = formatPrice(td?.latestSMA20?.value);
      const didi = td?.setup1234?.signalPriceLevel
        ? formatPrice(td.setup1234.signalPriceLevel)
        : '—';
      const step = td?.setup1234?.stepNumber
        ? `S${td.setup1234.stepNumber}${td.setup1234.isBull ? '🟢' : '🔴'}`
        : '—';
      return `• <b>${tf}</b>: ${step} · Didi:<code>${didi}</code> · M7:<code>${m7}</code> · M20:<code>${m20}</code>`;
    });

    await reply(
      [
        `🔎 <b>${escapeHtml(payload.displaySymbol)}</b> (${escapeHtml(payload.name || category)})`,
        `• Live Price: <code>${formatPrice(payload.livePrice)}</code> (${payload.change24hPct >= 0 ? '+' : ''}${payload.change24hPct.toFixed(2)}%)`,
        `• AT.S Score: <b>${Math.round(s.setupConfidenceScore)}/100</b> · ${formatShortStep(s.atsState)} · ${s.setupSide}`,
        `• Trigger TF: <b>${s.bbExitTimeframe ?? '—'}</b> · Primary Didi: <code>${formatPrice(s.didiPrice)}</code>`,
        '',
        '<b>Timeframe Levels (Didi / M7 / M20):</b>',
        ...tfLines,
      ].join('\n'),
      {
        inline_keyboard: [
          [
            {
              text: `📝 Log ${payload.displaySymbol} Trade`,
              callback_data: `quicklog:${payload.symbol}:${category}`,
            },
          ],
        ],
      }
    );
    return;
  }

  // --- Trade Logging (Self-Service) ---
  if (command === 'log') {
    if (args.length === 0) {
      setSession(state, {
        kind: 'log_draft',
        chatId,
        userId: user.id,
        topicId,
        draft: {},
        awaitingField: 'ticker',
        updatedAt: new Date().toISOString(),
      });
      await saveBotState(state);
      await reply(
        '📝 Reply with the <b>ticker</b> you want to log (e.g. <code>AAPL</code>, <code>BTC</code>, <code>EURUSD</code>):'
      );
      return;
    }

    const rawSym = args[0].toUpperCase();
    const category = autoDetectCategory(rawSym);
    let direction: 'LONG' | 'SHORT' | undefined;
    let timeframe: Timeframe | null = null;

    for (const token of args.slice(1)) {
      const dir = normalizeDirectionInput(token);
      if (dir && !direction) {
        direction = dir;
        continue;
      }
      const tf = normalizeTimeframeInput(token);
      if (tf && !timeframe) {
        timeframe = tf;
      }
    }

    if (!timeframe) {
      setSession(state, {
        kind: 'log_draft',
        chatId,
        userId: user.id,
        topicId,
        draft: { symbol: rawSym, category, direction },
        updatedAt: new Date().toISOString(),
      });
      await saveBotState(state);

      const picker = formatTimeframePicker(
        'draft:tf',
        `⏱ Select the <b>timeframe</b> for <b>${escapeHtml(rawSym)}</b> (Didi, M7 &amp; M20 depend on it):`
      );
      await reply(picker.text, picker.replyMarkup);
      return;
    }

    const draft = await populateDraftSnapshot(
      { symbol: rawSym, category, direction },
      timeframe
    );
    setSession(state, {
      kind: 'log_draft',
      chatId,
      userId: user.id,
      topicId,
      draft,
      updatedAt: new Date().toISOString(),
    });
    await saveBotState(state);

    const card = formatTradeDraftCard(draft);
    await reply(card.text, card.replyMarkup);
    return;
  }

  if (command === 'mytrades') {
    const mine = state.trades.filter(
      (t) => t.status === 'OPEN' && t.ownerId === user.id
    );
    const { text, replyMarkup } = formatOpenTradesList(
      mine,
      `📌 <b>Your Open Trades (${mine.length})</b>`,
      true
    );
    await reply(text, replyMarkup);
    return;
  }

  if (command === 'open') {
    const open = state.trades.filter((t) => t.status === 'OPEN');
    const { text, replyMarkup } = formatOpenTradesList(
      open,
      `📈 <b>All Ongoing Group Trades (${open.length})</b>`,
      false
    );
    await reply(text, replyMarkup);
    return;
  }

  if (command === 'edit') {
    const id = Number(args[0]?.replace(/^#/, ''));
    if (!Number.isInteger(id) || id <= 0) {
      await reply('Usage: <code>/edit &lt;tradeId&gt;</code> (see your IDs with /mytrades)');
      return;
    }
    const trade = findTradeById(state, id);
    if (!trade) {
      await reply(`⚠️ Trade #${id} not found.`);
      return;
    }
    if (trade.ownerId !== user.id) {
      await reply('⛔ You can only edit your own trades.');
      return;
    }
    const card = formatTradeManageCard(trade);
    await reply(card.text, card.replyMarkup);
    return;
  }

  if (command === 'close') {
    const id = Number(args[0]?.replace(/^#/, ''));
    if (!Number.isInteger(id) || id <= 0) {
      await reply('Usage: <code>/close &lt;tradeId&gt; [exitPrice]</code>');
      return;
    }
    const trade = findTradeById(state, id);
    if (!trade) {
      await reply(`⚠️ Trade #${id} not found.`);
      return;
    }
    if (trade.ownerId !== user.id) {
      await reply('⛔ You can only close your own trades.');
      return;
    }
    if (trade.status !== 'OPEN') {
      await reply(`ℹ️ Trade #${id} is already closed.`);
      return;
    }

    const customExit = args[1] ? parsePositiveNumber(args[1]) : null;
    const exitPrice = customExit ?? (await resolveCurrentPriceForTrade(trade));
    applyPartialClose(trade, 100, exitPrice, 'manual_close');
    await saveBotState(state);

    await reply(
      `✅ Closed Trade <b>#${trade.id}</b> (${escapeHtml(trade.displaySymbol)} ${trade.direction} ${trade.timeframe}) @ <code>${formatPrice(exitPrice)}</code>\nFinal P&amp;L: <b>${formatPnl(trade.finalPnlPct ?? 0)}</b>`
    );
    return;
  }

  if (command === 'stats') {
    await reply(formatStatsSummary(state.trades, '📊 <b>Group Trade Stats</b>'));
    return;
  }

  if (command === 'mystats') {
    const mine = state.trades.filter((t) => t.ownerId === user.id);
    await reply(formatStatsSummary(mine, '📊 <b>Your Trade Stats</b>'));
    return;
  }

  // --- Admin Commands ---
  if (command === 'admins') {
    const owners = getOwnerUserIds();
    const lines = [
      '🛡 <b>SmartBerg Bot Admins</b>',
      '',
      `• Owners: ${owners.length > 0 ? owners.map((id) => `<code>${id}</code>`).join(', ') : '<i>Set TELEGRAM_OWNER_USER_ID env</i>'}`,
    ];
    if (state.config.admins.length === 0) {
      lines.push('• Additional Admins: <i>None</i>');
    } else {
      lines.push('• Additional Admins:');
      for (const a of state.config.admins) {
        const label = a.username
          ? `@${escapeHtml(a.username)}`
          : escapeHtml(a.firstName || 'Admin');
        lines.push(`  - ${label} (<code>${a.userId}</code>)`);
      }
    }
    await reply(lines.join('\n'));
    return;
  }

  if (command === 'config') {
    await reply(
      formatConfigMessage(
        state.config,
        getOwnerUserIds(),
        getStorageBackendName()
      )
    );
    return;
  }

  // Everything below requires Bot Admin / Owner
  const adminOnlyCommands = new Set([
    'addadmin',
    'removeadmin',
    'bindgroup',
    'setreport',
    'setschedule',
    'setlimit',
    'sendreport',
  ]);
  if (!adminOnlyCommands.has(command)) {
    return;
  }

  if (!isAdmin(state, user.id)) {
    await reply('⛔ Admin only. Ask a bot admin or owner to change configuration.');
    return;
  }

  if (command === 'addadmin') {
    const repliedUser = msg.reply_to_message?.from;
    if (repliedUser && !repliedUser.is_bot) {
      const { added } = addAdminEntry(state, {
        userId: repliedUser.id,
        username: repliedUser.username,
        firstName: displayName(repliedUser),
        addedAt: new Date().toISOString(),
        addedBy: user.id,
      });
      await saveBotState(state);
      await reply(
        added
          ? `✅ Added <b>${escapeHtml(displayName(repliedUser))}</b> (<code>${repliedUser.id}</code>) as bot admin.`
          : `ℹ️ <b>${escapeHtml(displayName(repliedUser))}</b> is already an admin/owner.`
      );
      return;
    }

    const numericId = Number(args[0]);
    if (Number.isSafeInteger(numericId) && numericId > 0) {
      const { added } = addAdminEntry(state, {
        userId: numericId,
        username: args[1]?.replace(/^@/, ''),
        addedAt: new Date().toISOString(),
        addedBy: user.id,
      });
      await saveBotState(state);
      await reply(
        added
          ? `✅ Added user <code>${numericId}</code> as bot admin.`
          : `ℹ️ User <code>${numericId}</code> is already an admin/owner.`
      );
      return;
    }

    await reply(
      'Usage: <b>Reply</b> to a user\'s message with <code>/addadmin</code>, or pass their numeric User ID: <code>/addadmin 123456789</code> (they can check it with /whoami).'
    );
    return;
  }

  if (command === 'removeadmin') {
    const repliedUser = msg.reply_to_message?.from;
    const target = repliedUser
      ? { userId: repliedUser.id }
      : /^\d+$/.test(args[0] || '')
        ? { userId: Number(args[0]) }
        : args[0]
          ? { username: args[0] }
          : null;

    if (!target) {
      await reply(
        'Usage: <b>Reply</b> to an admin\'s message with <code>/removeadmin</code>, or pass <code>/removeadmin &lt;userId|@username&gt;</code>.'
      );
      return;
    }

    const { removed, protectedOwner } = removeAdminEntry(state, target);
    if (protectedOwner) {
      await reply('⛔ Cannot remove an Owner configured in <code>TELEGRAM_OWNER_USER_ID</code>.');
      return;
    }
    if (!removed) {
      await reply('ℹ️ That user is not in the bot admins list.');
      return;
    }
    await saveBotState(state);
    await reply(
      `✅ Removed <b>${escapeHtml(removed.username ? `@${removed.username}` : removed.firstName || String(removed.userId))}</b> (<code>${removed.userId}</code>) from bot admins.`
    );
    return;
  }

  if (command === 'bindgroup') {
    state.config.chatId = chatId;
    state.config.topicId = topicId;
    await saveBotState(state);
    await reply(
      `✅ Bound automated reports &amp; alerts to Chat <code>${chatId}</code>${topicId ? ` (Topic <code>${topicId}</code>)` : ''}.`
    );
    return;
  }

  if (command === 'setreport') {
    const val = (args[0] || '').toLowerCase();
    if (val !== 'on' && val !== 'off') {
      await reply('Usage: <code>/setreport on</code> or <code>/setreport off</code>');
      return;
    }
    state.config.reportEnabled = val === 'on';
    await saveBotState(state);
    await reply(
      `✅ Automatic Top ${state.config.reportLimit} Stocks reports are now <b>${state.config.reportEnabled ? 'ON' : 'PAUSED'}</b>.`
    );
    return;
  }

  if (command === 'setschedule') {
    const val = (args[0] || '').trim().toLowerCase();
    const isValid =
      val === 'refresh' ||
      /^([01]?\d|2[0-3]):[0-5]\d$/.test(val) ||
      /^interval:\d+h$/.test(val);
    if (!isValid) {
      await reply(
        [
          'Usage: <code>/setschedule &lt;mode&gt;</code>',
          '• <code>/setschedule refresh</code> — after each daily scan refresh',
          '• <code>/setschedule 01:15</code> — daily at 01:15 UTC',
          '• <code>/setschedule interval:12h</code> — every 12 hours',
        ].join('\n')
      );
      return;
    }
    state.config.reportSchedule = val;
    await saveBotState(state);
    await reply(`✅ Report schedule updated to <code>${escapeHtml(val)}</code>.`);
    return;
  }

  if (command === 'setlimit') {
    const n = Number(args[0]);
    if (!Number.isInteger(n) || n < 5 || n > 100) {
      await reply('Usage: <code>/setlimit &lt;5-100&gt;</code> (default: 50)');
      return;
    }
    state.config.reportLimit = n;
    await saveBotState(state);
    await reply(`✅ Default Stocks report size set to <b>Top ${n}</b>.`);
    return;
  }

  if (command === 'sendreport') {
    const res = await runScheduledReport({
      force: true,
      chatIdOverride: chatId,
      topicIdOverride: topicId,
    });
    if (!res.sent) {
      await reply(`⚠️ Could not send report: ${escapeHtml(res.reason)}`);
    }
    return;
  }
}

async function handleCallbackQuery(
  state: PersistedBotState,
  cb: TelegramCallbackQuery
): Promise<void> {
  const data = cb.data || '';
  const msg = cb.message;
  if (!msg) {
    await answerCallbackQuery({ callbackQueryId: cb.id });
    return;
  }

  const chatId = msg.chat.id;
  const user = cb.from;
  const topicId = msg.message_thread_id ?? null;

  // 1. Ranking pagination: rank:<category>:<start>:<size>
  if (data.startsWith('rank:')) {
    const [, catRaw, startRaw, sizeRaw] = data.split(':');
    const category = (['stocks', 'crypto', 'forex'].includes(catRaw)
      ? catRaw
      : 'stocks') as AssetCategory;
    const startIndex = Math.max(0, Number(startRaw) || 0);
    const pageSize = Math.min(50, Math.max(5, Number(sizeRaw) || 50));

    await answerCallbackQuery({ callbackQueryId: cb.id, text: 'Loading ranking...' });
    const snap = await fetchRankedSnapshot(category, false);
    const { text, replyMarkup } = formatRankingMessage({
      category,
      rows: snap.rows,
      scannedAt: snap.scannedAt,
      startIndex,
      pageSize,
    });
    await editMessageText({
      chatId,
      messageId: msg.message_id,
      text,
      replyMarkup,
    });
    return;
  }

  // 2. Quick log from /rank: quicklog:<symbol>:<category>
  if (data.startsWith('quicklog:')) {
    const [, symbol, catRaw] = data.split(':');
    const category = (['stocks', 'crypto', 'forex'].includes(catRaw)
      ? catRaw
      : autoDetectCategory(symbol)) as AssetCategory;

    setSession(state, {
      kind: 'log_draft',
      chatId,
      userId: user.id,
      topicId,
      draft: { symbol, category },
      updatedAt: new Date().toISOString(),
    });
    await saveBotState(state);
    await answerCallbackQuery({ callbackQueryId: cb.id });

    const picker = formatTimeframePicker(
      'draft:tf',
      `⏱ Select the <b>timeframe</b> for <b>${escapeHtml(symbol)}</b> (Didi, M7 &amp; M20 depend on it):`
    );
    await sendMessage({
      chatId,
      topicId,
      text: picker.text,
      replyMarkup: picker.replyMarkup,
    });
    return;
  }

  // 3. Draft wizard callbacks
  if (data.startsWith('draft:')) {
    const session = getSession(state, chatId, user.id);
    if (data === 'draft:cancel') {
      clearSession(state, chatId, user.id);
      await saveBotState(state);
      await answerCallbackQuery({ callbackQueryId: cb.id, text: 'Cancelled' });
      await editMessageText({
        chatId,
        messageId: msg.message_id,
        text: '❌ Trade logging cancelled.',
      });
      return;
    }

    if (!session || session.kind !== 'log_draft' || !session.draft) {
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: 'This draft belongs to another user or expired. Run /log.',
        showAlert: true,
      });
      return;
    }

    if (data.startsWith('draft:tf:')) {
      const tf = normalizeTimeframeInput(data.slice('draft:tf:'.length));
      if (!tf) {
        await answerCallbackQuery({ callbackQueryId: cb.id, text: 'Invalid timeframe' });
        return;
      }
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: `Fetching ${tf} Didi, M7 & M20...`,
      });
      session.draft = await populateDraftSnapshot(session.draft, tf);
      session.awaitingField = undefined;
      setSession(state, session);
      await saveBotState(state);

      const card = formatTradeDraftCard(session.draft);
      await editMessageText({
        chatId,
        messageId: msg.message_id,
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
      return;
    }

    if (data === 'draft:choosetf') {
      await answerCallbackQuery({ callbackQueryId: cb.id });
      const picker = formatTimeframePicker(
        'draft:tf',
        `⏱ Pick a new timeframe for <b>${escapeHtml(session.draft.displaySymbol || session.draft.symbol || '?')}</b>:`
      );
      await editMessageText({
        chatId,
        messageId: msg.message_id,
        text: picker.text,
        replyMarkup: picker.replyMarkup,
      });
      return;
    }

    if (data === 'draft:flip') {
      session.draft.direction =
        session.draft.direction === 'SHORT' ? 'LONG' : 'SHORT';
      setSession(state, session);
      await saveBotState(state);
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: `Switched to ${session.draft.direction}`,
      });
      const card = formatTradeDraftCard(session.draft);
      await editMessageText({
        chatId,
        messageId: msg.message_id,
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
      return;
    }

    if (data.startsWith('draft:edit:')) {
      const field = data.slice('draft:edit:'.length) as PendingField;
      session.awaitingField = field;
      setSession(state, session);
      await saveBotState(state);
      await answerCallbackQuery({ callbackQueryId: cb.id });

      const prompts: Record<string, string> = {
        entry: '✏️ Send the new <b>Entry price</b> (e.g. <code>185.50</code>):',
        sl: '✏️ Send the new <b>S/L (Didi) price</b> (e.g. <code>178.20</code>):',
        tp1: '✏️ Send a fixed <b>TP1</b> price, or send <code>auto</code> to keep dynamic <b>M7</b>:',
        tp2: '✏️ Send a fixed <b>TP2</b> price, or send <code>auto</code> to keep dynamic <b>M20</b>:',
        size: '✏️ Send the <b>Position Size</b> (e.g. <code>1000</code> units or <code>100%</code>):',
      };
      await sendMessage({
        chatId,
        topicId,
        text: prompts[field] || '✏️ Send the new value:',
      });
      return;
    }

    if (data === 'draft:confirm') {
      const d = session.draft;
      if (!d.symbol || !d.timeframe || !d.entryPrice || !d.stopLossDidi) {
        await answerCallbackQuery({
          callbackQueryId: cb.id,
          text: 'Missing required fields (ticker, timeframe, entry, S/L).',
          showAlert: true,
        });
        return;
      }

      const trade = createTradeRecord(state, {
        chatId,
        topicId,
        ownerId: user.id,
        ownerUsername: user.username,
        ownerName: displayName(user),
        symbol: d.symbol,
        displaySymbol: d.displaySymbol || d.symbol,
        category: d.category || 'stocks',
        direction: d.direction || 'LONG',
        timeframe: d.timeframe,
        entryPrice: d.entryPrice,
        stopLossDidi: d.stopLossDidi,
        didiSource: d.didiSource || 'setup1234',
        tp1M7Override: d.tp1Override ?? null,
        tp2M20Override: d.tp2Override ?? null,
        lastM7: d.m7Dynamic ?? null,
        lastM20: d.m20Dynamic ?? null,
        lastPrice: d.entryPrice,
        levelsUpdatedAt: new Date().toISOString(),
        initialSize: d.initialSize ?? 100,
        remainingSize: d.initialSize ?? 100,
        sizeUnit: d.sizeUnit ?? 'pct',
        slAlerted: false,
        tp1Alerted: false,
        tp2Alerted: false,
        status: 'OPEN',
        partialCloses: [],
        openedAt: new Date().toISOString(),
        closedAt: null,
        closePrice: null,
        finalPnlPct: null,
      });

      clearSession(state, chatId, user.id);
      await saveBotState(state);
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: `Trade #${trade.id} logged!`,
      });

      const card = formatTradeManageCard(trade);
      await editMessageText({
        chatId,
        messageId: msg.message_id,
        text: `✅ <b>Trade #${trade.id} Logged &amp; Monitoring Live!</b>\n\n${card.text}`,
        replyMarkup: card.replyMarkup,
      });
      return;
    }
  }

  // 4. Trade Edit Field callbacks: edit:<tradeId>:<field>
  if (data.startsWith('edit:')) {
    const [, idRaw, fieldRaw] = data.split(':');
    const trade = findTradeById(state, Number(idRaw));
    if (!trade) {
      await answerCallbackQuery({ callbackQueryId: cb.id, text: 'Trade not found', showAlert: true });
      return;
    }
    if (trade.ownerId !== user.id) {
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: 'Only the trade owner can edit this trade.',
        showAlert: true,
      });
      return;
    }

    const field = fieldRaw as PendingField;
    setSession(state, {
      kind: 'edit_trade',
      chatId,
      userId: user.id,
      topicId,
      tradeId: trade.id,
      awaitingField: field,
      updatedAt: new Date().toISOString(),
    });
    await saveBotState(state);
    await answerCallbackQuery({ callbackQueryId: cb.id });

    const fieldLabels: Record<string, string> = {
      entry: `✏️ Reply with new <b>Entry price</b> for Trade #${trade.id}:`,
      sl: `✏️ Reply with new <b>S/L (Didi) price</b> for Trade #${trade.id}:`,
      size: `✏️ Reply with new <b>Remaining Size</b> for Trade #${trade.id}:`,
      tp1: `✏️ Reply with fixed <b>TP1</b> price for Trade #${trade.id}, or <code>auto</code> for dynamic M7:`,
      tp2: `✏️ Reply with fixed <b>TP2</b> price for Trade #${trade.id}, or <code>auto</code> for dynamic M20:`,
    };
    await sendMessage({
      chatId,
      topicId,
      text: fieldLabels[field] || `✏️ Reply with new value for Trade #${trade.id}:`,
    });
    return;
  }

  // 5. Post-hit & management actions: act:<action>:<tradeId>[:<param>]
  if (data.startsWith('act:')) {
    const [, action, idRaw, paramRaw] = data.split(':');
    const trade = findTradeById(state, Number(idRaw));
    if (!trade) {
      await answerCallbackQuery({ callbackQueryId: cb.id, text: 'Trade not found', showAlert: true });
      return;
    }
    if (trade.ownerId !== user.id) {
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: 'Only the trade owner can manage this trade.',
        showAlert: true,
      });
      return;
    }

    if (action === 'manage') {
      await answerCallbackQuery({ callbackQueryId: cb.id });
      const card = formatTradeManageCard(trade);
      await sendMessage({
        chatId,
        topicId,
        text: card.text,
        replyMarkup: card.replyMarkup,
      });
      return;
    }

    if (action === 'keep') {
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: `Trade #${trade.id} kept OPEN.`,
      });
      return;
    }

    if (trade.status !== 'OPEN') {
      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: `Trade #${trade.id} is already closed.`,
        showAlert: true,
      });
      return;
    }

    if (action === 'partialcustom') {
      setSession(state, {
        kind: 'partial_close',
        chatId,
        userId: user.id,
        topicId,
        tradeId: trade.id,
        awaitingField: 'partial_pct',
        updatedAt: new Date().toISOString(),
      });
      await saveBotState(state);
      await answerCallbackQuery({ callbackQueryId: cb.id });
      await sendMessage({
        chatId,
        topicId,
        text: `✂️ Trade <b>#${trade.id}</b> — reply with the <b>% of initial position</b> to close (e.g. <code>30</code> or <code>50 185.20</code> with custom exit price):`,
      });
      return;
    }

    if (action === 'close' || action === 'partial') {
      const pct = action === 'close' ? 100 : Math.min(100, Math.max(1, Number(paramRaw) || 50));
      const exitPrice = await resolveCurrentPriceForTrade(trade);
      const res = applyPartialClose(
        trade,
        pct,
        exitPrice,
        action === 'close' ? 'button_close' : `button_partial_${pct}`
      );
      await saveBotState(state);

      await answerCallbackQuery({
        callbackQueryId: cb.id,
        text: res.closedFull
          ? `Closed #${trade.id} (${formatPnl(trade.finalPnlPct ?? res.stepPnlPct)})`
          : `Closed ${pct}% of #${trade.id}`,
      });

      const card = formatTradeManageCard(trade);
      const summary = res.closedFull
        ? `✅ Trade <b>#${trade.id}</b> CLOSED @ <code>${formatPrice(exitPrice)}</code> · Final P&amp;L: <b>${formatPnl(trade.finalPnlPct ?? res.stepPnlPct)}</b>`
        : `✂️ Partial close (<b>${pct}%</b>) on Trade <b>#${trade.id}</b> @ <code>${formatPrice(exitPrice)}</code> · Step P&amp;L: <b>${formatPnl(res.stepPnlPct)}</b>`;

      await sendMessage({
        chatId,
        topicId,
        text: `${summary}\n\n${card.text}`,
        replyMarkup: card.replyMarkup,
      });
      return;
    }
  }

  await answerCallbackQuery({ callbackQueryId: cb.id });
}

export async function handleTelegramUpdate(update: TelegramUpdate): Promise<void> {
  const state = await loadBotState();

  if (update.callback_query) {
    await handleCallbackQuery(state, update.callback_query);
    return;
  }

  const msg = update.message;
  if (!msg || !msg.from || msg.from.is_bot || !msg.text) {
    return;
  }

  const parsed = parseCommand(msg.text);
  if (parsed) {
    await handleCommandMessage(state, msg, parsed.command, parsed.args);
    return;
  }

  // Handle interactive text reply for an active user session (/log edit, /edit, custom partial %)
  const session = getSession(state, msg.chat.id, msg.from.id);
  if (session) {
    await handlePendingTextInput(state, msg, session);
  }
}
