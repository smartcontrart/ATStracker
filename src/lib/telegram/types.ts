import type { AssetCategory, Timeframe } from '../../types/ats.ts';

export type TradeDirection = 'LONG' | 'SHORT';
export type DidiSource = 'setup1234' | 'bar_extreme' | 'manual';
export type TradeStatus = 'OPEN' | 'CLOSED';
export type HitLevelType = 'SL' | 'TP1' | 'TP2';

export interface AdminEntry {
  userId: number;
  username?: string;
  firstName?: string;
  addedAt: string;
  addedBy: number;
}

export interface BotConfig {
  chatId: number | null;
  topicId: number | null;
  reportEnabled: boolean;
  reportLimit: number;
  /**
   * - 'refresh': post automatically whenever scan-data has a new scannedAt
   * - 'HH:MM': post daily at this UTC time (e.g. '01:15')
   * - 'interval:Nh': post every N hours (e.g. 'interval:12h')
   */
  reportSchedule: string;
  lastReportedScannedAt: string | null;
  lastReportSentAt: string | null;
  monitorIntervalMin: number;
  admins: AdminEntry[];
}

export interface PartialCloseRecord {
  closedAt: string;
  /** Percentage of initial position closed in this step (e.g. 50) */
  closedPctOfInitial: number;
  /** Units/size closed in this step */
  closedSize: number;
  exitPrice: number;
  pnlPct: number;
  note?: string;
}

export interface TrackedTrade {
  id: number;
  chatId: number;
  topicId?: number | null;
  ownerId: number;
  ownerUsername?: string;
  ownerName: string;
  symbol: string;
  displaySymbol: string;
  category: AssetCategory;
  direction: TradeDirection;
  timeframe: Timeframe;
  entryPrice: number;
  /** Snapshotted Didi S/L at entry (user-editable) */
  stopLossDidi: number;
  didiSource: DidiSource;
  /** Optional user override for TP1 (null = dynamic M7 from market data) */
  tp1M7Override: number | null;
  /** Optional user override for TP2 (null = dynamic M20 from market data) */
  tp2M20Override: number | null;
  /** Latest computed dynamic M7 for trade.timeframe */
  lastM7: number | null;
  /** Latest computed dynamic M20 for trade.timeframe */
  lastM20: number | null;
  lastPrice: number | null;
  levelsUpdatedAt: string | null;
  /** Position sizing: default 100 (%) or custom amount/units */
  initialSize: number;
  remainingSize: number;
  sizeUnit: 'pct' | 'units';
  slAlerted: boolean;
  tp1Alerted: boolean;
  tp2Alerted: boolean;
  status: TradeStatus;
  partialCloses: PartialCloseRecord[];
  openedAt: string;
  closedAt: string | null;
  closePrice: number | null;
  finalPnlPct: number | null;
}

export interface LogDraft {
  symbol?: string;
  displaySymbol?: string;
  category?: AssetCategory;
  direction?: TradeDirection;
  timeframe?: Timeframe;
  entryPrice?: number;
  stopLossDidi?: number;
  didiSource?: DidiSource;
  m7Dynamic?: number | null;
  m20Dynamic?: number | null;
  tp1Override?: number | null;
  tp2Override?: number | null;
  initialSize?: number;
  sizeUnit?: 'pct' | 'units';
  atsState?: string;
  confidenceScore?: number;
  previewMessageId?: number;
}

export type PendingField =
  | 'ticker'
  | 'entry'
  | 'sl'
  | 'tp1'
  | 'tp2'
  | 'size'
  | 'partial_pct'
  | 'close_price';

export interface PendingSession {
  kind: 'log_draft' | 'edit_trade' | 'partial_close' | 'close_trade';
  chatId: number;
  userId: number;
  topicId?: number | null;
  tradeId?: number;
  draft?: LogDraft;
  awaitingField?: PendingField;
  updatedAt: string;
}

export interface PersistedBotState {
  config: BotConfig;
  nextTradeId: number;
  trades: TrackedTrade[];
  sessions: Record<string, PendingSession>;
}

// --- Minimal Telegram Bot API Types ---

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  reply_to_message?: TelegramMessage;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}
